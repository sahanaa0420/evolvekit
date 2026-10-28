import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { dirname, join } from "node:path";
import { AGENTLEARN_DIR } from "@evolvekit/protocol";
import { Redactor, type TrajectoryEvent } from "@evolvekit/trajectory";
import { Meter } from "./meter.js";
import { orgDir } from "./layout.js";

/**
 * Run traces (ADR-0013): a normalised, redacted, append-only JSONL timeline of what an agent visibly did.
 *
 * What a trace holds is only what the host *emitted*: the task, the assistant's visible text, any thinking text the
 * host chose to stream (a summary, or nothing), tool calls and their results, and the metering we computed. It never
 * tries to recover hidden reasoning. Everything is redacted BEFORE it is written; the read side re-reads files that are
 * already redacted (the audit log, approvals, the board log) and never sees raw values.
 */

export const TRACE_KINDS = [
  "prompt",
  "text",
  "thinking",
  "tool_call",
  "tool_result",
  "decision",
  "approval",
  "skill",
  "diff",
  "handoff",
  "review",
  "curation",
  "evolution",
  "usage",
  "status",
  "result",
] as const;
export type TraceKind = (typeof TRACE_KINDS)[number];

export interface TraceUsage {
  usd?: number;
  /** `actual` = the host's own final cost; `estimated` = computed from token usage and list prices. */
  kind?: "actual" | "estimated";
  messages?: number;
  inputTokens?: number;
  outputTokens?: number;
  cacheRead?: number;
  cacheWrite?: number;
}

export interface TraceDiff {
  op: "edit" | "write" | "change";
  hunks: { old?: string; new?: string }[];
}

export interface TraceEvent {
  v: 1;
  /** Stable content id (assigned at read), so a stream can be de-duplicated on reconnect. */
  id?: string;
  /** Position in the merged timeline (assigned at read). */
  seq?: number;
  ts: string;
  kind: TraceKind;
  /** One line shown in the timeline. */
  title: string;
  agent?: string;
  role?: string;
  /** Body: prompt, message, thinking or tool output. */
  text?: string;
  tool?: string;
  callId?: string;
  input?: unknown;
  ok?: boolean;
  // decision
  effect?: string;
  rule?: string;
  reason?: string;
  resource?: string;
  // approval
  approvalId?: string;
  approvalClass?: string;
  status?: string;
  by?: string;
  note?: string;
  waitedMs?: number;
  // skill / diff
  skill?: string;
  file?: string;
  diff?: TraceDiff;
  // handoff
  task?: string;
  from?: string;
  branch?: string;
  event?: string;
  // usage / result
  usage?: TraceUsage;
  /** Free-form extras (init details, result stats). */
  data?: Record<string, unknown>;
}

export interface TraceRef {
  kind: "org" | "session";
  /** `org/agent` or the session id. */
  id: string;
}

// ── redaction + persistence ────────────────────────────────────────────────────────────────────────────

const redactor = new Redactor({ maxFieldChars: 6_000 });
const MAX_LINE = 40_000;
const clip = (s: string, n: number): string => (s.length > n ? s.slice(0, n) + `…[+${s.length - n} chars]` : s);

export const tracingEnabled = (): boolean => process.env["EVOLVEKIT_TRACE"] !== "0";
const thinkingEnabled = (): boolean => process.env["EVOLVEKIT_TRACE_THINKING"] !== "0";

export const tracesDir = (root: string): string => join(root, AGENTLEARN_DIR, "traces");
export const orgTraceFile = (root: string, org: string, agent: string): string =>
  join(orgDir(root, org), "traces", `${agent}.jsonl`);
export const sessionTraceFile = (root: string, sessionId: string): string =>
  join(tracesDir(root), "sessions", `${sessionId}.jsonl`);

/** Redacts one event and bounds its size. Pure; the only door a trace line goes through before it touches disk. */
export function sanitizeEvent(ev: TraceEvent): TraceEvent {
  const out = redactor.redactValue(ev) as TraceEvent;
  let line = JSON.stringify(out);
  if (line.length > MAX_LINE) {
    if (typeof out.text === "string") out.text = clip(out.text, 8_000);
    if (out.input !== undefined) {
      const raw = JSON.stringify(out.input) ?? "";
      out.input = raw.length > 4_000 ? { _truncated: true, preview: clip(raw, 4_000) } : out.input;
    }
    if (out.diff) out.diff = { ...out.diff, hunks: out.diff.hunks.slice(0, 20).map((h) => clipHunk(h, 2_000)) };
    line = JSON.stringify(out);
    if (line.length > MAX_LINE) {
      delete out.input;
      delete out.data;
      out.text = clip(out.text ?? "", 2_000);
    }
  }
  return out;
}
const clipHunk = (h: { old?: string; new?: string }, n: number) => ({
  ...(h.old !== undefined ? { old: clip(h.old, n) } : {}),
  ...(h.new !== undefined ? { new: clip(h.new, n) } : {}),
});

/** Appends redacted events to a trace file. Never throws: a failing trace must not break the agent it describes. */
export function appendTraceFile(file: string, events: TraceEvent[]): void {
  if (!tracingEnabled() || events.length === 0) return;
  try {
    mkdirSync(dirname(file), { recursive: true });
    appendFileSync(file, events.map((e) => JSON.stringify(sanitizeEvent(e)) + "\n").join(""), { mode: 0o600 });
  } catch {
    /* tracing is best-effort */
  }
}

/** Replaces a trace file with the given events (used to persist a derived session trace). */
export function writeTraceFile(file: string, events: TraceEvent[]): void {
  try {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, events.map((e) => JSON.stringify(sanitizeEvent(e)) + "\n").join(""), { mode: 0o600 });
  } catch {
    /* best-effort */
  }
}

export const eventId = (e: TraceEvent): string => {
  const { id: _id, seq: _seq, ...rest } = e;
  return createHash("sha1").update(JSON.stringify(rest)).digest("hex").slice(0, 16);
};

// ── tool call → skill / diff events ────────────────────────────────────────────────────────────────────

const str = (v: unknown): string | undefined => (typeof v === "string" ? v : undefined);
const obj = (v: unknown): Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : {};

export function oneLine(s: string, n = 100): string {
  const t = s.replace(/\s+/g, " ").trim();
  return t.length > n ? t.slice(0, n - 1) + "…" : t;
}

/** A short human title for a tool call. */
export function toolTitle(tool: string, input: unknown): string {
  const i = obj(input);
  const arg =
    str(i["command"]) ??
    str(i["file_path"]) ??
    str(i["path"]) ??
    str(i["pattern"]) ??
    str(i["url"]) ??
    str(i["query"]) ??
    str(i["skill"]) ??
    str(i["description"]) ??
    str(i["prompt"]);
  return arg ? `${tool}  ${oneLine(arg, 110)}` : tool;
}

/** The skill and diff events a tool call implies (file edits, skill loads). */
export function callEffects(
  tool: string,
  input: unknown,
  ctx: { ts: string; callId?: string; agent?: string; role?: string },
): TraceEvent[] {
  const i = obj(input);
  const base = {
    v: 1 as const,
    ts: ctx.ts,
    ...(ctx.callId ? { callId: ctx.callId } : {}),
    ...(ctx.agent ? { agent: ctx.agent } : {}),
    ...(ctx.role ? { role: ctx.role } : {}),
    tool,
  };
  const out: TraceEvent[] = [];
  if (tool === "Skill") {
    const name = str(i["skill"]) ?? str(i["name"]) ?? str(i["command"]);
    if (name) out.push({ ...base, kind: "skill", title: `Skill consulted: ${name}`, skill: name });
  }
  const file = str(i["file_path"]) ?? str(i["notebook_path"]) ?? str(i["path"]);
  if (tool === "Edit" && file)
    out.push({
      ...base,
      kind: "diff",
      title: `Edit ${file}`,
      file,
      diff: { op: "edit", hunks: [{ old: str(i["old_string"]) ?? "", new: str(i["new_string"]) ?? "" }] },
    });
  else if (tool === "MultiEdit" && file && Array.isArray(i["edits"]))
    out.push({
      ...base,
      kind: "diff",
      title: `Edit ${file} (${i["edits"].length} changes)`,
      file,
      diff: {
        op: "edit",
        hunks: (i["edits"] as unknown[]).slice(0, 20).map((e) => ({
          old: str(obj(e)["old_string"]) ?? "",
          new: str(obj(e)["new_string"]) ?? "",
        })),
      },
    });
  else if (tool === "Write" && file)
    out.push({
      ...base,
      kind: "diff",
      title: `Write ${file}`,
      file,
      diff: { op: "write", hunks: [{ new: str(i["content"]) ?? "" }] },
    });
  else if (tool === "NotebookEdit" && file)
    out.push({
      ...base,
      kind: "diff",
      title: `Edit notebook ${file}`,
      file,
      diff: { op: "edit", hunks: [{ new: str(i["new_source"]) ?? "" }] },
    });
  return out;
}

// ── Claude stream-json → trace ─────────────────────────────────────────────────────────────────────────

export interface TraceCtx {
  agent?: string;
  role?: string;
  host?: "claude" | "codex";
}

/**
 * Converts a host's stream into trace events, one parsed line at a time. Stateful (it pairs tool results with their
 * calls, de-duplicates the host's repeated assistant blocks, and meters cost), so the live runner and the legacy
 * rebuild from an old run log produce the same trace.
 */
export class StreamTracer {
  private readonly meter = new Meter();
  private readonly tools = new Map<string, string>();
  private readonly seen = new Set<string>();
  private lastUsd = -1;
  constructor(private readonly ctx: TraceCtx = {}) {}

  private base(ts: string) {
    return {
      v: 1 as const,
      ts,
      ...(this.ctx.agent ? { agent: this.ctx.agent } : {}),
      ...(this.ctx.role ? { role: this.ctx.role } : {}),
    };
  }

  convert(j: Record<string, unknown>, ts: string): TraceEvent[] {
    if (this.ctx.host === "codex") return this.codex(j, ts);
    switch (j["type"]) {
      case "system":
        return j["subtype"] === "init" ? [this.init(j, ts)] : [];
      case "assistant":
        return this.assistant(j, ts);
      case "user":
        return this.user(j, ts);
      case "result":
        return [this.result(j, ts)];
      default:
        return [];
    }
  }

  private init(j: Record<string, unknown>, ts: string): TraceEvent {
    const tools = Array.isArray(j["tools"]) ? (j["tools"] as unknown[]).filter((t) => typeof t === "string") : [];
    const skills = Array.isArray(j["skills"]) ? (j["skills"] as unknown[]).filter((t) => typeof t === "string") : [];
    const mcp = Array.isArray(j["mcp_servers"])
      ? (j["mcp_servers"] as unknown[]).map((m) => str(obj(m)["name"])).filter(Boolean)
      : [];
    return {
      ...this.base(ts),
      kind: "status",
      title: `Session started · ${str(j["model"]) ?? "model unknown"}`,
      data: {
        model: j["model"],
        sessionId: j["session_id"],
        permissionMode: j["permissionMode"],
        tools,
        skillsAvailable: skills,
        mcpServers: mcp,
      },
    };
  }

  private assistant(j: Record<string, unknown>, ts: string): TraceEvent[] {
    const m = obj(j["message"]);
    const mid = str(m["id"]) ?? "";
    const out: TraceEvent[] = [];
    const blocks = Array.isArray(m["content"]) ? (m["content"] as unknown[]) : [];
    for (const raw of blocks) {
      const b = obj(raw);
      switch (b["type"]) {
        case "text": {
          const text = str(b["text"]);
          if (!text?.trim() || this.dup(`${mid}:t:${text}`)) break;
          out.push({ ...this.base(ts), kind: "text", title: oneLine(text, 120), text });
          break;
        }
        case "thinking":
        case "redacted_thinking": {
          // Only what the host emitted. An empty or redacted block is shown as such, never reconstructed.
          const t = str(b["thinking"]) ?? "";
          if (this.dup(`${mid}:k:${t}:${str(b["signature"]) ?? ""}`)) break;
          const readable = t.trim().length > 0 && b["type"] === "thinking" && thinkingEnabled();
          out.push({
            ...this.base(ts),
            kind: "thinking",
            title: readable ? oneLine(t, 120) : "Thinking (no readable text emitted by the host)",
            ...(readable ? { text: t } : {}),
            data: { emitted: readable, blockType: b["type"] },
          });
          break;
        }
        case "tool_use": {
          const id = str(b["id"]);
          const tool = str(b["name"]) ?? "tool";
          if (id) {
            if (this.dup(`use:${id}`)) break;
            this.tools.set(id, tool);
          }
          const ctx = { ts, ...(id ? { callId: id } : {}), ...this.ctxId() };
          out.push({
            ...this.base(ts),
            kind: "tool_call",
            title: toolTitle(tool, b["input"]),
            tool,
            ...(id ? { callId: id } : {}),
            input: b["input"],
          });
          out.push(...callEffects(tool, b["input"], ctx));
          break;
        }
      }
    }
    if (this.meter.add(j)) {
      const usd = this.meter.usd;
      if (usd !== this.lastUsd) {
        this.lastUsd = usd;
        out.push(this.usage(ts, "estimated"));
      }
    }
    return out;
  }

  private ctxId() {
    return { ...(this.ctx.agent ? { agent: this.ctx.agent } : {}), ...(this.ctx.role ? { role: this.ctx.role } : {}) };
  }

  private usage(ts: string, kind: "actual" | "estimated"): TraceEvent {
    const t = this.meter.tokens;
    const usd = this.meter.usd;
    return {
      ...this.base(ts),
      kind: "usage",
      title: `Metering · ${usd.toFixed(4)} USD (estimate)`,
      usage: {
        usd,
        kind,
        messages: this.meter.messages,
        inputTokens: t.input,
        outputTokens: t.output,
        cacheRead: t.cacheRead,
        cacheWrite: t.cacheWrite,
      },
    };
  }

  private user(j: Record<string, unknown>, ts: string): TraceEvent[] {
    const content = obj(j["message"])["content"];
    if (!Array.isArray(content)) return [];
    const out: TraceEvent[] = [];
    for (const raw of content) {
      const b = obj(raw);
      if (b["type"] !== "tool_result") continue;
      const callId = str(b["tool_use_id"]);
      if (callId && this.dup(`res:${callId}`)) continue;
      const tool = (callId && this.tools.get(callId)) || "tool";
      const body = b["content"];
      const text = Array.isArray(body)
        ? body.map((x) => str(obj(x)["text"]) ?? "").join("\n")
        : (str(body) ?? JSON.stringify(body ?? ""));
      const ok = b["is_error"] !== true;
      out.push({
        ...this.base(ts),
        kind: "tool_result",
        title: `${tool} ${ok ? "ok" : "FAILED"}${text ? " · " + oneLine(text, 90) : ""}`,
        tool,
        ...(callId ? { callId } : {}),
        ok,
        text,
      });
    }
    return out;
  }

  private result(j: Record<string, unknown>, ts: string): TraceEvent {
    const cost = typeof j["total_cost_usd"] === "number" ? j["total_cost_usd"] : undefined;
    const sub = str(j["subtype"]) ?? "result";
    const u = obj(j["usage"]);
    const num = (v: unknown) => (typeof v === "number" ? v : undefined);
    return {
      ...this.base(ts),
      kind: "result",
      title: `Finished · ${sub}${cost !== undefined ? ` · $${cost.toFixed(4)} actual` : ""}${
        typeof j["num_turns"] === "number" ? ` · ${j["num_turns"]} turns` : ""
      }`,
      ok: j["is_error"] !== true,
      ...(str(j["result"]) ? { text: str(j["result"]) as string } : {}),
      usage: {
        ...(cost !== undefined ? { usd: cost, kind: "actual" as const } : {}),
        ...(num(u["input_tokens"]) !== undefined ? { inputTokens: num(u["input_tokens"]) as number } : {}),
        ...(num(u["output_tokens"]) !== undefined ? { outputTokens: num(u["output_tokens"]) as number } : {}),
        ...(num(u["cache_read_input_tokens"]) !== undefined
          ? { cacheRead: num(u["cache_read_input_tokens"]) as number }
          : {}),
      },
      data: { subtype: sub, turns: j["num_turns"], durationMs: j["duration_ms"], apiMs: j["duration_api_ms"] },
    };
  }

  /** Codex `exec --json`: agent messages, reasoning summaries, commands, file changes, turn usage. */
  private codex(j: Record<string, unknown>, ts: string): TraceEvent[] {
    const type = str(j["type"]);
    const item = obj(j["item"]);
    const it = str(item["type"]);
    const id = str(item["id"]);
    if (type === "item.completed") {
      if (it === "agent_message" && str(item["text"]))
        return [
          {
            ...this.base(ts),
            kind: "text",
            title: oneLine(str(item["text"]) as string, 120),
            text: str(item["text"]) as string,
          },
        ];
      if (it === "reasoning") {
        const t = str(item["text"]) ?? "";
        const readable = t.trim().length > 0 && thinkingEnabled();
        return [
          {
            ...this.base(ts),
            kind: "thinking",
            title: readable ? oneLine(t, 120) : "Reasoning (no readable summary emitted by the host)",
            ...(readable ? { text: t } : {}),
            data: { emitted: readable },
          },
        ];
      }
      if (it === "command_execution") {
        const cmd = str(item["command"]) ?? "";
        const code = typeof item["exit_code"] === "number" ? item["exit_code"] : undefined;
        const ok = code === undefined || code === 0;
        return [
          {
            ...this.base(ts),
            kind: "tool_call",
            title: toolTitle("Bash", { command: cmd }),
            tool: "Bash",
            ...(id ? { callId: id } : {}),
            input: { command: cmd },
          },
          {
            ...this.base(ts),
            kind: "tool_result",
            title: `Bash ${ok ? "ok" : "FAILED"}${code !== undefined ? " exit=" + code : ""}`,
            tool: "Bash",
            ...(id ? { callId: id } : {}),
            ok,
            text: str(item["aggregated_output"]) ?? "",
          },
        ];
      }
      if (it === "file_change" && Array.isArray(item["changes"])) {
        return (item["changes"] as unknown[]).slice(0, 20).map((c) => ({
          ...this.base(ts),
          kind: "diff" as const,
          title: `${str(obj(c)["kind"]) ?? "change"} ${str(obj(c)["path"]) ?? ""}`,
          ...(id ? { callId: id } : {}),
          file: str(obj(c)["path"]) ?? "",
          diff: { op: "change" as const, hunks: [] },
        }));
      }
    }
    if (type === "turn.completed") {
      const u = obj(j["usage"]);
      const n = (v: unknown) => (typeof v === "number" ? v : 0);
      return [
        {
          ...this.base(ts),
          kind: "usage",
          title: "Turn completed (token usage; Codex reports tokens, not dollars)",
          usage: {
            inputTokens: n(u["input_tokens"]),
            outputTokens: n(u["output_tokens"]),
            cacheRead: n(u["cached_input_tokens"]),
          },
        },
      ];
    }
    if (type === "turn.failed" || type === "error")
      return [
        {
          ...this.base(ts),
          kind: "status",
          title: "Host reported an error",
          ok: false,
          text: JSON.stringify(j["error"] ?? j["message"] ?? ""),
        },
      ];
    return [];
  }

  private dup(key: string): boolean {
    if (this.seen.has(key)) return true;
    this.seen.add(key);
    return false;
  }
}

// ── single-agent sessions (hook-recorded trajectories) → trace ─────────────────────────────────────────

/**
 * Maps a recorded trajectory to a trace. Hooks record prompts, tool calls/results and final messages only, so a session
 * trace has no intermediate assistant text, thinking or token metering; that is stated in the UI, not invented.
 */
export function sessionTrace(events: TrajectoryEvent[]): TraceEvent[] {
  const out: TraceEvent[] = [];
  const tools = new Map<string, string>();
  for (const e of events) {
    const d = obj(e.data);
    const b = { v: 1 as const, ts: e.ts };
    switch (e.type) {
      case "session.start":
        out.push({
          ...b,
          kind: "status",
          title: `Session started${str(d["model"]) ? " · " + str(d["model"]) : ""}${str(d["reason"]) ? " (" + str(d["reason"]) + ")" : ""}`,
          data: { host: e.host.name, cwd: e.cwd },
        });
        break;
      case "user.prompt":
        out.push({ ...b, kind: "prompt", title: oneLine(str(d["text"]) ?? "", 120), text: str(d["text"]) ?? "" });
        break;
      case "tool.call": {
        const tool = str(d["toolName"]) ?? "tool";
        const callId = str(d["toolCallId"]) ?? e.id;
        tools.set(callId, tool);
        out.push({ ...b, kind: "tool_call", title: toolTitle(tool, d["input"]), tool, callId, input: d["input"] });
        out.push(...callEffects(tool, d["input"], { ts: e.ts, callId }));
        break;
      }
      case "tool.result": {
        const tool = str(d["toolName"]) ?? "tool";
        const callId = str(d["toolCallId"]);
        const ok = d["ok"] !== false;
        const outText =
          d["output"] === undefined
            ? (str(d["error"]) ?? "")
            : typeof d["output"] === "string"
              ? d["output"]
              : JSON.stringify(d["output"]);
        out.push({
          ...b,
          kind: "tool_result",
          title: `${tool} ${ok ? "ok" : "FAILED"}${typeof d["exitCode"] === "number" ? " exit=" + d["exitCode"] : ""}`,
          tool,
          ...(callId ? { callId } : {}),
          ok,
          text: outText,
          ...(typeof d["durationMs"] === "number" ? { data: { durationMs: d["durationMs"] } } : {}),
        });
        break;
      }
      case "agent.stop":
      case "subagent.stop": {
        const t = str(d["lastMessage"]) ?? "";
        out.push({
          ...b,
          kind: "text",
          title: `${e.type === "subagent.stop" ? "Subagent" : "Assistant"} final message · ${oneLine(t, 90)}`,
          text: t,
        });
        break;
      }
      case "session.end":
        out.push({
          ...b,
          kind: "status",
          title: `Session ended${str(d["reason"]) ? " (" + str(d["reason"]) + ")" : ""}`,
        });
        break;
      default:
        out.push({
          ...b,
          kind: "status",
          title: e.type + (str(d["message"]) ? ": " + oneLine(str(d["message"]) as string) : ""),
        });
    }
  }
  return out;
}

// ── filtering, summary ─────────────────────────────────────────────────────────────────────────────────

export interface TraceFilter {
  kinds?: string[];
  q?: string;
  tool?: string;
  onlyProblems?: boolean;
}

const haystack = (e: TraceEvent): string =>
  [
    e.title,
    e.text,
    e.tool,
    e.rule,
    e.reason,
    e.resource,
    e.skill,
    e.file,
    e.task,
    e.by,
    e.effect,
    e.input !== undefined ? JSON.stringify(e.input) : "",
  ]
    .filter(Boolean)
    .join("\n")
    .toLowerCase();

export function filterTrace(events: TraceEvent[], f: TraceFilter): TraceEvent[] {
  const kinds = f.kinds?.length ? new Set(f.kinds) : undefined;
  const q = f.q?.trim().toLowerCase();
  return events.filter((e) => {
    if (kinds && !kinds.has(e.kind)) return false;
    if (f.tool && e.tool !== f.tool) return false;
    if (
      f.onlyProblems &&
      !(
        e.ok === false ||
        e.effect === "deny" ||
        e.effect === "needs-approval" ||
        (e.kind === "approval" && e.status === "pending")
      )
    )
      return false;
    return !q || haystack(e).includes(q);
  });
}

export interface TraceSummary {
  events: number;
  byKind: Record<string, number>;
  tools: Record<string, { calls: number; errors: number }>;
  decisions: Record<string, number>;
  approvals: { requested: number; approved: number; rejected: number; pending: number; waitedMs: number };
  skills: string[];
  files: string[];
  startedAt?: string;
  endedAt?: string;
  durationMs?: number;
  /** Cumulative cost/token series for the chart. */
  series: { ts: string; usd?: number; inputTokens?: number; outputTokens?: number; kind?: string }[];
  finalUsd?: number;
  finalKind?: string;
}

export function summarize(events: TraceEvent[]): TraceSummary {
  const s: TraceSummary = {
    events: events.length,
    byKind: {},
    tools: {},
    decisions: {},
    approvals: { requested: 0, approved: 0, rejected: 0, pending: 0, waitedMs: 0 },
    skills: [],
    files: [],
    series: [],
  };
  const skills = new Set<string>();
  const files = new Set<string>();
  for (const e of events) {
    s.byKind[e.kind] = (s.byKind[e.kind] ?? 0) + 1;
    if (e.kind === "tool_call" && e.tool) (s.tools[e.tool] ??= { calls: 0, errors: 0 }).calls++;
    if (e.kind === "tool_result" && e.tool && e.ok === false) (s.tools[e.tool] ??= { calls: 0, errors: 0 }).errors++;
    if (e.kind === "decision" && e.effect) s.decisions[e.effect] = (s.decisions[e.effect] ?? 0) + 1;
    if (e.kind === "approval") {
      if (e.status === "pending") s.approvals.requested++;
      else if (e.status === "approved") s.approvals.approved++;
      else if (e.status === "rejected") s.approvals.rejected++;
      s.approvals.waitedMs += e.waitedMs ?? 0;
    }
    if (e.skill) skills.add(e.skill);
    if (e.kind === "diff" && e.file) files.add(e.file);
    if (e.usage?.usd !== undefined || e.usage?.inputTokens !== undefined)
      s.series.push({
        ts: e.ts,
        ...(e.usage.usd !== undefined ? { usd: e.usage.usd } : {}),
        ...(e.usage.inputTokens !== undefined ? { inputTokens: e.usage.inputTokens } : {}),
        ...(e.usage.outputTokens !== undefined ? { outputTokens: e.usage.outputTokens } : {}),
        ...(e.usage.kind ? { kind: e.usage.kind } : {}),
      });
    if (e.kind === "result" && e.usage?.usd !== undefined) {
      s.finalUsd = e.usage.usd;
      s.finalKind = e.usage.kind ?? "actual";
    }
  }
  // A pending approval that was later resolved is not pending any more.
  const resolved = new Set(
    events.filter((e) => e.kind === "approval" && e.status !== "pending").map((e) => e.approvalId),
  );
  s.approvals.pending = events.filter(
    (e) => e.kind === "approval" && e.status === "pending" && !resolved.has(e.approvalId),
  ).length;
  if (s.finalUsd === undefined) {
    const last = [...s.series].reverse().find((p) => p.usd !== undefined);
    if (last?.usd !== undefined) {
      s.finalUsd = last.usd;
      s.finalKind = "estimated";
    }
  }
  s.skills = [...skills];
  s.files = [...files];
  if (events.length) {
    s.startedAt = events[0]!.ts;
    s.endedAt = events[events.length - 1]!.ts;
    s.durationMs = Math.max(0, Date.parse(s.endedAt) - Date.parse(s.startedAt));
  }
  return s;
}

/** Persists a session's derived trace (rewritten only when it grew). Returns the file written. */
export function persistSessionTrace(root: string, sessionId: string, events: TraceEvent[]): string {
  const file = sessionTraceFile(root, sessionId);
  if (!tracingEnabled()) return file;
  let have = -1;
  try {
    have = readFileSync(file, "utf8").split("\n").filter(Boolean).length;
  } catch {
    /* none yet */
  }
  if (have !== events.length) writeTraceFile(file, events);
  return file;
}
