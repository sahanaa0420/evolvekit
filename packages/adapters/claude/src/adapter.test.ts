import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { TrajectoryEventBase, EventDataByType } from "@evolvekit/trajectory";
import { initAgentLearn } from "@evolvekit/store";
import {
  ATTACH_EVENTS,
  MARKER,
  attachClaude,
  claudeAttachStatus,
  detachClaude,
  hookCommand,
  isClaudeHookPayload,
  mapClaudeHook,
  settingsPathFor,
} from "./index.js";
import { FIXTURES, fixtureLines, tmp } from "../../../../tests/helpers.js";

const allFixtures = readdirSync(FIXTURES)
  .filter((f) => f.endsWith(".jsonl"))
  .map((f) => f.replace(/\.jsonl$/, ""));

describe("claude adapter contract", () => {
  it.each(allFixtures)("maps every payload in %s to a valid observation", (name) => {
    for (const line of fixtureLines(name)) {
      const p = JSON.parse(line);
      expect(isClaudeHookPayload(p)).toBe(true);
      const o = mapClaudeHook(p)!;
      expect(TrajectoryEventBase.shape.type.safeParse(o.type).success).toBe(true);
      expect(EventDataByType[o.type].safeParse(o.data).success).toBe(true);
      expect(JSON.stringify(o)).not.toContain("transcript_path");
      expect(JSON.stringify(o)).not.toContain(".claude/projects");
    }
  });
  it("maps failures with exit codes and keeps call ids for joining", () => {
    const o = mapClaudeHook({
      hook_event_name: "PostToolUseFailure",
      session_id: "s",
      tool_name: "Bash",
      tool_use_id: "t",
      error: "Exit code 2\nboom",
      duration_ms: 5,
    })!;
    expect(o).toMatchObject({ type: "tool.result", data: { ok: false, exitCode: 2, toolCallId: "t", durationMs: 5 } });
    expect(
      mapClaudeHook({
        hook_event_name: "PostToolUse",
        session_id: "s",
        tool_name: "Bash",
        tool_response: { interrupted: true },
      })!.data["ok"],
    ).toBe(false);
    expect(mapClaudeHook({ hook_event_name: "BrandNewEvent", session_id: "s" })!).toMatchObject({
      type: "host.notice",
      data: { raw: "BrandNewEvent" },
    });
  });
  it("attaches reversibly, preserving user hooks and settings", () => {
    const t = tmp();
    initAgentLearn(t.dir);
    mkdirSync(join(t.dir, ".claude"));
    const user = {
      model: "opus",
      hooks: { PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: "./guard.sh" }] }] },
    };
    writeFileSync(settingsPathFor(t.dir), JSON.stringify(user));
    const cmd = hookCommand("/usr/bin/node", "/x/bin.js");
    attachClaude(t.dir, cmd);
    attachClaude(t.dir, cmd); // idempotent
    const s = JSON.parse(readFileSync(settingsPathFor(t.dir), "utf8"));
    expect(claudeAttachStatus(t.dir).hookCount).toBe(ATTACH_EVENTS.length);
    expect(s.model).toBe("opus");
    expect(s.hooks.PreToolUse[0].hooks[0].command).toBe("./guard.sh");
    expect(cmd).toContain(MARKER);
    detachClaude(t.dir);
    expect(JSON.parse(readFileSync(settingsPathFor(t.dir), "utf8"))).toEqual(user);
    expect(readdirSync(join(t.dir, ".agentlearn/backups"))).toHaveLength(1);
    t.cleanup();
  });
  it("removes the settings file on detach if attach created it", () => {
    const t = tmp();
    initAgentLearn(t.dir);
    attachClaude(t.dir, hookCommand("/n", "/b"));
    expect(existsSync(settingsPathFor(t.dir))).toBe(true);
    expect(detachClaude(t.dir).removedFile).toBe(true);
    expect(existsSync(settingsPathFor(t.dir))).toBe(false);
    expect(existsSync(join(t.dir, ".claude"))).toBe(false);
    t.cleanup();
  });
});

describe("attach robustness (review findings)", () => {
  it("tolerates malformed user hook groups and keeps them untouched", () => {
    const t = tmp();
    initAgentLearn(t.dir);
    mkdirSync(join(t.dir, ".claude"));
    const user = { hooks: { Stop: [{ matcher: "" }, { hooks: [] }] } };
    writeFileSync(settingsPathFor(t.dir), JSON.stringify(user));
    attachClaude(t.dir, hookCommand("/n", "/b"));
    detachClaude(t.dir);
    expect(JSON.parse(readFileSync(settingsPathFor(t.dir), "utf8"))).toEqual(user);
    t.cleanup();
  });
});
