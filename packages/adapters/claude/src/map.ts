import type { RawObservation } from "@evolvekit/trajectory";

export const HOST = "claude-code";

/** Subset of the Claude Code hook stdin payload we rely on (verified against CLI 2.1.301). */
export interface ClaudeHookPayload {
  hook_event_name: string;
  session_id: string;
  cwd?: string;
  prompt_id?: string;
  /** Path to the full transcript. Deliberately NEVER read: it can contain model reasoning. */
  transcript_path?: string;
  source?: string;
  reason?: string;
  model?: string;
  prompt?: string;
  tool_name?: string;
  tool_use_id?: string;
  tool_input?: unknown;
  tool_response?: unknown;
  error?: string;
  duration_ms?: number;
  is_interrupt?: boolean;
  last_assistant_message?: string;
  message?: string;
  trigger?: string;
  [k: string]: unknown;
}

export function isClaudeHookPayload(x: unknown): x is ClaudeHookPayload {
  return (
    !!x &&
    typeof x === "object" &&
    typeof (x as ClaudeHookPayload).hook_event_name === "string" &&
    typeof (x as ClaudeHookPayload).session_id === "string"
  );
}

function exitCodeFrom(s: string | undefined): number | undefined {
  const m = s?.match(/Exit code (\d+)/);
  return m ? Number(m[1]) : undefined;
}

/** Maps one hook payload to a host-neutral observation. Returns null for events we don't record. */
export function mapClaudeHook(p: ClaudeHookPayload, hostVersion?: string): RawObservation | null {
  const base = {
    host: hostVersion ? { name: HOST, version: hostVersion } : { name: HOST },
    hostSessionId: p.session_id,
    hostEvent: p.hook_event_name,
    ...(p.prompt_id ? { turnId: p.prompt_id } : {}),
    ...(p.cwd ? { cwd: p.cwd } : {}),
  };
  const dur = typeof p.duration_ms === "number" ? { durationMs: p.duration_ms } : {};
  switch (p.hook_event_name) {
    case "SessionStart":
      return { ...base, type: "session.start", data: { reason: p.source, model: p.model } };
    case "SessionEnd":
      return { ...base, type: "session.end", data: { reason: p.reason } };
    case "UserPromptSubmit":
      return { ...base, type: "user.prompt", data: { text: p.prompt ?? "" } };
    case "PreToolUse":
      return {
        ...base,
        type: "tool.call",
        data: { toolName: p.tool_name ?? "unknown", toolCallId: p.tool_use_id, input: p.tool_input },
      };
    case "PostToolUse": {
      const r = p.tool_response as { interrupted?: boolean; is_error?: boolean } | undefined;
      const ok = !(r && typeof r === "object" && (r.interrupted === true || r.is_error === true));
      return {
        ...base,
        type: "tool.result",
        data: { toolName: p.tool_name ?? "unknown", toolCallId: p.tool_use_id, ok, output: p.tool_response, ...dur },
        filterContext: { input: p.tool_input },
      };
    }
    case "PostToolUseFailure": {
      const code = exitCodeFrom(p.error);
      return {
        ...base,
        type: "tool.result",
        data: {
          toolName: p.tool_name ?? "unknown",
          toolCallId: p.tool_use_id,
          ok: false,
          error: p.error ?? (p.is_interrupt ? "interrupted" : "failed"),
          ...(code !== undefined ? { exitCode: code } : {}),
          ...dur,
        },
        filterContext: { input: p.tool_input },
      };
    }
    case "Stop":
      return { ...base, type: "agent.stop", data: { lastMessage: p.last_assistant_message } };
    case "SubagentStop":
      return { ...base, type: "subagent.stop", data: { lastMessage: p.last_assistant_message } };
    case "PreCompact":
    case "PostCompact":
      return { ...base, type: "context.compact", data: { message: p.trigger } };
    case "Notification":
      return { ...base, type: "host.notice", data: { message: p.message } };
    default:
      return { ...base, type: "host.notice", data: { raw: p.hook_event_name } };
  }
}
