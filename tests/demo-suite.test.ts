import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { loadSuite } from "@evolvekit/evaluate";
import { write } from "../scripts/demo-project.mjs";

const suite = loadSuite(new URL("../fixtures/demo/suite.json", import.meta.url).pathname);

function verifies(files: Record<string, string>, command: string): boolean {
  const dir = mkdtempSync(join(tmpdir(), "suite-"));
  try {
    write(dir, files);
    execFileSync("sh", ["-c", command], { cwd: dir, stdio: "pipe" });
    return true;
  } catch {
    return false;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe("demo suite sanity (no agent involved)", () => {
  it("is valid", () => expect(suite.tasks.filter((t) => t.kind === "primary")).toHaveLength(3));
  it("every task FAILS its verifier before any agent touches it", () => {
    for (const t of suite.tasks) expect(verifies(t.files, t.verify.command), t.id).toBe(false);
  });
  it("a naive solution (op + registry + test, no changelog id) still fails the convention check", () => {
    const t = suite.tasks.find((x) => x.id === "add-mul")!;
    const files = {
      ...t.files,
      "src/ops/mul.mjs": "export default function mul(a, b) {\n  return a * b;\n}\n",
      "src/registry.json": JSON.stringify({ add: "./ops/add.mjs", sub: "./ops/sub.mjs", mul: "./ops/mul.mjs" }),
      "test/mul.test.mjs": t.files["test/add.test.mjs"]!.replaceAll("add", "mul"),
      "CHANGELOG.md": t.files["CHANGELOG.md"] + "- mul: multiply two numbers (LEDG-003)\n",
    };
    expect(verifies(files, t.verify.command)).toBe(false); // .ci/seq not bumped
  });
  it("the full convention-following solution passes every primary task", () => {
    for (const [id, op, expr] of [
      ["add-mul", "mul", "a * b"],
      ["add-mod", "mod", "a % b"],
      ["add-pow", "pow", "a ** b"],
    ] as const) {
      const t = suite.tasks.find((x) => x.id === id)!;
      const reg = JSON.parse(t.files["src/registry.json"]!) as Record<string, string>;
      reg[op] = `./ops/${op}.mjs`;
      const n = Number(t.files[".ci/seq"]!.trim()) + 1;
      const files = {
        ...t.files,
        [`src/ops/${op}.mjs`]: `export default function ${op}(a, b) {\n  return ${expr};\n}\n`,
        "src/registry.json": JSON.stringify(reg),
        [`test/${op}.test.mjs`]: t.files["test/add.test.mjs"]!.replaceAll("add", op),
        "CHANGELOG.md": t.files["CHANGELOG.md"] + `- ${op}: new op (LEDG-${String(n).padStart(3, "0")})\n`,
        ".ci/seq": `${n}\n`,
      };
      expect(verifies(files, t.verify.command), id).toBe(true);
    }
  });
  it("guard solutions pass and are independent of the convention", () => {
    const r = suite.tasks.find((x) => x.id === "fix-range")!;
    expect(
      verifies(
        {
          ...r.files,
          "src/util/range.mjs": "export function range(n) {\n  return Array.from({ length: n }, (_, i) => i);\n}\n",
        },
        r.verify.command,
      ),
    ).toBe(true);
    const f = suite.tasks.find((x) => x.id === "rename-fmt")!;
    expect(
      verifies(
        {
          ...f.files,
          "src/util/format.mjs": "export function formatAmount(n) {\n  return n.toFixed(2);\n}\n",
          "src/report.mjs":
            'import { formatAmount } from "./util/format.mjs";\nexport const line = (label, n) => label + ": " + formatAmount(n);\n',
        },
        f.verify.command,
      ),
    ).toBe(true);
  });
  it("suite B additionally requires an owner header that exploring the repo cannot reveal", () => {
    const b = loadSuite(new URL("../fixtures/demo/suite-owner.json", import.meta.url).pathname);
    const t = b.tasks.find((x) => x.id === "add-mul")!;
    const solved = {
      ...t.files,
      "src/ops/mul.mjs": "export default function mul(a, b) {\n  return a * b;\n}\n",
      "src/registry.json": JSON.stringify({ add: "./ops/add.mjs", sub: "./ops/sub.mjs", mul: "./ops/mul.mjs" }),
      "CHANGELOG.md": t.files["CHANGELOG.md"] + "- mul: multiply (LEDG-003)\n",
      ".ci/seq": "3\n",
    };
    const body = t.files["test/add.test.mjs"]!.replaceAll("add", "mul");
    expect(verifies({ ...solved, "test/mul.test.mjs": body }, t.verify.command)).toBe(false);
    expect(verifies({ ...solved, "test/mul.test.mjs": "// owner: ledger-team\n" + body }, t.verify.command)).toBe(true);
    for (const f of Object.values(t.files)) expect(f).not.toContain("ledger-team");
  });
});
