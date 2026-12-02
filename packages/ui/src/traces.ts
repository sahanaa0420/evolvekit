import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { IncomingMessage, ServerResponse } from "node:http";
import { fileURLToPath } from "node:url";
import {
  OrgError,
  listOrgs,
  orgDir,
  readJsonl,
  filterTrace,
  finalize,
  listOrgTraceRuns,
  persistSessionTrace,
  readOrgTrace,
  sessionTrace,
  summarize,
  traceSignature,
  type TraceEvent,
  type TraceFilter,
  type TraceSummary,
} from "@evolvekit/org";
import * as data from "./data.js";
import { redactDeep } from "./redact.js";

const VIEWER = fileURLToPath(new URL("../assets/trace-view.js", import.meta.url));
export const viewerSource = (): string => readFileSync(VIEWER, "utf8");

export type TraceKindRef = "org" | "session";

export interface TraceRunMeta {
  kind: TraceKindRef;
  /** `org/agent` or the session id. */
  ref: string;
  title: string;
  status: string;
  startedAt: string;
  endedAt?: string;
  live: boolean;
  model?: string;
  role?: string;
  costUsd?: number;
  costKind?: string;
  persisted: boolean;
}

export interface LoadedTrace {
  run: TraceRunMeta;
  events: TraceEvent[];
  summary: TraceSummary;
  notes: string[];
}

const SESSION_LIVE_MS = 5 * 60_000;
const SAFE_REF = /^[A-Za-z0-9_.-]{1,80}$/;

export class TraceNotFound extends Error {}

/** Host session id -> the org agent that ran it (the runner records this for every agent it starts). */
function orgSessions(root: string): Map<string, { org: string; agent: string }> {
  const m = new Map<string, { org: string; agent: string }>();
  for (const o of listOrgs(root)) {
    for (const r of readJsonl<{ hostSessionId?: string; agent?: string }>(join(orgDir(root, o.id), "sessions.jsonl")))
      if (r.hostSessionId && r.agent) m.set(r.hostSessionId, { org: o.id, agent: r.agent });
  }
  return m;
}

/** Everything that can be traced in a project: org agent runs and hook-recorded single-agent sessions. */
export function traceList(root: string): { runs: TraceRunMeta[] } {
  const runs: TraceRunMeta[] = listOrgTraceRuns(root).map((r) => ({
    kind: "org",
    ref: `${r.org}/${r.agent}`,
    title: `${r.org} · ${r.agent}`,
    status: r.status,
    startedAt: r.startedAt,
    ...(r.endedAt ? { endedAt: r.endedAt } : {}),
    live: r.live,
    model: r.model,
    role: r.role,
    ...((r.costUsd ?? r.liveUsd) !== undefined ? { costUsd: (r.costUsd ?? r.liveUsd) as number } : {}),
    ...(r.costKind ? { costKind: r.costKind } : r.liveUsd !== undefined ? { costKind: "estimated" } : {}),
    persisted: r.persisted,
  }));
  const owned = orgSessions(root);
  for (const s of data.sessions(root)) {
    const mine = owned.get(s.host_session_id);
    // an org agent's own hook record is shown beside its richer org trace, and never competes for "live"
    const live = !mine && !s.ended_at && Date.now() - Date.parse(s.last_ts) < SESSION_LIVE_MS;
    runs.push({
      kind: "session",
      ref: s.id,
      title: mine ? `${s.host} hook record of ${mine.org} · ${mine.agent}` : `${s.host} session`,
      status: s.ended_at ? "ended" : live ? "running" : "idle",
      startedAt: s.started_at,
      ...(s.ended_at ? { endedAt: s.ended_at } : {}),
      live,
      persisted: true,
    });
  }
  return { runs: runs.sort((a, b) => b.startedAt.localeCompare(a.startedAt)) };
}

export function loadTrace(root: string, kind: string, a: string, b?: string): LoadedTrace {
  if (kind === "org") {
    if (!a || !b || !SAFE_REF.test(a) || !SAFE_REF.test(b)) throw new TraceNotFound("Bad trace reference.");
    let t;
    try {
      t = readOrgTrace(root, a, b);
    } catch (e) {
      if (e instanceof OrgError) throw new TraceNotFound(e.message);
      throw e;
    }
    if (!t) throw new TraceNotFound("No such agent run.");
    const notes: string[] = [];
    if (!t.persisted)
      notes.push(
        "This run was rebuilt from its run log (recorded before traces existed): thinking text and per-call policy links were not recorded.",
      );
    if (t.agent.host === "codex")
      notes.push(
        "Codex reports tokens, not dollars, so metering shows tokens and the agent's cap is booked as an upper bound.",
      );
    return {
      run: {
        kind: "org",
        ref: `${a}/${b}`,
        title: `${a} · ${b} (${t.agent.role})`,
        status: t.agent.status,
        startedAt: t.agent.startedAt,
        ...(t.agent.endedAt ? { endedAt: t.agent.endedAt } : {}),
        live: t.live,
        model: t.agent.model,
        role: t.agent.role,
        ...((t.agent.costUsd ?? t.agent.liveUsd) !== undefined
          ? { costUsd: (t.agent.costUsd ?? t.agent.liveUsd) as number }
          : {}),
        ...(t.agent.costKind ? { costKind: t.agent.costKind } : {}),
        persisted: t.persisted,
      },
      events: t.events,
      summary: t.summary,
      notes,
    };
  }
  if (kind === "session") {
    if (!a || !SAFE_REF.test(a)) throw new TraceNotFound("Bad trace reference.");
    const s = data.session(root, a);
    if (!s?.session) throw new TraceNotFound("No such session.");
    const events = finalize(sessionTrace(s.events));
    persistSessionTrace(root, s.session.id, events);
    const mine = orgSessions(root).get(s.session.host_session_id);
    const live = !mine && !s.session.ended_at && Date.now() - Date.parse(s.session.last_ts) < SESSION_LIVE_MS;
    return {
      run: {
        kind: "session",
        ref: s.session.id,
        title: `${s.session.host} session ${s.session.id}`,
        status: s.session.ended_at ? "ended" : live ? "running" : "idle",
        startedAt: s.session.started_at,
        ...(s.session.ended_at ? { endedAt: s.session.ended_at } : {}),
        live,
        persisted: true,
      },
      events,
      summary: summarize(events),
      notes: [
        ...(mine
          ? [
              `This session is the hook record of org agent ${mine.org} · ${mine.agent}. Its full trace (policy decisions, approvals, metering, thinking) is under Traces → Org agents.`,
            ]
          : []),
        "Single-agent sessions are recorded by the host's hooks: prompts, tool calls and results, and the final assistant message. Intermediate assistant text, thinking, token metering and policy decisions are not recorded for them.",
      ],
    };
  }
  throw new TraceNotFound("Unknown trace kind.");
}

export function traceSig(root: string, kind: string, a: string, b?: string): string {
  if (kind === "org" && a && b) return traceSignature(root, a, b);
  const s = kind === "session" ? data.session(root, a) : undefined;
  return s?.session ? `${s.session.last_ts}:${s.session.event_count}:${s.session.ended_at ?? ""}` : "";
}

export function parseFilter(q: URLSearchParams): TraceFilter {
  const f: TraceFilter = {};
  const kinds = q.get("kinds");
  if (kinds) f.kinds = kinds.split(",").filter(Boolean).slice(0, 20);
  if (q.get("q")) f.q = q.get("q")!.slice(0, 200);
  if (q.get("tool")) f.tool = q.get("tool")!.slice(0, 80);
  if (q.get("problems") === "1") f.onlyProblems = true;
  return f;
}

export function filtered(t: LoadedTrace, f: TraceFilter): LoadedTrace {
  return f.kinds || f.q || f.tool || f.onlyProblems ? { ...t, events: filterTrace(t.events, f) } : t;
}

// ── export ─────────────────────────────────────────────────────────────────────────────────────────────

export function exportJson(t: LoadedTrace): object {
  return redactDeep({
    format: "evolvekit-trace",
    version: 1,
    exportedAt: new Date().toISOString(),
    run: t.run,
    notes: t.notes,
    summary: t.summary,
    events: t.events,
  });
}

const EXPORT_CSS = `:root{--bg:#fafafa;--panel:#fff;--ink:#111111;--mut:#595959;--line:#dcdcdc;--line2:#b8b8b8;--acc:#111111;--acc2:#ececec;--on-acc:#fff;--ok:#17683b;--okbg:#edf6f0;--warn:#8a4b00;--warnbg:#fbf3e4;--bad:#a3271d;--badbg:#fbeeec;--info:#1d4ed8;--infobg:#eef3fb;--code:#f0f0f0}
@media (prefers-color-scheme:dark){:root{--bg:#0c0c0c;--panel:#141414;--ink:#ececea;--mut:#a1a1a0;--line:#2b2b2b;--line2:#454545;--acc:#ececea;--acc2:#262626;--on-acc:#111111;--ok:#6cc48f;--okbg:#0f2318;--warn:#e2b05a;--warnbg:#261d0c;--bad:#f08a7e;--badbg:#2a1311;--info:#8db1f2;--infobg:#111d31;--code:#1c1c1c}}
body{margin:0;background:var(--bg);color:var(--ink);font:13.5px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",system-ui,Roboto,sans-serif;font-variant-numeric:tabular-nums}main{max-width:1100px;margin:0 auto;padding:22px 20px 60px}h1{font-size:22px;font-weight:650;margin:0 0 4px}.sub{color:var(--mut);margin:0 0 16px}`;

const esc = (s: string): string => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
/** JSON that is safe inside an HTML script element. */
const scriptJson = (v: unknown): string =>
  JSON.stringify(v)
    .replace(/</g, "\\u003c")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");

/** A single self-contained HTML file: the trace data plus the same viewer the dashboard uses. No network, no external assets. */
export function exportHtml(t: LoadedTrace): string {
  const payload = exportJson(t);
  const run = t.run;
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:">
<title>EvolveKit trace · ${esc(run.title)}</title><style>${EXPORT_CSS}</style></head>
<body><main><h1>${esc(run.title)}</h1>
<p class="sub">${esc(run.kind === "org" ? "Org agent run" : "Single-agent session")} · ${esc(run.status)} · started ${esc(run.startedAt)}${run.model ? " · " + esc(run.model) : ""} · exported ${esc(new Date().toISOString())} · secrets redacted · shows only what the host emitted</p>
<div id="app"></div></main>
<script type="application/json" id="trace-data">${scriptJson(payload)}</script>
<script>${viewerSource().replace(/<\/script/gi, "<\\/script")}</script>
<script>(function(){var d=JSON.parse(document.getElementById("trace-data").textContent);EvkTrace.mount(document.getElementById("app"),{events:d.events,summary:d.summary,notes:d.notes,live:false,actions:[]});})();</script>
</body></html>
`;
}

// ── live streaming (SSE) ───────────────────────────────────────────────────────────────────────────────

const POLL_MS = 400;
const PING_MS = 15_000;

/**
 * Streams a trace as server-sent events: a full `snapshot`, then `trace` batches with only the events not yet sent,
 * then `end` once the run has finished. A reconnect simply receives a fresh snapshot (events carry stable ids, so
 * the client merges idempotently). Returns a function that ends the stream (used when the server closes).
 */
export function streamTrace(
  req: IncomingMessage,
  res: ServerResponse,
  root: string,
  kind: string,
  a: string,
  b: string | undefined,
  headers: Record<string, string>,
): () => void {
  let cur = loadTrace(root, kind, a, b); // throws TraceNotFound before any header is sent
  res.writeHead(200, {
    ...headers,
    "content-type": "text/event-stream; charset=utf-8",
    "cache-control": "no-store, no-transform",
    "x-accel-buffering": "no",
  });
  const write = (event: string, payload: unknown): void => {
    if (res.writableEnded) return;
    res.write(`event: ${event}\ndata: ${JSON.stringify(redactDeep(payload))}\n\n`);
  };
  const sent = new Set<string>();
  const batch = (t: LoadedTrace) => ({ run: t.run, summary: t.summary, live: t.run.live, notes: t.notes });
  res.write("retry: 1500\n\n");
  write("snapshot", { ...batch(cur), events: cur.events });
  for (const e of cur.events) sent.add(e.id ?? "");
  let sig = traceSig(root, kind, a, b);
  let stopped = false;
  const finishing = !cur.run.live;

  const stop = (): void => {
    if (stopped) return;
    stopped = true;
    clearInterval(poll);
    clearInterval(ping);
    if (!res.writableEnded) res.end();
  };
  const poll = setInterval(() => {
    try {
      const now = traceSig(root, kind, a, b);
      if (now === sig && !finishing) return;
      sig = now;
      cur = loadTrace(root, kind, a, b);
      const fresh = cur.events.filter((e) => !sent.has(e.id ?? ""));
      for (const e of fresh) sent.add(e.id ?? "");
      if (fresh.length || cur.run.live !== true) write("trace", { ...batch(cur), events: fresh });
      if (!cur.run.live) {
        write("end", { status: cur.run.status });
        stop();
      }
    } catch {
      stop();
    }
  }, POLL_MS);
  const ping = setInterval(() => {
    if (!res.writableEnded) res.write(": ping\n\n");
  }, PING_MS);
  poll.unref();
  ping.unref();
  req.on("close", stop);
  if (finishing) {
    write("end", { status: cur.run.status });
    stop();
  }
  return stop;
}
