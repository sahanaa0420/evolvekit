import test from "node:test";
import assert from "node:assert/strict";
import { compareSemver } from "../src/compare-semver.js";
test("numeric order", () => assert.equal(compareSemver("1.2.3", "1.10.0"), -1));
test("equal", () => assert.equal(compareSemver("2.0.0", "2.0.0"), 0));
