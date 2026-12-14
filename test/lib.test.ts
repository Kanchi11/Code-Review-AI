import { describe, expect, it } from "vitest";
import { LruCache } from "../src/lib/lru.js";
import { maxBipartiteMatching } from "../src/lib/matching.js";
import { backoffDelay, parseRetryAfter, RetryableError, withRetry } from "../src/lib/retry.js";
import { mapWithConcurrency, Semaphore } from "../src/lib/semaphore.js";
import { jaccard } from "../src/lib/similarity.js";
import { SingleFlight } from "../src/lib/singleFlight.js";
import { bootstrapCI, cohensKappa, fBeta, percentile } from "../src/lib/stats.js";
import { KeyedRateLimiter, TokenBucket } from "../src/lib/tokenBucket.js";
import { UnionFind } from "../src/lib/unionFind.js";

const noSleep = async () => {};

describe("retry", () => {
  it("retries retryable errors then succeeds", async () => {
    let n = 0;
    const out = await withRetry(async () => { if (++n < 3) throw new RetryableError("503"); return "ok"; }, { sleep: noSleep });
    expect(out).toBe("ok");
    expect(n).toBe(3);
  });
  it("stops on non-retryable errors and after the retry budget", async () => {
    let n = 0;
    await expect(withRetry(async () => { n++; throw new Error("400"); }, { sleep: noSleep, shouldRetry: (e) => e instanceof RetryableError })).rejects.toThrow("400");
    expect(n).toBe(1);
    n = 0;
    await expect(withRetry(async () => { n++; throw new RetryableError("503"); }, { retries: 2, sleep: noSleep })).rejects.toThrow("503");
    expect(n).toBe(3);
  });
  it("uses full jitter capped by the ceiling and honours Retry-After", async () => {
    expect(backoffDelay(10, 100, 5000, () => 0.999)).toBeLessThan(5000);
    expect(backoffDelay(2, 100, 5000, () => 0.5)).toBe(200);
    const delays: number[] = [];
    await withRetry(async (a) => { if (a === 0) throw new RetryableError("429", 429, 1234); return 1; },
      { sleep: async (ms) => { delays.push(ms); }, retryAfterMs: (e) => (e as RetryableError).retryAfterMs });
    expect(delays).toEqual([1234]);
    expect(parseRetryAfter("3")).toBe(3000);
    expect(parseRetryAfter("Wed, 21 Oct 2015 07:28:10 GMT", Date.parse("Wed, 21 Oct 2015 07:28:00 GMT"))).toBe(10_000);
  });
});

describe("LRU cache", () => {
  it("evicts the least recently used entry", () => {
    const c = new LruCache<string, number>(2);
    c.set("a", 1).set("b", 2);
    c.get("a");                 // a is now most recent
    c.set("c", 3);              // evicts b
    expect(c.has("b")).toBe(false);
    expect(c.get("a")).toBe(1);
    expect(c.get("c")).toBe(3);
  });
  it("expires entries after their TTL", () => {
    let now = 0;
    const c = new LruCache<string, number>(10, 1000, () => now);
    c.set("a", 1);
    now = 999; expect(c.get("a")).toBe(1);
    now = 1000; expect(c.get("a")).toBeUndefined();
    expect(c.misses).toBe(1);
  });
});

describe("token bucket", () => {
  it("allows a burst then refills at the configured rate", () => {
    let now = 0;
    const b = new TokenBucket(3, 1, () => now);
    expect([b.tryTake(), b.tryTake(), b.tryTake(), b.tryTake()]).toEqual([true, true, true, false]);
    expect(b.waitTimeMs()).toBe(1000);
    now = 1000;
    expect(b.tryTake()).toBe(true);
  });
  it("keeps separate buckets per key", () => {
    const l = new KeyedRateLimiter(1, 0.001);
    expect(l.check("a").allowed).toBe(true);
    expect(l.check("a").allowed).toBe(false);
    expect(l.check("b").allowed).toBe(true);
  });
});

describe("semaphore", () => {
  it("limits concurrency and queues in FIFO order", async () => {
    const s = new Semaphore(2);
    let active = 0, peak = 0;
    const order: number[] = [];
    await Promise.all([1, 2, 3, 4, 5].map((i) => s.run(async () => {
      active++; peak = Math.max(peak, active);
      await new Promise((r) => setTimeout(r, 5));
      order.push(i); active--;
    })));
    expect(peak).toBe(2);
    expect(order).toEqual([1, 2, 3, 4, 5]);
  });
  it("rejects when the queue is full (backpressure) and ignores double release", async () => {
    const s = new Semaphore(1, 0);
    const r1 = await s.tryAcquire();
    expect(await s.tryAcquire()).toBeNull();
    r1!(); r1!();
    expect(s.inFlight).toBe(0);
  });
  it("mapWithConcurrency keeps order", async () => {
    expect(await mapWithConcurrency([30, 10, 20], 2, async (ms, i) => { await new Promise((r) => setTimeout(r, ms)); return i; })).toEqual([0, 1, 2]);
  });
});

describe("single flight", () => {
  it("coalesces concurrent calls with the same key", async () => {
    const sf = new SingleFlight<number>();
    let calls = 0;
    const fn = async () => { calls++; await new Promise((r) => setTimeout(r, 5)); return 7; };
    expect(await Promise.all([sf.do("k", fn), sf.do("k", fn), sf.do("other", fn)])).toEqual([7, 7, 7]);
    expect(calls).toBe(2);
    expect(sf.shared).toBe(1);
  });
});

describe("union-find", () => {
  it("groups transitively connected elements", () => {
    const uf = new UnionFind(6);
    uf.union(0, 1); uf.union(1, 2); uf.union(4, 5);
    expect(uf.find(0)).toBe(uf.find(2));
    expect(uf.union(0, 2)).toBe(false);
    expect(uf.groups().map((g) => g.length).sort()).toEqual([1, 2, 3]);
  });
});

describe("Hopcroft–Karp matching", () => {
  it("finds a maximum matching where greedy would fail", () => {
    // Greedy would pair 0→0 and leave 1 unmatched; the maximum is 0→1, 1→0.
    const m = maxBipartiteMatching(2, 2, [[0, 1], [0]]);
    expect(m).toEqual([1, 0]);
  });
  it("handles empty and unbalanced graphs", () => {
    expect(maxBipartiteMatching(3, 1, [[0], [0], []]).filter((v) => v >= 0)).toHaveLength(1);
    expect(maxBipartiteMatching(0, 0, [])).toEqual([]);
  });
});

describe("similarity and statistics", () => {
  it("jaccard ignores case, punctuation and stop words", () => {
    expect(jaccard("SQL injection in the query!", "sql injection query")).toBe(1);
    expect(jaccard("race condition", "missing translation")).toBe(0);
  });
  it("computes percentiles, F-beta and kappa", () => {
    expect(percentile([1, 2, 3, 4], 50)).toBe(2.5);
    expect(fBeta(0.5, 0.5)).toBe(0.5);
    expect(fBeta(1, 0.5, 2)).toBeCloseTo(0.5556, 3);
    expect(cohensKappa([true, false, true, false], [true, false, true, false])).toBe(1);
    expect(cohensKappa([true, true, false, false], [true, false, true, false])).toBe(0);
  });
  it("bootstrap CI is deterministic and brackets the estimate", () => {
    const xs = Array.from({ length: 50 }, (_, i) => i % 2);
    const mean = (s: number[]) => s.reduce((a, b) => a + b, 0) / s.length;
    const [lo, hi] = bootstrapCI(xs, mean, { iterations: 500 });
    expect(lo).toBeLessThan(0.5);
    expect(hi).toBeGreaterThan(0.5);
    expect(bootstrapCI(xs, mean, { iterations: 500 })).toEqual([lo, hi]);
  });
});
