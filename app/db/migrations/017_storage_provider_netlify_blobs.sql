-- Ensure storage_provider uses Netlify Blobs rather than ephemeral local disk in production.
UPDATE settings
SET value = '"netlify-blobs"'::jsonb,
    updated_at = NOW()
WHERE key = 'storage_provider'
  AND value = '"local"'::jsonb;
