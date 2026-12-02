import type { APIRoute } from 'astro';
import { getNetlifyBlobByPath, mediaStorageUtils } from '@lib/media-storage';

export const GET: APIRoute = async ({ params }) => {
  const rawKey = typeof params.key === 'string' ? params.key : '';
  const decodedKey = mediaStorageUtils.decodeBlobPath(rawKey);

  if (!decodedKey) {
    return new Response(JSON.stringify({ error: 'Missing blob key' }), {
      status: 400,
      headers: { 'Content-Type': 'application/json' }
    });
  }

  const blob = await getNetlifyBlobByPath(decodedKey);
  if (!blob) {
    return new Response(JSON.stringify({ error: 'Blob not found' }), {
      status: 404,
      headers: { 'Content-Type': 'application/json' }
    });
  }

  const headers = new Headers();
  headers.set('Content-Type', blob.contentType);
  headers.set('Cache-Control', 'public, max-age=31536000, immutable');
  headers.set('X-Content-Type-Options', 'nosniff');

  const contentTypeLower = blob.contentType.toLowerCase();
  if (contentTypeLower.includes('svg')) {
    headers.set('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'");
    headers.set('Content-Disposition', 'attachment; filename="image.svg"');
  } else if (contentTypeLower.includes('html') || contentTypeLower.includes('xml')) {
    headers.set('Content-Security-Policy', "default-src 'none'; sandbox");
    headers.set('Content-Disposition', 'attachment');
  } else if (contentTypeLower.includes('pdf')) {
    headers.set('Content-Security-Policy', "default-src 'none'; sandbox");
  }

  if (blob.etag) {
    headers.set('ETag', blob.etag);
  }

  return new Response(blob.data, {
    status: 200,
    headers
  });
};
