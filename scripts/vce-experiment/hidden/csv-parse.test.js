import test from "node:test";
import assert from "node:assert/strict";
import { csvParse } from "../src/csv-parse.js";
test("simple rows", () => assert.deepEqual(csvParse("a,b\n1,2"), [["a", "b"], ["1", "2"]]));
test("quoted comma", () => assert.deepEqual(csvParse('"a,b",c'), [["a,b", "c"]]));
test("doubled quotes", () => assert.deepEqual(csvParse('"say ""hi""",x'), [['say "hi"', "x"]]));
test("newline inside quotes", () => assert.deepEqual(csvParse('"a\nb",c\nd,e'), [["a\nb", "c"], ["d", "e"]]));
test("CRLF line endings", () => assert.deepEqual(csvParse("a,b\r\n1,2\r\n"), [["a", "b"], ["1", "2"]]));
test("a trailing newline adds no row", () => assert.deepEqual(csvParse("a\n"), [["a"]]));
test("blank lines are skipped", () => assert.deepEqual(csvParse("a\n\nb\n\n"), [["a"], ["b"]]));
test("empty fields are kept", () => assert.deepEqual(csvParse("a,,c\n,,"), [["a", "", "c"], ["", "", ""]]));
test("whitespace in unquoted fields is preserved", () => assert.deepEqual(csvParse(" a , b "), [[" a ", " b "]]));
test("empty input", () => assert.deepEqual(csvParse(""), []));
test("header option returns objects", () =>
  assert.deepEqual(csvParse("name,age\nAnn,30\nBo,25", { header: true }), [{ name: "Ann", age: "30" }, { name: "Bo", age: "25" }]));
test("header only gives no rows", () => assert.deepEqual(csvParse("a,b\n", { header: true }), []));
test("a ragged row with header throws an Error naming its row number (header is row 1)", () => {
  assert.throws(() => csvParse("a,b\n1,2\n3", { header: true }), (e) => e instanceof Error && /row 3/.test(e.message));
});
test("an unterminated quote is a SyntaxError", () => assert.throws(() => csvParse('a,"b'), SyntaxError));
test("without header, ragged rows are allowed", () => assert.deepEqual(csvParse("a,b\nc"), [["a", "b"], ["c"]]));
