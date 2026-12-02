import { describe, expect, it } from 'vitest';
import { createSlidingWindowRateLimiter } from './rate-limit';

describe('createSlidingWindowRateLimiter', () => {
  it('allows up to maxRequests inside window and blocks excess with retryAfterSeconds', () => {
    const limiter = createSlidingWindowRateLimiter({ windowMs: 60_000, maxRequests: 2 });

    expect(limiter.check('1.2.3.4', 10_000)).toEqual({
      allowed: true,
      remaining: 1,
      retryAfterSeconds: 0
    });
    expect(limiter.check('1.2.3.4', 20_000)).toEqual({
      allowed: true,
      remaining: 0,
      retryAfterSeconds: 0
    });

    const blocked = limiter.check('1.2.3.4', 25_000);
    expect(blocked.allowed).toBe(false);
    expect(blocked.remaining).toBe(0);
    expect(blocked.retryAfterSeconds).toBe(45);

    // Once the first request ages out of the 60s window, the next attempt is allowed.
    expect(limiter.check('1.2.3.4', 70_001).allowed).toBe(true);
  });

  it('evicts oldest keys when maxEntries cap is reached', () => {
    const limiter = createSlidingWindowRateLimiter({
      windowMs: 60_000,
      maxRequests: 1,
      maxEntries: 2
    });

    expect(limiter.check('ip-a', 1_000).allowed).toBe(true);
    expect(limiter.check('ip-b', 2_000).allowed).toBe(true);
    // Adding ip-c evicts oldest ip-a so memory remains bounded.
    expect(limiter.check('ip-c', 3_000).allowed).toBe(true);
    expect(limiter.check('ip-a', 4_000).allowed).toBe(true);
  });
});
