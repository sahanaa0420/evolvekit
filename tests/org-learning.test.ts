import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { Store, listSkills, writeSkill } from "@evolvekit/store";
import { createOrg, installOrgSkills, learnOrg, loadOrg, orgLearning, paths, projectEvents } from "@evolvekit/org";
import { ingest, run, tmp } from "./helpers.js";

/**
 * The fixture session "a1b2c3d4-pnpm" is an org session (mapped through sessions.jsonl exactly as the runner does).
 * Everything learned from it must stay inside the org.
 */
async function setup() {
  const t = tmp();
  await run(t.dir, ["init"]);
  await ingest(t.dir, "pnpm-failure");
  for (const id of ["alpha", "beta"])
    createOrg(t.dir, { name: id, goal: "g", type: "engineering", templates: ["backend-engineer", "code-reviewer"] });
  appendFileSync(
    paths(t.dir, "alpha").sessions,
    JSON.stringify({
      ts: new Date().toISOString(),
      hostSessionId: "a1b2c3d4-pnpm",
      agent: "backend-engineer-1",
      role: "backend-engineer",
    }) + "\n",
  );
  return t;
}

describe("org-scoped learning does not leak", () => {
  it("project-level reflect and forge ignore org sessions", async () => {
    const t = await setup();
    const store = Store.open(t.dir);
    expect(store.allEvents().length).toBeGreaterThan(0);
    expect(projectEvents(t.dir, store)).toHaveLength(0);
    store.close();
    const r = await run(t.dir, ["reflect"]);
    expect(r.out).toMatch(/Reflected over 0 events/);
    expect((await run(t.dir, ["forge"])).out).not.toMatch(/created/);
    expect(listSkills(t.dir)).toHaveLength(0);
    t.cleanup();
  });

  it("org learn tags lessons and skills with org+role, namespaced, and nothing appears for another org or role", async () => {
    const t = await setup();
    const rep = await learnOrg(t.dir, "alpha");
    expect(rep.sessions).toBe(1);
    expect(rep.lessonsCreated).toBeGreaterThan(0);
    const l = orgLearning(t.dir, "alpha");
    expect(l.lessons.length).toBeGreaterThan(0);
    expect(l.lessons.every((x) => x.role === "backend-engineer")).toBe(true);
    expect(l.skills.every((s) => s.name.startsWith("alpha-backend-engineer-"))).toBe(true);
    expect(orgLearning(t.dir, "beta")).toEqual({ lessons: [], skills: [] });
    const rb = await learnOrg(t.dir, "beta");
    expect(rb.sessions).toBe(0);
    expect(rb.lessonsCreated).toBe(0);
    // a project-level forge still produces nothing from tagged lessons
    expect((await run(t.dir, ["forge"])).out).not.toMatch(/created/);
    expect(listSkills(t.dir).every((s) => s.skill.org?.id === "alpha")).toBe(true);
    t.cleanup();
  });

  it("project reuse skips org skills; only the same org+role gets them in its sandbox", async () => {
    const t = await setup();
    await learnOrg(t.dir, "alpha");
    for (const s of listSkills(t.dir))
      writeSkill(t.dir, { ...s.skill, validation: { status: "validated" } }, s.markdown);
    const r = await run(t.dir, ["reuse", "install"]);
    expect(r.out).toMatch(/installed: -/);
    expect(existsSync(join(t.dir, ".claude/skills"))).toBe(false);
    const sb = (n: string) => {
      const d = join(t.dir, "sb-" + n);
      mkdirSync(d);
      return d;
    };
    const mine = installOrgSkills(t.dir, loadOrg(t.dir, "alpha"), "backend-engineer", sb("a"));
    expect(mine.length).toBeGreaterThan(0);
    expect(installOrgSkills(t.dir, loadOrg(t.dir, "alpha"), "code-reviewer", sb("b"))).toEqual([]);
    expect(installOrgSkills(t.dir, loadOrg(t.dir, "beta"), "backend-engineer", sb("c"))).toEqual([]);
    expect(readFileSync(join(t.dir, "sb-a", ".claude/skills", mine[0]!, "SKILL.md"), "utf8")).toContain("name:");
    t.cleanup();
  });

  it("export omits org artifacts unless --org; import strips the tag", async () => {
    const t = await setup();
    await learnOrg(t.dir, "alpha");
    const plain = join(t.dir, "plain.json");
    const o = await run(t.dir, ["export", "--out", plain]);
    expect(o.out).toMatch(/Exported 0 lesson\(s\), 0 skill\(s\)/);
    expect(o.out).toMatch(/org-scoped \(alpha\)/);
    const wrong = join(t.dir, "beta.json");
    expect((await run(t.dir, ["export", "--org", "beta", "--out", wrong])).out).toMatch(
      /Exported 0 lesson\(s\), 0 skill\(s\)/,
    );
    const mineFile = join(t.dir, "alpha.json");
    const ex = await run(t.dir, ["export", "--org", "alpha", "--out", mineFile]);
    expect(ex.out).toMatch(/Exported [1-9]/);
    // import elsewhere: becomes ordinary untrusted candidates without the tag
    const u = tmp();
    await run(u.dir, ["init"]);
    const imp = await run(u.dir, ["import", mineFile]);
    expect(imp.code).toBe(0);
    const store = Store.open(u.dir);
    expect(store.lessons().length).toBeGreaterThan(0);
    expect(store.lessons().every((x) => x.org === undefined)).toBe(true);
    store.close();
    expect(listSkills(u.dir).every((s) => s.skill.org === undefined)).toBe(true);
    t.cleanup();
    u.cleanup();
  });
});
