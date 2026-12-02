import type { Config } from '@netlify/functions';
import { publishDueScheduledPosts } from '../../src/lib/blog-scheduled-publish';
import { logServerError } from '../../src/lib/server-logger';

// Every 5 minutes (R3-F12): by-design visibility lag (the 5-min collection TTL) never produces a
// visibly-overdue post. Pure Netlify Functions v2 export so `config.schedule` is honored.
export const config: Config = {
  schedule: '*/5 * * * *'
};

export default async function handler(): Promise<Response> {
  try {
    const summary = await publishDueScheduledPosts();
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
    logServerError('Failed to publish scheduled blog posts', error, {
      function: 'publish-scheduled-blog-posts'
    });
    return new Response(
      JSON.stringify({
        success: false,
        error: 'Failed to publish scheduled blog posts',
        timestamp: new Date().toISOString()
      }),
      {
        status: 500,
        headers: { 'Content-Type': 'application/json' }
      }
    );
  }
}
