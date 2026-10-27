import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { Store, listPromotions, listSkills, readSkill, writeSkill } from "@evolvekit/store";
import { ingest, run, tmp } from "./helpers.js";

async function forged() {
  const t = tmp();
  await run(t.dir, ["init"]);
  await ingest(t.dir, "pnpm-failure");
  await run(t.dir, ["reflect"]);
  const f = await run(t.dir, ["forge"]);
  return { t, f };
}

describe("lessons → skills → reuse through the real CLI", () => {
  it("forge creates a candidate skill that `skills` lists; reuse refuses to install it", async () => {
    const { t, f } = await forged();
    expect(f.code).toBe(0);
    expect(f.out).toMatch(/created\s+learned-/);
    const sk = listSkills(t.dir)[0]!;
    expect(sk.skill.validation.status).toBe("candidate");
    expect((await run(t.dir, ["skills"])).out).toContain("[candidate]");
    const r = await run(t.dir, ["reuse", "install"]);
    expect(r.out).toMatch(/candidate: not yet validated/);
    expect(existsSync(join(t.dir, ".claude/skills"))).toBe(false);
    t.cleanup();
  });
  it("review/trust are human-only and refuse without --by or before validation", async () => {
    const { t } = await forged();
    const name = listSkills(t.dir)[0]!.skill.name;
    expect((await run(t.dir, ["review", name])).code).toBe(2);
    const r = await run(t.dir, ["review", name, "--by", "sahana"]);
    expect(r.code).toBe(2);
    expect(r.err).toMatch(/must be "validated"/);
    expect((await run(t.dir, ["promote", name])).err).toMatch(/No evaluation/);
    expect(listPromotions(t.dir)).toHaveLength(0);
    t.cleanup();
  });
  it("validated skill installs, injects at SessionStart only when opted in, and uninstalls cleanly", async () => {
    const { t } = await forged();
    const s = listSkills(t.dir)[0]!;
    // Test fixture state: mark validated directly (the gate itself is covered in packages/promote tests).
    writeSkill(t.dir, { ...s.skill, validation: { status: "validated" } }, s.markdown);
    expect((await run(t.dir, ["reuse", "install"])).out).toContain(s.skill.name);
    const start = JSON.stringify({
      hook_event_name: "SessionStart",
      session_id: "inj-1",
      cwd: t.dir,
      source: "startup",
    });
    expect((await run(t.dir, ["hook", "claude"], start)).out).toBe("");
    await run(t.dir, ["reuse", "inject", "on"]);
    const on = await run(t.dir, ["hook", "claude"], start.replace("inj-1", "inj-2"));
    const j = JSON.parse(on.out) as { hookSpecificOutput: { hookEventName: string; additionalContext: string } };
    expect(j.hookSpecificOutput.hookEventName).toBe("SessionStart");
    expect(j.hookSpecificOutput.additionalContext).toContain(s.skill.name);
    // other events never print
    const prompt = JSON.stringify({
      hook_event_name: "UserPromptSubmit",
      session_id: "inj-2",
      cwd: t.dir,
      prompt: "hi",
    });
    expect((await run(t.dir, ["hook", "claude"], prompt)).out).toBe("");
    await run(t.dir, ["reuse", "inject", "off"]);
    expect((await run(t.dir, ["hook", "claude"], start.replace("inj-1", "inj-3"))).out).toBe("");
    expect((await run(t.dir, ["reuse", "uninstall"])).out).toContain(s.skill.name);
    expect(existsSync(join(t.dir, ".claude"))).toBe(false);
    t.cleanup();
  });
  it("export → import into a second project yields untrusted candidates only", async () => {
    const { t } = await forged();
    const out = join(t.dir, "b.agentlearn.json");
    expect((await run(t.dir, ["export", "--out", out])).out).toMatch(/Exported \d+ lesson\(s\), 1 skill/);
    const u = tmp();
    await run(u.dir, ["init"]);
    const r = await run(u.dir, ["import", out, "--from", "alice"]);
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/untrusted candidates/);
    const imported = listSkills(u.dir)[0]!;
    expect(imported.skill.trust).toBe("untrusted");
    expect(imported.skill.validation.status).toBe("candidate");
    expect(imported.skill.provenance.imported?.from).toBe("alice");
    expect(readSkill(u.dir, imported.skill.name)).toBeTruthy();
    const s = Store.open(u.dir);
    expect(s.lessons().every((l) => l.trust === "untrusted" && l.provenance.imported)).toBe(true);
    s.close();
    // tamper → refused
    const raw = JSON.parse(readFileSync(out, "utf8"));
    raw.files[0].content += " ";
    const bad = join(u.dir, "bad.json");
    (await import("node:fs")).writeFileSync(bad, JSON.stringify(raw));
    const rb = await run(u.dir, ["import", bad]);
    expect(rb.code).toBe(2);
    expect(rb.err).toMatch(/Checksum/);
    t.cleanup();
    u.cleanup();
  });
  it("codex attach/detach round-trips and shows in status", async () => {
    const t = tmp();
    await run(t.dir, ["init"]);
    expect((await run(t.dir, ["attach", "codex"])).out).toMatch(/trust them in Codex/);
    expect((await run(t.dir, ["status"])).out).toMatch(/codex:\s+attached \(5 hooks\)/);
    await run(t.dir, ["detach", "codex"]);
    expect((await run(t.dir, ["status"])).out).toMatch(/codex:\s+not attached/);
    expect(existsSync(join(t.dir, ".codex"))).toBe(false);
    t.cleanup();
  });
});
