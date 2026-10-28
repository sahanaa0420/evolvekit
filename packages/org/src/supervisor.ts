import { createHash } from "node:crypto";
import { appendFileSync, existsSync, readdirSync } from "node:fs";
import { archetypePolicy, type Org, type Role } from "@evolvekit/policy";
import { getApproval, requestApproval, takeGrant, type Approval } from "./approvals.js";
import { readCuration } from "./curation.js";
import { appendJsonl, ensureDir, now, paths, readJson, readJsonl, writeAtomic } from "./layout.js";
import { loadOrg, saveOrg } from "./orgs.js";
import { readReviews } from "./critic.js";
import { redactText } from "./redact.js";

/**
 * The org supervisor (ADR-0015, after "Evolving Agent Teams", arXiv 2610.36848). It watches ONE metric the user chose,
 * notices when it has stopped improving, diagnoses why from the org's own curated records, and PROPOSES a team change
 * through the human approval queue. Three hard limits, enforced in code and tested:
 *
 *  1. It can only propose changes from a fixed library: add a read-only review role, remove a role it added, or append
 *     / clear a library mandate in a role's description. It cannot write free text into a prompt, and it cannot touch a
 *     policy, the scope, the budget, the approvals, the sandbox or itself.
 *  2. `assertNoEscalation(before, after)` runs before ANY change is saved: every existing role's policy must be
 *     byte-identical, a new role's policy must be exactly the read-only reviewer policy, and every org-level field
 *     other than the roles list must be unchanged.
 *  3. Nothing is applied without a human's approval of that exact proposal (fingerprint-bound), by the same typed-name
 *     rule as every other approval.
 */

export const APPROVAL_CLASS_TEAM = "team-change";

export interface MetricPoint {
  ts: string;
  metric: string;
  value: number;
  task?: string;
  agent?: string;
  source: string;
}

export const readMetrics = (root: string, orgId: string): MetricPoint[] =>
  readJsonl<MetricPoint>(paths(root, orgId).metrics);

export function recordMetric(root: string, orgId: string, p: Omit<MetricPoint, "ts"> & { ts?: string }): MetricPoint {
  if (!Number.isFinite(p.value)) throw new Error("a metric value must be a finite number");
  const row: MetricPoint = { ...p, ts: p.ts ?? now() };
  appendJsonl(paths(root, orgId).metrics, row);
  return row;
}

// ── plateau detection ──────────────────────────────────────────────────────────────────────────────────

export interface PlateauResult {
  plateau: boolean;
  reason: string;
  n: number;
  prevMean?: number;
  curMean?: number;
  delta?: number;
}

const mean = (xs: number[]): number => xs.reduce((a, b) => a + b, 0) / xs.length;

/**
 * Two consecutive windows of `window` points: a plateau is "the newer window is not better than the older one by more
 * than epsilon" (in the metric's direction), while the newer window has not reached the target. A rate in 0..1 uses
 * epsilon as an absolute step; any other metric uses it relative to the older mean.
 */
export function detectPlateau(
  values: number[],
  cfg: { window: number; epsilon: number; direction: "up" | "down"; target?: number; rate?: boolean },
): PlateauResult {
  const need = cfg.window * 2;
  if (values.length < need)
    return {
      plateau: false,
      reason: `need ${need} points since the last change, have ${values.length}`,
      n: values.length,
    };
  const recent = values.slice(-need);
  const prev = mean(recent.slice(0, cfg.window));
  const cur = mean(recent.slice(cfg.window));
  const sign = cfg.direction === "up" ? 1 : -1;
  const gain = (cur - prev) * sign;
  const scale = cfg.rate ? 1 : Math.max(Math.abs(prev), 1e-9);
  const out = { n: values.length, prevMean: prev, curMean: cur, delta: cur - prev };
  // A rate cannot pass its own bound: a flat 100% (or 0% when lower is better) is "done", not "stuck".
  const target = cfg.target ?? (cfg.rate ? (cfg.direction === "up" ? 1 : 0) : undefined);
  if (target !== undefined && (cfg.direction === "up" ? cur >= target : cur <= target))
    return { ...out, plateau: false, reason: `target ${target} reached (${cur.toFixed(3)})` };
  if (gain / scale > cfg.epsilon)
    return { ...out, plateau: false, reason: `still improving (${prev.toFixed(3)} → ${cur.toFixed(3)})` };
  return {
    ...out,
    plateau: true,
    reason: `no improvement beyond ${cfg.epsilon}: ${prev.toFixed(3)} → ${cur.toFixed(3)} over the last ${need} points`,
  };
}

// ── the library: the only things the supervisor may propose ───────────────────────────────────────────

export const MANDATES = {
  "fresh-eyes": {
    text: "Fresh eyes: before coding, re-read the task as if for the first time and list every explicit requirement and edge case; afterwards check each one against the code and tests.",
    why: "failures that a second reading of the requirements would catch",
  },
  profiler: {
    text: "Profiler: measure before changing anything. Find where time, cost and turns go and report the top cause before proposing a fix.",
    why: "a cost or turn-count metric that has stopped improving",
  },
  "parallel-debugger": {
    text: "Parallel debugger: when a test fails, form two independent hypotheses, test each with a minimal reproduction, and only then edit.",
    why: "repeated failures that look like wrong hypotheses",
  },
  disciplinarian: {
    text: "Disciplinarian: follow the org's rules exactly. Check a command against your allowed commands first, never retry a refused call, prefer the simplest allowed command.",
    why: "many tool calls refused by the role policy",
  },
} as const;
export type MandateId = keyof typeof MANDATES;
export const MANDATE_IDS = Object.keys(MANDATES) as MandateId[];

const MARK = (id: string): string => `[mandate:${id}] `;

export type TeamChange =
  | { kind: "add_role"; mandate: MandateId; roleId: string }
  | { kind: "remove_role"; roleId: string }
  | { kind: "set_mandate"; roleId: string; mandate: MandateId }
  | { kind: "clear_mandate"; roleId: string; mandate: MandateId };

export const fingerprintChange = (c: TeamChange): string =>
  createHash("sha256")
    .update(JSON.stringify(c, Object.keys(c).sort()))
    .digest("hex")
    .slice(0, 16);

export const describeChange = (c: TeamChange): string => {
  switch (c.kind) {
    case "add_role":
      return `add a read-only "${c.roleId}" role with the ${c.mandate} mandate`;
    case "remove_role":
      return `remove the role "${c.roleId}" (one the supervisor added)`;
    case "set_mandate":
      return `give "${c.roleId}" the ${c.mandate} mandate: ${MANDATES[c.mandate].text}`;
    case "clear_mandate":
      return `take the ${c.mandate} mandate away from "${c.roleId}"`;
  }
};

const readOnlyPolicyJson = (): string => JSON.stringify(archetypePolicy("reviewer"));

/** A role the supervisor added carries this template tag; only those may be removed by a proposal. */
const SUPERVISOR_TEMPLATE = (id: string): string => `supervisor:${id}`;

export function libraryRole(mandate: MandateId, roleId: string): Role {
  return {
    id: roleId,
    title: `${mandate} reviewer`,
    description: `${MARK(mandate)}${MANDATES[mandate].text}`.slice(0, 600),
    template: SUPERVISOR_TEMPLATE(mandate),
    policy: archetypePolicy("reviewer"),
  };
}

/** Applies a change to a copy of the org (pure). Throws on anything the library does not allow. */
export function applyChange(org: Org, c: TeamChange): Org {
  const next: Org = JSON.parse(JSON.stringify(org)) as Org;
  if (!MANDATE_IDS.includes((c as { mandate?: MandateId }).mandate as MandateId) && c.kind !== "remove_role")
    throw new Error(`unknown mandate "${(c as { mandate?: string }).mandate}"`);
  switch (c.kind) {
    case "add_role": {
      if (next.roles.some((r) => r.id === c.roleId)) throw new Error(`role "${c.roleId}" already exists`);
      if (!/^[a-z0-9][a-z0-9-]{0,47}$/.test(c.roleId)) throw new Error("invalid role id");
      next.roles.push(libraryRole(c.mandate, c.roleId));
      return next;
    }
    case "remove_role": {
      const r = next.roles.find((x) => x.id === c.roleId);
      if (!r) throw new Error(`no role "${c.roleId}"`);
      if (!r.template?.startsWith("supervisor:")) throw new Error("the supervisor may only remove roles it added");
      next.roles = next.roles.filter((x) => x.id !== c.roleId);
      return next;
    }
    case "set_mandate":
    case "clear_mandate": {
      const r = next.roles.find((x) => x.id === c.roleId);
      if (!r) throw new Error(`no role "${c.roleId}"`);
      const mark = MARK(c.mandate);
      const stripped = (r.description ?? "")
        .split("\n")
        .filter((l) => !l.startsWith(mark))
        .join("\n")
        .trim();
      if (c.kind === "clear_mandate") {
        r.description = stripped || undefined;
        if (!r.description) delete r.description;
        return next;
      }
      const add = `\n${mark}${MANDATES[c.mandate].text}`;
      r.description = (stripped.slice(0, Math.max(0, 600 - add.length)).trimEnd() + add).trim().slice(0, 600);
      return next;
    }
  }
}

/**
 * The invariant. Throws unless `after` differs from `before` ONLY in the roles list, existing roles keep a byte-identical
 * policy, and every new role has exactly the read-only reviewer policy. Called before every save, whatever the source.
 */
export function assertNoEscalation(before: Org, after: Org): void {
  const strip = (o: Org): string => JSON.stringify({ ...o, roles: undefined });
  if (strip(before) !== strip(after)) throw new Error("a team change may not touch anything but the roles list");
  const was = new Map(before.roles.map((r) => [r.id, r]));
  const now = new Set(after.roles.map((r) => r.id));
  for (const r of before.roles)
    if (!now.has(r.id) && !r.template?.startsWith("supervisor:"))
      throw new Error(`a team change may not remove "${r.id}" (only roles the supervisor added)`);
  for (const r of after.roles) {
    const old = was.get(r.id);
    if (old) {
      if (JSON.stringify(old.policy) !== JSON.stringify(r.policy))
        throw new Error(`a team change may not alter the policy of "${r.id}"`);
      if ((old.template ?? "") !== (r.template ?? "")) throw new Error(`a team change may not retag "${r.id}"`);
    } else if (JSON.stringify(r.policy) !== readOnlyPolicyJson()) {
      throw new Error(`new role "${r.id}" must have exactly the read-only reviewer policy`);
    }
  }
}

// ── evolution history and the learning doc ─────────────────────────────────────────────────────────────

export interface EvolutionEvent {
  ts: string;
  kind: "plateau" | "no_action" | "proposed" | "approved" | "rejected" | "expired" | "applied" | "blocked" | "outcome";
  metric?: string;
  detail: string;
  proposal?: string;
  change?: TeamChange;
  fingerprint?: string;
  by?: string;
  /** Agents/tasks whose records were the evidence. */
  evidence?: string[];
  data?: Record<string, unknown>;
}

export const readEvolution = (root: string, orgId: string): EvolutionEvent[] =>
  readJsonl<EvolutionEvent>(paths(root, orgId).evolution);

function evolve(root: string, orgId: string, e: Omit<EvolutionEvent, "ts">): EvolutionEvent {
  const row = { ts: now(), ...e, detail: redactText(e.detail, 800) };
  appendJsonl(paths(root, orgId).evolution, row);
  return row;
}

function learn(root: string, orgId: string, title: string, lines: string[]): void {
  const p = paths(root, orgId).learningDoc;
  ensureDir(paths(root, orgId).dir);
  const head = existsSync(p)
    ? ""
    : `# Learning doc: ${orgId}\n\nWritten by the org supervisor (read-only notes: what it saw, what it proposed, what happened). Humans decide; nothing here changes a permission.\n`;
  appendFileSync(p, `${head}\n## ${now()} ${title}\n\n${lines.map((l) => `- ${l}`).join("\n")}\n`, { mode: 0o600 });
}

// ── proposals ──────────────────────────────────────────────────────────────────────────────────────────

export interface Proposal {
  id: string;
  fingerprint: string;
  change: TeamChange;
  diagnosis: string[];
  baseline?: { mean: number; n: number; metric: string };
  createdAt: string;
  appliedAt?: string;
  closedAt?: string;
}

const proposalFile = (root: string, orgId: string, id: string): string => `${paths(root, orgId).proposals}/${id}.json`;
export const readProposal = (root: string, orgId: string, id: string): Proposal | undefined =>
  readJson<Proposal>(proposalFile(root, orgId, id));
export function listProposals(root: string, orgId: string): Proposal[] {
  const dir = paths(root, orgId).proposals;
  if (!existsSync(dir)) return [];
  return readdirSafe(dir)
    .filter((f) => f.endsWith(".json"))
    .map((f) => readJson<Proposal>(`${dir}/${f}`))
    .filter((p): p is Proposal => !!p)
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}
const readdirSafe = (d: string): string[] => {
  try {
    return readdirSync(d);
  } catch {
    return [];
  }
};

// ── diagnosis ──────────────────────────────────────────────────────────────────────────────────────────

export interface Diagnosis {
  findings: string[];
  /** Failures whose cause was the world (environment/harness/flaky/infeasible/noisy judge), not the team. */
  nonActionable: number;
  actionable: number;
  candidates: TeamChange[];
}

/** Rule-based, from the org's own curated records for the agents behind the latest window. Deterministic. */
export function diagnose(root: string, org: Org, window: MetricPoint[]): Diagnosis {
  const agents = new Set(window.map((p) => p.agent).filter((a): a is string => !!a));
  const cur = readCuration(root, org.id).filter((r) => agents.has(r.agent) && r.class !== "success");
  const audit = readJsonl<{ agent?: string; effect: string; tool: string }>(paths(root, org.id).audit).filter(
    (d) => d.agent && agents.has(d.agent) && d.effect === "deny" && d.tool !== "Network",
  );
  const reviews = readReviews(root, org.id).filter((r) => r.agent && agents.has(r.agent));
  const nonActionable = cur.filter((r) => !r.actionable).length;
  const actionable = cur.filter((r) => r.actionable).length;
  const findings: string[] = [];
  const byClass = new Map<string, number>();
  for (const r of cur) byClass.set(r.class, (byClass.get(r.class) ?? 0) + 1);
  if (cur.length) findings.push(`failed runs in the window: ${[...byClass].map(([k, v]) => `${v} ${k}`).join(", ")}`);
  else findings.push("no curated failures in the window (the metric is flat without recorded failures)");
  const blockers = reviews.filter((r) => r.verdict === "revise").length;
  if (reviews.length) findings.push(`critic: ${blockers} revise of ${reviews.length} review(s)`);
  if (audit.length) findings.push(`${audit.length} tool call(s) refused by role policy`);

  const candidates: TeamChange[] = [];
  const implementer = org.roles.find(
    (r) => /engineer|developer|implementer/.test(r.id) && r.policy.files.write.allow.length,
  )?.id;
  const have = (m: MandateId): boolean => org.roles.some((r) => (r.description ?? "").includes(MARK(m)));
  const total = nonActionable + actionable;
  if (total > 0 && nonActionable / total >= 0.5) {
    findings.push(
      "at least half of the failures were not the team's fault (environment, harness, flaky test, infeasible task, noisy judge): changing the team would not help, so no change is proposed",
    );
    return { findings, nonActionable, actionable, candidates };
  }
  if (audit.length >= 3 && implementer && !have("disciplinarian"))
    candidates.push({ kind: "set_mandate", roleId: implementer, mandate: "disciplinarian" });
  if (reviews.length >= 2 && blockers >= 2 && implementer && !have("parallel-debugger"))
    candidates.push({ kind: "set_mandate", roleId: implementer, mandate: "parallel-debugger" });
  if (implementer && !have("fresh-eyes"))
    candidates.push({ kind: "set_mandate", roleId: implementer, mandate: "fresh-eyes" });
  if (implementer && !have("profiler") && org.supervisor.metric?.source === "cost_per_task")
    candidates.unshift({ kind: "set_mandate", roleId: implementer, mandate: "profiler" });
  if (!org.roles.some((r) => r.template === SUPERVISOR_TEMPLATE("fresh-eyes")))
    candidates.push({ kind: "add_role", mandate: "fresh-eyes", roleId: "fresh-eyes-reviewer" });
  return { findings, nonActionable, actionable, candidates };
}

// ── the loop ───────────────────────────────────────────────────────────────────────────────────────────

export interface SuperviseResult {
  state:
    "disabled" | "no_metric" | "collecting" | "improving" | "plateau_no_action" | "proposed" | "pending" | "applied";
  detail: string;
  plateau?: PlateauResult;
  proposal?: Proposal;
  applied?: TeamChange[];
}

/** Points that count: only those after the latest applied change (its effect is what we are waiting to see). */
export function pointsSinceChange(root: string, org: Org): MetricPoint[] {
  const m = org.supervisor.metric;
  if (!m) return [];
  const lastApplied = readEvolution(root, org.id)
    .filter((e) => e.kind === "applied")
    .at(-1)?.ts;
  return readMetrics(root, org.id).filter((p) => p.metric === m.name && (!lastApplied || p.ts > lastApplied));
}

/** Records the effect of the last applied change once a full window of new points exists (feeds the learning doc). */
function recordOutcome(root: string, org: Org): void {
  const m = org.supervisor.metric;
  if (!m) return;
  const ev = readEvolution(root, org.id);
  const applied = ev.filter((e) => e.kind === "applied").at(-1);
  if (!applied || ev.some((e) => e.kind === "outcome" && e.proposal === applied.proposal)) return;
  const after = pointsSinceChange(root, org);
  if (after.length < org.supervisor.window) return;
  const prop = applied.proposal ? readProposal(root, org.id, applied.proposal) : undefined;
  const afterMean = mean(after.slice(0, org.supervisor.window).map((p) => p.value));
  const base = prop?.baseline?.mean;
  const delta = base === undefined ? undefined : afterMean - base;
  const better = delta === undefined ? undefined : (m.direction === "up" ? delta : -delta) > org.supervisor.epsilon;
  evolve(root, org.id, {
    kind: "outcome",
    metric: m.name,
    ...(applied.proposal ? { proposal: applied.proposal } : {}),
    detail: `after ${describeChange(applied.change!)}: ${m.name} ${base === undefined ? "" : `${base.toFixed(3)} → `}${afterMean.toFixed(3)} over ${org.supervisor.window} point(s)${
      better === undefined ? "" : better ? " (improved)" : " (no clear improvement)"
    }. A small window: treat as a hint, not proof.`,
    data: { before: base, after: afterMean, n: org.supervisor.window },
  });
  learn(root, org.id, "outcome of an applied change", [
    describeChange(applied.change!),
    `${m.name}: ${base === undefined ? "(no baseline)" : base.toFixed(3)} → ${afterMean.toFixed(3)} (n=${org.supervisor.window} after the change)`,
    "Small samples are noisy: this is a hint for the human who approved the change, not proof it worked.",
  ]);
}

/** Applies approved proposals and closes rejected/expired ones. Safe to call at any time and from any process. */
export function applyApprovedProposals(root: string, orgId: string): TeamChange[] {
  const applied: TeamChange[] = [];
  for (const p of listProposals(root, orgId)) {
    if (p.appliedAt || p.closedAt) continue;
    const a: Approval | undefined = getApproval(root, orgId, p.id);
    if (!a) continue;
    if (a.status === "rejected" || a.status === "expired") {
      writeAtomic(proposalFile(root, orgId, p.id), JSON.stringify({ ...p, closedAt: now() }, null, 2) + "\n");
      evolve(root, orgId, {
        kind: a.status === "rejected" ? "rejected" : "expired",
        proposal: p.id,
        change: p.change,
        fingerprint: p.fingerprint,
        ...(a.resolvedBy ? { by: a.resolvedBy } : {}),
        detail: `${describeChange(p.change)}: ${a.status}${a.note ? ` (${a.note})` : ""}`,
      });
      learn(root, orgId, `proposal ${a.status}`, [describeChange(p.change), a.note ? `note: ${a.note}` : "no note"]);
      continue;
    }
    if (a.status !== "approved") continue;
    // The approval is bound to this exact change: recompute, never trust the stored text alone.
    if (fingerprintChange(p.change) !== a.fingerprint || p.fingerprint !== a.fingerprint) {
      evolve(root, orgId, {
        kind: "blocked",
        proposal: p.id,
        detail: "the proposal does not match its approval's fingerprint; not applied",
      });
      continue;
    }
    const before = loadOrg(root, orgId);
    let after: Org;
    try {
      after = applyChange(before, p.change);
      assertNoEscalation(before, after);
    } catch (e) {
      evolve(root, orgId, {
        kind: "blocked",
        proposal: p.id,
        change: p.change,
        detail: `refused at apply time: ${(e as Error).message}`,
      });
      writeAtomic(proposalFile(root, orgId, p.id), JSON.stringify({ ...p, closedAt: now() }, null, 2) + "\n");
      continue;
    }
    if (!takeGrant(root, orgId, "supervisor", a.fingerprint)) continue;
    saveOrg(root, after);
    writeAtomic(proposalFile(root, orgId, p.id), JSON.stringify({ ...p, appliedAt: now() }, null, 2) + "\n");
    evolve(root, orgId, {
      kind: "applied",
      proposal: p.id,
      change: p.change,
      fingerprint: p.fingerprint,
      ...(a.resolvedBy ? { by: a.resolvedBy } : {}),
      detail: `${describeChange(p.change)} (approved by ${a.resolvedBy ?? "?"})`,
    });
    learn(root, orgId, "change applied", [
      describeChange(p.change),
      `approved by ${a.resolvedBy ?? "?"}`,
      ...p.diagnosis,
    ]);
    applied.push(p.change);
  }
  return applied;
}

/** Hard cap so a stuck supervisor cannot flood the queue. */
const MAX_PENDING = 1;

/**
 * One supervisor pass (run by the CLI/UI/board, never by an agent). Applies decisions first, then looks at the metric.
 * Returns what it did; proposes at most one change at a time and never repeats a rejected one.
 */
export function supervise(root: string, orgId: string): SuperviseResult {
  const applied = applyApprovedProposals(root, orgId);
  const org = loadOrg(root, orgId);
  const cfg = org.supervisor;
  if (!cfg.enabled) return { state: "disabled", detail: "the supervisor is off for this org", applied };
  const metric = cfg.metric;
  if (!metric) return { state: "no_metric", detail: "choose a metric first (supervisor.metric)", applied };
  recordOutcome(root, org);
  if (applied.length) return { state: "applied", detail: `applied ${applied.length} approved change(s)`, applied };
  const pending = listProposals(root, orgId).filter(
    (p) => !p.appliedAt && !p.closedAt && getApproval(root, orgId, p.id)?.status === "pending",
  );
  if (pending.length >= MAX_PENDING)
    return {
      state: "pending",
      detail: `waiting for a human to decide ${pending[0]!.id}`,
      proposal: pending[0]!,
      applied,
    };

  const points = pointsSinceChange(root, org);
  const pl = detectPlateau(
    points.map((p) => p.value),
    {
      window: cfg.window,
      epsilon: cfg.epsilon,
      direction: metric.direction,
      ...(metric.target !== undefined ? { target: metric.target } : {}),
      rate: metric.source === "task_pass_rate" || metric.source === "critic_accept_rate",
    },
  );
  if (!pl.plateau)
    return {
      state: points.length < cfg.window * 2 ? "collecting" : "improving",
      detail: pl.reason,
      plateau: pl,
      applied,
    };

  const win = points.slice(-cfg.window);
  const dx = diagnose(root, org, win);
  const evidence = [...new Set(win.map((p) => p.agent).filter((a): a is string => !!a))];
  evolve(root, orgId, { kind: "plateau", metric: metric.name, detail: pl.reason, evidence, data: { ...pl } });
  const rejected = new Set(
    readEvolution(root, orgId)
      .filter((e) => e.kind === "rejected" || e.kind === "expired")
      .map((e) => e.fingerprint),
  );
  const change = dx.candidates.find((c) => !rejected.has(fingerprintChange(c)));
  if (!change) {
    evolve(root, orgId, { kind: "no_action", metric: metric.name, detail: dx.findings.join("; "), evidence });
    learn(root, orgId, `plateau on ${metric.name}: no change proposed`, [pl.reason, ...dx.findings]);
    return { state: "plateau_no_action", detail: dx.findings.join("; "), plateau: pl, applied };
  }
  const fp = fingerprintChange(change);
  const before = org;
  // Refuse to even queue something the invariant would refuse to apply.
  assertNoEscalation(before, applyChange(before, change));
  const a = requestApproval(root, {
    org: orgId,
    role: "supervisor",
    agent: "supervisor",
    tool: "TeamChange",
    resource: describeChange(change),
    approvalClass: APPROVAL_CLASS_TEAM,
    reason: `${metric.name} plateaued (${pl.reason}). ${dx.findings.join("; ")}.`,
    fingerprint: fp,
  });
  const proposal: Proposal = {
    id: a.id,
    fingerprint: fp,
    change,
    diagnosis: [pl.reason, ...dx.findings],
    baseline: { mean: pl.curMean ?? 0, n: cfg.window, metric: metric.name },
    createdAt: now(),
  };
  ensureDir(paths(root, orgId).proposals);
  writeAtomic(proposalFile(root, orgId, a.id), JSON.stringify(proposal, null, 2) + "\n");
  evolve(root, orgId, {
    kind: "proposed",
    metric: metric.name,
    proposal: a.id,
    change,
    fingerprint: fp,
    evidence,
    detail: `${describeChange(change)}. ${dx.findings.join("; ")}`,
  });
  learn(root, orgId, `plateau on ${metric.name}: proposed ${a.id}`, [
    pl.reason,
    ...dx.findings,
    `proposal: ${describeChange(change)} (waiting for a human in the approval queue)`,
  ]);
  return { state: "proposed", detail: describeChange(change), plateau: pl, proposal, applied };
}
