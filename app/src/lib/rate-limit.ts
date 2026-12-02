/**
 * Bounded in-memory sliding-window rate limiter for serverless API routes.
 * Evicts expired entries first and oldest entries if the cap is reached so memory stays bounded.
 */
export interface RateLimitResult {
  allowed: boolean;
  remaining: number;
  retryAfterSeconds: number;
}

export interface SlidingWindowRateLimiter {
  check(key: string, now?: number): RateLimitResult;
  reset(): void;
}

export function createSlidingWindowRateLimiter(options: {
  windowMs: number;
  maxRequests: number;
  maxEntries?: number;
}): SlidingWindowRateLimiter {
  const { windowMs, maxRequests, maxEntries = 5_000 } = options;
  const buckets = new Map<string, number[]>();

  const prune = (now: number): void => {
    const cutoff = now - windowMs;
    for (const [key, timestamps] of buckets.entries()) {
      const recent = timestamps.filter(ts => ts > cutoff);
      if (recent.length === 0) {
        buckets.delete(key);
      } else if (recent.length !== timestamps.length) {
        buckets.set(key, recent);
      }
    }

    while (buckets.size >= maxEntries) {
      const oldestKey = buckets.keys().next().value;
      if (oldestKey === undefined) break;
      buckets.delete(oldestKey);
    }
  };

  return {
    check(key: string, now = Date.now()): RateLimitResult {
      const normalizedKey = key.trim() || 'unknown';
      const cutoff = now - windowMs;
      const existing = buckets.get(normalizedKey);
      const recent = existing ? existing.filter(ts => ts > cutoff) : [];

      if (recent.length >= maxRequests) {
        const oldestInWindow = recent[0] ?? now;
        const retryAfterMs = Math.max(1000, oldestInWindow + windowMs - now);
        buckets.set(normalizedKey, recent);
        return {
          allowed: false,
          remaining: 0,
          retryAfterSeconds: Math.ceil(retryAfterMs / 1000)
        };
      }

      if (!existing && buckets.size >= maxEntries) {
        prune(now);
      }

      recent.push(now);
      buckets.set(normalizedKey, recent);
      return {
        allowed: true,
        remaining: Math.max(0, maxRequests - recent.length),
        retryAfterSeconds: 0
      };
    },
    reset(): void {
      buckets.clear();
    }
  };
}
