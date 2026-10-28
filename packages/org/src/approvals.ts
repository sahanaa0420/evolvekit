import { renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { appendJsonl, ensureDir, listDir, now, OrgError, paths, readJson, writeAtomic } from "./layout.js";
import { ROLE_TEMPLATES } from "@evolvekit/policy";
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

/** Words that identify software rather than a person. A name made only of these (and digits) is not a human. */
export const NOT_HUMAN = new Set([
  "ui",
  "auto",
  "automatic",
  "automated",
  "bot",
  "system",
  "gate",
  "guard",
  "evolvekit",
  "evolve",
  "agent",
  "agents",
  "claude",
  "code",
  "codex",
  "opus",
  "sonnet",
  "haiku",
  "gpt",
  "gemini",
  "llm",
  "ai",
  "orchestrator",
  "worker",
  "subagent",
  "grok",
  "assistant",
  "copilot",
  "cursor",
  "admin",
  "administrator",
  "root",
  "human",
  "me",
  "user",
  "model",
  "unknown",
  "anonymous",
  "none",
  "null",
  "undefined",
  "test",
  "tester",
  "ci",
  "cron",
  "daemon",
  "service",
  "script",
  "runner",
  "approver",
]);

/** Cyrillic and Greek letters that render like Latin ones. */
const CONFUSABLE: Record<string, string> = Object.fromEntries(
  Object.entries({
    a: "аα",
    b: "вьβ",
    c: "сϲ",
    d: "ԁ",
    e: "еєε",
    g: "ɡ",
    h: "һн",
    i: "іїιӏ",
    j: "ј",
    k: "кκ",
    l: "ӏ",
    m: "м",
    n: "ηπ",
    o: "оοσ",
    p: "рρ",
    s: "ѕ",
    t: "тτ",
    u: "υц",
    v: "νѵ",
    x: "хχ",
    y: "уγ",
  }).flatMap(([latin, set]) => [...set].map((c) => [c, latin] as const)),
);

/** Folds a typed name to the form the checks compare: NFKC, no invisible characters, lower case, Latin lookalikes. */
export function nameSkeleton(name: string): string {
  return [
    ...name
      .normalize("NFKD")
      .replace(/[\p{Cf}\p{Mn}\p{Zs}\u00ad\u2800\u3164]+/gu, (m) => (/\p{Zs}/u.test(m) ? " " : "")),
  ]
    .map((c) => {
      const l = c.toLowerCase();
      return CONFUSABLE[l] ?? l;
    })
    .join("")
    .replace(/\s+/g, " ")
    .trim();
}

/** Reason a typed name cannot stand for a human, or undefined when it can. */
export function humanNameProblem(by: string | undefined, reserved: readonly string[] = []): string | undefined {
  const name = (by ?? "").trim();
  if (name.length < 2 || name.length > 80) return "must be 2-80 characters";
  if ([...name].some((c) => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127)) return "contains control characters";
  if (/\p{Script=Latin}/u.test(name) && /[\p{Script=Cyrillic}\p{Script=Greek}]/u.test(name))
    return "mixes Latin with Cyrillic or Greek letters";
  const sk = nameSkeleton(name);
  const tokens = sk.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  if (tokens.length === 0) return "has no letters or digits";
  if (tokens.every((t) => NOT_HUMAN.has(t) || /^\d+$/.test(t)) || NOT_HUMAN.has(sk))
    return "looks like software, not a person";
  const flat = sk.replace(/[^\p{L}\p{N}]/gu, "");
  const ids = new Set(
    [...reserved, ...ROLE_TEMPLATES.map((t) => t.id)].map((x) => x.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "")),
  );
  if (ids.has(flat) || [...ids].some((i) => i.length > 1 && flat.replace(/\d+$/, "") === i))
    return "is a role or agent id";
  if (/^(agent|bot|worker|ai|claude|codex|haiku|sonnet|opus|orch\w*)\d*$/.test(flat))
    return "looks like software, not a person";
  return undefined;
}

/**
 * Validates the name typed for a human decision. This is a guard against an agent approving itself by accident
 * or by a sloppy prompt, NOT authentication: whoever can run the CLI can type any name. It refuses to run at all
 * inside an agent process (EVOLVEKIT_AGENT/EVOLVEKIT_ROLE set), which is how unisolated agents are launched.
 */
export function assertHumanName(by: string | undefined, reserved: readonly string[] = []): string {
  if (process.env["EVOLVEKIT_AGENT"] || process.env["EVOLVEKIT_ROLE"])
    throw new OrgError(
      "Approvals, reviews and trust decisions are human decisions and cannot be made from inside an agent process.",
    );
  const why = humanNameProblem(by, reserved);
  if (why)
    throw new OrgError(
      `Approvals are human decisions: pass --by <your own name> (${why}; at least 2 characters, not a bot or role name).`,
    );
  return (by ?? "").trim();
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
  const a0 = getApproval(root, org, id);
  const name = assertHumanName(by, a0 ? [a0.role, a0.agent] : []);
  const a = a0;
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
