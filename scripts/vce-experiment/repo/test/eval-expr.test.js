import test from "node:test";
import assert from "node:assert/strict";
import { evalExpr } from "../src/eval-expr.js";
test("precedence", () => assert.equal(evalExpr("1+2*3"), 7));
test("parentheses", () => assert.equal(evalExpr("(1+2)*3"), 9));
