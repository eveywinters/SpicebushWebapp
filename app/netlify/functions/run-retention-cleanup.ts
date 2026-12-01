import type { Config } from '@netlify/functions';
import { query } from '../../src/lib/db/client';
import { logServerError } from '../../src/lib/server-logger';

// Daily retention cleanup at 04:00 UTC: enforces the published retention policy
// (30 days past expiry for auth tokens/sessions, 12 months for analytics events).
export const config: Config = {
  schedule: '0 4 * * *'
};

export default async function handler(): Promise<Response> {
  try {
    const [tokensResult, sessionsResult, analyticsResult] = await Promise.all([
      query(`DELETE FROM admin_login_tokens WHERE expires_at < NOW() - INTERVAL '30 days'`),
      query(`DELETE FROM admin_auth_sessions WHERE expires_at < NOW() - INTERVAL '30 days'`),
      query(`DELETE FROM analytics_events WHERE created_at < NOW() - INTERVAL '12 months'`)
    ]);

    return new Response(
      JSON.stringify({
        success: true,
        deleted: {
          adminLoginTokens: tokensResult.rowCount ?? 0,
          adminAuthSessions: sessionsResult.rowCount ?? 0,
          analyticsEvents: analyticsResult.rowCount ?? 0
        },
        timestamp: new Date().toISOString()
      }),
      {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      }
    );
  } catch (error) {
    logServerError('Failed to run retention cleanup', error, {
      function: 'run-retention-cleanup'
    });
    return new Response(
      JSON.stringify({
        success: false,
        error: 'Failed to run retention cleanup',
        timestamp: new Date().toISOString()
      }),
      {
        status: 500,
        headers: { 'Content-Type': 'application/json' }
      }
    );
  }
}
