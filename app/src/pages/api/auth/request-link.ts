import type { APIRoute } from 'astro';
import { requestAdminMagicLink } from '@lib/auth/admin-session';
import { isAllowedAdminLoginEmail } from '@lib/admin-config';
import { isAuth0Provider } from '@lib/auth/provider';
import { resolveRequestIp } from '@lib/form-security';
import { createSlidingWindowRateLimiter } from '@lib/rate-limit';
import { logServerError } from '@lib/server-logger';
import { safeRedirectPathOr } from '@lib/safe-redirect';

const requestLinkIpLimiter = createSlidingWindowRateLimiter({
  windowMs: 15 * 60 * 1000,
  maxRequests: 10
});

const DEFAULT_REDIRECT = '/auth/sign-in';
const SUCCESS_NOTICE = 'check-email';
const ERROR_NOTICE = 'request-failed';
const DOMAIN_NOTICE = 'invalid-domain';

const parseRedirectPath = (value: FormDataEntryValue | string | null | undefined): string =>
  safeRedirectPathOr(value, DEFAULT_REDIRECT);

const parseNextPath = (value: FormDataEntryValue | string | null | undefined): string =>
  safeRedirectPathOr(value, '/admin');

const appendPathParam = (path: string, key: string, value: string): string => {
  const url = new URL(path, 'http://localhost');
  url.searchParams.set(key, value);
  return `${url.pathname}${url.search}`;
};

const getRequestIp = (request: Request, locals: Record<string, unknown>): string | null =>
  resolveRequestIp(request, locals);

const toJsonResponse = (status: number, payload: Record<string, unknown>) =>
  new Response(JSON.stringify(payload), {
    status,
    headers: { 'Content-Type': 'application/json' }
  });

const parseEmail = async (
  request: Request
): Promise<{ email: string; redirectTo: string; nextPath: string; isForm: boolean }> => {
  const contentType = request.headers.get('content-type')?.toLowerCase() || '';
  const isForm =
    contentType.includes('application/x-www-form-urlencoded') ||
    contentType.includes('multipart/form-data');

  if (isForm) {
    const formData = await request.formData();
    return {
      email: String(formData.get('email') || ''),
      redirectTo: parseRedirectPath(formData.get('redirectTo')),
      nextPath: parseNextPath(formData.get('next')),
      isForm
    };
  }

  if (contentType.includes('application/json')) {
    const data = (await request.json()) as { email?: string; redirectTo?: string; next?: string };
    return {
      email: String(data.email || ''),
      redirectTo: parseRedirectPath(data.redirectTo || null),
      nextPath: parseNextPath(data.next || null),
      isForm
    };
  }

  return {
    email: '',
    redirectTo: DEFAULT_REDIRECT,
    nextPath: '/admin',
    isForm
  };
};

const handleRequest: APIRoute = async context => {
  if (context.request.method !== 'POST') {
    return toJsonResponse(405, { error: 'Method not allowed' });
  }

  try {
    const { email, redirectTo, nextPath, isForm } = await parseEmail(context.request);
    const locals = context.locals as unknown as Record<string, unknown>;
    const requestIp = getRequestIp(context.request, locals);
    const ipLimit = requestLinkIpLimiter.check(requestIp || 'unknown');
    if (!ipLimit.allowed) {
      if (isForm) {
        return context.redirect(appendPathParam(redirectTo, 'error', 'rate-limited'));
      }
      return new Response(
        JSON.stringify({
          error: 'Too many sign-in link requests. Please wait a few minutes and try again.'
        }),
        {
          status: 429,
          headers: {
            'Content-Type': 'application/json',
            'Retry-After': String(ipLimit.retryAfterSeconds)
          }
        }
      );
    }

    if (isAuth0Provider()) {
      if (isForm) {
        return context.redirect(appendPathParam(redirectTo, 'error', 'provider-disabled'));
      }

      return toJsonResponse(400, { error: 'Magic-link login is disabled while Auth0 is enabled.' });
    }

    if (!isAllowedAdminLoginEmail(email)) {
      if (isForm) {
        return context.redirect(appendPathParam(redirectTo, 'error', DOMAIN_NOTICE));
      }

      return toJsonResponse(403, {
        error: 'Please use an authorized administrator email address.'
      });
    }

    await requestAdminMagicLink({
      email,
      requestUrl: context.request.url,
      nextPath,
      requestedIp: getRequestIp(context.request, locals),
      userAgent: context.request.headers.get('user-agent')
    });

    if (isForm) {
      return context.redirect(appendPathParam(redirectTo, 'notice', SUCCESS_NOTICE));
    }

    return toJsonResponse(200, {
      success: true,
      message: 'If your email is authorized, a sign-in link has been sent.'
    });
  } catch (error) {
    logServerError('Magic link request failed', error, { route: '/api/auth/request-link' });

    const contentType = context.request.headers.get('content-type')?.toLowerCase() || '';
    const isForm =
      contentType.includes('application/x-www-form-urlencoded') ||
      contentType.includes('multipart/form-data');
    if (isForm) {
      return context.redirect(appendPathParam(DEFAULT_REDIRECT, 'error', ERROR_NOTICE));
    }

    return toJsonResponse(500, { error: 'Unable to send login link' });
  }
};

export const POST = handleRequest;
