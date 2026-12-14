/**
 * Retry with exponential backoff and "full jitter" (AWS Architecture Blog, 2015):
 *   delay = random(0, min(cap, base * 2^attempt))
 * Jitter spreads retries from many clients so they don't hit a recovering service in lockstep.
 * A server-provided Retry-After always wins over the computed delay.
 */
export interface RetryOptions {
  retries?: number;            // extra attempts after the first (default 4)
  baseMs?: number;             // default 300
  capMs?: number;              // default 20_000
  signal?: AbortSignal;
  /** Return false to stop retrying (e.g. 4xx other than 429). */
  shouldRetry?: (err: unknown, attempt: number) => boolean;
  /** Milliseconds the server asked us to wait, if any. */
  retryAfterMs?: (err: unknown) => number | undefined;
  onRetry?: (err: unknown, attempt: number, delayMs: number) => void;
  random?: () => number;       // injectable for deterministic tests
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
}

export class RetryableError extends Error {
  constructor(message: string, readonly status?: number, readonly retryAfterMs?: number) {
    super(message);
    this.name = "RetryableError";
  }
}

export function backoffDelay(attempt: number, baseMs: number, capMs: number, random = Math.random): number {
  const ceiling = Math.min(capMs, baseMs * 2 ** attempt);
  return Math.floor(random() * ceiling);
}

export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason ?? new Error("Aborted"));
    const t = setTimeout(() => { signal?.removeEventListener("abort", onAbort); resolve(); }, ms);
    const onAbort = () => { clearTimeout(t); reject(signal!.reason ?? new Error("Aborted")); };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

export async function withRetry<T>(fn: (attempt: number) => Promise<T>, opts: RetryOptions = {}): Promise<T> {
  const { retries = 4, baseMs = 300, capMs = 20_000, signal, random = Math.random } = opts;
  const wait = opts.sleep ?? sleep;
  for (let attempt = 0; ; attempt++) {
    try {
      return await fn(attempt);
    } catch (err) {
      if (signal?.aborted) throw err;
      const retryable = opts.shouldRetry ? opts.shouldRetry(err, attempt) : true;
      if (!retryable || attempt >= retries) throw err;
      const delay = Math.min(capMs * 3, opts.retryAfterMs?.(err) ?? backoffDelay(attempt, baseMs, capMs, random));
      opts.onRetry?.(err, attempt + 1, delay);
      await wait(delay, signal);
    }
  }
}

/** Parses an HTTP Retry-After header (seconds or HTTP date) into milliseconds. */
export function parseRetryAfter(value: string | null | undefined, now = Date.now()): number | undefined {
  if (!value) return undefined;
  const secs = Number(value);
  if (Number.isFinite(secs)) return Math.max(0, secs * 1000);
  const date = Date.parse(value);
  return Number.isNaN(date) ? undefined : Math.max(0, date - now);
}
