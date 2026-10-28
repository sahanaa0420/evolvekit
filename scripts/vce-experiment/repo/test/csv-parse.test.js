import test from "node:test";
import assert from "node:assert/strict";
import { csvParse } from "../src/csv-parse.js";
test("simple rows", () => assert.deepEqual(csvParse("a,b\n1,2"), [["a", "b"], ["1", "2"]]));
test("quoted comma", () => assert.deepEqual(csvParse('"a,b",c'), [["a,b", "c"]]));
