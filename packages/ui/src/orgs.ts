import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { AGENTLEARN_DIR } from "@evolvekit/protocol";
import {
  DEFAULT_TEMPLATES,
  OrgError,
  assertHumanName,
  createOrg,
  dockerStatus,
  bwrapStatus,
  isolationReport,
  resolveIsolation,
  isApprovalId,
  loadBoard,
  readBoardLog,
  listAgents,
  listApprovals,
  listOrgs,
  loadOrg,
  orgLearning,
  paths,
  readAudit,
  resumeInfo,
  removeRole,
  spendOf,
  summarizeOrg,
  updateOrg,
  upsertRole,
  validateOrg,
  configureOrg,
  describeChange,
  detectPlateau,
  listProposals,
  pointsSinceChange,
  readCuration,
  readEvolution,
  readMetrics,
  readReviews,
  type OrgPatch,
} from "@evolvekit/org";
import {
  APPROVAL_CLASSES,
  ORG_TYPES,
  ROLE_TEMPLATES,
  SANDBOX_MODES,
  ISOLATION_MODES,
  SLUG_RE,
  archetypePolicy,
  lintPolicy,
  type OrgType,
} from "@evolvekit/policy";
import { ActionError } from "./actions.js";

type Body = Record<string, unknown>;
const s = (v: unknown): string | undefined => (typeof v === "string" ? v : undefined);

/** Org errors are the user's input problems (bad name, invalid policy): report them as 400/422, never 500. */
export function asActionError(e: unknown): never {
  if (e instanceof ActionError) throw e;
  if (e instanceof OrgError) throw new ActionError(e.message, /No org|does not exist/i.test(e.message) ? 404 : 400);
  throw e;
}

/** Append-only record of every change made through the UI (best-effort, like ui.log for CLI jobs). */
export function logUi(root: string, row: Record<string, unknown>): void {
  try {
    const d = join(root, AGENTLEARN_DIR, "logs");
    mkdirSync(d, { recursive: true });
    appendFileSync(join(d, "ui.log"), JSON.stringify({ ts: new Date().toISOString(), ...row }) + "\n");
  } catch {
    /* never break an action */
  }
}

// ── reads ─────────────────────────────────────────────────────────────────────────────────────────────

export function templatesView() {
  return {
    templates: ROLE_TEMPLATES.map((t) => ({
      id: t.id,
      title: t.title,
      description: t.description,
      archetype: t.archetype,
      origin: t.origin,
      types: t.types,
      policy: archetypePolicy(t.archetype),
    })),
    defaults: DEFAULT_TEMPLATES,
    orgTypes: ORG_TYPES,
    sandboxModes: SANDBOX_MODES,
    isolationModes: ISOLATION_MODES,
    bwrap: bwrapStatus(),
    isolation: isolationReport(),
    approvalClasses: APPROVAL_CLASSES,
    docker: dockerStatus(),
  };
}

export const orgList = (root: string) => ({ orgs: listOrgs(root) });

/** Last events of an agent's run log, reduced to what a human wants to see (text and tool use). */
function runFeed(
  root: string,
  org: string,
  agent: string,
  max = 12,
): { ts: string; kind: "text" | "tool"; text: string }[] {
  const f = join(paths(root, org).runs, `${agent}.jsonl`);
  if (!existsSync(f)) return [];
  const out: { ts: string; kind: "text" | "tool"; text: string }[] = [];
  for (const line of readFileSync(f, "utf8").split("\n")) {
    if (!line) continue;
    try {
      const j = JSON.parse(line) as { ts?: string; type?: string; message?: { content?: Record<string, unknown>[] } };
      if (j.type !== "assistant") continue;
      for (const b of j.message?.content ?? []) {
        if (b["type"] === "text" && typeof b["text"] === "string")
          out.push({ ts: j.ts ?? "", kind: "text", text: b["text"].slice(0, 400) });
        if (b["type"] === "tool_use")
          out.push({
            ts: j.ts ?? "",
            kind: "tool",
            text: `${String(b["name"])} ${JSON.stringify(b["input"] ?? {}).slice(0, 200)}`,
          });
      }
    } catch {
      /* skip a damaged line */
    }
  }
  return out.slice(-max);
}

/** The most one new agent may spend: its cap, the org's agent limit and what is left of the org budget. */
export function startCap(root: string, id: string, requested?: number): number {
  const org = loadOrg(root, id);
  const sp = spendOf(root, id);
  const remaining = Math.max(0, org.budget.orgUsd - sp.actualUsd - sp.reservedUsd);
  const cap = Math.min(requested ?? org.budget.agentUsd, org.budget.agentUsd, remaining);
  return Math.round(cap * 1e4) / 1e4;
}

/** Upper bound of what a board run can reserve: every open task at the per-agent cap, limited by the org's room. */
export function boardRunMax(
  root: string,
  id: string,
): { open: number; capUsd: number; maxUsd: number; perTaskUsd: number } {
  const open = loadBoard(root, id).tasks.filter((t) => t.status === "todo").length;
  const org = loadOrg(root, id);
  const capUsd = startCap(root, id);
  const sp = spendOf(root, id);
  const room = Math.max(0, org.budget.orgUsd - sp.actualUsd - sp.reservedUsd);
  // With the critic on, a task can run the author `rounds` times and pay for `rounds` reviews: say so in the cost bound.
  const c = org.verify.critic;
  const perTask = c.enabled ? (org.budget.agentUsd + c.maxUsd) * c.rounds : org.budget.agentUsd;
  return {
    open,
    capUsd,
    perTaskUsd: Math.round(perTask * 1e4) / 1e4,
    maxUsd: Math.round(Math.min(open * perTask, room) * 1e4) / 1e4,
  };
}

/** Everything the live org view needs, in one poll. */
/** What agents of this org would actually get on this machine, and the plain-words warning when that is less than asked. */
function isolationFor(org: ReturnType<typeof loadOrg>) {
  const report = isolationReport();
  try {
    const selected = resolveIsolation(org, report);
    const warning =
      selected === "none" && org.sandbox.isolation === "auto" && org.host !== "codex" ? report.warning : undefined;
    return { requested: org.sandbox.isolation, selected, ...(warning ? { warning } : {}) };
  } catch (e) {
    return { requested: org.sandbox.isolation, selected: "none" as const, error: (e as Error).message };
  }
}

/** Verify · Curate · Evolve (ADR-0015): what the critic, curation and supervisor did, for the dashboard. */
export function vceView(root: string, id: string) {
  const org = loadOrg(root, id);
  const reviews = readReviews(root, id);
  const curation = readCuration(root, id);
  const metrics = readMetrics(root, id);
  const sv = org.supervisor;
  const since = pointsSinceChange(root, org);
  const plateau = sv.metric
    ? detectPlateau(
        since.map((p) => p.value),
        {
          window: sv.window,
          epsilon: sv.epsilon,
          direction: sv.metric.direction,
          rate:
            sv.metric.source !== "cost_per_task" && sv.metric.source !== "command" && sv.metric.source !== "recorded",
          ...(sv.metric.target !== undefined ? { target: sv.metric.target } : {}),
        },
      )
    : undefined;
  const byClass: Record<string, number> = {};
  for (const c of curation) byClass[c.class] = (byClass[c.class] ?? 0) + 1;
  const doc = join(paths(root, id).dir, "learning.md");
  const approvals = listApprovals(root, id);
  return {
    config: { verify: org.verify, curation: org.curation, supervisor: org.supervisor },
    reviews: reviews.slice(-40).reverse(),
    reviewTotals: {
      n: reviews.length,
      accept: reviews.filter((r) => r.verdict === "accept").length,
      revise: reviews.filter((r) => r.verdict === "revise").length,
      error: reviews.filter((r) => r.verdict === "error").length,
      usd: Math.round(reviews.reduce((a, r) => a + r.costUsd, 0) * 1e6) / 1e6,
    },
    curation: curation.slice(-40).reverse(),
    byClass,
    metrics: metrics.slice(-60),
    plateau: plateau ?? null,
    pointsSinceChange: since.length,
    proposals: listProposals(root, id).map((p) => ({
      ...p,
      description: describeChange(p.change),
      status: p.appliedAt ? "applied" : (approvals.find((a) => a.id === p.id)?.status ?? "unknown"),
    })),
    evolution: readEvolution(root, id).slice(-40).reverse(),
    learningDoc: existsSync(doc) ? readFileSync(doc, "utf8").slice(-6000) : "",
  };
}

export function orgDetail(root: string, id: string, auditLimit = 80) {
  const org = loadOrg(root, id);
  const agents = listAgents(root, id).map(({ task, summary, error, ...a }) => ({
    ...a,
    task: task.slice(0, 300),
    summary: summary ?? "",
    error: error ?? "",
    feed: runFeed(root, id, a.id),
    resume: ((r) => ({ canResume: r.canResume, reason: r.reason, approved: r.approved.length }))(
      resumeInfo(root, id, a.id),
    ),
  }));
  const audit = readAudit(root, id, { limit: auditLimit });
  const all = readAudit(root, id);
  const tally = { allow: 0, deny: 0, "needs-approval": 0, granted: 0 } as Record<string, number>;
  for (const r of all) tally[r.effect] = (tally[r.effect] ?? 0) + 1;
  const spend = spendOf(root, id);
  const lint = org.roles.flatMap((r) => lintPolicy(r.id, r.policy, org.type));
  return {
    org,
    isolation: isolationFor(org),
    summary: summarizeOrg(root, id),
    validation: validateOrg(root, id),
    lint,
    agents,
    audit,
    tally,
    approvals: listApprovals(root, id).map((a) => {
      // A pending approval whose agent is alive and inside its wait window has that agent's call HELD right now.
      const ag = agents.find((x) => x.id === a.agent);
      const left =
        a.status === "pending" && ag && (ag.status === "running" || ag.status === "starting")
          ? Math.round((Date.parse(a.createdAt) + org.approvals.waitSeconds * 1000 - Date.now()) / 1000)
          : 0;
      return { ...a, agentStatus: ag?.status ?? "unknown", holdingSeconds: Math.max(0, left) };
    }),
    spend,
    startCapUsd: startCap(root, id),
    learning: orgLearning(root, id),
    board: { ...loadBoard(root, id), log: readBoardLog(root, id).slice(-60), run: boardRunMax(root, id) },
    vce: vceView(root, id),
  };
}

// ── in-process mutations (zod-validated by the org package; the YAML is the only thing written) ──────────

function obj(v: unknown, what: string): Body {
  if (!v || typeof v !== "object" || Array.isArray(v)) throw new ActionError(`${what} must be an object.`);
  return v as Body;
}
const list = (v: unknown, what: string): string[] | undefined => {
  if (v === undefined) return undefined;
  if (!Array.isArray(v) || v.some((x) => typeof x !== "string"))
    throw new ActionError(`${what} must be a list of strings.`);
  return v.map((x: string) => x.trim()).filter(Boolean);
};

/** Fields shared by create and settings update. Unknown keys are rejected rather than ignored. */
function scopeOf(v: unknown): Body | undefined {
  if (v === undefined) return undefined;
  const b = obj(v, "scope");
  const allowed = ["repos", "paths", "tools", "connectors", "network"];
  for (const k of Object.keys(b)) if (!allowed.includes(k)) throw new ActionError(`Unknown scope field "${k}".`);
  const out: Body = {};
  for (const k of allowed) {
    const l = list(b[k], `scope.${k}`);
    if (l) out[k] = l;
  }
  return out;
}
function budgetOf(v: unknown): Body | undefined {
  if (v === undefined) return undefined;
  const b = obj(v, "budget");
  const out: Body = {};
  for (const k of ["orgUsd", "agentUsd", "maxTurns"]) {
    if (b[k] === undefined) continue;
    const n = Number(b[k]);
    if (!Number.isFinite(n) || n <= 0) throw new ActionError(`budget.${k} must be a positive number.`);
    out[k] = n;
  }
  return out;
}

export function createOrgFromBody(root: string, b: Body) {
  try {
    const type = s(b["type"]);
    if (!type || !(ORG_TYPES as readonly string[]).includes(type))
      throw new ActionError(`type must be one of ${ORG_TYPES.join(", ")}.`);
    const name = (s(b["name"]) ?? "").trim();
    const goal = (s(b["goal"]) ?? "").trim();
    if (!name) throw new ActionError("Give the org a name.");
    if (!goal) throw new ActionError("Describe the org's goal.");
    const id = s(b["id"])?.trim();
    if (id && !SLUG_RE.test(id)) throw new ActionError("Org id: lowercase letters, digits and dashes.");
    const templates = list(b["templates"], "templates");
    const sandbox = s(b["sandbox"]);
    if (sandbox && !(SANDBOX_MODES as readonly string[]).includes(sandbox))
      throw new ActionError("Unknown sandbox mode.");
    const isolation = s(b["isolation"]) ?? "auto";
    if (!(ISOLATION_MODES as readonly string[]).includes(isolation)) throw new ActionError("Unknown isolation mode.");
    const scope = scopeOf(b["scope"]);
    const budget = budgetOf(b["budget"]);
    const org = createOrg(root, {
      ...(id ? { id } : {}),
      name,
      goal,
      type: type as OrgType,
      ...(templates ? { templates } : {}),
      ...(scope ? { scope: scope as never } : {}),
      ...(budget ? { budget: budget as never } : {}),
      sandbox: { mode: (sandbox ?? "auto") as never, isolation: isolation as never },
      ...(b["approvalWaitSeconds"] !== undefined
        ? { approvals: { waitSeconds: Number(b["approvalWaitSeconds"]) } }
        : {}),
      ...(s(b["model"]) ? { model: s(b["model"])! } : {}),
    });
    logUi(root, { action: "org.create", org: org.id, type: org.type, roles: org.roles.map((r) => r.id) });
    return { org: org.id, detail: orgDetail(root, org.id) };
  } catch (e) {
    return asActionError(e);
  }
}

export function updateOrgFromBody(root: string, id: string, b: Body) {
  try {
    const patch: OrgPatch = {};
    if (b["name"] !== undefined) patch.name = String(b["name"]).trim();
    if (b["goal"] !== undefined) patch.goal = String(b["goal"]).trim();
    if (b["model"] !== undefined) patch.model = String(b["model"]).trim();
    const scope = scopeOf(b["scope"]);
    if (scope) patch.scope = { ...loadOrg(root, id).scope, ...scope } as never;
    const budget = budgetOf(b["budget"]);
    if (budget) patch.budget = { ...loadOrg(root, id).budget, ...budget } as never;
    if (b["sandbox"] !== undefined || b["isolation"] !== undefined) {
      const cur = loadOrg(root, id).sandbox;
      const m = b["sandbox"] === undefined ? cur.mode : s(b["sandbox"]);
      const iso = b["isolation"] === undefined ? cur.isolation : s(b["isolation"]);
      if (!m || !(SANDBOX_MODES as readonly string[]).includes(m)) throw new ActionError("Unknown sandbox mode.");
      if (!iso || !(ISOLATION_MODES as readonly string[]).includes(iso))
        throw new ActionError("Unknown isolation mode.");
      patch.sandbox = { mode: m as never, isolation: iso as never };
    }
    if (b["approvalWaitSeconds"] !== undefined) {
      const n = Number(b["approvalWaitSeconds"]);
      if (!Number.isInteger(n) || n < 0 || n > 900) throw new ActionError("Approval wait must be 0–900 seconds.");
      patch.approvals = { waitSeconds: n };
    }
    if (b["vce"] !== undefined) {
      // Dotted keys under verify / curation / supervisor only; configureOrg refuses anything else and validates.
      const v = obj(b["vce"], "vce");
      const sets = Object.entries(v).map(([k, val]) => `${k}=${JSON.stringify(val)}`);
      configureOrg(root, id, sets);
      logUi(root, { action: "org.vce", org: id, keys: Object.keys(v) });
    }
    const org = updateOrg(root, id, patch);
    logUi(root, { action: "org.update", org: id, fields: Object.keys(patch) });
    return { org: org.id, detail: orgDetail(root, id) };
  } catch (e) {
    return asActionError(e);
  }
}

export function upsertRoleFromBody(root: string, id: string, b: Body) {
  try {
    const role = obj(b["role"], "role");
    const org = upsertRole(root, id, role);
    const saved = org.roles.find((r) => r.id === role["id"]);
    logUi(root, { action: "org.role.upsert", org: id, role: role["id"] });
    return { warnings: saved ? lintPolicy(saved.id, saved.policy, org.type) : [], detail: orgDetail(root, id) };
  } catch (e) {
    return asActionError(e);
  }
}

export function removeRoleFromBody(root: string, id: string, b: Body) {
  try {
    const role = s(b["id"]);
    if (!role) throw new ActionError("Choose a role.");
    removeRole(root, id, role);
    logUi(root, { action: "org.role.remove", org: id, role });
    return { detail: orgDetail(root, id) };
  } catch (e) {
    return asActionError(e);
  }
}

// ── CLI-backed actions (processes, kill switch, human decisions) ─────────────────────────────────────

/** Maps an org action to an `evolve org …` argv. The UI never starts a process any other way. */
export function planOrgAction(root: string, id: string, name: string, b: Body): { args: string[] } {
  try {
    const org = loadOrg(root, id);
    switch (name) {
      case "start": {
        const role = s(b["role"]);
        if (!role || !org.roles.some((r) => r.id === role)) throw new ActionError("Choose one of the org's roles.");
        const task = (s(b["task"]) ?? "").trim();
        if (!task) throw new ActionError("Describe the task for the agent.");
        if (task.length > 8000) throw new ActionError("Task is too long (max 8000 characters).");
        const requested = b["maxBudgetUsd"] === undefined ? undefined : Number(b["maxBudgetUsd"]);
        if (requested !== undefined && !(requested > 0))
          throw new ActionError("maxBudgetUsd must be a positive number.");
        const capped = startCap(root, id, requested);
        if (!(capped > 0)) throw new ActionError("The org budget is exhausted.", 409);
        if (b["confirmCost"] !== true || Number(b["confirmedCapUsd"]) !== capped)
          throw new ActionError(
            `This starts a real ${org.model} agent that can spend up to $${capped.toFixed(4)} (the cap is reserved from the org budget). Confirm to proceed.`,
            428,
          );
        return { args: ["org", "start", id, "--role", role, "--task", task, "--max-budget-usd", String(capped)] };
      }
      case "board-plan": {
        const goal = (s(b["goal"]) ?? "").trim();
        if (!goal) throw new ActionError("Describe what the lead should plan.");
        if (goal.length > 2000) throw new ActionError("The goal is too long (max 2000 characters).");
        if (goal.startsWith("-")) throw new ActionError("Start the goal with a word, not a dash.");
        const lead = s(b["lead"]);
        if (lead && !org.roles.some((r) => r.id === lead)) throw new ActionError("Unknown lead role.");
        const capped = startCap(root, id);
        if (!(capped > 0)) throw new ActionError("The org budget is exhausted.", 409);
        if (b["confirmCost"] !== true || Number(b["confirmedCapUsd"]) !== capped)
          throw new ActionError(
            `This runs one real ${org.model} lead agent that can spend up to $${capped.toFixed(4)}. Confirm to proceed.`,
            428,
          );
        return {
          args: [
            "org",
            "board",
            id,
            "plan",
            goal,
            "--max-budget-usd",
            String(capped),
            ...(lead ? ["--lead", lead] : []),
          ],
        };
      }
      case "board-run": {
        const m = boardRunMax(root, id);
        if (!m.open) throw new ActionError("No open tasks on the board.", 409);
        if (!(m.capUsd > 0)) throw new ActionError("The org budget is exhausted.", 409);
        if (b["confirmCost"] !== true || Number(b["confirmedMaxUsd"]) !== m.maxUsd)
          throw new ActionError(
            `This runs up to ${m.open} real ${org.model} agent(s), each capped at $${m.capUsd.toFixed(4)}${org.verify.critic.enabled ? `, plus up to ${org.verify.critic.rounds} critic review round(s) per task (each author re-run and review is counted in a $${m.perTaskUsd.toFixed(4)} per-task total)` : ""}, at most $${m.maxUsd.toFixed(4)} in all. Confirm to proceed.`,
            428,
          );
        return {
          args: [
            "org",
            "board",
            id,
            "run",
            "--max-budget-usd",
            String(m.capUsd),
            ...(org.verify.critic.enabled ? ["--task-budget", String(m.perTaskUsd)] : []),
          ],
        };
      }
      case "supervise":
        return { args: ["org", "supervise", id] };
      case "board-clear":
        return { args: ["org", "board", id, "clear"] };
      case "stop":
        return { args: ["org", "stop", id] };
      case "resume":
        return { args: ["org", "resume", id] };
      case "kill":
        if (b["confirm"] !== true)
          throw new ActionError("Confirm the kill switch: every agent in this org stops now.", 428);
        return { args: ["org", "kill", id] };
      case "approve":
      case "reject": {
        const approval = s(b["approval"]) ?? "";
        if (!isApprovalId(approval)) throw new ActionError("Bad approval id.");
        const item = listApprovals(root, id).find((a) => a.id === approval);
        if (!item) throw new ActionError("No such approval.", 404);
        if (item.status !== "pending") throw new ActionError(`This approval is already ${item.status}.`, 409);
        if (b["confirm"] !== true)
          throw new ActionError("Tick the confirmation: this records you as the human decision-maker.", 428);
        let by: string;
        try {
          by = assertHumanName(s(b["by"]));
        } catch {
          throw new ActionError(
            "Type your own name (at least 2 characters). Approvals are human decisions and are never automatic.",
            422,
          );
        }
        const note = (s(b["note"]) ?? "").trim().slice(0, 500);
        return { args: ["org", name, id, approval, "--by", by, ...(note ? ["--note", note] : [])] };
      }
      case "resume-run": {
        const agent = s(b["agent"]) ?? "";
        const info = resumeInfo(root, id, agent);
        if (!info.canResume) throw new ActionError(`Cannot resume ${agent}: ${info.reason}`, 409);
        const capped = startCap(root, id);
        if (!(capped > 0)) throw new ActionError("The org budget is exhausted.", 409);
        if (b["confirmCost"] !== true || Number(b["confirmedCapUsd"]) !== capped)
          throw new ActionError(
            `This relaunches ${agent} as a new real ${org.model} agent that can spend up to $${capped.toFixed(4)}. Confirm to proceed.`,
            428,
          );
        const note = (s(b["note"]) ?? "").trim().slice(0, 500);
        return {
          args: ["org", "resume-run", id, agent, "--max-budget-usd", String(capped), ...(note ? ["--note", note] : [])],
        };
      }
      case "collect": {
        const agent = s(b["agent"]) ?? "";
        if (!listAgents(root, id).some((a) => a.id === agent)) throw new ActionError("Unknown agent.", 404);
        return { args: ["org", "collect", id, "--agent", agent] };
      }
      case "learn": {
        const role = s(b["role"]);
        if (role && !org.roles.some((r) => r.id === role)) throw new ActionError("Unknown role.");
        return { args: ["org", "learn", id, ...(role ? ["--role", role] : [])] };
      }
      case "clean":
        return { args: ["org", "clean", id] };
      default:
        throw new ActionError(`Unknown org action "${name}".`, 404);
    }
  } catch (e) {
    return asActionError(e);
  }
}
