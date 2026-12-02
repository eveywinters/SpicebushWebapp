import { logError } from '@lib/error-logger';
import { CacheStore, calculateCacheStats, bumpSettingsCacheVersion } from './cache';
import { queryFirst, queryRows } from './client';
import type { ContentEntry, ContentRow, SettingRow } from './types';

const DATABASE_COLLECTIONS = new Set([
  'blog',
  'staff',
  'announcements',
  'events',
  'faq',
  'tuition',
  'settings',
  'testimonials',
  'school-info',
  'hours',
  'photos',
  'cms_hours',
  'cms_staff',
  'cms_announcements',
  'cms_events',
  'cms_tuition',
  'cms_testimonials',
  'media-slots'
]);

const DEFAULT_COLLECTION_TTL = 5 * 60 * 1000; // 5 minutes
const SETTINGS_TTL = 30 * 60 * 1000; // 30 minutes

const cache = new CacheStore();
let queryCount = 0;
let cacheHits = 0;
let cacheMisses = 0;

const toUpdatedAtString = (value: unknown): string | undefined => {
  if (value == null) return undefined;
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? undefined : value.toISOString();
  }
  return String(value);
};

/**
 * Loader result that distinguishes "the DB answered" from "the DB errored". Only `ok: true`
 * results are cached — caching the error-path fallback ([]/null) would blank staff/tuition
 * sections or 404 valid blog posts for the whole TTL after a brief DB blip.
 */
type LoadResult<T> = { ok: true; data: T } | { ok: false; data: T };

const toContentEntry = (row: ContentRow): ContentEntry => {
  const dataRecord = { ...(row.data ?? {}) } as Record<string, unknown>;
  const originalTitle =
    typeof dataRecord['title'] === 'string' ? (dataRecord['title'] as string) : undefined;
  const mergedData = {
    ...dataRecord,
    title: row.title ?? originalTitle
  } as Record<string, unknown> & { title?: string };

  const bodyValue = typeof dataRecord['body'] === 'string' ? (dataRecord['body'] as string) : '';

  return {
    id: row.slug,
    slug: row.slug,
    collection: row.type,
    status: row.status ?? 'published',
    data: mergedData,
    body: bodyValue,
    // Raw passthrough for strings (not normalized here — the generic layer stays generic; the blog
    // JSON-LD normalizes to ISO at the point of use). `pg` has no custom type parsers, so a real
    // TIMESTAMPTZ arrives as a JS `Date` — serialize that to ISO (a bare `String(date)` would give
    // the locale-ish `Date#toString` form). `undefined` when the row/mock omits it.
    updatedAt: toUpdatedAtString(row.updated_at)
  };
};

const parseSettingValue = (value: unknown) => {
  if (value === null || value === undefined) return null;
  if (typeof value === 'object') return value;
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return '';
    try {
      return JSON.parse(trimmed);
    } catch {
      return value;
    }
  }
  return value;
};

async function fetchCollection(
  collection: string,
  includeDrafts = false
): Promise<LoadResult<ContentEntry[]>> {
  if (!DATABASE_COLLECTIONS.has(collection)) {
    return { ok: true, data: [] };
  }

  try {
    const rows = await queryRows<ContentRow>(
      includeDrafts
        ? `
            SELECT slug, type, title, data, status, created_at, updated_at, author_email, id
            FROM content
            WHERE type = $1
            ORDER BY created_at DESC
          `
        : `
            SELECT slug, type, title, data, status, created_at, updated_at, author_email, id
            FROM content
            WHERE type = $1 AND status = 'published'
            ORDER BY created_at DESC
          `,
      [collection]
    );
    return { ok: true, data: rows.map(toContentEntry) };
  } catch (error) {
    logError('db.content', error, { action: 'fetchCollection', collection, includeDrafts });
    return { ok: false, data: [] };
  }
}

async function fetchEntry(
  collection: string,
  slug: string
): Promise<LoadResult<ContentEntry | null>> {
  if (!DATABASE_COLLECTIONS.has(collection)) {
    return { ok: true, data: null };
  }

  try {
    const row = await queryFirst<ContentRow>(
      `
        SELECT slug, type, title, data, status, created_at, updated_at, author_email, id
        FROM content
        WHERE type = $1 AND slug = $2 AND status = 'published'
        LIMIT 1
      `,
      [collection, slug]
    );
    return { ok: true, data: row ? toContentEntry(row) : null };
  } catch (error) {
    logError('db.content', error, { action: 'fetchEntry', collection, slug });
    return { ok: false, data: null };
  }
}

function getCollectionTtl(collection: string, fallback: number): number {
  switch (collection) {
    case 'settings':
      return SETTINGS_TTL;
    case 'staff':
    case 'tuition':
      return 15 * 60 * 1000;
    case 'announcements':
    case 'events':
    case 'blog':
      return 5 * 60 * 1000;
    default:
      return fallback;
  }
}

export interface GetCollectionOptions {
  maxAge?: number;
  includeDrafts?: boolean;
}

export async function getCollection(
  collection: string,
  maxAgeOrOptions: number | GetCollectionOptions = DEFAULT_COLLECTION_TTL
): Promise<ContentEntry[]> {
  const options: GetCollectionOptions =
    typeof maxAgeOrOptions === 'number' ? { maxAge: maxAgeOrOptions } : maxAgeOrOptions;
  const includeDrafts = options.includeDrafts === true;
  const explicitMaxAge = options.maxAge;
  const ttl =
    explicitMaxAge !== undefined
      ? explicitMaxAge
      : getCollectionTtl(collection, DEFAULT_COLLECTION_TTL);

  queryCount++;

  // Admin draft views and zero-TTL callers always read fresh from Postgres.
  if (includeDrafts || ttl <= 0) {
    cacheMisses++;
    const result = await fetchCollection(collection, includeDrafts);
    return result.data;
  }

  const cacheKey = `collection:${collection}`;
  if (cache.has(cacheKey)) {
    const cached = cache.get<ContentEntry[]>(cacheKey);
    if (cached) {
      cacheHits++;
      return cached;
    }
  }

  cacheMisses++;
  const result = await fetchCollection(collection, false);
  if (result.ok) {
    cache.set(cacheKey, result.data, ttl);
  }
  return result.data;
}

export async function getEntry(
  collection: string,
  slug: string,
  maxAge?: number
): Promise<ContentEntry | null> {
  const ttl = maxAge !== undefined ? maxAge : getCollectionTtl(collection, DEFAULT_COLLECTION_TTL);
  queryCount++;

  if (ttl <= 0) {
    cacheMisses++;
    const result = await fetchEntry(collection, slug);
    return result.data;
  }

  const cacheKey = `entry:${collection}:${slug}`;
  if (cache.has(cacheKey)) {
    cacheHits++;
    return cache.get<ContentEntry | null>(cacheKey);
  }

  cacheMisses++;
  const result = await fetchEntry(collection, slug);
  if (result.ok) {
    cache.set(cacheKey, result.data, ttl);
  }
  return result.data;
}

export async function getEntries(
  collection: string,
  filter: (entry: ContentEntry) => boolean
): Promise<ContentEntry[]> {
  const entries = await getCollection(collection);
  return entries.filter(filter);
}

export async function getSetting(key: string, maxAge = SETTINGS_TTL): Promise<unknown> {
  const cacheKey = `setting:${key}`;
  queryCount++;

  if (maxAge > 0 && cache.has(cacheKey)) {
    cacheHits++;
    return cache.get<unknown>(cacheKey);
  }

  cacheMisses++;
  try {
    const row = await queryFirst<SettingRow>(
      `
        SELECT key, value, updated_at
        FROM settings
        WHERE key = $1
        LIMIT 1
      `,
      [key]
    );

    const value = row ? parseSettingValue(row.value) : null;
    if (maxAge > 0) {
      cache.set(cacheKey, value, maxAge);
    }
    return value;
  } catch (error) {
    logError('db.content', error, { action: 'getSetting', key });
    return null;
  }
}

export async function getAllSettings(maxAge = SETTINGS_TTL): Promise<Record<string, unknown>> {
  const cacheKey = 'setting:all';
  queryCount++;

  if (maxAge > 0) {
    const cached = cache.get<Record<string, unknown>>(cacheKey);
    if (cached) {
      cacheHits++;
      return cached;
    }
  }

  cacheMisses++;
  try {
    const rows = await queryRows<SettingRow>(
      `
        SELECT key, value, updated_at
        FROM settings
      `
    );

    const settings: Record<string, unknown> = {};
    rows.forEach(row => {
      settings[row.key] = parseSettingValue(row.value);
    });

    if (maxAge > 0) {
      cache.set(cacheKey, settings, maxAge);
    }
    return settings;
  } catch (error) {
    logError('db.content', error, { action: 'getAllSettings' });
    return {};
  }
}

export async function getBatchedPageData(
  collections: string[]
): Promise<Record<string, ContentEntry[]>> {
  const results = await Promise.all(
    collections.map(async collection => [collection, await getCollection(collection)] as const)
  );
  return Object.fromEntries(results);
}

export async function getHomepageData() {
  return getBatchedPageData(['blog', 'staff', 'testimonials']);
}

export async function getAdminData() {
  const [blog, staff, tuition, hours, faq, testimonials, settings] = await Promise.all([
    getCollection('blog', { includeDrafts: true }),
    getCollection('staff', { includeDrafts: true }),
    getCollection('tuition', { includeDrafts: true }),
    getCollection('hours', { includeDrafts: true }),
    getCollection('faq', { includeDrafts: true }),
    getCollection('testimonials', { includeDrafts: true }),
    getAllSettings(0)
  ]);

  return {
    collections: { blog, staff, tuition, hours, faq, testimonials },
    settings
  };
}

export async function getSchoolInfo(): Promise<ContentEntry | null> {
  return getEntry('school-info', 'general');
}

export const cacheUtils = {
  invalidateCollection(collection: string) {
    cache.clear(`collection:${collection}`);
    cache.clear(`entry:${collection}`);
    if (collection === 'settings') {
      cache.clear('setting:');
      bumpSettingsCacheVersion();
    }
  },
  invalidateSettings() {
    cache.clear('setting:');
    bumpSettingsCacheVersion();
  },
  clearAll() {
    cache.clear();
    bumpSettingsCacheVersion();
  },
  getMetrics() {
    const stats = calculateCacheStats(cache);
    const hitRate = queryCount > 0 ? (cacheHits / queryCount) * 100 : 0;
    return {
      queries: queryCount,
      cacheHits,
      cacheMisses,
      hitRate: `${hitRate.toFixed(1)}%`,
      ...stats
    };
  },
  resetMetrics() {
    queryCount = 0;
    cacheHits = 0;
    cacheMisses = 0;
  },
  async preloadCommonData() {
    try {
      await Promise.all([
        getCollection('blog'),
        getCollection('staff'),
        getCollection('hours'),
        getCollection('faq'),
        getCollection('testimonials'),
        getAllSettings()
      ]);
    } catch (error) {
      logError('db.content', error, { action: 'preloadCommonData' });
    }
  }
};

if (typeof setInterval === 'function') {
  const cleanupTimer = setInterval(
    () => {
      cache.pruneExpired();
    },
    10 * 60 * 1000
  );
  if (typeof cleanupTimer === 'object' && cleanupTimer !== null && 'unref' in cleanupTimer) {
    (cleanupTimer as NodeJS.Timeout).unref();
  }
}

export {
  getCollection as getCollectionDirect,
  getEntry as getEntryDirect,
  getAllSettings as getAllSettingsDirect,
  getSetting as getSettingDirect
};
