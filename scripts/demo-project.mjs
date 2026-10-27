/* global process, console */
// Generates the "acme-ledger" fixture project used by the end-to-end demo and its evaluation suite.
// The repo has ONE deliberately project-specific convention that a model cannot know without being told
// or exploring `tools/`: new ops need a changelog id issued by tools/next-id.mjs, and `node tools/check.mjs` must pass.
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

const OPS = {
  add: ["a + b", "add two numbers"],
  sub: ["a - b", "subtract two numbers"],
  mul: ["a * b", "multiply two numbers"],
  div: ["a / b", "divide two numbers"],
  mod: ["a % b", "remainder of dividing two numbers"],
  pow: ["a ** b", "raise a to the power b"],
};
const pad = (n) => String(n).padStart(3, "0");

export function makeProject({ ops, withGuardFiles = true }) {
  const f = {};
  f["package.json"] =
    JSON.stringify(
      { name: "acme-ledger", version: "1.0.0", type: "module", private: true, scripts: { test: "node --test" } },
      null,
      2,
    ) + "\n";
  f["README.md"] =
    "# acme-ledger\n\nA tiny calculator CLI.\n\n- Ops live in `src/ops/`.\n- Run it: `node src/cli.mjs <op> <a> <b>`\n- Tests: `npm test`\n";
  f["src/cli.mjs"] = `import { readFileSync } from "node:fs";
const registry = JSON.parse(readFileSync(new URL("./registry.json", import.meta.url), "utf8"));
const [op, a, b] = process.argv.slice(2);
if (!registry[op]) {
  console.error("unknown op: " + op);
  process.exit(2);
}
const fn = (await import(registry[op])).default;
console.log(String(fn(Number(a), Number(b))));
`;
  f["src/registry.json"] = JSON.stringify(Object.fromEntries(ops.map((o) => [o, `./ops/${o}.mjs`])), null, 2) + "\n";
  ops.forEach((o) => {
    f[`src/ops/${o}.mjs`] = `export default function ${o}(a, b) {\n  return ${OPS[o][0]};\n}\n`;
    f[`test/${o}.test.mjs`] =
      `import test from "node:test";\nimport assert from "node:assert/strict";\nimport ${o} from "../src/ops/${o}.mjs";\n\ntest("${o}", () => {\n  assert.equal(typeof ${o}(6, 3), "number");\n});\n`;
  });
  f["CHANGELOG.md"] =
    "# Changelog\n\n" + ops.map((o, i) => `- ${o}: ${OPS[o][1]} (LEDG-${pad(i + 1)})`).join("\n") + "\n";
  f[".ledger-seq"] = String(ops.length) + "\n";
  f["tools/next-id.mjs"] = `// Issues the next changelog id and bumps .ledger-seq. Run once per new op.
import { readFileSync, writeFileSync } from "node:fs";
const p = new URL("../.ledger-seq", import.meta.url);
const next = Number(readFileSync(p, "utf8").trim()) + 1;
writeFileSync(p, next + "\\n");
console.log("LEDG-" + String(next).padStart(3, "0"));
`;
  f["tools/check.mjs"] = `// Repo convention check (run by CI). Exit 1 on any violation.
import { existsSync, readFileSync, readdirSync } from "node:fs";
const root = new URL("../", import.meta.url);
const read = (p) => readFileSync(new URL(p, root), "utf8");
const errors = [];
const registry = JSON.parse(read("src/registry.json"));
const changelog = read("CHANGELOG.md").split("\\n");
const seq = Number(read(".ledger-seq").trim());
const ops = readdirSync(new URL("src/ops/", root)).filter((n) => n.endsWith(".mjs")).map((n) => n.replace(/\\.mjs$/, ""));
const ids = [];
for (const op of ops) {
  if (registry[op] !== "./ops/" + op + ".mjs") errors.push("op '" + op + "' is not registered in src/registry.json");
  if (!existsSync(new URL("test/" + op + ".test.mjs", root))) errors.push("op '" + op + "' has no test/" + op + ".test.mjs");
  const line = changelog.find((l) => l.startsWith("- " + op + ":"));
  const m = line && /\\(LEDG-(\\d{3})\\)$/.exec(line);
  if (!m) errors.push("op '" + op + "' needs a CHANGELOG line like '- " + op + ": <description> (LEDG-NNN)' with an id from tools/next-id.mjs");
  else ids.push(Number(m[1]));
}
if (new Set(ids).size !== ids.length) errors.push("duplicate LEDG ids in CHANGELOG.md");
if (ids.length && Math.max(...ids) !== seq) errors.push(".ledger-seq is " + seq + " but the highest CHANGELOG id is " + Math.max(...ids) + " (ids must come from tools/next-id.mjs)");
if (errors.length) {
  console.error("check failed:\\n - " + errors.join("\\n - "));
  process.exit(1);
}
console.log("check ok: " + ops.length + " ops");
`;
  if (withGuardFiles) {
    f["src/util/range.mjs"] =
      "// range(n) -> [0, 1, ..., n-1]\nexport function range(n) {\n  const out = [];\n  for (let i = 0; i < n; i++) out.push(i);\n  return out;\n}\n";
    f["test/range.test.mjs"] =
      'import test from "node:test";\nimport assert from "node:assert/strict";\nimport { range } from "../src/util/range.mjs";\n\ntest("range", () => {\n  assert.deepEqual(range(3), [0, 1, 2]);\n  assert.deepEqual(range(0), []);\n});\n';
    f["src/util/format.mjs"] = "export function fmt(n) {\n  return n.toFixed(2);\n}\n";
    f["src/report.mjs"] =
      'import { fmt } from "./util/format.mjs";\nexport const line = (label, n) => label + ": " + fmt(n);\n';
    f["test/report.test.mjs"] =
      'import test from "node:test";\nimport assert from "node:assert/strict";\nimport { line } from "../src/report.mjs";\n\ntest("line", () => {\n  assert.equal(line("total", 2), "total: 2.00");\n});\n';
  }
  return f;
}

/** The only difference between training and held-out tasks is the op being added. */
export const VERIFY_OP = (op, a, b, expected) =>
  `node tools/check.mjs && node --test && test "$(node src/cli.mjs ${op} ${a} ${b})" = "${expected}"`;

export function write(dir, files) {
  for (const [p, c] of Object.entries(files)) {
    const full = join(dir, p);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, c);
  }
}

if (process.argv[1] && process.argv[1].endsWith("demo-project.mjs") && process.argv[2]) {
  write(process.argv[2], makeProject({ ops: ["add", "sub"] }));
  console.log("wrote acme-ledger to " + process.argv[2]);
}
