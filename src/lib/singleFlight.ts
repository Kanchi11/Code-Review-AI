/**
 * Request coalescing ("single flight", as in Go's x/sync/singleflight): concurrent calls with
 * the same key share one in-flight promise instead of each hitting the network. Combined with
 * the LRU cache this stops a thundering herd when the agent and the verifier ask for the same
 * diff at the same moment.
 */
export class SingleFlight<T> {
  private inflight = new Map<string, Promise<T>>();
  shared = 0;

  do(key: string, fn: () => Promise<T>): Promise<T> {
    const existing = this.inflight.get(key);
    if (existing) { this.shared++; return existing; }
    const p = fn().finally(() => this.inflight.delete(key));
    this.inflight.set(key, p);
    return p;
  }
}
