import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { Store, listEvaluations, listPromotions, listSkills, readSkill, writeSkill } from "@evolvekit/store";
import { fileURLToPath } from "node:url";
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
  it("reuse install writes for Claude Code AND every .agents/skills client; demotion removes both", async () => {
    const { t } = await forged();
    const s = listSkills(t.dir)[0]!;
    writeSkill(t.dir, { ...s.skill, validation: { status: "validated" } }, s.markdown);
    const r = await run(t.dir, ["reuse", "install"]);
    expect(r.out).toMatch(/\.claude\/skills/);
    expect(r.out).toMatch(/\.agents\/skills/);
    expect(existsSync(join(t.dir, ".claude/skills", s.skill.name, "SKILL.md"))).toBe(true);
    expect(existsSync(join(t.dir, ".agents/skills", s.skill.name, "SKILL.md"))).toBe(true);
    const d = await run(t.dir, ["demote", s.skill.name, "--by", "sahana"]);
    expect(d.code).toBe(0);
    expect(d.out).toMatch(/uninstalled/);
    expect(existsSync(join(t.dir, ".claude/skills", s.skill.name))).toBe(false);
    expect(existsSync(join(t.dir, ".agents/skills", s.skill.name))).toBe(false);
    t.cleanup();
  });
  it("reuse install --host claude installs for Claude Code only", async () => {
    const { t } = await forged();
    const s = listSkills(t.dir)[0]!;
    writeSkill(t.dir, { ...s.skill, validation: { status: "validated" } }, s.markdown);
    expect((await run(t.dir, ["reuse", "install", "--host", "claude"])).code).toBe(0);
    expect(existsSync(join(t.dir, ".claude/skills", s.skill.name, "SKILL.md"))).toBe(true);
    expect(existsSync(join(t.dir, ".agents"))).toBe(false);
    t.cleanup();
  });
  it("eval --plan shows power and cost for several trial counts and runs nothing", async () => {
    const { t } = await forged();
    const name = listSkills(t.dir)[0]!.skill.name;
    const suite = fileURLToPath(new URL("../fixtures/demo/suite.json", import.meta.url));
    const r = await run(t.dir, ["eval", name, "--suite", suite, "--plan", "--model", "haiku"]);
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/3 primary task\(s\), 2 guard task\(s\)/);
    expect(r.out).toMatch(/trials\/arm\s+runs\s+power\s+est\. cost/);
    expect(r.out).toMatch(/^\s+30\s+300\s+\d\.\d\d\s+\$3\.30/m);
    expect(listEvaluations(t.dir)).toHaveLength(0);
    t.cleanup();
  });
  it("the suite check runs the suite's commands only with consent, and blocks a paid run on a bad suite", async () => {
    const { t } = await forged();
    const name = listSkills(t.dir)[0]!.skill.name;
    const suite = join(t.dir, "bad-suite.json");
    const marker = join(t.dir, "verifier-ran");
    writeFileSync(
      suite,
      JSON.stringify({
        name: "bad",
        tasks: [
          {
            id: "free-pass",
            kind: "primary",
            prompt: "x",
            files: { "a.txt": "1" },
            verify: { command: `touch ${JSON.stringify(marker)}; test -f a.txt` },
          },
        ],
      }),
    );
    // --plan, and a run without --yes, execute nothing from the suite
    const plan = await run(t.dir, ["eval", name, "--suite", suite, "--plan"]);
    expect(plan.code).toBe(0);
    expect(plan.out).toMatch(/--check-suite/);
    expect((await run(t.dir, ["eval", name, "--suite", suite, "--trials", "1"])).code).toBe(2);
    expect(existsSync(marker)).toBe(false);
    // explicit consent: --check-suite (with or without --plan) runs the checks and reports the bad task
    const checked = await run(t.dir, ["eval", name, "--suite", suite, "--plan", "--check-suite"]);
    expect(checked.code).toBe(1);
    expect(checked.out).toMatch(/free-pass: its check passes before any work/);
    expect((await run(t.dir, ["eval", name, "--suite", suite, "--check-suite"])).code).toBe(1);
    expect(existsSync(marker)).toBe(true);
    // --yes runs the check before any agent session and refuses
    const paid = await run(t.dir, ["eval", name, "--suite", suite, "--trials", "1", "--yes"]);
    expect(paid.code).toBe(2);
    expect(paid.err).toMatch(/free-pass: its check passes before any work/);
    expect(listEvaluations(t.dir)).toHaveLength(0);
    t.cleanup();
  });
  it("eval refuses to spend money without --yes", async () => {
    const { t } = await forged();
    const name = listSkills(t.dir)[0]!.skill.name;
    const suite = fileURLToPath(new URL("../fixtures/demo/suite.json", import.meta.url));
    const r = await run(t.dir, ["eval", name, "--suite", suite, "--trials", "6", "--model", "haiku"]);
    expect(r.code).toBe(2);
    expect(r.err).toMatch(/60 real agent sessions/);
    expect(r.err).toMatch(/--yes/);
    // one automatic retry per session is possible, so the hard maximum is 2 × sessions × cap
    expect(r.err).toMatch(/at most \$120\.00/);
    for (const bad of [
      ["--max-budget-usd", "0"],
      ["--max-budget-usd", "-1"],
      ["--trials", "2.5"],
      ["--trials", "0"],
    ]) {
      const b = await run(t.dir, ["eval", name, "--suite", suite, "--model", "haiku", "--yes", ...bad]);
      expect(b.code, bad.join(" ")).toBe(2);
      expect(listEvaluations(t.dir)).toHaveLength(0);
    }
    expect(listEvaluations(t.dir)).toHaveLength(0);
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

describe("evolve ingest: any agent's transcript feeds the same pipeline", () => {
  it("ingests, redacts secrets, refuses duplicates, and reflect finds the lessons", async () => {
    const t = tmp();
    await run(t.dir, ["init"]);
    const f = (n: string) => fileURLToPath(new URL(`../fixtures/ingest/${n}`, import.meta.url));
    const r = await run(t.dir, ["ingest", f("openai-chat.json"), f("anthropic.json"), f("openai-responses.jsonl")]);
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/3 conversation\(s\)/);
    expect((await run(t.dir, ["ingest", f("anthropic.json")])).out).toMatch(/already ingested/);
    const all = (await run(t.dir, ["trajectories"])).out;
    expect(all.split("\n").filter((l) => l.startsWith("ses_"))).toHaveLength(3);
    const s = Store.open(t.dir);
    const evs = s.sessions().flatMap((x) => s.events(x.id));
    s.close();
    expect(JSON.stringify(evs)).not.toMatch(/sk-ant-api03-A{20}/);
    await run(t.dir, ["reflect"]);
    const ls = JSON.parse((await run(t.dir, ["lessons", "--json"])).out) as { provenance: { source: string } }[];
    const src = ls.map((l) => l.provenance.source.split("+")[0]);
    expect(src).toContain("reflex.heuristic:failure-success");
    expect(src).toContain("reflex.heuristic:fix-procedure");
    expect(src).toContain("reflex.heuristic:user-correction");
    t.cleanup();
  });
  it("ignored paths in any argument, and results without their call, are never recorded", async () => {
    const t = tmp();
    await run(t.dir, ["init"]);
    writeFileSync(join(t.dir, ".agentlearnignore"), "private/\n");
    const file = join(t.dir, "conv.json");
    const call = (id: string, name: string, args: unknown) => ({
      role: "assistant",
      tool_calls: [{ id, function: { name, arguments: JSON.stringify(args) } }],
    });
    writeFileSync(
      file,
      JSON.stringify({
        messages: [
          { role: "user", content: "go" },
          call("c1", "grep_tool", { command: "grep -r token", path: "private/a.txt" }),
          { role: "tool", tool_call_id: "c1", content: "SECRET-ONE-from-private" },
          call("c2", "read_any", { target_file: "private/b.txt" }),
          { role: "tool", tool_call_id: "c2", content: "SECRET-TWO-from-private" },
          { role: "tool", content: "SECRET-THREE-unpaired" },
        ],
      }),
    );
    expect((await run(t.dir, ["ingest", file])).code).toBe(0);
    const s = Store.open(t.dir);
    const text = JSON.stringify(s.sessions().flatMap((x) => s.events(x.id)));
    s.close();
    for (const secret of ["SECRET-ONE", "SECRET-TWO", "SECRET-THREE"]) expect(text, secret).not.toContain(secret);
    t.cleanup();
  });
  it("applies .agentlearnignore to ingested tool results, like the hooks do", async () => {
    const t = tmp();
    await run(t.dir, ["init"]);
    const file = join(t.dir, "conv.json");
    writeFileSync(
      file,
      JSON.stringify({
        messages: [
          { role: "user", content: "show the env" },
          {
            role: "assistant",
            tool_calls: [{ id: "c1", function: { name: "run_shell", arguments: '{"command":"cat .env"}' } }],
          },
          { role: "tool", tool_call_id: "c1", content: "greeting=plain-dotenv-value-42" },
        ],
      }),
    );
    expect((await run(t.dir, ["ingest", file])).code).toBe(0);
    const s = Store.open(t.dir);
    const evs = s.sessions().flatMap((x) => s.events(x.id));
    s.close();
    expect(JSON.stringify(evs)).not.toContain("plain-dotenv-value-42");
    t.cleanup();
  });
  it("two different files with the same name are two conversations; a grown transcript adds only its new turns", async () => {
    const t = tmp();
    await run(t.dir, ["init"]);
    const conv = (n: number) => ({
      messages: Array.from({ length: n }, (_, i) => ({ role: i % 2 ? "assistant" : "user", content: `turn ${i}` })),
    });
    for (const d of ["a", "b"]) {
      mkdirSync(join(t.dir, d));
      writeFileSync(join(t.dir, d, "transcript.json"), JSON.stringify(conv(2)));
    }
    const both = await run(t.dir, ["ingest", join(t.dir, "a/transcript.json"), join(t.dir, "b/transcript.json")]);
    expect(both.out).toMatch(/Ingested 2 conversation\(s\)/);
    writeFileSync(join(t.dir, "a/transcript.json"), JSON.stringify(conv(4)));
    expect((await run(t.dir, ["ingest", join(t.dir, "a/transcript.json")])).out).toMatch(
      /Ingested 1 conversation\(s\), 2 events/,
    );
    expect((await run(t.dir, ["ingest", join(t.dir, "a/transcript.json")])).out).toMatch(/1 already ingested/);
    const s = Store.open(t.dir);
    const turns = s.sessions().map((x) =>
      s
        .events(x.id)
        .filter((e) => e.type === "user.prompt" || e.type === "agent.stop")
        .map(
          (e) =>
            (e.data as { text?: string; lastMessage?: string }).text ??
            (e.data as { lastMessage?: string }).lastMessage,
        ),
    );
    s.close();
    expect(turns.sort((a, b) => a.length - b.length)).toEqual([
      ["turn 0", "turn 1"],
      ["turn 0", "turn 1", "turn 2", "turn 3"],
    ]);
    t.cleanup();
  });
});

describe("evolve reflect with a model", () => {
  it("--json prints only JSON", async () => {
    const t = tmp();
    await run(t.dir, ["init"]);
    await ingest(t.dir, "user-correction");
    const r = await run(t.dir, ["reflect", "--provider", "mock", "--json"]);
    expect(() => JSON.parse(r.out)).not.toThrow();
    t.cleanup();
  });
  it("--verify never pays twice for a correction the model rejected", async () => {
    const t = tmp();
    await run(t.dir, ["init"]);
    await ingest(t.dir, "user-correction");
    const log = join(t.dir, "calls.log");
    const fake = join(t.dir, "fake-claude.mjs");
    writeFileSync(
      fake,
      `#!/usr/bin/env node\nimport { appendFileSync } from "node:fs";\nappendFileSync(${JSON.stringify(log)}, "call\\n");\nprocess.stdout.write(JSON.stringify({ result: "NO", total_cost_usd: 0 }));\n`,
    );
    chmodSync(fake, 0o755);
    const prev = process.env["EVOLVEKIT_CLAUDE"];
    process.env["EVOLVEKIT_CLAUDE"] = fake;
    try {
      for (let i = 0; i < 3; i++) expect((await run(t.dir, ["reflect", "--verify"])).code).toBe(0);
    } finally {
      process.env["EVOLVEKIT_CLAUDE"] = prev;
    }
    expect(readFileSync(log, "utf8").split("\n").filter(Boolean)).toHaveLength(1);
    const ls = JSON.parse((await run(t.dir, ["lessons", "--json"])).out) as {
      provenance: { source: string };
      validation: { status: string };
    }[];
    const c = ls.filter((l) => l.provenance.source.includes("user-correction"));
    expect(c.map((l) => l.validation.status)).toEqual(["rejected"]);
    t.cleanup();
  });
});
