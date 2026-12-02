import type { APIRoute } from 'astro';
import fs from 'fs/promises';
import path from 'path';
import { queryFirst } from '@lib/db/client';
import { logServerError, logServerWarn } from '@lib/server-logger';

export const GET: APIRoute = async context => {
  try {
    // Check admin authentication via middleware.
    const locals = context.locals as unknown as Record<string, unknown>;
    const userId = locals.userId as string | undefined;
    const isAdmin = locals.isAdmin === true;

    if (!userId || !isAdmin) {
      return new Response(JSON.stringify({ error: 'Unauthorized' }), {
        status: 401,
        headers: { 'Content-Type': 'application/json' }
      });
    }

    // Aggregate stats from the media table (works for both Netlify Blobs and local storage).
    const dbStats = await queryFirst<{ count: number; total_size: string | number }>(
      `
        SELECT
          COUNT(*)::int AS count,
          COALESCE(SUM(size), 0)::bigint AS total_size
        FROM media
      `
    );

    const dbCount = dbStats?.count || 0;
    let totalSize = Number(dbStats?.total_size ?? 0);
    let fileCount = dbCount;

    if (dbCount === 0) {
      // Fallback to local uploads directory in local dev if media table is empty.
      const uploadDir = './public/uploads';
      try {
        const files = await fs.readdir(uploadDir);
        for (const file of files) {
          const filePath = path.join(uploadDir, file);
          const stats = await fs.stat(filePath);
          if (stats.isFile()) {
            totalSize += stats.size;
            fileCount++;
          }
        }
      } catch (error) {
        logServerWarn('Failed to read upload directory for storage stats', {
          route: '/api/storage/stats',
          error
        });
      }
    }

    return new Response(
      JSON.stringify({
        totalSize,
        fileCount,
        dbCount
      }),
      {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      }
    );
  } catch (error) {
    logServerError('Storage stats endpoint failed', error, { route: '/api/storage/stats' });
    return new Response(JSON.stringify({ error: 'Internal server error' }), {
      status: 500,
      headers: { 'Content-Type': 'application/json' }
    });
  }
};
