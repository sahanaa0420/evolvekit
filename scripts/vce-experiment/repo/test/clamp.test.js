import test from "node:test";
import assert from "node:assert/strict";
import { clamp } from "../src/clamp.js";
test("clamps 10 down to 5", () => assert.equal(clamp(10), 5));
test("leaves 10 alone", () => assert.equal(clamp(10), 10));
