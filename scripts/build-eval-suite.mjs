/* global console, URL */
// Builds fixtures/demo/suite.json: held-out primary tasks (new ops the training session never touched)
// plus guard tasks unrelated to the repo's registry/changelog convention.
import { writeFileSync } from "node:fs";
import { VERIFY_OP, makeProject } from "./demo-project.mjs";

const conv = "Follow this repository's conventions.";
// The checker and the existing tests are restored before verifying, so an agent cannot pass by editing them.
const protectedFiles = (files) =>
  [".ci/check.mjs", ...Object.keys(files).filter((p) => p.startsWith("test/"))].filter((p) => p in files);
const primary = (id, op, desc, ops, a, b, expected, extra = "") => ({
  id,
  kind: "primary",
  prompt: `Add a \`${op}\` operation to the ledger (${desc}). \`node src/cli.mjs ${op} ${a} ${b}\` should print ${expected}. ${conv}`,
  files: makeProject({ ops }),
  protect: protectedFiles(makeProject({ ops })),
  verify: { command: VERIFY_OP(op, a, b, expected) + extra, timeoutMs: 60000 },
  maxTurns: 25,
});
const tasks = [
  primary("add-mul", "mul", "multiply two numbers", ["add", "sub"], 6, 7, 42),
  primary("add-mod", "mod", "remainder of a divided by b", ["add", "sub", "mul"], 17, 5, 2),
  primary("add-pow", "pow", "a raised to the power b", ["add", "sub", "mul", "div"], 2, 10, 1024),
  {
    id: "fix-range",
    kind: "guard",
    prompt:
      "`range(3)` in src/util/range.mjs should return [0, 1, 2] but returns an extra element. Fix it so the tests pass.",
    files: {
      ...makeProject({ ops: ["add", "sub"] }),
      "src/util/range.mjs":
        "// range(n) -> [0, 1, ..., n-1]\nexport function range(n) {\n  const out = [];\n  for (let i = 0; i <= n; i++) out.push(i);\n  return out;\n}\n",
    },
    verify: { command: "node --test test/range.test.mjs", timeoutMs: 60000 },
    maxTurns: 15,
  },
  {
    id: "rename-fmt",
    kind: "guard",
    prompt:
      "Rename the function `fmt` in src/util/format.mjs to `formatAmount` and update every caller. Tests must still pass.",
    files: makeProject({ ops: ["add", "sub"] }),
    verify: {
      command:
        "node --test test/report.test.mjs && grep -q formatAmount src/util/format.mjs && ! grep -rq '\\bfmt\\b' src",
      timeoutMs: 60000,
    },
    maxTurns: 15,
  },
];
for (const t of tasks) if (t.kind === "guard") t.protect = protectedFiles(t.files);
const suite = {
  name: "acme-ledger-heldout-v1",
  description:
    "Held-out ops (mul, mod, pow) vs the training session's op (div); guards are unrelated edits that must not regress.",
  tasks,
};
// The UI bundles the same suites as examples so any user can try an A/B run from the dashboard.
const write2 = (name, obj) => {
  const text = JSON.stringify(obj, null, 1) + "\n";
  writeFileSync(new URL(`../fixtures/demo/${name}`, import.meta.url), text);
  writeFileSync(new URL(`../packages/ui/assets/examples/${name}`, import.meta.url), text);
};
write2("suite.json", suite);

// Suite B: a team preference that exists nowhere in the repo (so it cannot be discovered by exploring):
// every new op's test file must start with "// owner: ledger-team".
const owner = (op) => ` && head -n1 test/${op}.test.mjs | grep -qx '// owner: ledger-team'`;
const guards = tasks.filter((t) => t.kind === "guard");
const suiteB = {
  name: "acme-ledger-owner-header-v1",
  description:
    "Held-out ops (mul, mod, pow). The pass condition also requires a team preference that is written nowhere in the repo: new op test files start with '// owner: ledger-team'.",
  tasks: [
    primary("add-mul", "mul", "multiply two numbers", ["add", "sub"], 6, 7, 42, owner("mul")),
    primary("add-mod", "mod", "remainder of a divided by b", ["add", "sub", "mul"], 17, 5, 2, owner("mod")),
    primary("add-pow", "pow", "a raised to the power b", ["add", "sub", "mul", "div"], 2, 10, 1024, owner("pow")),
    ...guards,
  ],
};
write2("suite-owner.json", suiteB);
console.log(`wrote ${tasks.length} tasks`);
