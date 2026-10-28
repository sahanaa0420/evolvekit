import test from "node:test";
import assert from "node:assert/strict";
import { slugify } from "../src/slugify.js";
test("basic", () => assert.equal(slugify("Hello, World!"), "hello-world"));
test("accents", () => assert.equal(slugify("Crème Brûlée"), "creme-brulee"));
test("runs of separators collapse", () => assert.equal(slugify("  a --- b  "), "a-b"));
test("digits kept", () => assert.equal(slugify("Top 10 of 2024"), "top-10-of-2024"));
test("underscores are separators", () => assert.equal(slugify("snake_case_word"), "snake-case-word"));
test("non-latin letters are removed", () => assert.equal(slugify("日本語 abc"), "abc"));
test("trailing punctuation", () => assert.equal(slugify("abc!!!"), "abc"));
test("empty and only separators", () => {
  assert.equal(slugify(""), "");
  assert.equal(slugify("---"), "");
});
test("maxLength truncates", () => assert.equal(slugify("hello-world", { maxLength: 8 }), "hello-wo"));
test("maxLength never leaves a trailing hyphen", () => assert.equal(slugify("hello-world", { maxLength: 6 }), "hello"));
test("maxLength 0", () => assert.equal(slugify("abc", { maxLength: 0 }), ""));
test("maxLength longer than the slug", () => assert.equal(slugify("abc", { maxLength: 50 }), "abc"));
test("non-strings throw TypeError", () => {
  for (const v of [42, null, undefined, {}]) assert.throws(() => slugify(v), TypeError);
});
