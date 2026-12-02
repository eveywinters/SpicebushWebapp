import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { queryRows } from '@lib/db/client';
import { EmailService } from './email-service';

vi.mock('@lib/db/client', () => ({
  queryRows: vi.fn()
}));

const ORIGINAL_ENV = { ...process.env };
const queryRowsMock = vi.mocked(queryRows);

const setBaseEnv = () => {
  process.env = {
    ...ORIGINAL_ENV,
    EMAIL_FROM: 'noreply@spicebushmontessori.org',
    EMAIL_FROM_NAME: 'Spicebush Montessori'
  };

  delete process.env.SENDGRID_API_KEY;
  delete process.env.SENDGRID_API_BASE_URL;
  delete process.env.SENDGRID_TIMEOUT_MS;
  delete process.env.UNIONE_API_KEY;
  delete process.env.UNIONE_REGION;
  delete process.env.UNIONE_TIMEOUT_MS;
  delete process.env.EMAIL_SERVICE;
};

describe('EmailService', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    setBaseEnv();
    queryRowsMock.mockResolvedValue([]);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    process.env = { ...ORIGINAL_ENV };
  });

  it('uses SendGrid first by default when configured', async () => {
    process.env.SENDGRID_API_KEY = 'SG.test-key';

    const fetchMock = vi.fn().mockResolvedValue(
      new Response(null, {
        status: 202,
        headers: { 'x-message-id': 'sg-msg-123' }
      })
    );
    vi.stubGlobal('fetch', fetchMock);

    const service = new EmailService();
    const result = await service.send({
      to: 'family@example.com',
      subject: 'Welcome',
      text: 'Thanks for reaching out.'
    });

    expect(result).toEqual({
      success: true,
      provider: 'SendGrid',
      messageId: 'sg-msg-123'
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, request] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://api.sendgrid.com/v3/mail/send');
    expect(String((request.headers as Record<string, string>).Authorization)).toContain(
      'SG.test-key'
    );
  });

  it('falls back to Unione when SendGrid fails', async () => {
    process.env.EMAIL_SERVICE = 'sendgrid';
    process.env.SENDGRID_API_KEY = 'SG.test-key';
    process.env.UNIONE_API_KEY = 'unione-key';
    process.env.UNIONE_REGION = 'eu';

    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ errors: [{ message: 'SendGrid rejected request' }] }), {
          status: 400,
          headers: { 'content-type': 'application/json' }
        })
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ job_id: 'unione-job-1' }), {
          status: 200,
          headers: { 'content-type': 'application/json' }
        })
      );

    vi.stubGlobal('fetch', fetchMock);

    const service = new EmailService();
    const result = await service.send({
      to: 'family@example.com',
      subject: 'Tour request',
      text: 'Thanks for contacting us.'
    });

    expect(result).toEqual({
      success: true,
      provider: 'Unione',
      messageId: 'unione-job-1'
    });

    expect(fetchMock).toHaveBeenCalledTimes(2);
    const [firstUrl] = fetchMock.mock.calls[0] as [string, RequestInit];
    const [secondUrl] = fetchMock.mock.calls[1] as [string, RequestInit];
    expect(firstUrl).toBe('https://api.sendgrid.com/v3/mail/send');
    expect(secondUrl).toBe('https://eu1.unione.io/en/transactional/api/v1/email/send.json');
  });

  it('uses school_email from settings when EMAIL_FROM is not set', async () => {
    process.env.SENDGRID_API_KEY = 'SG.test-key';
    delete process.env.EMAIL_FROM;
    queryRowsMock.mockResolvedValue([
      { key: 'school_email', value: 'information@spicebushmontessori.org' }
    ]);

    const fetchMock = vi.fn().mockResolvedValue(
      new Response(null, {
        status: 202,
        headers: { 'x-message-id': 'sg-msg-db-sender' }
      })
    );
    vi.stubGlobal('fetch', fetchMock);

    const service = new EmailService();
    const result = await service.send({
      to: 'family@example.com',
      subject: 'DB sender test',
      text: 'Body'
    });

    expect(result.success).toBe(true);
    expect(result.provider).toBe('SendGrid');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(queryRowsMock).toHaveBeenCalledTimes(1);

    const [, request] = fetchMock.mock.calls[0] as [string, RequestInit];
    const payload = JSON.parse(String(request.body)) as { from?: { email?: string } };
    expect(payload.from?.email).toBe('information@spicebushmontessori.org');
  });

  it('keeps a single shared personalization by default (contact-form path unchanged)', async () => {
    process.env.SENDGRID_API_KEY = 'SG.test-key';
    const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 202 }));
    vi.stubGlobal('fetch', fetchMock);

    await new EmailService().send({
      to: ['a@example.com', 'b@example.com'],
      subject: 'Contact',
      text: 'Body'
    });

    const [, request] = fetchMock.mock.calls[0] as [string, RequestInit];
    const payload = JSON.parse(String(request.body)) as { personalizations: unknown[] };
    expect(payload.personalizations).toEqual([
      { to: [{ email: 'a@example.com' }, { email: 'b@example.com' }] }
    ]);
  });

  it('sends one SendGrid personalization per recipient when individualRecipients is set', async () => {
    process.env.SENDGRID_API_KEY = 'SG.test-key';
    const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 202 }));
    vi.stubGlobal('fetch', fetchMock);

    const result = await new EmailService().send({
      to: ['a@example.com', 'b@example.com', 'c@example.com'],
      subject: 'Announcement',
      text: 'Body',
      individualRecipients: true
    });

    expect(result.success).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [, request] = fetchMock.mock.calls[0] as [string, RequestInit];
    const payload = JSON.parse(String(request.body)) as { personalizations: unknown[] };
    expect(payload.personalizations).toEqual([
      { to: [{ email: 'a@example.com' }] },
      { to: [{ email: 'b@example.com' }] },
      { to: [{ email: 'c@example.com' }] }
    ]);
  });

  it('passes the recipient list to UniOne as its per-recipient array', async () => {
    process.env.EMAIL_SERVICE = 'unione';
    process.env.UNIONE_API_KEY = 'unione-key';
    const fetchMock = vi
      .fn()
      .mockResolvedValue(new Response(JSON.stringify({ job_id: 'u-1' }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    await new EmailService().send({
      to: ['a@example.com', 'b@example.com'],
      subject: 'Announcement',
      text: 'Body',
      individualRecipients: true
    });

    const [, request] = fetchMock.mock.calls[0] as [string, RequestInit];
    const payload = JSON.parse(String(request.body)) as {
      message: { recipients: Array<{ email: string }> };
    };
    expect(payload.message.recipients).toEqual([
      { email: 'a@example.com' },
      { email: 'b@example.com' }
    ]);
    expect(request.signal).toBeInstanceOf(AbortSignal);
  });

  it('defaults UniOne to US endpoint, forwards attachments, and chunks recipients past 500', async () => {
    process.env.EMAIL_SERVICE = 'unione';
    process.env.UNIONE_API_KEY = 'unione-key';
    delete process.env.UNIONE_REGION;
    const fetchMock = vi
      .fn()
      .mockImplementation(
        async () => new Response(JSON.stringify({ job_id: 'u-batch' }), { status: 200 })
      );
    vi.stubGlobal('fetch', fetchMock);

    const recipients = Array.from({ length: 502 }, (_, i) => `parent${i}@example.com`);
    const result = await new EmailService().send({
      to: recipients,
      subject: 'Newsletter',
      text: 'Body',
      attachments: [
        {
          filename: 'calendar.pdf',
          content: Buffer.from('%PDF-1.7'),
          contentType: 'application/pdf'
        }
      ]
    });

    expect(result.success).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const [firstUrl, firstReq] = fetchMock.mock.calls[0] as [string, RequestInit];
    const [, secondReq] = fetchMock.mock.calls[1] as [string, RequestInit];
    expect(firstUrl).toContain('https://us1.unione.io/');

    const firstPayload = JSON.parse(String(firstReq.body)) as {
      message: {
        recipients: Array<{ email: string }>;
        attachments: Array<{ type: string; name: string; content: string }>;
      };
    };
    const secondPayload = JSON.parse(String(secondReq.body)) as {
      message: { recipients: Array<{ email: string }> };
    };
    expect(firstPayload.message.recipients).toHaveLength(500);
    expect(secondPayload.message.recipients).toHaveLength(2);
    expect(firstPayload.message.attachments).toEqual([
      {
        type: 'application/pdf',
        name: 'calendar.pdf',
        content: Buffer.from('%PDF-1.7').toString('base64')
      }
    ]);
  });

  it('times out a hung UniOne request instead of waiting forever', async () => {
    process.env.EMAIL_SERVICE = 'unione';
    process.env.UNIONE_API_KEY = 'unione-key';
    process.env.UNIONE_TIMEOUT_MS = '20';

    const fetchMock = vi.fn().mockImplementation(
      (_url: string, init: RequestInit) =>
        new Promise((_resolve, reject) => {
          init.signal?.addEventListener('abort', () => {
            const abortError = new Error('aborted');
            abortError.name = 'AbortError';
            reject(abortError);
          });
        })
    );
    vi.stubGlobal('fetch', fetchMock);

    const result = await new EmailService().send({
      to: 'family@example.com',
      subject: 'Hello',
      text: 'Body'
    });

    expect(result.success).toBe(false);
    expect(result.error).toContain('Unione request timed out');
  });

  it('normalizes preferred provider aliases', () => {
    process.env.EMAIL_SERVICE = 'send-grid';
    process.env.SENDGRID_API_KEY = 'SG.test-key';

    const service = new EmailService();
    expect(service.getPreferredProvider()).toBe('sendgrid');
  });
});
