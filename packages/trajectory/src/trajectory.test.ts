import { describe, expect, it } from "vitest";
import { TrajectoryEvent, sessionIdFor, sortableId, toOtelAttributes } from "./index.js";

const base = {
  schemaVersion: "0.1",
  id: sortableId("evt"),
  sessionId: sessionIdFor("claude-code", "abc"),
  seq: 0,
  ts: "2026-10-27T00:00:00.000Z",
  host: { name: "claude-code" },
  source: { hostSessionId: "abc", hostEvent: "PostToolUse" },
  redactions: [],
};

describe("trajectory schema", () => {
  it("validates type-specific payloads", () => {
    expect(
      TrajectoryEvent.safeParse({ ...base, type: "tool.result", data: { toolName: "Bash", ok: true } }).success,
    ).toBe(true);
    const bad = TrajectoryEvent.safeParse({ ...base, type: "tool.result", data: { toolName: "Bash" } });
    expect(bad.success).toBe(false);
    expect(bad.error?.issues[0]?.path).toEqual(["data", "ok"]);
  });
  it("has no field for model reasoning", () => {
    const r = TrajectoryEvent.parse({ ...base, type: "agent.stop", data: { lastMessage: "done" }, thinking: "secret" });
    expect(r).not.toHaveProperty("thinking");
  });
  it("produces deterministic session ids and time-sortable event ids", () => {
    expect(sessionIdFor("claude-code", "abc")).toBe(sessionIdFor("claude-code", "abc"));
    expect(sessionIdFor("claude-code", "abc")).not.toBe(sessionIdFor("codex", "abc"));
    const a = sortableId("evt", 1_000);
    const b = sortableId("evt", 2_000);
    expect(a < b).toBe(true);
    expect(a).toMatch(/^evt_[0-9a-z]{26}$/);
  });
  it("maps tool events to OpenTelemetry GenAI attributes", () => {
    const e = TrajectoryEvent.parse({
      ...base,
      type: "tool.call",
      data: { toolName: "Bash", toolCallId: "t1", input: {} },
    });
    expect(toOtelAttributes(e)).toMatchObject({
      "gen_ai.operation.name": "execute_tool",
      "gen_ai.tool.name": "Bash",
      "gen_ai.tool.call.id": "t1",
    });
  });
});
