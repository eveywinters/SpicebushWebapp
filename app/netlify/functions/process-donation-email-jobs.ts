import type { Config } from '@netlify/functions';
import { processDueDonationEmailJobs } from '../../src/lib/donation-thank-you';
import { logServerError } from '../../src/lib/server-logger';

export const config: Config = {
  schedule: '*/15 * * * *'
};

export default async function handler(): Promise<Response> {
  try {
    const summary = await processDueDonationEmailJobs(5);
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
    logServerError('Failed to process donation email jobs', error, {
      function: 'process-donation-email-jobs'
    });
    return new Response(
      JSON.stringify({
        success: false,
        error: 'Failed to process donation email jobs',
        timestamp: new Date().toISOString()
      }),
      {
        status: 500,
        headers: { 'Content-Type': 'application/json' }
      }
    );
  }
}
