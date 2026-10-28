import { join } from "node:path";
import { existsSync } from "node:fs";
import { appendJsonl, listDir, now, paths, readJson, readJsonl, writeAtomic } from "./layout.js";

export type AgentStatus = "starting" | "running" | "done" | "failed" | "killed" | "budget" | "timeout";

export interface AgentRecord {
  id: string;
  org: string;
  role: string;
  task: string;
  status: AgentStatus;
  model: string;
  /** Agent host (absent = claude). */
  host?: "claude" | "codex";
  startedAt: string;
  endedAt?: string;
  /** Worker (supervisor) pid and the host agent pid. */
  workerPid?: number;
  agentPid?: number;
  sandbox: { mode: string; dir: string; branch?: string };
  /** Kernel isolation applied to this agent (absent = directory sandbox only). */
  isolation?: { kind: "bwrap" | "seatbelt"; network: "proxy" | "none"; allowHosts: string[] };
  /** Set when the org asked for `auto` isolation and this machine has no OS backend: agents run on policy checks alone. */
  isolationWarning?: string;
  /** Live cost estimate from the host's token usage (see meter.ts), updated while the agent runs. */
  liveUsd?: number;
  liveMessages?: number;
  /** Token usage reported by hosts that report tokens, not dollars (Codex). */
  tokens?: { input: number; cachedInput: number; output: number };
  /** How `costUsd` was obtained. */
  costKind?: "actual" | "estimated" | "upper-bound";
  /** Per-agent spend cap reserved from the org budget at start. */
  reservedUsd: number;
  costUsd?: number;
  turns?: number;
  /** Host session id (Claude `session_id`). */
  sessionId?: string;
  resultSubtype?: string;
  error?: string;
  /** Final assistant message (redacted, truncated). */
  summary?: string;
  /** This run continues an earlier agent's work (same sandbox, carried context): see resume.ts. */
  resumedFrom?: string;
  /** A later run that continued this one. */
  resumedBy?: string;
}

export const ACTIVE: AgentStatus[] = ["starting", "running"];

const agentFile = (root: string, org: string, id: string) => join(paths(root, org).agents, `${id}.json`);

export function saveAgent(root: string, a: AgentRecord): void {
  writeAtomic(agentFile(root, a.org, a.id), JSON.stringify(a, null, 2) + "\n");
}

export function getAgent(root: string, org: string, id: string): AgentRecord | undefined {
  return /^[a-z0-9][a-z0-9-]{0,63}$/.test(id) ? readJson<AgentRecord>(agentFile(root, org, id)) : undefined;
}

export function listAgents(root: string, org: string): AgentRecord[] {
  const dir = paths(root, org).agents;
  const out: AgentRecord[] = [];
  for (const f of listDir(dir))
    if (f.endsWith(".json") && !f.endsWith(".settings.json")) {
      const a = readJson<AgentRecord>(join(dir, f));
      if (a) out.push(a);
    }
  return out.sort((a, b) => a.startedAt.localeCompare(b.startedAt));
}

export function updateAgent(root: string, org: string, id: string, patch: Partial<AgentRecord>): AgentRecord {
  const cur = getAgent(root, org, id);
  if (!cur) throw new Error(`no agent ${id}`);
  const next = { ...cur, ...patch };
  saveAgent(root, next);
  return next;
}

export function nextAgentId(root: string, org: string, role: string): string {
  const used = new Set(listAgents(root, org).map((a) => a.id));
  for (let n = 1; ; n++) if (!used.has(`${role}-${n}`)) return `${role}-${n}`;
}

export const settingsPath = (root: string, org: string, agent: string): string =>
  join(paths(root, org).agents, `${agent}.settings.json`);

// ── spend ──────────────────────────────────────────────────────────────────────────────────────────────

export interface SpendRow {
  ts: string;
  agent: string;
  usd: number;
  /** "actual" = cost reported by the host; "estimated" = no result arrived (killed, timed out, crashed) so the live token-usage estimate is booked; "upper-bound" = not even one usage event was seen, so the agent's cap is booked. */
  kind: "actual" | "estimated" | "upper-bound";
}

export const recordSpend = (
  root: string,
  org: string,
  agent: string,
  usd: number,
  kind: SpendRow["kind"] = "actual",
): void => appendJsonl(paths(root, org).spend, { ts: now(), agent, usd, kind } satisfies SpendRow);

export interface Spend {
  /** Cost reported by the host for finished agents. */
  actualUsd: number;
  /** Per-agent caps held for agents that are still running. */
  reservedUsd: number;
  byAgent: Record<string, number>;
}

export function spendOf(root: string, org: string): Spend {
  const rows = readJsonl<SpendRow>(paths(root, org).spend);
  const byAgent: Record<string, number> = {};
  let actual = 0;
  for (const r of rows) {
    if (typeof r.usd !== "number" || !Number.isFinite(r.usd)) continue;
    actual += r.usd;
    byAgent[r.agent] = (byAgent[r.agent] ?? 0) + r.usd;
  }
  const reserved = listAgents(root, org)
    .filter((a) => ACTIVE.includes(a.status))
    .reduce((s, a) => s + a.reservedUsd, 0);
  return { actualUsd: round(actual), reservedUsd: round(reserved), byAgent };
}

const round = (n: number) => Math.round(n * 1e6) / 1e6;

// ── flags ──────────────────────────────────────────────────────────────────────────────────────────────

export const isKilled = (root: string, org: string): boolean => existsSync(paths(root, org).kill);
export const isStopped = (root: string, org: string): boolean => existsSync(paths(root, org).stop);
