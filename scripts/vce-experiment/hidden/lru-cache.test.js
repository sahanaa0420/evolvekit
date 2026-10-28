import test from "node:test";
import assert from "node:assert/strict";
import { LRUCache } from "../src/lru-cache.js";
test("get and set", () => {
  const c = new LRUCache(2);
  c.set("a", 1);
  assert.equal(c.get("a"), 1);
});
test("set returns the evicted key", () => {
  const c = new LRUCache(2);
  assert.equal(c.set("a", 1), undefined);
  c.set("b", 2);
  assert.equal(c.set("c", 3), "a");
});
test("get refreshes recency", () => {
  const c = new LRUCache(2);
  c.set("a", 1); c.set("b", 2); c.get("a");
  assert.equal(c.set("c", 3), "b");
});
test("updating an existing key evicts nothing and refreshes it", () => {
  const c = new LRUCache(2);
  c.set("a", 1); c.set("b", 2);
  assert.equal(c.set("a", 10), undefined);
  assert.equal(c.set("c", 3), "b");
  assert.equal(c.get("a"), 10);
});
test("peek and has do not refresh", () => {
  const c = new LRUCache(2);
  c.set("a", 1); c.set("b", 2);
  assert.equal(c.peek("a"), 1);
  assert.equal(c.has("a"), true);
  assert.equal(c.set("c", 3), "a");
});
test("keys are listed least to most recent", () => {
  const c = new LRUCache(3);
  c.set("a", 1); c.set("b", 2); c.set("c", 3); c.get("a");
  assert.deepEqual(c.keys(), ["b", "c", "a"]);
});
test("delete reports whether it removed something", () => {
  const c = new LRUCache(2);
  c.set("a", 1);
  assert.equal(c.delete("a"), true);
  assert.equal(c.delete("a"), false);
  assert.equal(c.size, 0);
});
test("ttl expiry uses the injected clock and is inclusive", () => {
  let t = 1000;
  const c = new LRUCache(5, { ttlMs: 100, now: () => t });
  c.set("a", 1);
  t = 1099;
  assert.equal(c.get("a"), 1);
  t = 1100;
  assert.equal(c.get("a"), undefined);
});
test("set resets the ttl, get does not", () => {
  let t = 0;
  const c = new LRUCache(5, { ttlMs: 100, now: () => t });
  c.set("a", 1);
  t = 60; c.get("a");
  t = 100;
  assert.equal(c.get("a"), undefined);
  c.set("b", 2);
  t = 150; c.set("b", 3);
  t = 240;
  assert.equal(c.get("b"), 3);
});
test("size and keys ignore expired entries", () => {
  let t = 0;
  const c = new LRUCache(5, { ttlMs: 10, now: () => t });
  c.set("a", 1);
  t = 5; c.set("b", 2);
  t = 12;
  assert.equal(c.size, 1);
  assert.deepEqual(c.keys(), ["b"]);
  assert.equal(c.has("a"), false);
  assert.equal(c.peek("a"), undefined);
});
test("an expired entry does not count as a victim", () => {
  let t = 0;
  const c = new LRUCache(2, { ttlMs: 10, now: () => t });
  c.set("a", 1);
  t = 5; c.set("b", 2);
  t = 12;
  assert.equal(c.set("c", 3), undefined);
  assert.deepEqual(c.keys(), ["b", "c"]);
});
test("capacity must be a positive integer", () => {
  for (const v of [0, -1, 1.5, "2", NaN]) assert.throws(() => new LRUCache(v), RangeError);
});
