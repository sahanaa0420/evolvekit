import test from "node:test";
import assert from "node:assert/strict";
import { mergeRanges } from "../src/merge-ranges.js";
test("overlap", () => assert.deepEqual(mergeRanges([[1, 5], [3, 8]]), [[1, 8]]));
test("disjoint stay apart", () => assert.deepEqual(mergeRanges([[1, 2], [10, 12]]), [[1, 2], [10, 12]]));
test("unsorted input", () => assert.deepEqual(mergeRanges([[10, 12], [1, 2], [2, 4]]), [[1, 4], [10, 12]]));
test("touching ranges merge", () => assert.deepEqual(mergeRanges([[1, 2], [2, 3]]), [[1, 3]]));
test("adjacent integers merge", () => assert.deepEqual(mergeRanges([[1, 2], [3, 4]]), [[1, 4]]));
test("a gap of one does not merge", () => assert.deepEqual(mergeRanges([[1, 2], [4, 5]]), [[1, 2], [4, 5]]));
test("contained range", () => assert.deepEqual(mergeRanges([[1, 10], [3, 4]]), [[1, 10]]));
test("single point ranges", () => assert.deepEqual(mergeRanges([[5, 5], [5, 5], [6, 6]]), [[5, 6]]));
test("negative numbers", () => assert.deepEqual(mergeRanges([[-5, -1], [-3, 2]]), [[-5, 2]]));
test("empty", () => assert.deepEqual(mergeRanges([]), []));
test("the input is not mutated and the output is fresh", () => {
  const input = [[5, 6], [1, 2]];
  const copy = JSON.parse(JSON.stringify(input));
  const out = mergeRanges(input);
  assert.deepEqual(input, copy);
  out[0][0] = 99;
  assert.deepEqual(input, copy);
  const single = [[1, 2]];
  assert.notEqual(mergeRanges(single)[0], single[0]);
});
test("start after end is a RangeError", () => assert.throws(() => mergeRanges([[5, 1]]), RangeError));
test("malformed entries are a TypeError", () => {
  for (const bad of [[[1]], [[1, 2, 3]], [[1.5, 2]], [["1", 2]], [null], "x"]) assert.throws(() => mergeRanges(bad), TypeError);
});
