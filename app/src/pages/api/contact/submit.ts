import type { APIRoute } from 'astro';
import { recordAnalyticsEvent } from '@lib/db/analytics';
import { insertContactSubmission } from '@lib/db/contact-submissions';
import { sendContactSubmissionEmails, type SubmissionSource } from '@lib/contact-email';
import {
  checkContactSubmissionRateLimit,
  isSubmissionTooFast,
  resolveRequestIp,
  verifyTurnstileToken
} from '@lib/form-security';
import { logServerError, logServerWarn } from '@lib/server-logger';
import { safeRedirectPath } from '@lib/safe-redirect';

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const parseString = (value: FormDataEntryValue | null): string => {
  if (typeof value !== 'string') return '';
  return value.trim();
};

// Validated before any branch (including the honeypot early-return) can redirect to it.
const parseRedirectPath = (value: FormDataEntryValue | null): string | null =>
  safeRedirectPath(value);

const parseBoolean = (value: FormDataEntryValue | null): boolean => {
  if (typeof value !== 'string') return false;
  const normalized = value.trim().toLowerCase();
  return ['true', '1', 'yes', 'on'].includes(normalized);
};

const parseJsonRecord = (value: FormDataEntryValue | null): Record<string, unknown> => {
  if (typeof value !== 'string') return {};
  const trimmed = value.trim();
  if (!trimmed) return {};

  try {
    const parsed = JSON.parse(trimmed);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // Ignore invalid payloads from clients.
  }

  return {};
};

const requestWantsJson = (request: Request, formData: FormData): boolean => {
  const requestedMode = parseString(formData.get('response')).toLowerCase();
  if (requestedMode === 'json') return true;

  const accept = request.headers.get('accept') ?? '';
  if (accept.includes('application/json')) return true;

  const requestedWith = request.headers.get('x-requested-with') ?? '';
  if (requestedWith.toLowerCase() === 'xmlhttprequest') return true;

  return false;
};

const normalizeSource = (value: string): SubmissionSource | null => {
  const normalized = value.trim().toLowerCase();
  if (normalized === 'contact') return 'contact';
  if (normalized === 'coming-soon' || normalized === 'coming_soon') return 'coming-soon';
  if (normalized === 'camp') return 'camp';
  if (normalized === 'tour' || normalized === 'schedule-tour' || normalized === 'schedule_tour') {
    return 'tour';
  }
  return null;
};

const detectSource = (formData: FormData): SubmissionSource => {
  const explicit = normalizeSource(parseString(formData.get('source')));
  if (explicit) {
    return explicit;
  }

  if (
    typeof formData.get('parent-name') === 'string' ||
    typeof formData.get('child-birthdate') === 'string' ||
    parseString(formData.get('form-name')) === 'coming-soon-contact' ||
    parseString(formData.get('source')) === 'coming-soon'
  ) {
    return 'coming-soon';
  }

  return 'contact';
};

const toSubject = (source: SubmissionSource, formData: FormData): string => {
  if (source === 'contact') {
    return parseString(formData.get('subject')) || 'General inquiry';
  }

  if (source === 'camp') {
    return parseString(formData.get('subject')) || 'Camp Inquiry';
  }

  if (source === 'tour') {
    return parseString(formData.get('subject')) || 'Tour Request';
  }

  const programInterest = parseString(formData.get('program-interest'));
  if (programInterest.length > 0) {
    return `Coming Soon Inquiry: ${programInterest}`;
  }
  return 'Coming Soon Inquiry';
};

const toMessage = (source: SubmissionSource, formData: FormData): string => {
  const primaryMessage = parseString(formData.get('message'));

  if (source === 'contact' || source === 'camp' || source === 'tour') {
    return primaryMessage;
  }

  const detailLines: string[] = [];
  const childBirthdate = parseString(formData.get('child-birthdate'));
  const programInterest = parseString(formData.get('program-interest'));
  const tourPreference = parseString(formData.get('tour-preference'));
  const referral = parseString(formData.get('referral'));

  if (childBirthdate) detailLines.push(`Child birthdate: ${childBirthdate}`);
  if (programInterest) detailLines.push(`Program interest: ${programInterest}`);
  if (tourPreference) detailLines.push(`Tour preference: ${tourPreference}`);
  if (referral) detailLines.push(`Referral source: ${referral}`);

  if (primaryMessage.length > 0 && detailLines.length > 0) {
    return `${primaryMessage}\n\n${detailLines.join('\n')}`;
  }

  if (primaryMessage.length > 0) {
    return primaryMessage;
  }

  if (detailLines.length > 0) {
    return detailLines.join('\n');
  }

  return 'No message provided.';
};

const toChildAge = (source: SubmissionSource, formData: FormData): string | null => {
  if (source === 'contact' || source === 'camp' || source === 'tour') {
    const childAge = parseString(formData.get('child-age'));
    return childAge || null;
  }

  const childBirthdate = parseString(formData.get('child-birthdate'));
  return childBirthdate || null;
};

const toTourInterest = (source: SubmissionSource, formData: FormData): boolean => {
  if (source === 'tour') {
    return true;
  }

  if (source === 'contact' || source === 'camp') {
    return parseBoolean(formData.get('tour-interest'));
  }

  const tourPreference = parseString(formData.get('tour-preference'));
  return tourPreference.length > 0;
};

const successRedirectFor = (source: SubmissionSource): string =>
  source === 'contact'
    ? '/contact-success'
    : source === 'camp'
      ? '/camp'
      : source === 'tour'
        ? '/contact-success'
        : '/coming-soon?submitted=1';

const errorRedirectFor = (source: SubmissionSource, code = 'server-error'): string => {
  const base =
    source === 'contact'
      ? '/contact'
      : source === 'camp'
        ? '/camp'
        : source === 'tour'
          ? '/contact'
          : '/coming-soon';
  return `${base}?error=${code}`;
};

const jsonResponse = (payload: Record<string, unknown>, status = 200): Response =>
  new Response(JSON.stringify(payload), {
    status,
    headers: { 'Content-Type': 'application/json' }
  });

export const POST: APIRoute = async ({ request, redirect, locals }) => {
  let source: SubmissionSource = 'contact';
  let wantsJson = false;

  try {
    const formData = await request.formData();
    source = detectSource(formData);
    wantsJson = requestWantsJson(request, formData);

    const honeypot = parseString(formData.get('bot-field'));
    const submissionStartedAt = parseString(formData.get('submission-started-at'));
    const turnstileToken = parseString(formData.get('cf-turnstile-response'));
    const requestIp = resolveRequestIp(request, (locals as Record<string, unknown>) ?? {});
    const requestedRedirect = parseRedirectPath(formData.get('redirectTo'));
    const successRedirect = requestedRedirect ?? successRedirectFor(source);

    const attribution = parseJsonRecord(formData.get('analytics-attribution'));
    const sessionId = parseString(formData.get('analytics-session-id')) || null;
    const clientId = parseString(formData.get('analytics-client-id')) || null;
    const landingPage = parseString(formData.get('analytics-landing-page')) || null;
    const referrerFromForm = parseString(formData.get('analytics-referrer-url')) || null;
    const referrerUrl = referrerFromForm || parseString(request.headers.get('referer')) || null;

    // Silently accept obvious bot submissions while skipping storage.
    if (honeypot.length > 0 || isSubmissionTooFast(submissionStartedAt)) {
      if (honeypot.length > 0) {
        logServerWarn('Honeypot field triggered on contact form submission', {
          route: '/api/contact/submit',
          source,
          ipAddress: requestIp
        });
      }
      if (wantsJson) {
        return jsonResponse({ success: true });
      }
      return redirect(successRedirect);
    }

    const requestHostname = (() => {
      try {
        return new URL(request.url).hostname;
      } catch {
        return undefined;
      }
    })();

    const turnstileResult = await verifyTurnstileToken({
      token: turnstileToken,
      remoteIp: requestIp,
      expectedHostname: requestHostname
    });
    if (!turnstileResult.success) {
      logServerWarn('Turnstile verification failed for contact form submission', {
        route: '/api/contact/submit',
        source,
        ipAddress: requestIp,
        reason: turnstileResult.reason || 'unknown'
      });

      if (wantsJson) {
        return jsonResponse(
          {
            success: false,
            error: 'Please complete the security check and try again.'
          },
          400
        );
      }

      return redirect(errorRedirectFor(source, 'captcha-failed'));
    }

    const name = (
      source === 'coming-soon'
        ? parseString(formData.get('parent-name'))
        : parseString(formData.get('name'))
    ).slice(0, 200);
    const email = parseString(formData.get('email')).slice(0, 254);
    const phoneValue = parseString(formData.get('phone')).slice(0, 50);
    const subject = toSubject(source, formData).slice(0, 250);
    const message = toMessage(source, formData).slice(0, 10_000);
    const childAge = toChildAge(source, formData)?.slice(0, 100) ?? null;
    const tourInterest = toTourInterest(source, formData);

    const requiresMessage = source === 'contact' || source === 'camp' || source === 'tour';
    if (!name || !email || (requiresMessage && !message)) {
      if (wantsJson) {
        return jsonResponse(
          {
            success: false,
            error: 'Please complete name, email, and question.'
          },
          400
        );
      }
      return redirect(errorRedirectFor(source, 'missing-fields'));
    }

    if (!EMAIL_REGEX.test(email)) {
      if (wantsJson) {
        return jsonResponse(
          {
            success: false,
            error: 'Please enter a valid email address.'
          },
          400
        );
      }
      return redirect(errorRedirectFor(source, 'invalid-email'));
    }

    const rateLimit = await checkContactSubmissionRateLimit({
      ipAddress: requestIp,
      email
    });
    if (rateLimit.blocked) {
      logServerWarn('Contact form submission rate-limited', {
        route: '/api/contact/submit',
        source,
        ipAddress: requestIp,
        email,
        reason: rateLimit.reason,
        ipCount: rateLimit.ipCount,
        emailCount: rateLimit.emailCount
      });

      if (wantsJson) {
        return jsonResponse(
          {
            success: false,
            error:
              'You have submitted several requests recently. Please wait a few minutes and try again.'
          },
          429
        );
      }
      return redirect(errorRedirectFor(source, 'rate-limited'));
    }

    const submissionId = await insertContactSubmission({
      name,
      email,
      phone: phoneValue || null,
      subject,
      message,
      childAge,
      tourInterest,
      attribution,
      sessionId,
      clientId,
      landingPage,
      referrerUrl,
      ipAddress: requestIp
    });

    const eventName =
      source === 'coming-soon'
        ? 'coming_soon_submit'
        : source === 'camp'
          ? 'camp_inquiry_submit'
          : source === 'tour'
            ? 'tour_request_submit'
            : 'contact_submit';

    await recordAnalyticsEvent({
      eventName,
      eventCategory: 'lead',
      pagePath: landingPage,
      pageUrl: null,
      referrerUrl,
      sessionId,
      clientId,
      properties: {
        source,
        subject,
        tourInterest,
        hasPhone: Boolean(phoneValue),
        hasChildAge: Boolean(childAge),
        utmSource: typeof attribution.utm_source === 'string' ? attribution.utm_source : undefined,
        utmMedium: typeof attribution.utm_medium === 'string' ? attribution.utm_medium : undefined,
        utmCampaign:
          typeof attribution.utm_campaign === 'string' ? attribution.utm_campaign : undefined
      }
    });

    let emailResult: {
      notificationSent: boolean;
      confirmationSent: boolean;
      notifiedRecipients: string[];
      errors: string[];
    } | null = null;

    try {
      emailResult = await sendContactSubmissionEmails({
        source,
        submissionId,
        name,
        email,
        phone: phoneValue || null,
        subject,
        message,
        childAge,
        tourInterest
      });

      if (emailResult.errors.length > 0) {
        logServerWarn('Contact submission email delivery had partial failures', {
          route: '/api/contact/submit',
          source,
          notifiedRecipients: emailResult.notifiedRecipients,
          errors: emailResult.errors
        });
      }
    } catch (emailError) {
      logServerWarn('Contact submission emails failed unexpectedly', {
        route: '/api/contact/submit',
        source,
        error: emailError instanceof Error ? emailError.message : String(emailError)
      });
    }

    if (wantsJson) {
      return jsonResponse({
        success: true,
        notificationSent: emailResult?.notificationSent ?? false,
        confirmationSent: emailResult?.confirmationSent ?? false
      });
    }

    return redirect(successRedirect);
  } catch (error) {
    logServerError('Failed to process contact form submission', error, {
      route: '/api/contact/submit',
      source
    });

    if (wantsJson) {
      return jsonResponse(
        {
          success: false,
          error: 'Sorry, we could not send your question. Please try again.'
        },
        500
      );
    }

    return redirect(errorRedirectFor(source));
  }
};

export const GET: APIRoute = async ({ redirect }) => {
  logServerWarn('Unexpected GET on contact submission endpoint', {
    route: '/api/contact/submit'
  });
  return redirect('/contact');
};
