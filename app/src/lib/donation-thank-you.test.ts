import { beforeEach, describe, expect, it, vi } from 'vitest';

const { queryMock, queryFirstMock, queryRowsMock, sendMock } = vi.hoisted(() => ({
  queryMock: vi.fn(),
  queryFirstMock: vi.fn(),
  queryRowsMock: vi.fn(),
  sendMock: vi.fn()
}));

vi.mock('@lib/db/client', () => ({
  query: queryMock,
  queryFirst: queryFirstMock,
  queryRows: queryRowsMock
}));

vi.mock('@lib/db', () => ({
  db: {
    content: { getAllSettings: async () => ({}) },
    cache: { invalidateSettings: () => undefined }
  }
}));

vi.mock('@lib/email-service', () => ({
  emailService: { send: sendMock }
}));

vi.mock('@lib/server-logger', () => ({
  logServerWarn: () => undefined
}));

import {
  handleStripeDonationWebhook,
  processDueDonationEmailJobs,
  scheduleDonationEmailReminder
} from './donation-thank-you';

const EVENT_ID = '55555555-5555-4555-8555-555555555555';
const JOB_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const JOB_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

const jobRow = (id: string) => ({
  id,
  donation_event_id: EVENT_ID,
  job_kind: 'retry',
  template_key: 'auto',
  scheduled_for: new Date('2026-10-20T12:00:00.000Z'),
  status: 'processing',
  attempt_count: 1,
  sent_at: null,
  last_error: null,
  created_by: null,
  created_at: new Date('2026-10-20T11:00:00.000Z'),
  updated_at: new Date('2026-10-20T12:00:00.000Z'),
  donation_stripe_event_id: 'evt_1',
  donor_email: 'donor@example.com',
  donor_name: 'Pat Donor',
  donation_kind: 'one-time',
  amount_cents: 5000,
  currency: 'usd'
});

const eventRow = {
  id: EVENT_ID,
  stripe_event_id: 'evt_1',
  stripe_event_type: 'checkout.session.completed',
  stripe_object_id: 'cs_1',
  stripe_customer_id: null,
  stripe_subscription_id: null,
  donor_name: 'Pat Donor',
  donor_email: 'donor@example.com',
  amount_cents: 5000,
  currency: 'usd',
  donation_kind: 'one-time',
  source: 'stripe',
  event_created_at: new Date('2026-10-20T01:30:00.000Z'), // Oct 19, 9:30 PM EDT
  metadata: {},
  thank_you_email_status: 'pending',
  thank_you_email_sent_at: null,
  thank_you_email_error: null,
  created_at: new Date('2026-10-20T01:30:00.000Z'),
  updated_at: new Date('2026-10-20T01:30:00.000Z')
};

describe('donation email jobs', () => {
  beforeEach(() => {
    queryMock.mockReset().mockResolvedValue({ rows: [], rowCount: 1 });
    queryFirstMock.mockReset();
    queryRowsMock.mockReset().mockResolvedValue([]);
    sendMock.mockReset().mockResolvedValue({ success: true, provider: 'SendGrid' });
  });

  it('sweeps abandoned jobs and claims stale processing / retryable failed jobs', async () => {
    await processDueDonationEmailJobs();

    expect(String(queryMock.mock.calls[0][0])).toContain('UPDATE donation_email_jobs');
    const [claimSql, claimValues] = queryRowsMock.mock.calls[0] as [string, unknown[]];
    expect(claimSql).toContain("status IN ('processing', 'failed')");
    expect(claimSql).toContain('attempt_count < $2::int');
    expect(claimValues).toEqual([20, 3, 15, 24]);
  });

  it('marks a throwing job failed and still processes the rest of the batch', async () => {
    queryRowsMock.mockImplementation(async (sql: string) =>
      sql.includes('WITH due AS') ? [jobRow(JOB_A), jobRow(JOB_B)] : []
    );
    queryFirstMock
      .mockRejectedValueOnce(new Error('connection reset'))
      .mockResolvedValueOnce(eventRow);

    const result = await processDueDonationEmailJobs();

    expect(result).toEqual({ claimed: 2, processed: 2, sent: 1, failed: 1 });
    const jobUpdates = queryMock.mock.calls
      .filter(
        ([sql]) =>
          String(sql).includes('UPDATE donation_email_jobs') &&
          String(sql).includes('last_error = $4')
      )
      .map(([, values]) => (values as unknown[]).slice(0, 2));
    expect(jobUpdates).toEqual([
      [JOB_A, 'failed'],
      [JOB_B, 'sent']
    ]);

    // Donation date rendered on the school's calendar (Oct 19 ET), not UTC (Oct 20).
    const message = sendMock.mock.calls[0][0];
    expect(message.text).toContain('October 19, 2026');

    // Scheduled cron job must log source='scheduled_job', not 'manual_send'.
    const logInsertCall = queryMock.mock.calls.find(([sql]) =>
      String(sql).includes('INSERT INTO communications_messages')
    );
    expect(logInsertCall).toBeDefined();
    expect(JSON.stringify(logInsertCall?.[1] ?? [])).toContain('\\"source\\":\\"scheduled_job\\"');
  });

  it('interprets a datetime-local reminder time as Eastern', async () => {
    queryFirstMock.mockResolvedValue(eventRow);
    queryMock.mockResolvedValueOnce({ rows: [{ id: JOB_A }], rowCount: 1 });

    await scheduleDonationEmailReminder({ eventId: EVENT_ID, scheduledFor: '2026-10-21T10:00' });

    const insertValues = queryMock.mock.calls[0][1] as unknown[];
    expect(insertValues[3]).toBe('2026-10-21T14:00:00.000Z');
  });

  it('handles checkout.session.async_payment_succeeded for delayed ACH/bank donations', async () => {
    queryMock.mockResolvedValueOnce({ rows: [{ id: EVENT_ID }], rowCount: 1 });
    queryFirstMock.mockResolvedValueOnce({
      ...eventRow,
      stripe_event_id: 'evt_async_1',
      stripe_event_type: 'checkout.session.async_payment_succeeded'
    });

    const result = await handleStripeDonationWebhook({
      id: 'evt_async_1',
      type: 'checkout.session.async_payment_succeeded',
      created: 1760923800,
      data: {
        object: {
          id: 'cs_async_1',
          mode: 'payment',
          payment_status: 'paid',
          amount_total: 10000,
          currency: 'usd',
          customer_details: { email: 'donor@example.com', name: 'Pat Donor' }
        }
      }
    });

    expect(result.handled).toBe(true);
    expect(result.emailSent).toBe(true);
    expect(
      sendMock.mock.calls.some(([arg]) => (arg as { to?: string })?.to === 'donor@example.com')
    ).toBe(true);
  });

  it('extracts subscription ID from Stripe 2025+ parent.subscription_details.subscription', async () => {
    queryMock.mockResolvedValueOnce({ rows: [{ id: EVENT_ID }], rowCount: 1 });
    queryFirstMock.mockResolvedValueOnce({
      ...eventRow,
      stripe_event_id: 'evt_inv_2025',
      stripe_event_type: 'invoice.payment_succeeded',
      stripe_subscription_id: 'sub_new_api_123',
      donation_kind: 'recurring-renewal'
    });

    const result = await handleStripeDonationWebhook({
      id: 'evt_inv_2025',
      type: 'invoice.payment_succeeded',
      created: 1760923800,
      data: {
        object: {
          id: 'in_123',
          billing_reason: 'subscription_cycle',
          amount_paid: 5000,
          currency: 'usd',
          customer_email: 'donor@example.com',
          customer_name: 'Pat Donor',
          parent: {
            subscription_details: {
              subscription: 'sub_new_api_123'
            }
          }
        }
      }
    });

    expect(result.handled).toBe(true);
    const insertValues = queryMock.mock.calls[0][1] as unknown[];
    expect(insertValues[4]).toBe('sub_new_api_123');
  });

  it('reclaims a stale pending duplicate webhook event while ignoring completed duplicates', async () => {
    // Case 1: already completed duplicate -> reclaim returns no rows -> ignored
    queryMock
      .mockResolvedValueOnce({ rows: [], rowCount: 0 }) // INSERT ON CONFLICT DO NOTHING
      .mockResolvedValueOnce({ rows: [], rowCount: 0 }); // reclaim UPDATE returns no rows
    queryFirstMock.mockResolvedValueOnce({ id: EVENT_ID });

    const ignored = await handleStripeDonationWebhook({
      id: 'evt_dup_done',
      type: 'checkout.session.completed',
      created: 1760923800,
      data: {
        object: {
          id: 'cs_1',
          mode: 'payment',
          payment_status: 'paid',
          amount_total: 5000,
          currency: 'usd',
          customer_details: { email: 'donor@example.com', name: 'Pat Donor' }
        }
      }
    });

    expect(ignored.reason).toBe('duplicate_event_ignored');
    expect(sendMock).not.toHaveBeenCalled();

    // Case 2: stale pending event after prior crash -> reclaim returns row -> delivers email
    queryMock
      .mockResolvedValueOnce({ rows: [], rowCount: 0 }) // INSERT ON CONFLICT DO NOTHING
      .mockResolvedValueOnce({ rows: [{ id: EVENT_ID }], rowCount: 1 }); // reclaim UPDATE succeeds
    queryFirstMock
      .mockResolvedValueOnce({ id: EVENT_ID })
      .mockResolvedValueOnce({ ...eventRow, event_created_at: 'not-a-valid-date' });

    const recovered = await handleStripeDonationWebhook({
      id: 'evt_dup_stale',
      type: 'checkout.session.completed',
      created: 1760923800,
      data: {
        object: {
          id: 'cs_2',
          mode: 'payment',
          payment_status: 'paid',
          amount_total: 5000,
          currency: 'usd',
          customer_details: { email: 'donor@example.com', name: 'Pat Donor' }
        }
      }
    });

    expect(recovered.handled).toBe(true);
    expect(recovered.emailSent).toBe(true);
    expect(
      sendMock.mock.calls.some(([arg]) => (arg as { to?: string })?.to === 'donor@example.com')
    ).toBe(true);
  });
});
