import { existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { tmpdir } from "node:os";
import { listEvaluations, listSkills } from "@evolvekit/store";
import { run, tmp } from "./helpers.js";

const repo = (p: string) => new URL(`../${p}`, import.meta.url);

// Never touch the real ~/.evolvekit from tests.
const HOME = mkdtempSync(join(tmpdir(), "evk-demo-home-"));
beforeAll(() => void (process.env["EVOLVEKIT_HOME"] = HOME));
afterAll(() => void delete process.env["EVOLVEKIT_HOME"]);

describe("evolve demo (no model, no cost)", () => {
  it("builds a project with sessions, lessons, candidate skills and the real promoted skill with its evaluation", async () => {
    const t = tmp();
    const dir = join(t.dir, "demo");
    const r = await run(t.dir, ["demo", "--no-ui", "--dir", dir]);
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/0\/18 without the skill → 17\/18 with it/);
    expect(r.out).toMatch(/95% CI 0\.677 to 0\.990/);
    const skills = listSkills(dir);
    const real = skills.find((s) => s.skill.name === "learned-project-preferences")!;
    expect(real.skill.validation.status).toBe("validated");
    expect(skills.filter((s) => s.skill.validation.status === "candidate").length).toBeGreaterThan(0);
    const [ev] = listEvaluations(dir);
    expect(ev!.harness.runner).toMatchObject({ kind: "real", model: "haiku" });
    expect(ev!.stats.deltaCI![0]).toBeCloseTo(0.6766, 3);
    expect(existsSync(join(dir, ".claude/skills/learned-project-preferences/SKILL.md"))).toBe(true);
    expect(existsSync(join(dir, ".agents/skills/learned-project-preferences/SKILL.md"))).toBe(true);
    const sessions = (await run(dir, ["trajectories"])).out.split("\n").filter((l) => l.startsWith("ses_"));
    expect(sessions.length).toBe(5);
    // re-running replaces the demo; a folder that is not a demo is never touched
    expect((await run(t.dir, ["demo", "--no-ui", "--dir", dir])).code).toBe(0);
    const other = join(t.dir, "mine");
    mkdirSync(other);
    writeFileSync(join(other, "keep.txt"), "x");
    const refused = await run(t.dir, ["demo", "--no-ui", "--dir", other]);
    expect(refused.code).toBe(2);
    expect(readFileSync(join(other, "keep.txt"), "utf8")).toBe("x");
    t.cleanup();
  });
  it("running reflect and forge again in the demo changes nothing and adds no duplicate of the promoted skill", async () => {
    const t = tmp();
    const dir = join(t.dir, "demo");
    expect((await run(t.dir, ["demo", "--no-ui", "--dir", dir])).code).toBe(0);
    const before = listSkills(dir).map((s) => `${s.skill.name}:${s.skill.contentHash}:${s.skill.validation.status}`);
    expect((await run(dir, ["reflect"])).code).toBe(0);
    const f = await run(dir, ["forge"]);
    expect(f.code).toBe(0);
    expect(f.out).not.toMatch(/created|updated/);
    expect(listSkills(dir).map((s) => `${s.skill.name}:${s.skill.contentHash}:${s.skill.validation.status}`)).toEqual(
      before,
    );
    t.cleanup();
  });
  it("a marker file copied or committed into another folder does not make it deletable", async () => {
    const t = tmp();
    const victim = join(t.dir, "someone-elses-project");
    mkdirSync(victim);
    writeFileSync(join(victim, ".evolvekit-demo"), "planted");
    writeFileSync(join(victim, "main.c"), "int main(){}");
    const r = await run(t.dir, ["demo", "--no-ui", "--dir", victim]);
    expect(r.code).toBe(2);
    expect(readFileSync(join(victim, "main.c"), "utf8")).toBe("int main(){}");
    t.cleanup();
  });
  it("works when the folder path has characters JSON must escape (Windows backslashes, quotes)", async () => {
    const t = tmp();
    const dir = join(t.dir, 'odd "name" \\ here');
    expect((await run(t.dir, ["demo", "--no-ui", "--dir", dir])).code).toBe(0);
    t.cleanup();
  });
  it("defaults to a private per-user folder and refuses a symlinked target", async () => {
    const t = tmp();
    const home = join(t.dir, "home");
    process.env["EVOLVEKIT_HOME"] = home;
    try {
      const r = await run(t.dir, ["demo", "--no-ui"]);
      expect(r.code).toBe(0);
      expect(r.out).toContain(join(home, "demo"));
      expect(statSync(join(home, "demo")).mode & 0o077).toBe(0);
      const link = join(t.dir, "link");
      symlinkSync(join(home, "demo"), link);
      expect((await run(t.dir, ["demo", "--no-ui", "--dir", link])).code).toBe(2);
    } finally {
      process.env["EVOLVEKIT_HOME"] = HOME;
      t.cleanup();
    }
  });
  it("its bundled data is identical to the sources it was copied from", () => {
    const pairs: [string, string][] = [
      ...["pnpm-failure", "user-correction", "test-regression", "multi-step"].map(
        (n) => [`packages/cli/demo/sessions/${n}.jsonl`, `fixtures/${n}.jsonl`] as [string, string],
      ),
      ["packages/cli/demo/ingest/openai-chat.json", "fixtures/ingest/openai-chat.json"],
      ["packages/cli/demo/recorded/trials.json", "fixtures/demo/run2-trials.json"],
      [
        "packages/cli/demo/recorded/lesson.json",
        "docs/evidence/e2e/run2-owner-header/agentlearn/lessons/les_3dd71d31f1102220.json",
      ],
      [
        "packages/cli/demo/recorded/SKILL.md",
        "docs/evidence/e2e/run2-owner-header/agentlearn/skills/learned-project-preferences/SKILL.md",
      ],
      [
        "packages/cli/demo/recorded/skill.agentlearn.json",
        "docs/evidence/e2e/run2-owner-header/agentlearn/skills/learned-project-preferences/skill.agentlearn.json",
      ],
    ];
    for (const [copy, src] of pairs)
      expect(readFileSync(repo(copy), "utf8"), copy).toBe(readFileSync(repo(src), "utf8"));
  });
});
