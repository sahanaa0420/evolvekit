import type { Effect } from "@evolvekit/policy";
import { appendJsonl, paths, readJsonl } from "./layout.js";
import { redactText } from "./redact.js";

export interface AuditRecord {
  ts: string;
  org: string;
  role: string;
  agent: string;
  tool: string;
  effect: Effect | "granted";
  reason: string;
  rule?: string;
  /** Redacted, truncated description of what was attempted. */
  resource: string;
  approvalClass?: string;
  approvalId?: string;
  fingerprint?: string;
  /** The host's tool_use id for the call this decision is about (lets a trace attach it to the call). */
  callId?: string;
  /** How long the call was blocked waiting for a human (set when the decision ended a wait). */
  waitedMs?: number;
}

export function appendAudit(root: string, rec: AuditRecord): void {
  appendJsonl(paths(root, rec.org).audit, {
    ...rec,
    reason: redactText(rec.reason, 500),
    resource: redactText(rec.resource, 500),
  });
}

export interface AuditQuery {
  limit?: number;
  effect?: string;
  agent?: string;
  role?: string;
}

/** Newest last. */
export function readAudit(root: string, org: string, q: AuditQuery = {}): AuditRecord[] {
  let rows = readJsonl<AuditRecord>(paths(root, org).audit);
  if (q.effect) rows = rows.filter((r) => r.effect === q.effect);
  if (q.agent) rows = rows.filter((r) => r.agent === q.agent);
  if (q.role) rows = rows.filter((r) => r.role === q.role);
  return q.limit ? rows.slice(-q.limit) : rows;
}
