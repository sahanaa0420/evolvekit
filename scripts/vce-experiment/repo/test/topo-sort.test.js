import test from "node:test";
import assert from "node:assert/strict";
import { topoSort } from "../src/topo-sort.js";
test("dependencies first", () => assert.deepEqual(topoSort({ a: [], b: ["a"], c: ["a", "b"] }), ["a", "b", "c"]));
