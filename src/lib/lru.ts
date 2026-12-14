/**
 * LRU cache with optional per-entry TTL. O(1) get/set/evict.
 * A JS Map iterates in insertion order, so re-inserting on access moves a key to the
 * "most recent" end and the first key is always the least recently used one: the same
 * effect as the classic hash map + doubly linked list, without the pointer bookkeeping.
 */
export class LruCache<K, V> {
  private map = new Map<K, { value: V; expires: number }>();
  hits = 0;
  misses = 0;

  constructor(readonly capacity: number, readonly ttlMs = Infinity, private now: () => number = Date.now) {
    if (capacity < 1) throw new Error("capacity must be >= 1");
  }

  get size() { return this.map.size; }

  get(key: K): V | undefined {
    const entry = this.map.get(key);
    if (!entry) { this.misses++; return undefined; }
    if (entry.expires <= this.now()) { this.map.delete(key); this.misses++; return undefined; }
    this.map.delete(key);
    this.map.set(key, entry);
    this.hits++;
    return entry.value;
  }

  has(key: K): boolean {
    const entry = this.map.get(key);
    return Boolean(entry && entry.expires > this.now());
  }

  set(key: K, value: V, ttlMs = this.ttlMs): this {
    this.map.delete(key);
    this.map.set(key, { value, expires: this.now() + ttlMs });
    while (this.map.size > this.capacity) {
      const oldest = this.map.keys().next().value as K;
      this.map.delete(oldest);
    }
    return this;
  }

  delete(key: K): boolean { return this.map.delete(key); }
  clear() { this.map.clear(); }
}
