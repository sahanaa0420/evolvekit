import test from "node:test";
import assert from "node:assert/strict";
import { evalExpr as e } from "../src/eval-expr.js";
const pos = (src) => {
  try { e(src); } catch (err) { assert.ok(err instanceof SyntaxError, `${src}: ${err}`); return Number(/at position (\d+)$/.exec(err.message)?.[1]); }
  assert.fail(`${src} did not throw`);
};
test("precedence", () => assert.equal(e("1+2*3"), 7));
test("parentheses", () => assert.equal(e("(1+2)*3"), 9));
test("unary minus binds looser than ^", () => assert.equal(e("-2^2"), -4));
test("^ is right associative", () => assert.equal(e("2^3^2"), 512));
test("the exponent may carry a sign", () => assert.equal(e("2^-1"), 0.5));
test("- and / are left associative", () => {
  assert.equal(e("10-4-3"), 3);
  assert.equal(e("8/4/2"), 1);
});
test("remainder", () => assert.equal(e("7%4"), 3));
test("decimals, with a leading dot", () => assert.equal(e(".5+.5"), 1));
test("whitespace is ignored", () => assert.equal(e("  1 +   2 "), 3));
test("unary signs stack", () => {
  assert.equal(e("- -3"), 3);
  assert.equal(e("+4"), 4);
  assert.equal(e("3*-2"), -6);
});
test("min and max", () => {
  assert.equal(e("min(3,1,2)"), 1);
  assert.equal(e("max(1, min(5, 7)) * 2"), 10);
  assert.equal(e("max(4)"), 4);
});
test("division or remainder by zero is a RangeError", () => {
  assert.throws(() => e("1/0"), RangeError);
  assert.throws(() => e("5%0"), RangeError);
  assert.throws(() => e("1/(2-2)"), RangeError);
});
test("syntax error positions", () => {
  assert.equal(pos("1+"), 2);
  assert.equal(pos("1 + * 2"), 4);
  assert.equal(pos("(1+2"), 4);
  assert.equal(pos("1 2"), 2);
  assert.equal(pos("abc"), 0);
  assert.equal(pos(""), 0);
  assert.equal(pos("2 ** 3"), 3);
  assert.equal(pos("(1+2))"), 5);
  assert.equal(pos("min()"), 4);
  assert.equal(pos("1 + foo(2)"), 4);
});
test("non-string is a TypeError", () => assert.throws(() => e(5), TypeError));
