import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { Lesson } from "@evolvekit/protocol";
import { ingest, run, tmp } from "./helpers.js";

const cleanups: (() => void)[] = [];
afterEach(() => cleanups.splice(0).forEach((c) => c()));

async function scenario(...names: string[]) {
  const t = tmp();
  cleanups.push(t.cleanup);
  expect((await run(t.dir, ["init"])).code).toBe(0);
  for (const n of names) await ingest(t.dir, n);
  expect((await run(t.dir, ["reflect"])).code).toBe(0);
  const lessons = JSON.parse((await run(t.dir, ["lessons", "--json"])).out) as Lesson[];
  return { dir: t.dir, lessons };
}
const bySource = (ls: Lesson[], h: string) => ls.filter((l) => l.provenance.source === `reflex.heuristic:${h}`);

describe("fixture: pnpm-failure", () => {
  it("learns that pnpm works where npm failed, with evidence", async () => {
    const { lessons, dir } = await scenario("pnpm-failure");
    const [l] = bySource(lessons, "failure-success");
    expect(l?.title).toBe("`npm install` failed; `pnpm install` worked");
    expect(l?.provenance.evidence).toHaveLength(4);
    expect(l?.scope).toMatchObject({ level: "project", tools: ["Bash"] });
    // Evidence ids resolve to real recorded events.
    const raw = (await run(dir, ["inspect", "last", "--json"])).out;
    for (const id of l!.provenance.evidence) expect(raw).toContain(id);
  });
});

describe("fixture: test-regression", () => {
  it("links failing and passing test runs to the edit that fixed them, not to the rerun's flags", async () => {
    const { lessons } = await scenario("test-regression");
    // The agent fixed date.test.ts and reran with `-- --run`: the flag was not the fix.
    expect(bySource(lessons, "failure-success")).toHaveLength(0);
    const l = bySource(lessons, "fix-procedure")[0];
    expect(l?.trigger).toBe("Bash:pnpm test");
    expect(l?.body).toContain("parseDate is not a function");
    expect(l?.scope.paths).toEqual(["/repo/demo/src/date.test.ts"]);
  });
});

describe("fixture: user-correction", () => {
  it("captures the correction with the preceding agent turn as evidence", async () => {
    const { lessons } = await scenario("user-correction");
    const c = bySource(lessons, "user-correction");
    expect(c).toHaveLength(1);
    expect(c[0]!.body).toContain("always use pnpm");
    expect(c[0]!.confidence).toBe(0.7);
    // the agent's last action (what was corrected), its final message, and the correction itself
    expect(c[0]!.provenance.evidence).toHaveLength(3);
    expect(c[0]!.body).toMatch(/^After the agent ran `/);
  });
  it("does not treat the first prompt of a session as a correction", async () => {
    const { lessons } = await scenario("pnpm-failure");
    expect(bySource(lessons, "user-correction")).toHaveLength(0);
  });
});

describe("fixture: multi-step", () => {
  it("detects repeated failures and the eventual fix", async () => {
    const { lessons } = await scenario("multi-step");
    const rep = bySource(lessons, "repeated-failure");
    expect(rep).toHaveLength(1);
    expect(rep[0]!.title).toContain("2×");
    expect(rep[0]!.body).toContain("already exists");
    expect(bySource(lessons, "failure-success")[0]?.title).toContain("git tag -f v0.1.1");
  });
  it("never persists secrets or ignored file contents", async () => {
    const { dir } = await scenario("multi-step");
    const tdir = join(dir, ".agentlearn/trajectories");
    const all = readdirSync(tdir)
      .map((f) => readFileSync(join(tdir, f), "utf8"))
      .join("\n");
    expect(all).not.toContain("ghp_abcdefghijklmnopqrstuvwxyz0123456789AB");
    expect(all).not.toContain("hunter2");
    expect(all).toContain("[REDACTED:github-token]");
    expect(all).toContain("[omitted: .agentlearnignore]");
    expect(all).not.toContain("transcript_path");
  });
});

describe("cross-session", () => {
  it("is idempotent and reinforces rather than duplicates", async () => {
    const { dir, lessons } = await scenario("pnpm-failure", "test-regression", "user-correction", "multi-step");
    expect(lessons.length).toBeGreaterThanOrEqual(5);
    await run(dir, ["reflect"]);
    const again = JSON.parse((await run(dir, ["lessons", "--json"])).out) as Lesson[];
    expect(again.length).toBe(lessons.length);
    expect(again.map((l) => l.confidence)).toEqual(lessons.map((l) => l.confidence));
  });
  it("optionally refines with a model provider (mock) while keeping provenance", async () => {
    const t = tmp();
    cleanups.push(t.cleanup);
    await run(t.dir, ["init"]);
    await ingest(t.dir, "pnpm-failure");
    await run(t.dir, ["reflect", "--provider", "mock"]);
    const [l] = JSON.parse((await run(t.dir, ["lessons", "--json"])).out) as Lesson[];
    expect(l!.provenance.source).toBe("reflex.heuristic:failure-success+model:mock");
    expect(l!.suggestion).toBeTruthy();
    expect(l!.body).not.toContain("mock");
    expect((await run(t.dir, ["reflect", "--provider", "nope"])).code).toBe(2);
  });
});
