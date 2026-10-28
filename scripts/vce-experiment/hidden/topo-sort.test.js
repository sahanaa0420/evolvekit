import test from "node:test";
import assert from "node:assert/strict";
import { topoSort as t } from "../src/topo-sort.js";
test("dependencies first", () => assert.deepEqual(t({ a: [], b: ["a"], c: ["a", "b"] }), ["a", "b", "c"]));
test("ties go to the smallest key", () => assert.deepEqual(t({ b: [], a: [], c: [] }), ["a", "b", "c"]));
test("a dependency can force a non-sorted order", () => assert.deepEqual(t({ a: ["z"], z: [], b: [] }), ["b", "z", "a"]));
test("the smallest AVAILABLE node is chosen each step", () => assert.deepEqual(t({ c: [], b: ["c"], a: ["b"], d: [] }), ["c", "b", "a", "d"]));
test("unlisted dependencies become nodes", () => assert.deepEqual(t({ a: ["x"] }), ["x", "a"]));
test("duplicate dependencies are ignored", () => assert.deepEqual(t({ a: ["b", "b"], b: [] }), ["b", "a"]));
test("empty graph", () => assert.deepEqual(t({}), []));
test("comparison is plain string order (uppercase before lowercase, '10' before '9')", () => {
  assert.deepEqual(t({ b: [], B: [] }), ["B", "b"]);
  assert.deepEqual(t({ "9": [], "10": [] }), ["10", "9"]);
});
test("a self-dependency is a cycle", () => assert.throws(() => t({ a: ["a"] }), (e) => e instanceof Error && e.message === "cycle detected among: a"));
test("a cycle lists every node that cannot be ordered, sorted", () => {
  assert.throws(() => t({ a: ["b"], b: ["a"], c: [] }), (e) => e.message === "cycle detected among: a, b");
  assert.throws(() => t({ a: ["b"], b: ["a"], c: ["a"] }), (e) => e.message === "cycle detected among: a, b, c");
});
test("the input is not mutated", () => {
  const g = { b: ["a"], a: [] };
  const copy = JSON.parse(JSON.stringify(g));
  t(g);
  assert.deepEqual(g, copy);
});
test("a non-object graph is a TypeError", () => {
  for (const v of [null, [], "x", 5, undefined]) assert.throws(() => t(v), TypeError);
});
