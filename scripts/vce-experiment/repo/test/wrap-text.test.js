import test from "node:test";
import assert from "node:assert/strict";
import { wrapText } from "../src/wrap-text.js";
test("wraps greedily", () => assert.equal(wrapText("the quick brown fox", 10), "the quick\nbrown fox"));
