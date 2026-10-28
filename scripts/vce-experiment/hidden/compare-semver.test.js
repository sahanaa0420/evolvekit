import test from "node:test";
import assert from "node:assert/strict";
import { compareSemver as c } from "../src/compare-semver.js";
test("numeric, not lexical", () => assert.equal(c("1.2.3", "1.10.0"), -1));
test("equal", () => assert.equal(c("2.0.0", "2.0.0"), 0));
test("a leading v is allowed", () => assert.equal(c("v1.0.0", "1.0.0"), 0));
test("build metadata is ignored", () => assert.equal(c("1.0.0+abc", "1.0.0+xyz"), 0));
test("a prerelease is lower than the release", () => assert.equal(c("1.0.0-alpha", "1.0.0"), -1));
test("prerelease identifiers: alpha < alpha.1 < alpha.beta < beta < beta.2 < beta.11 < rc.1 < 1.0.0", () => {
  const order = ["1.0.0-alpha", "1.0.0-alpha.1", "1.0.0-alpha.beta", "1.0.0-beta", "1.0.0-beta.2", "1.0.0-beta.11", "1.0.0-rc.1", "1.0.0"];
  for (let i = 0; i < order.length - 1; i++) {
    assert.equal(c(order[i], order[i + 1]), -1, `${order[i]} < ${order[i + 1]}`);
    assert.equal(c(order[i + 1], order[i]), 1);
  }
});
test("numeric identifiers are lower than alphanumeric ones", () => assert.equal(c("1.0.0-1", "1.0.0-a"), -1));
test("alphanumeric identifiers compare in ASCII order (uppercase first)", () => assert.equal(c("1.0.0-B", "1.0.0-a"), -1));
test("major beats minor beats patch", () => {
  assert.equal(c("2.0.0", "1.9.9"), 1);
  assert.equal(c("1.2.0", "1.1.9"), 1);
  assert.equal(c("1.1.2", "1.1.1"), 1);
});
test("invalid versions throw TypeError", () => {
  for (const bad of ["1.2", "01.2.3", "1.2.3-", "1.2.3.4", "", "a.b.c", "1.2.3-01"]) assert.throws(() => c(bad, "1.0.0"), TypeError, bad);
  assert.throws(() => c("1.0.0", "x"), TypeError);
  assert.throws(() => c(1, "1.0.0"), TypeError);
});
