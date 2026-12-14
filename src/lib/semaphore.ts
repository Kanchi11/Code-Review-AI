/**
 * Counting semaphore with a bounded FIFO wait queue. Used to cap concurrent reviews
 * (each holds an LLM conversation) and to apply backpressure: when the queue is full,
 * `tryAcquire` fails fast so the server can answer 503 instead of piling up work.
 */
export class Semaphore {
  private queue: Array<() => void> = [];
  private active = 0;

  constructor(readonly permits: number, readonly maxQueue = Infinity) {
    if (permits < 1) throw new Error("permits must be >= 1");
  }

  get inFlight() { return this.active; }
  get waiting() { return this.queue.length; }

  /** Resolves with a release function once a permit is free; null if the queue is full. */
  tryAcquire(): Promise<(() => void) | null> {
    if (this.active < this.permits) { this.active++; return Promise.resolve(this.releaser()); }
    if (this.queue.length >= this.maxQueue) return Promise.resolve(null);
    return new Promise((resolve) => this.queue.push(() => { this.active++; resolve(this.releaser()); }));
  }

  async acquire(): Promise<() => void> {
    const release = await this.tryAcquire();
    if (!release) throw new Error("Semaphore queue is full");
    return release;
  }

  async run<T>(fn: () => Promise<T>): Promise<T> {
    const release = await this.acquire();
    try { return await fn(); } finally { release(); }
  }

  private releaser() {
    let released = false;
    return () => {
      if (released) return;          // idempotent: double release must not free two permits
      released = true;
      this.active--;
      this.queue.shift()?.();
    };
  }
}

/** Maps over items with at most `limit` promises in flight, preserving result order. */
export async function mapWithConcurrency<T, R>(items: T[], limit: number, fn: (item: T, i: number) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i], i);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}
