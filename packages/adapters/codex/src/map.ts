import type { RawObservation } from "@evolvekit/trajectory";

export const HOST = "codex";

/**
 * Subset of the Codex hook stdin payload we rely on. Verified against codex-cli 0.164.0 by capturing real
 * payloads from a live Codex run (see fixtures/codex/ and docs/integrations/codex.md).
 */
export interface CodexHookPayload {
  hook_event_name: string;
  session_id: string;
  turn_id?: string;
  cwd?: string;
  /** Path to Codex's rollout transcript. Deliberately NEVER read: it can contain model reasoning. */
  transcript_path?: string;
  model?: string;
  permission_mode?: string;
  /** SessionStart: startup | resume | clear. */
  source?: string;
  prompt?: string;
  tool_name?: string;
  tool_use_id?: string;
  tool_input?: unknown;
  /** Codex gives the command's combined output as a plain string: no exit code, no ok flag. */
  tool_response?: unknown;
  last_assistant_message?: string;
  stop_hook_active?: boolean;
  [k: string]: unknown;
}

export function isCodexHookPayload(x: unknown): x is CodexHookPayload {
  return (
    !!x &&
    typeof x === "object" &&
    typeof (x as CodexHookPayload).hook_event_name === "string" &&
    typeof (x as CodexHookPayload).session_id === "string"
  );
}

/**
 * Maps one Codex hook payload to a host-neutral observation, or null for events we don't record.
 *
 * Codex has NO failure hook and its PostToolUse carries no exit status, so every tool.result is
 * `ok: true` with `okSource: "inferred"`. Reflex then reads the output text to detect failures
 * (see packages/reflex/src/semantic.ts); that path is lower-confidence by design.
 */
export function mapCodexHook(p: CodexHookPayload, hostVersion?: string): RawObservation | null {
  const base = {
    host: hostVersion ? { name: HOST, version: hostVersion } : { name: HOST },
    hostSessionId: p.session_id,
    hostEvent: p.hook_event_name,
    ...(p.turn_id ? { turnId: p.turn_id } : {}),
    ...(p.cwd ? { cwd: p.cwd } : {}),
  };
  switch (p.hook_event_name) {
    case "SessionStart":
      return { ...base, type: "session.start", data: { reason: p.source, model: p.model } };
    case "UserPromptSubmit":
      return { ...base, type: "user.prompt", data: { text: p.prompt ?? "" } };
    case "PreToolUse":
      return {
        ...base,
        type: "tool.call",
        data: { toolName: p.tool_name ?? "unknown", toolCallId: p.tool_use_id, input: asObject(p.tool_input) },
      };
    case "PostToolUse":
      return {
        ...base,
        type: "tool.result",
        data: {
          toolName: p.tool_name ?? "unknown",
          toolCallId: p.tool_use_id,
          ok: true,
          okSource: "inferred",
          output: p.tool_response,
        },
        filterContext: { input: asObject(p.tool_input) },
      };
    case "Stop":
      return { ...base, type: "agent.stop", data: { lastMessage: p.last_assistant_message } };
    default:
      return { ...base, type: "host.notice", data: { raw: p.hook_event_name } };
  }
}

function asObject(v: unknown): Record<string, unknown> {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : { value: v };
}
