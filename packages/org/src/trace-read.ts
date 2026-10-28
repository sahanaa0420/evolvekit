import { existsSync, statSync } from "node:fs";
import { join } from "node:path";
import { listApprovals } from "./approvals.js";
import { getAgent, listAgents, type AgentRecord } from "./agents.js";
import { readAudit } from "./audit.js";
import { loadBoard, readBoardLog, type BoardEvent } from "./board.js";
import { readReviews } from "./critic.js";
import { readCuration } from "./curation.js";
import { describeChange, readEvolution } from "./supervisor.js";
import { now, paths, readJsonl } from "./layout.js";
import { redactText } from "./redact.js";
import { listOrgs } from "./orgs.js";
import {
  StreamTracer,
  appendTraceFile,
  eventId,
  oneLine,
  orgTraceFile,
  summarize,
  tracingEnabled,
  type TraceEvent,
  type TraceSummary,
} from "./trace.js";

/**
 * The live writer a host runner uses: converts each stream line into trace events and appends them, redacted, to the
 * agent's trace file. Best-effort; it never throws into the runner.
 */
export class TraceSink {
  private readonly tracer: StreamTracer;
  private readonly file: string;
  constructor(
    root: string,
    private readonly org: string,
    private readonly agent: string,
    private readonly role: string,
    host: "claude" | "codex" = "claude",
  ) {
    this.file = orgTraceFile(root, org, agent);
    this.tracer = new StreamTracer({ agent, role, host });
  }

  emit(events: Omit<TraceEvent, "v" | "ts" | "agent" | "role">[], ts = now()): void {
    appendTraceFile(
      this.file,
      events.map((e) => ({ v: 1 as const, ts, agent: this.agent, role: this.role, ...e }) as TraceEvent),
    );
  }

  /** One parsed host stream line. */
  line(j: Record<string, unknown>, ts = now()): void {
    if (!tracingEnabled()) return;
    try {
      appendTraceFile(this.file, this.tracer.convert(j, ts));
    } catch {
      /* best-effort */
    }
  }

  start(task: string, model: string, detail: string): void {
    this.emit([{ kind: "prompt", title: oneLine(task, 120), text: task }]);
    this.emit([
      {
        kind: "status",
        title: `Agent ${this.agent} (${this.role}) starting · ${model}`,
        text: detail,
        data: { org: this.org },
      },
    ]);
  }

  end(title: string, ok: boolean, data?: Record<string, unknown>): void {
    this.emit([{ kind: "status", title, ok, ...(data ? { data } : {}) }]);
  }
}

// ── read side: the persisted trace plus the logs that other processes write ───────────────────────────

const MAX_RUN_LINES = 20_000;

function legacyFromRunLog(root: string, org: string, a: AgentRecord): TraceEvent[] {
  const t = new StreamTracer({ agent: a.id, role: a.role, host: a.host ?? "claude" });
  const out: TraceEvent[] = [
    { v: 1, ts: a.startedAt, kind: "prompt", agent: a.id, role: a.role, title: oneLine(a.task, 120), text: a.task },
  ];
  const rows = readJsonl<Record<string, unknown>>(join(paths(root, org).runs, `${a.id}.jsonl`)).slice(0, MAX_RUN_LINES);
  for (const r of rows) out.push(...t.convert(r, typeof r["ts"] === "string" ? r["ts"] : a.startedAt));
  out.push({
    v: 1,
    ts: a.endedAt ?? a.startedAt,
    kind: "status",
    agent: a.id,
    role: a.role,
    title: `Run rebuilt from the run log (recorded before traces existed); thinking text and per-call links were not kept`,
    data: { legacy: true },
  });
  return out;
}

function decisionEvents(root: string, org: string, agent: string): TraceEvent[] {
  return readAudit(root, org, { agent }).map((r) => ({
    v: 1 as const,
    ts: r.ts,
    kind: "decision" as const,
    agent: r.agent,
    role: r.role,
    title: `${r.effect.toUpperCase()} · ${r.tool}${r.rule ? " · " + r.rule : r.approvalClass ? " · approval class: " + r.approvalClass : ""}`,
    tool: r.tool,
    effect: r.effect,
    ...(r.rule ? { rule: r.rule } : {}),
    reason: r.reason,
    resource: r.resource,
    ...(r.callId ? { callId: r.callId } : {}),
    ...(r.approvalId ? { approvalId: r.approvalId } : {}),
    ...(r.approvalClass ? { approvalClass: r.approvalClass } : {}),
    ...(r.waitedMs !== undefined ? { waitedMs: r.waitedMs } : {}),
  }));
}

function approvalEvents(root: string, org: string, agent: string): TraceEvent[] {
  const out: TraceEvent[] = [];
  for (const a of listApprovals(root, org).filter((x) => x.agent === agent)) {
    const b = {
      v: 1 as const,
      kind: "approval" as const,
      agent,
      role: a.role,
      tool: a.tool,
      approvalId: a.id,
      approvalClass: a.approvalClass,
      resource: a.resource,
    };
    out.push({
      ...b,
      ts: a.createdAt,
      status: "pending",
      title: `Waiting for a human: ${a.approvalClass} · ${a.id}`,
      reason: a.reason,
    });
    if (a.resolvedAt && a.status !== "pending") {
      out.push({
        ...b,
        ts: a.resolvedAt,
        status: a.status === "consumed" ? "approved" : a.status,
        title: `${a.status === "rejected" ? "Rejected" : a.status === "expired" ? "Expired" : "Approved"} by ${a.resolvedBy ?? "a human"} · ${a.id}`,
        ...(a.resolvedBy ? { by: a.resolvedBy } : {}),
        ...(a.note ? { note: redactText(a.note, 300) } : {}),
        waitedMs: Math.max(0, Date.parse(a.resolvedAt) - Date.parse(a.createdAt)),
      });
    }
  }
  return out;
}

/** "Resumed from / as" markers, derived from the two agent records (ADR-0014). */
function resumeEvents(a: AgentRecord): TraceEvent[] {
  const out: TraceEvent[] = [];
  if (a.resumedFrom)
    out.push({
      v: 1,
      ts: a.startedAt,
      kind: "status",
      agent: a.id,
      role: a.role,
      title: `Resumed run: continues ${a.resumedFrom} in the same sandbox, with its context and the human's decisions`,
      data: { resumedFrom: a.resumedFrom },
    });
  if (a.resumedBy)
    out.push({
      v: 1,
      ts: a.endedAt ?? a.startedAt,
      kind: "status",
      agent: a.id,
      role: a.role,
      title: `Run resumed as ${a.resumedBy}`,
      data: { resumedBy: a.resumedBy },
    });
  return out;
}

function boardEvents(root: string, org: string, agent: string): TraceEvent[] {
  let tasks: Record<string, string | undefined> = {};
  try {
    tasks = Object.fromEntries(loadBoard(root, org).tasks.map((t) => [t.id, t.agent]));
  } catch {
    return [];
  }
  const mine = (e: BoardEvent): boolean =>
    e.agent === agent || (e.task !== undefined && tasks[e.task] === agent) || e.by === `lead:${agent}`;
  return readBoardLog(root, org)
    .filter(mine)
    .map((e) => ({
      v: 1 as const,
      ts: e.ts,
      kind: "handoff" as const,
      agent,
      title: `Board · ${e.kind}${e.task ? " " + (e.from ? `${e.from} → ${e.task}` : e.task) : ""}`,
      event: e.kind,
      ...(e.task ? { task: e.task } : {}),
      ...(e.from ? { from: e.from } : {}),
      ...(e.branch ? { branch: e.branch } : {}),
      by: e.by,
      text: redactText(e.detail, 1_500),
    }));
}

/** Critic reviews of this agent's change, curation of its run, and supervisor events that cite it as evidence. */
function vceEvents(root: string, org: string, agent: string): TraceEvent[] {
  const out: TraceEvent[] = [];
  for (const r of readReviews(root, org).filter((x) => x.agent === agent))
    out.push({
      v: 1,
      ts: r.ts,
      kind: "review",
      agent,
      title: `Critic review ${r.round}: ${r.verdict}${r.issues.length ? ` (${r.issues.length} finding${r.issues.length > 1 ? "s" : ""})` : ""}`,
      task: r.task,
      status: r.verdict,
      ok: r.verdict === "accept",
      text: redactText(
        r.issues.map((i) => `[${i.severity}] ${i.text}`).join("\n") || (r.error ? r.error : "no findings"),
        2_000,
      ),
      usage: { usd: r.costUsd, kind: "actual" },
      data: { round: r.round, diffSha: r.diffSha, diffBytes: r.diffBytes, model: r.model },
    });
  for (const c of readCuration(root, org).filter((x) => x.agent === agent))
    out.push({
      v: 1,
      ts: c.ts,
      kind: "curation",
      agent,
      title: `Curation: ${c.class === "success" ? "success (kept as an example)" : `${c.class.replace("_", " ")}${c.actionable ? " — the agent's own" : " — not the agent's fault"}`}`,
      status: c.class,
      ok: c.class === "success",
      ...(c.task ? { task: c.task } : {}),
      text: redactText(c.evidence.join("\n"), 2_000),
      data: { confidence: c.confidence, actionable: c.actionable },
    });
  for (const e of readEvolution(root, org).filter((x) => x.evidence?.includes(agent)))
    out.push({
      v: 1,
      ts: e.ts,
      kind: "evolution",
      agent,
      title: `Supervisor: ${e.kind}${e.change ? " — " + describeChange(e.change).slice(0, 80) : ""}`,
      status: e.kind,
      text: redactText(e.detail, 1_500),
      ...(e.proposal ? { approvalId: e.proposal } : {}),
    });
  return out;
}

/** Stable order: time, then the order sources were merged in. Ids and sequence numbers are assigned here. */
export function finalize(events: TraceEvent[]): TraceEvent[] {
  return events
    .map((e, i) => ({ e, i }))
    .sort((a, b) => (a.e.ts < b.e.ts ? -1 : a.e.ts > b.e.ts ? 1 : a.i - b.i))
    .map(({ e }, seq) => {
      const { id: _i, seq: _s, ...rest } = e;
      return { ...rest, id: eventId(e), seq } as TraceEvent;
    });
}

export interface OrgTrace {
  org: string;
  agent: AgentRecord;
  events: TraceEvent[];
  summary: TraceSummary;
  /** True while the agent is running, so a viewer should stream. */
  live: boolean;
  /** Whether a persisted trace file exists (otherwise the run was rebuilt from its run log). */
  persisted: boolean;
}

export function readOrgTrace(root: string, org: string, agentId: string): OrgTrace | undefined {
  const a = getAgent(root, org, agentId);
  if (!a) return undefined;
  const file = orgTraceFile(root, org, agentId);
  const persisted = existsSync(file);
  const base = persisted ? readJsonl<TraceEvent>(file) : legacyFromRunLog(root, org, a);
  const events = finalize([
    ...base,
    ...decisionEvents(root, org, agentId),
    ...approvalEvents(root, org, agentId),
    ...resumeEvents(a),
    ...boardEvents(root, org, agentId),
    ...vceEvents(root, org, agentId),
  ]);
  return {
    org,
    agent: a,
    events,
    summary: summarize(events),
    live: a.status === "starting" || a.status === "running",
    persisted,
  };
}

/** A cheap fingerprint of every source a trace is built from, so a live stream re-reads only when something changed. */
export function traceSignature(root: string, org: string, agentId: string): string {
  const p = paths(root, org);
  const sig = (f: string): string => {
    try {
      const s = statSync(f);
      return `${s.size}:${s.mtimeMs}`;
    } catch {
      return "-";
    }
  };
  return [
    orgTraceFile(root, org, agentId),
    p.audit,
    p.boardLog,
    p.board,
    p.reviews,
    p.curation,
    p.evolution,
    p.approvals,
    join(p.agents, `${agentId}.json`),
  ]
    .map(sig)
    .join("|");
}

export interface TraceRunInfo {
  kind: "org";
  org: string;
  agent: string;
  role: string;
  status: string;
  model: string;
  task: string;
  startedAt: string;
  endedAt?: string;
  costUsd?: number;
  costKind?: string;
  liveUsd?: number;
  persisted: boolean;
  live: boolean;
}

/** Every org agent run that has (or can be rebuilt into) a trace, newest first. */
export function listOrgTraceRuns(root: string): TraceRunInfo[] {
  const out: TraceRunInfo[] = [];
  for (const o of listOrgs(root)) {
    for (const a of listAgents(root, o.id)) {
      out.push({
        kind: "org",
        org: o.id,
        agent: a.id,
        role: a.role,
        status: a.status,
        model: a.model,
        task: oneLine(a.task, 160),
        startedAt: a.startedAt,
        ...(a.endedAt ? { endedAt: a.endedAt } : {}),
        ...(a.costUsd !== undefined ? { costUsd: a.costUsd } : {}),
        ...(a.costKind ? { costKind: a.costKind } : {}),
        ...(a.liveUsd !== undefined ? { liveUsd: a.liveUsd } : {}),
        persisted: existsSync(orgTraceFile(root, o.id, a.id)),
        live: a.status === "starting" || a.status === "running",
      });
    }
  }
  return out.sort((x, y) => y.startedAt.localeCompare(x.startedAt));
}
