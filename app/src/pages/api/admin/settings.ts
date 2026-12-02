import type { APIRoute } from 'astro';
import { checkAdminAuth } from '@lib/admin-auth-check';
import { db } from '@lib/db';
import { queryRows, query } from '@lib/db/client';
import { safeRedirectPath } from '@lib/safe-redirect';

const jsonResponse = (payload: Record<string, unknown>, status = 200) =>
  new Response(JSON.stringify(payload), {
    status,
    headers: { 'Content-Type': 'application/json' }
  });

const parseRedirectPath = (value: unknown): string | null => safeRedirectPath(value);

const parseValue = (raw: unknown): unknown => {
  if (typeof raw !== 'string') return raw;
  const trimmed = raw.trim();
  if (trimmed === '') return '';
  if (trimmed === 'true') return true;
  if (trimmed === 'false') return false;
  if (trimmed === 'null') return null;
  if (!Number.isNaN(Number(trimmed)) && /^-?\d+(\.\d+)?$/.test(trimmed)) {
    return Number(trimmed);
  }
  try {
    return JSON.parse(trimmed);
  } catch {
    return trimmed;
  }
};

export const GET: APIRoute = async ({ locals }) => {
  const { isAuthenticated, isAdmin } = await checkAdminAuth({ locals });
  if (!isAuthenticated || !isAdmin) {
    return jsonResponse({ error: 'Admin access required' }, 403);
  }

  try {
    const data = await queryRows<{ key: string; value: unknown }>(
      `
        SELECT key, value
        FROM settings
        ORDER BY key ASC
      `
    );
    const settings: Record<string, unknown> = {};
    data?.forEach(row => {
      settings[row.key] = row.value;
    });

    return jsonResponse(settings);
  } catch {
    return jsonResponse({ error: 'Failed to load settings' }, 500);
  }
};

export const POST: APIRoute = async ({ request, locals }) => {
  const { isAuthenticated, isAdmin } = await checkAdminAuth({ locals });
  if (!isAuthenticated || !isAdmin) {
    return jsonResponse({ error: 'Admin access required' }, 403);
  }

  // Defense-in-depth CSRF check (SameSite=Lax remains the primary defense), mirroring the content
  // endpoint (R2-F1, closes bug #85). Rejects only on POSITIVE cross-site evidence — fails open when
  // both headers are absent — so it hardens ALL same-origin admin settings forms (camp, testimonials,
  // seo, ticker) without breaking any of them.
  const requestOrigin = new URL(request.url).origin;
  const origin = request.headers.get('origin');
  if (
    (origin && origin !== requestOrigin) ||
    request.headers.get('sec-fetch-site') === 'cross-site'
  ) {
    return jsonResponse({ error: 'Cross-site request rejected' }, 403);
  }

  const contentType = request.headers.get('content-type') ?? '';
  const updates: Record<string, unknown> = {};
  let redirectTo: string | null = null;

  if (contentType.includes('application/json')) {
    try {
      const json = await request.json();
      if (!json || typeof json !== 'object' || Array.isArray(json)) {
        return jsonResponse({ error: 'Invalid JSON body' }, 400);
      }
      Object.assign(updates, json as Record<string, unknown>);
    } catch {
      return jsonResponse({ error: 'Invalid JSON body' }, 400);
    }
  } else {
    try {
      const formData = await request.formData();
      const singleKey = String(formData.get('key') ?? '').trim();
      const singleValue = formData.get('value');
      redirectTo = parseRedirectPath(formData.get('redirectTo'));

      if (singleKey) {
        updates[singleKey] = parseValue(singleValue);
      } else {
        for (const [key, value] of formData.entries()) {
          if (key === 'redirectTo' || key === 'key' || key === 'value') continue;
          updates[key] = parseValue(value);
        }
      }
    } catch {
      return jsonResponse({ error: 'Invalid form body' }, 400);
    }
  }

  const fail = (message: string, status: number, errorCode: string): Response => {
    if (redirectTo) {
      const target = `${redirectTo}${redirectTo.includes('?') ? '&' : '?'}error=${encodeURIComponent(errorCode)}`;
      return new Response(null, { status: 303, headers: { Location: target } });
    }
    return jsonResponse({ error: message }, status);
  };

  const keys = Object.keys(updates);
  if (keys.length === 0) {
    return fail('No settings provided', 400, 'no_settings_provided');
  }

  try {
    for (const key of keys) {
      const normalizedKey = key.trim();
      if (!/^[a-zA-Z0-9_]+$/.test(normalizedKey)) {
        return fail(`Invalid setting key: ${normalizedKey}`, 400, 'invalid_setting_key');
      }

      await query(
        `
          INSERT INTO settings (key, value, updated_at)
          VALUES ($1, $2::jsonb, $3)
          ON CONFLICT (key)
          DO UPDATE SET
            value = EXCLUDED.value,
            updated_at = EXCLUDED.updated_at
        `,
        [normalizedKey, JSON.stringify(updates[key]), new Date().toISOString()]
      );
    }

    db.cache.invalidateSettings();

    if (redirectTo) {
      return new Response(null, {
        status: 303,
        headers: { Location: redirectTo }
      });
    }

    return jsonResponse({ success: true, updated: keys });
  } catch {
    return fail('Failed to update settings', 500, 'save_failed');
  }
};
