export class LRUCache {
  #cap; #ttl; #now; #m = new Map();
  constructor(capacity, { ttlMs = Infinity, now = Date.now } = {}) {
    if (!Number.isInteger(capacity) || capacity < 1) throw new RangeError("capacity");
    this.#cap = capacity; this.#ttl = ttlMs; this.#now = now;
  }
  #live(k) {
    const e = this.#m.get(k);
    if (!e) return undefined;
    if (this.#now() - e.at >= this.#ttl) { this.#m.delete(k); return undefined; }
    return e;
  }
  #purge() { for (const k of [...this.#m.keys()]) this.#live(k); }
  get(k) { const e = this.#live(k); if (!e) return undefined; this.#m.delete(k); this.#m.set(k, e); return e.v; }
  peek(k) { return this.#live(k)?.v; }
  has(k) { return !!this.#live(k); }
  set(k, v) {
    this.#purge();
    const had = this.#m.has(k);
    this.#m.delete(k);
    let evicted;
    if (!had && this.#m.size >= this.#cap) { evicted = this.#m.keys().next().value; this.#m.delete(evicted); }
    this.#m.set(k, { v, at: this.#now() });
    return evicted;
  }
  delete(k) { const e = this.#live(k); if (!e) return false; return this.#m.delete(k); }
  get size() { this.#purge(); return this.#m.size; }
  keys() { this.#purge(); return [...this.#m.keys()]; }
}
