import test from "node:test";
import assert from "node:assert/strict";
import { mergeRanges } from "../src/merge-ranges.js";
test("overlap", () => assert.deepEqual(mergeRanges([[1, 5], [3, 8]]), [[1, 8]]));
test("disjoint", () => assert.deepEqual(mergeRanges([[1, 2], [10, 12]]), [[1, 2], [10, 12]]));
