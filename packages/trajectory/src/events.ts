import { z } from "zod";
import { SCHEMA_VERSION } from "@evolvekit/protocol";

/**
 * Trajectory events record only externally visible behaviour:
 * prompts the user typed, tool calls + results, final assistant messages,
 * and lifecycle boundaries. Model reasoning / chain-of-thought is never a field.
 */
export const EVENT_TYPES = [
  "session.start",
  "session.end",
  "user.prompt",
  "tool.call",
  "tool.result",
  "agent.stop",
  "subagent.stop",
  "context.compact",
  "host.notice",
] as const;
export const EventType = z.enum(EVENT_TYPES);
export type EventType = z.infer<typeof EventType>;

const SessionStartData = z.object({ reason: z.string().optional(), model: z.string().optional() });
const SessionEndData = z.object({ reason: z.string().optional() });
const UserPromptData = z.object({ text: z.string() });
const ToolCallData = z.object({
  toolName: z.string(),
  toolCallId: z.string().optional(),
  input: z.unknown(),
});
const ToolResultData = z.object({
  toolName: z.string(),
  toolCallId: z.string().optional(),
  ok: z.boolean(),
  output: z.unknown().optional(),
  error: z.string().optional(),
  exitCode: z.number().int().optional(),
  /** "host" = the host reported success/failure; "inferred" = the host gives no exit status (e.g. Codex Bash), so `ok` is a default. */
  okSource: z.enum(["host", "inferred"]).optional(),
  durationMs: z.number().nonnegative().optional(),
});
const AgentStopData = z.object({ lastMessage: z.string().optional() });
const NoticeData = z.object({ message: z.string().optional(), raw: z.string().optional() });

export const EventDataByType = {
  "session.start": SessionStartData,
  "session.end": SessionEndData,
  "user.prompt": UserPromptData,
  "tool.call": ToolCallData,
  "tool.result": ToolResultData,
  "agent.stop": AgentStopData,
  "subagent.stop": AgentStopData,
  "context.compact": NoticeData,
  "host.notice": NoticeData,
} as const satisfies Record<EventType, z.ZodTypeAny>;

export type EventData<T extends EventType> = z.infer<(typeof EventDataByType)[T]>;

export const Redaction = z.object({ rule: z.string(), count: z.number().int().positive() });

export const TrajectoryEventBase = z.object({
  schemaVersion: z.literal(SCHEMA_VERSION),
  id: z.string().regex(/^evt_[0-9a-z]+$/),
  sessionId: z.string().regex(/^ses_[0-9a-f]+$/),
  seq: z.number().int().nonnegative(),
  ts: z.string().datetime(),
  host: z.object({ name: z.string(), version: z.string().optional() }),
  source: z.object({
    hostSessionId: z.string(),
    hostEvent: z.string(),
    /** e.g. the host's prompt/turn id, for grouping events into turns. */
    turnId: z.string().optional(),
  }),
  cwd: z.string().optional(),
  type: EventType,
  data: z.record(z.unknown()),
  redactions: z.array(Redaction).default([]),
});

/** Validates the envelope and the type-specific payload. */
export const TrajectoryEvent = TrajectoryEventBase.superRefine((e, ctx) => {
  const r = EventDataByType[e.type].safeParse(e.data);
  if (!r.success) {
    for (const issue of r.error.issues) ctx.addIssue({ ...issue, path: ["data", ...issue.path] });
  }
});
export type TrajectoryEvent = z.infer<typeof TrajectoryEventBase>;

/** What an adapter hands to the Observer: no ids/seq/schemaVersion yet. */
export interface RawObservation {
  host: { name: string; version?: string };
  hostSessionId: string;
  hostEvent: string;
  turnId?: string;
  cwd?: string;
  ts?: string;
  type: EventType;
  data: Record<string, unknown>;
  /** Used only for privacy filtering (e.g. the call input of a tool result); never persisted. */
  filterContext?: { input?: unknown };
}

/** OpenTelemetry GenAI semconv mapping (development-stability attributes). */
export function toOtelAttributes(e: TrajectoryEvent): Record<string, string | number | boolean> {
  const a: Record<string, string | number | boolean> = {
    "gen_ai.conversation.id": e.sessionId,
    "evolvekit.event.type": e.type,
    "evolvekit.host.name": e.host.name,
  };
  if (e.type === "tool.call" || e.type === "tool.result") {
    a["gen_ai.operation.name"] = "execute_tool";
    const d = e.data as { toolName?: string; toolCallId?: string; ok?: boolean };
    if (d.toolName) a["gen_ai.tool.name"] = d.toolName;
    if (d.toolCallId) a["gen_ai.tool.call.id"] = d.toolCallId;
    if (typeof d.ok === "boolean") a["evolvekit.tool.ok"] = d.ok;
  } else if (e.type === "session.start" || e.type === "user.prompt") {
    a["gen_ai.operation.name"] = "invoke_agent";
  }
  return a;
}
