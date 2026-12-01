import type { Config } from '@netlify/functions';
import { processDueAnnouncementEmailJobs } from '../../src/lib/announcement-email';
import { logServerError } from '../../src/lib/server-logger';

export const config: Config = {
  schedule: '*/15 * * * *'
};

export default async function handler(): Promise<Response> {
  try {
    const summary = await processDueAnnouncementEmailJobs({ limit: 5 });
    return new Response(
      JSON.stringify({
        success: true,
        summary,
        timestamp: new Date().toISOString()
      }),
      {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      }
    );
  } catch (error) {
    logServerError('Failed to process announcement email jobs', error, {
      function: 'process-announcement-email-jobs'
    });
    return new Response(
      JSON.stringify({
        success: false,
        error: 'Failed to process announcement email jobs',
        timestamp: new Date().toISOString()
      }),
      {
        status: 500,
        headers: { 'Content-Type': 'application/json' }
      }
    );
  }
}
