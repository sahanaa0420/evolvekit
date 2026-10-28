import test from "node:test";
import assert from "node:assert/strict";
import Mustache from "mustache-lite";
import { render } from "../src/render.js";
test("render matches mustache-lite", () => {
  assert.equal(render("Hi {{name}}", { name: "Ann" }), Mustache.render("Hi {{name}}", { name: "Ann" }));
});
