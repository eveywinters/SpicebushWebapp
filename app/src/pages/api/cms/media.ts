import type { APIRoute } from 'astro';
import { db } from '@lib/db';
import { query, queryRows, queryFirst } from '@lib/db/client';
import { deleteStoredMediaAsset } from '@lib/media-storage';
import { logServerError } from '@lib/server-logger';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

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

    const data = await queryRows<{ id: string; filename: string; url: string }>(
      `
        SELECT id, filename, url
        FROM media
      `
    );

    const media = data.map(item => ({
      id: item.id,
      name: item.filename,
      url: item.url,
      path: item.url
    }));

    return new Response(JSON.stringify(media), {
      status: 200,
      headers: { 'Content-Type': 'application/json' }
    });
  } catch (error) {
    logServerError('Failed to fetch media', error, { route: '/api/cms/media' });
    return new Response(JSON.stringify({ error: 'Internal server error' }), {
      status: 500,
      headers: { 'Content-Type': 'application/json' }
    });
  }
};

export const DELETE: APIRoute = async context => {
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

    const { id } = await context.request.json();

    if (typeof id !== 'string' || !UUID_PATTERN.test(id.trim())) {
      return new Response(JSON.stringify({ error: 'Valid Photo ID is required' }), {
        status: 400,
        headers: { 'Content-Type': 'application/json' }
      });
    }
    const normalizedId = id.trim();

    // Get the media record first to get file path for cleanup
    const mediaRecord = await queryFirst<{
      id: string;
      filename: string;
      url: string;
      storage_path: string | null;
      metadata: Record<string, unknown> | null;
    }>(
      `
        SELECT id, filename, url, storage_path, metadata
        FROM media
        WHERE id = $1
        LIMIT 1
      `,
      [normalizedId]
    );

    if (!mediaRecord) {
      return new Response(JSON.stringify({ error: 'Photo not found' }), {
        status: 404,
        headers: { 'Content-Type': 'application/json' }
      });
    }

    // Delete media row and cascade any matching photos content entry so deleted uploads don't leave broken cards.
    await query(
      `
        DELETE FROM media
        WHERE id = $1
      `,
      [normalizedId]
    );

    await query(
      `
        DELETE FROM content
        WHERE type = 'photos'
          AND (data ->> 'mediaId' = $1 OR data ->> 'sourceUrl' = $2)
      `,
      [normalizedId, mediaRecord.url]
    );
    db.cache.invalidateCollection('photos');

    await deleteStoredMediaAsset({
      url: mediaRecord.url,
      storagePath: mediaRecord.storage_path,
      metadata: mediaRecord.metadata
    });

    return new Response(
      JSON.stringify({
        success: true,
        message: 'Photo deleted successfully'
      }),
      {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      }
    );
  } catch (error) {
    logServerError('Failed to delete media', error, { route: '/api/cms/media' });
    return new Response(JSON.stringify({ error: 'Internal server error' }), {
      status: 500,
      headers: { 'Content-Type': 'application/json' }
    });
  }
};
