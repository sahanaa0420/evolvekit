import test from "node:test";
import assert from "node:assert/strict";
import { parseDuration } from "../src/parse-duration.js";
test("seconds", () => assert.equal(parseDuration("90s"), 90000));
test("hours and minutes", () => assert.equal(parseDuration("1h30m"), 5400000));
