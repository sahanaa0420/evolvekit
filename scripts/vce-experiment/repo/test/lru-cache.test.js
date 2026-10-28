import test from "node:test";
import assert from "node:assert/strict";
import { LRUCache } from "../src/lru-cache.js";
test("get and set", () => {
  const c = new LRUCache(2);
  c.set("a", 1);
  assert.equal(c.get("a"), 1);
  assert.equal(c.get("zz"), undefined);
});
test("evicts the least recently used", () => {
  const c = new LRUCache(2);
  c.set("a", 1);
  c.set("b", 2);
  c.get("a");
  c.set("c", 3);
  assert.equal(c.get("b"), undefined);
});
