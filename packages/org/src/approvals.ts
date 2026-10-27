import { renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { appendJsonl, ensureDir, listDir, now, OrgError, paths, readJson, writeAtomic } from "./layout.js";
import { redactText } from "./redact.js";

export type ApprovalStatus = "pending" | "approved" | "rejected" | "consumed" | "expired";

export interface Approval {
  id: string;
  org: string;
  role: string;
  agent: string;
  tool: string;
  /** Redacted description of the exact action awaiting a human. */
  resource: string;
  approvalClass: string;
  reason: string;
  fingerprint: string;
  status: ApprovalStatus;
  createdAt: string;
  resolvedAt?: string;
  resolvedBy?: string;
  note?: string;
  consumedAt?: string;
}

/** Names that must never be accepted as "the human" behind an approval, review or trust decision. */
export const NOT_HUMAN = new Set([
  "ui",
  "auto",
  "automatic",
  "bot",
  "system",
  "gate",
  "evolvekit",
  "evolve",
  "agent",
  "claude",
  "codex",
  "grok bot",
  "grok",
  "assistant",
  "admin",
  "root",
  "human",
  "me",
  "user",
  "unknown",
]);

export function assertHumanName(by: string | undefined): string {
  const name = (by ?? "").trim();
  if (
    name.length < 2 ||
    name.length > 80 ||
    [...name].some((c) => c.charCodeAt(0) < 32) ||
    NOT_HUMAN.has(name.toLowerCase())
  )
    throw new OrgError(
      "Approvals are human decisions: pass --by <your own name> (at least 2 characters, not a bot name).",
    );
  return name;
}

const file = (root: string, org: string, id: string) => join(paths(root, org).approvals, `${id}.json`);

export const isApprovalId = (id: string): boolean => /^apr_[0-9a-f]{10}$/.test(id);

export function getApproval(root: string, org: string, id: string): Approval | undefined {
  return isApprovalId(id) ? readJson<Approval>(file(root, org, id)) : undefined;
}

export function listApprovals(root: string, org: string, status?: ApprovalStatus): Approval[] {
  const dir = paths(root, org).approvals;
  const out: Approval[] = [];
  for (const f of listDir(dir)) {
    if (!f.endsWith(".json")) continue;
    const a = readJson<Approval>(join(dir, f));
    if (a && (!status || a.status === status)) out.push(a);
  }
  return out.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

export interface ApprovalRequest {
  org: string;
  role: string;
  agent: string;
  tool: string;
  resource: string;
  approvalClass: string;
  reason: string;
  fingerprint: string;
}

/** Queues a request (one pending item per agent + action fingerprint). Never grants anything. */
export function requestApproval(root: string, r: ApprovalRequest): Approval {
  const existing = listApprovals(root, r.org, "pending").find(
    (a) => a.fingerprint === r.fingerprint && a.agent === r.agent,
  );
  if (existing) return existing;
  const a: Approval = {
    id: `apr_${randomBytes(5).toString("hex")}`,
    ...r,
    resource: redactText(r.resource, 500),
    reason: redactText(r.reason, 300),
    status: "pending",
    createdAt: now(),
  };
  ensureDir(paths(root, r.org).approvals);
  writeAtomic(file(root, r.org, a.id), JSON.stringify(a, null, 2) + "\n");
  return a;
}

/** A human decision. The name is validated here as well as in every UI/CLI entrypoint. */
export function resolveApproval(
  root: string,
  org: string,
  id: string,
  decision: "approve" | "reject",
  by: string,
  note?: string,
): Approval {
  const name = assertHumanName(by);
  const a = getApproval(root, org, id);
  if (!a) throw new OrgError(`No approval "${id}" in org ${org}.`);
  if (a.status !== "pending") throw new OrgError(`Approval ${id} is already ${a.status}.`);
  const next: Approval = {
    ...a,
    status: decision === "approve" ? "approved" : "rejected",
    resolvedAt: now(),
    resolvedBy: name,
    ...(note ? { note: redactText(note, 500) } : {}),
  };
  writeAtomic(file(root, org, id), JSON.stringify(next, null, 2) + "\n");
  appendJsonl(paths(root, org).audit, {
    ts: next.resolvedAt,
    org,
    role: a.role,
    agent: a.agent,
    tool: a.tool,
    effect: decision === "approve" ? "granted" : "deny",
    reason: `human ${decision === "approve" ? "approved" : "rejected"} ${id} (by ${name})`,
    resource: a.resource,
    approvalClass: a.approvalClass,
    approvalId: id,
    fingerprint: a.fingerprint,
  });
  return next;
}

/**
 * Consumes a one-time grant for exactly this role + action (so a later agent in the same role can use it). The rename makes the claim atomic, so two
 * concurrent guard processes cannot both use the same approval.
 */
export function takeGrant(root: string, org: string, role: string, fingerprint: string): Approval | undefined {
  const a = listApprovals(root, org, "approved").find((x) => x.fingerprint === fingerprint && x.role === role);
  if (!a) return undefined;
  const src = file(root, org, a.id);
  const claim = `${src}.claim`;
  try {
    renameSync(src, claim);
  } catch {
    return undefined;
  }
  const used: Approval = { ...a, status: "consumed", consumedAt: now() };
  writeAtomic(src, JSON.stringify(used, null, 2) + "\n");
  rmSync(claim, { force: true });
  return used;
}

/** Pending requests become `expired` (the org was killed or the agent ended). */
export function expirePending(root: string, org: string, why: string): number {
  let n = 0;
  for (const a of listApprovals(root, org, "pending")) {
    writeAtomic(
      file(root, org, a.id),
      JSON.stringify({ ...a, status: "expired", note: why, resolvedAt: now() }, null, 2) + "\n",
    );
    n++;
  }
  return n;
}
