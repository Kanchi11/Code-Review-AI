import { LruCache } from "./lru.js";

/**
 * Token bucket rate limiter: holds up to `capacity` tokens, refilled continuously at
 * `refillPerSec`. Each request takes one token. Allows short bursts up to `capacity` while
 * enforcing the long-run average rate. State is two numbers per key, updated lazily on access
 * (no timers), so it is O(1) per request.
 */
export class TokenBucket {
  private tokens: number;
  private updated: number;

  constructor(readonly capacity: number, readonly refillPerSec: number, private now: () => number = Date.now) {
    this.tokens = capacity;
    this.updated = now();
  }

  private refill() {
    const t = this.now();
    this.tokens = Math.min(this.capacity, this.tokens + ((t - this.updated) / 1000) * this.refillPerSec);
    this.updated = t;
  }

  tryTake(n = 1): boolean {
    this.refill();
    if (this.tokens < n) return false;
    this.tokens -= n;
    return true;
  }

  /** Milliseconds until `n` tokens are available. */
  waitTimeMs(n = 1): number {
    this.refill();
    return this.tokens >= n ? 0 : Math.ceil(((n - this.tokens) / this.refillPerSec) * 1000);
  }
}

/** One bucket per client key. Buckets live in an LRU so memory stays bounded under many clients. */
export class KeyedRateLimiter {
  private buckets: LruCache<string, TokenBucket>;

  constructor(private capacity: number, private refillPerSec: number, maxKeys = 10_000, private now: () => number = Date.now) {
    this.buckets = new LruCache(maxKeys);
  }

  check(key: string): { allowed: boolean; retryAfterMs: number } {
    let b = this.buckets.get(key);
    if (!b) { b = new TokenBucket(this.capacity, this.refillPerSec, this.now); this.buckets.set(key, b); }
    const allowed = b.tryTake();
    return { allowed, retryAfterMs: allowed ? 0 : b.waitTimeMs() };
  }
}
