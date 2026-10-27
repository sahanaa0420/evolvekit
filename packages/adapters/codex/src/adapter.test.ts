import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { EventDataByType } from "@evolvekit/trajectory";
import { initAgentLearn, Store } from "@evolvekit/store";
import { reflect } from "@evolvekit/reflex";
import {
  MARKER,
  attachCodex,
  codexAttachStatus,
  detachCodex,
  hookCommand,
  hooksPathFor,
  isCodexHookPayload,
  mapCodexHook,
} from "./index.js";
import { tmp, run } from "../../../../tests/helpers.js";

const REAL = readFileSync(new URL("../../../../fixtures/codex/real-probe-codex-0.164.0.jsonl", import.meta.url), "utf8")
  .split("\n")
  .filter(Boolean);

describe("codex adapter against REAL codex-cli 0.164.0 payloads", () => {
  it("maps every captured payload to a schema-valid observation, never touching the transcript", () => {
    expect(REAL.length).toBeGreaterThanOrEqual(5);
    const types: string[] = [];
    for (const line of REAL) {
      const p = JSON.parse(line);
      expect(isCodexHookPayload(p)).toBe(true);
      const o = mapCodexHook(p)!;
      types.push(o.type);
      expect(EventDataByType[o.type].safeParse(o.data).success).toBe(true);
      expect(JSON.stringify(o)).not.toContain("transcript_path");
      expect(JSON.stringify(o)).not.toContain("rollout-");
    }
    expect(types).toEqual(["session.start", "user.prompt", "tool.call", "tool.result", "agent.stop"]);
  });
  it("records results as inferred-ok, because Codex exposes no exit status", () => {
    const post = REAL.map((l) => JSON.parse(l)).find((p) => p.hook_event_name === "PostToolUse");
    const o = mapCodexHook(post)!;
    expect(o.data).toMatchObject({ ok: true, okSource: "inferred", toolName: "Bash" });
    expect(o.turnId).toBeTruthy();
  });
});

describe("codex attach/detach", () => {
  it("is idempotent, preserves user hooks, and restores the prior file exactly", () => {
    const t = tmp();
    initAgentLearn(t.dir, "x");
    const path = hooksPathFor(t.dir);
    mkdirSync(join(t.dir, ".codex"));
    const prior =
      JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: "command", command: "echo mine" }] }] } }, null, 2) + "\n";
    writeFileSync(path, prior);
    const cmd = hookCommand("/usr/bin/node", "/x/bin.js");
    expect(cmd).toContain(MARKER);
    attachCodex(t.dir, cmd);
    attachCodex(t.dir, cmd);
    expect(codexAttachStatus(t.dir)).toEqual({ attached: true, hookCount: 5 });
    expect(readFileSync(path, "utf8")).toContain("echo mine");
    detachCodex(t.dir);
    expect(JSON.parse(readFileSync(path, "utf8"))).toEqual(JSON.parse(prior));
    expect(codexAttachStatus(t.dir).attached).toBe(false);
    t.cleanup();
  });
  it("removes a hooks.json and .codex dir it created", () => {
    const t = tmp();
    initAgentLearn(t.dir, "x");
    attachCodex(t.dir, hookCommand("/n", "/b"));
    expect(existsSync(hooksPathFor(t.dir))).toBe(true);
    detachCodex(t.dir);
    expect(existsSync(join(t.dir, ".codex"))).toBe(false);
    t.cleanup();
  });
});

describe("codex end-to-end through the real hook entrypoint", () => {
  it("records real payloads; reflex catches a failure Codex reports only as text", async () => {
    const t = tmp();
    await run(t.dir, ["init"]);
    for (const l of REAL) {
      const r = await run(t.dir, ["hook", "codex"], JSON.stringify({ ...JSON.parse(l), cwd: t.dir }));
      expect(r.code).toBe(0);
      expect(r.out).toBe("");
    }
    const s = Store.open(t.dir);
    expect(s.counts().events).toBe(5);
    s.close();
    // Shape taken from the real PostToolUse payload; the command/output text is synthetic (marked as such).
    const sid = "synthetic-codex-session";
    const pay = (hook_event_name: string, extra: Record<string, unknown>) =>
      JSON.stringify({ session_id: sid, turn_id: "t1", cwd: t.dir, hook_event_name, model: "m", ...extra });
    const call = (id: string, command: string) =>
      pay("PreToolUse", { tool_name: "Bash", tool_use_id: id, tool_input: { command } });
    const res = (id: string, command: string, out: string) =>
      pay("PostToolUse", { tool_name: "Bash", tool_use_id: id, tool_input: { command }, tool_response: out });
    for (const l of [
      call("a", "npm install"),
      res("a", "npm install", "ERR_PNPM_UNSUPPORTED_ENGINE\nERR! failed\n"),
      call("b", "pnpm install"),
      res("b", "pnpm install", "Done in 2s\n"),
    ])
      await run(t.dir, ["hook", "codex"], l);
    const s2 = Store.open(t.dir);
    const r = reflect(s2.allEvents());
    s2.close();
    expect(
      r.lessons.some(
        (l) => l.provenance.source.includes("failure-success") && l.provenance.source.includes("+semantic"),
      ),
    ).toBe(true);
    t.cleanup();
  });
});
