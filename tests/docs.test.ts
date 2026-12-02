/** Regression test (audit doc findings): numbers quoted in the docs must match the code. */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ROLE_TEMPLATES } from "@evolvekit/policy";
import { analyze } from "@evolvekit/evaluate";

const ROOT = join(import.meta.dirname, "..");
const read = (f: string) => readFileSync(join(ROOT, f), "utf8");

describe("docs match the code", () => {
  it("quote the real number of role templates", () => {
    const n = String(ROLE_TEMPLATES.length);
    expect(read("README.md")).toContain(`${n} role templates`);
    expect(read("docs/orgs.md")).toContain(`(${n}: `);
    expect(read("docs/orgs.md")).toContain(`the ${n} roles`);
  });
  it("README quick start uses commands that exist", () => {
    const readme = read("README.md");
    expect(readme).toContain("pnpm install && pnpm build");
    expect(readme).toContain("packages/cli/dist/bin.js");
  });
  it("README and method quote the recorded run exactly as the code re-analyses it", () => {
    const run = JSON.parse(read("fixtures/demo/run2-trials.json")) as {
      kinds: Record<string, "primary" | "guard">;
      trials: { taskId: string; arm: "baseline" | "treatment"; trial: number; passed: boolean; turns: number }[];
      aggregates: { treatmentSkillInvoked: number };
    };
    const a = analyze({
      records: run.trials,
      kinds: run.kinds,
      runnerKind: "real",
      safetyPassed: true,
      safetyFindings: [],
      skillInvoked: run.aggregates.treatmentSkillInvoked,
    });
    const ci = `${a.stats.deltaCI![0].toFixed(3)} to ${a.stats.deltaCI![1].toFixed(3)}`;
    const p = a.stats.stratifiedP!.toExponential(1);
    for (const f of ["README.md", "docs/method.md"]) {
      expect(read(f), f).toContain(ci);
      expect(read(f).replaceAll("·10⁻⁹", "e-9"), f).toContain(p);
    }
  });
});
