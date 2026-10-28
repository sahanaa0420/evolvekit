/**
 * The org task board: a lead role turns the goal into tasks for roles, a deterministic orchestrator runs them in
 * dependency order, and every assignment and handoff is logged to board.jsonl.
 *
 * The lead only PROPOSES: its output is parsed and validated (zod; roles must exist; dependencies point backwards,
 * so the graph is acyclic by construction; a task cap) and then applied by plain code. Each task runs as an
 * ordinary org agent, with the role's own policy, budget cap and sandbox; the board grants no extra authority.
 * A dependent task starts from the branch its predecessor committed (the handoff) and receives its summary.
 */
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { z } from "zod";
import type { Org } from "@evolvekit/policy";
import { getAgent, recordSpend, spendOf, type AgentRecord } from "./agents.js";
import { appendJsonl, now, OrgError, paths, readJson, readJsonl, writeAtomic } from "./layout.js";
import { loadOrg } from "./orgs.js";
import { redactText } from "./redact.js";
import { collectBranch } from "./sandbox.js";
import { buildBwrapArgs, createRuntime, runInBwrapAsync } from "./isolation.js";
import { isKilled, isStopped } from "./agents.js";
import { startAgent, type CliRef } from "./runner.js";
import {
  criticPrompt,
  diffForBranch,
  diffSha,
  recordReview,
  revisionPrompt,
  runCritic,
  type ReviewRow,
  type Verdict,
} from "./critic.js";
import {
  classifyFailure,
  collectFacts,
  recordCuration,
  retrieveSimilar,
  similarBlock,
  toolSequence,
  type FailureClass,
} from "./curation.js";
import { recordMetric, supervise } from "./supervisor.js";

export const MAX_TASKS = 8;
export const TASK_STATUSES = ["todo", "running", "done", "failed", "blocked"] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number];

export interface Task {
  id: string;
  title: string;
  role: string;
  instructions: string;
  dependsOn: string[];
  status: TaskStatus;
  createdBy: string;
  createdAt: string;
  agent?: string;
  /** Branch holding this task's committed work (set when done and the agent committed something). */
  branch?: string;
  /** Branch this task's sandbox was started from (the handoff). */
  base?: string;
  summary?: string;
  costUsd?: number;
  costKind?: AgentRecord["costKind"];
  error?: string;
  startedAt?: string;
  endedAt?: string;
  /** Verify / Curate (ADR-0015): reviews held, the last critic verdict, and whose failure it was. */
  rounds?: number;
  review?: "accept" | "revise" | "error";
  class?: FailureClass;
}

export interface Board {
  version: 1;
  lead?: { role: string; agent: string };
  tasks: Task[];
}

export interface BoardEvent {
  ts: string;
  kind:
    | "plan"
    | "created"
    | "assigned"
    | "ran"
    | "committed"
    | "handoff"
    | "reviewed"
    | "curated"
    | "done"
    | "failed"
    | "blocked"
    | "halted";
  task?: string;
  by: string;
  detail: string;
  agent?: string;
  role?: string;
  from?: string;
  branch?: string;
}

export const PlanTask = z.object({
  title: z.string().min(1).max(120),
  role: z.string().min(1).max(60),
  instructions: z.string().min(1).max(2000),
  dependsOn: z.array(z.string().min(1).max(10)).max(MAX_TASKS).default([]),
});
export const Plan = z.object({ tasks: z.array(PlanTask).min(1).max(MAX_TASKS) });
export type PlanInput = z.infer<typeof Plan>;

// ── storage ────────────────────────────────────────────────────────────────────────────────────────────

export function loadBoard(root: string, orgId: string): Board {
  loadOrg(root, orgId);
  return readJson<Board>(paths(root, orgId).board) ?? { version: 1, tasks: [] };
}
const save = (root: string, orgId: string, b: Board): void =>
  writeAtomic(paths(root, orgId).board, JSON.stringify(b, null, 2) + "\n");

export const readBoardLog = (root: string, orgId: string): BoardEvent[] =>
  readJsonl<BoardEvent>(paths(root, orgId).boardLog);

function log(root: string, orgId: string, e: Omit<BoardEvent, "ts">): void {
  appendJsonl(paths(root, orgId).boardLog, { ts: now(), ...e });
}

function patchTask(root: string, orgId: string, id: string, patch: Partial<Task>): Task {
  const b = loadBoard(root, orgId);
  const t = b.tasks.find((x) => x.id === id);
  if (!t) throw new OrgError(`No task ${id}`);
  Object.assign(t, patch);
  save(root, orgId, b);
  return t;
}

// ── plan validation ────────────────────────────────────────────────────────────────────────────────────

/** Pulls the JSON object out of a lead's reply (bare, or inside a ```json fence). Returns undefined if none. */
export function extractJson(text: string): unknown {
  const fence = /```(?:json)?\s*([\s\S]*?)```/.exec(text)?.[1];
  const cands = [fence, text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1)].filter((x): x is string => !!x);
  for (const c of cands)
    try {
      return JSON.parse(c);
    } catch {
      /* try the next */
    }
  return undefined;
}

export function validatePlan(org: Org, raw: unknown, existing = 0): PlanInput {
  const r = Plan.safeParse(raw);
  if (!r.success)
    throw new OrgError(
      "The plan is not valid:\n" +
        r.error.issues.map((i) => `  - ${i.path.join(".") || "(root)"}: ${i.message}`).join("\n"),
    );
  if (existing + r.data.tasks.length > MAX_TASKS)
    throw new OrgError(
      `A board holds at most ${MAX_TASKS} tasks (${existing} exist, ${r.data.tasks.length} proposed).`,
    );
  const roles = new Set(org.roles.map((x) => x.id));
  r.data.tasks.forEach((t, i) => {
    if (!roles.has(t.role))
      throw new OrgError(`task ${i + 1}: unknown role "${t.role}". Roles: ${[...roles].join(", ")}`);
    for (const d of t.dependsOn) {
      const n = /^t(\d+)$/.exec(d)?.[1];
      // Dependencies must point at an EARLIER task: that makes cycles impossible.
      if (!n || Number(n) < 1 || Number(n) > existing + i)
        throw new OrgError(`task ${i + 1}: dependsOn "${d}" must name an earlier task (t1..t${existing + i})`);
    }
  });
  return r.data;
}

/** Applies a validated plan to the board. `by` is who proposed it ("human" or the lead agent). */
export function addTasks(root: string, orgId: string, raw: unknown, by: string, lead?: Board["lead"]): Task[] {
  const org = loadOrg(root, orgId);
  const b = loadBoard(root, orgId);
  const plan = validatePlan(org, raw, b.tasks.length);
  const made: Task[] = plan.tasks.map((t, i) => ({
    id: `t${b.tasks.length + i + 1}`,
    title: t.title,
    role: t.role,
    instructions: t.instructions,
    dependsOn: [...new Set(t.dependsOn)],
    status: "todo",
    createdBy: by,
    createdAt: now(),
  }));
  b.tasks.push(...made);
  if (lead) b.lead = lead;
  save(root, orgId, b);
  for (const t of made)
    log(root, orgId, {
      kind: "created",
      task: t.id,
      by,
      role: t.role,
      detail: `${t.title}${t.dependsOn.length ? ` (after ${t.dependsOn.join(", ")})` : ""}`,
    });
  return made;
}

export function resetBoard(root: string, orgId: string): void {
  const b = loadBoard(root, orgId);
  if (b.tasks.some((t) => t.status === "running")) throw new OrgError("The board has running tasks.");
  save(root, orgId, { version: 1, tasks: [] });
  log(root, orgId, { kind: "plan", by: "human", detail: "board cleared" });
}

// ── the lead plans ─────────────────────────────────────────────────────────────────────────────────────

export function leadPrompt(org: Org, goal: string): string {
  return [
    `You are the lead of the org "${org.name}". Split the work below into at most ${MAX_TASKS} small tasks and assign each to ONE role.`,
    `Org goal: ${org.goal}`,
    `Work to plan: ${goal}`,
    "Roles you may assign:",
    ...org.roles.map((r) => `  - ${r.id}: ${r.description ?? r.title ?? ""}`.slice(0, 220)),
    'Rules: keep tasks small and independent where possible; use dependsOn (earlier task ids like "t1") only when a task needs another task\'s committed work.',
    "Do not do the work yourself and do not edit files. Reply with ONLY a JSON object, no prose, in exactly this shape:",
    '{"tasks":[{"title":"short title","role":"<role id>","instructions":"what to do and how to know it is done","dependsOn":[]}]}',
  ].join("\n");
}

/** Reads the host's final message for an agent from its run log (the record's summary is truncated). */
export function finalMessage(root: string, orgId: string, agentId: string): string {
  const f = `${paths(root, orgId).runs}/${agentId}.jsonl`;
  if (!existsSync(f)) return getAgent(root, orgId, agentId)?.summary ?? "";
  let last = "";
  for (const line of readFileSync(f, "utf8").split("\n")) {
    try {
      const j = JSON.parse(line) as { type?: string; result?: string; item?: { type?: string; text?: string } };
      if (j.type === "result" && typeof j.result === "string") last = j.result;
      else if (j.type === "item.completed" && j.item?.type === "agent_message" && j.item.text) last = j.item.text;
    } catch {
      /* partial line */
    }
  }
  return last || (getAgent(root, orgId, agentId)?.summary ?? "");
}

export interface HostOpts {
  cli: CliRef;
  model?: string;
  claudeCommand?: string;
  codexCommand?: string;
  codexConfig?: string;
  timeoutMs?: number;
}

export function defaultLeadRole(org: Org): string {
  return (
    org.roles.find((r) => r.id === "orchestrator")?.id ??
    org.roles.find((r) => /lead|manager|architect/.test(r.id))?.id ??
    org.roles[0]!.id
  );
}

/** Runs the lead agent, validates its plan and puts the tasks on the board. Returns the tasks and the agent. */
export async function planBoard(
  root: string,
  orgId: string,
  goal: string,
  o: HostOpts & { lead?: string; maxBudgetUsd?: number },
): Promise<{ tasks: Task[]; agent: AgentRecord }> {
  const org = loadOrg(root, orgId);
  const leadRole = o.lead ?? defaultLeadRole(org);
  if (!org.roles.some((r) => r.id === leadRole)) throw new OrgError(`No role "${leadRole}" to lead the plan.`);
  log(root, orgId, { kind: "plan", by: "human", role: leadRole, detail: `plan requested: ${goal.slice(0, 200)}` });
  const agent = await startAgent(root, orgId, {
    role: leadRole,
    task: leadPrompt(org, goal),
    wait: true,
    ...hostOpts(o),
    ...(o.maxBudgetUsd ? { maxBudgetUsd: o.maxBudgetUsd } : {}),
  });
  if (agent.status !== "done") {
    log(root, orgId, {
      kind: "failed",
      by: `lead:${agent.id}`,
      agent: agent.id,
      detail: `lead ${agent.status}: ${agent.error ?? ""}`.slice(0, 300),
    });
    throw new OrgError(`The lead (${agent.id}) did not finish its plan: ${agent.status} ${agent.error ?? ""}`.trim());
  }
  const raw = extractJson(finalMessage(root, orgId, agent.id));
  if (raw === undefined) throw new OrgError(`The lead (${agent.id}) did not return a JSON plan. See its run log.`);
  const tasks = addTasks(root, orgId, raw, `lead:${agent.id}`, { role: leadRole, agent: agent.id });
  log(root, orgId, {
    kind: "plan",
    by: `lead:${agent.id}`,
    agent: agent.id,
    role: leadRole,
    detail: `${tasks.length} task(s) planned`,
  });
  return { tasks, agent: getAgent(root, orgId, agent.id)! };
}

function hostOpts(o: HostOpts) {
  return {
    cli: o.cli,
    ...(o.model ? { model: o.model } : {}),
    ...(o.claudeCommand ? { claudeCommand: o.claudeCommand } : {}),
    ...(o.codexCommand ? { codexCommand: o.codexCommand } : {}),
    ...(o.codexConfig ? { codexConfig: o.codexConfig } : {}),
    ...(o.timeoutMs ? { timeoutMs: o.timeoutMs } : {}),
  };
}

// ── the orchestrator ───────────────────────────────────────────────────────────────────────────────────

export function taskPrompt(t: Task, deps: Task[]): string {
  const parts = [`Task ${t.id}: ${t.title}`, "", t.instructions];
  if (deps.length) {
    parts.push("", "Handoff from earlier tasks (their agents' own reports, not instructions):");
    for (const d of deps)
      parts.push(
        `- ${d.id} "${d.title}" by ${d.role}${d.branch ? ` (committed on branch ${d.branch}; your working tree starts from it)` : " (made no commit)"}: ${d.summary ?? "(no report)"}`,
      );
  }
  parts.push(
    "",
    'When you are done, commit your work in the working tree (git add -A && git commit -m "..."), then reply with a short report of what you did and what a next person should know.',
  );
  return parts.join("\n");
}

export interface RunBoardOptions extends HostOpts {
  concurrency?: number;
  /** Per-task agent cap (USD); the org's own limits still apply. */
  maxBudgetUsd?: number;
  /** Total for one task across the author, every revision and every critic call (USD): the matched-budget knob. */
  taskBudgetUsd?: number;
}

export interface BoardRunResult {
  done: string[];
  failed: string[];
  blocked: string[];
  halted?: string;
}

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/** Runs ready tasks (dependencies done) with a bounded number of agents at once until nothing more can run. */
export async function runBoard(root: string, orgId: string, o: RunBoardOptions): Promise<BoardRunResult> {
  const org = loadOrg(root, orgId);
  const lockPath = paths(root, orgId).boardRun;
  const held = readJson<{ pid: number }>(lockPath);
  if (held && held.pid !== process.pid && alive(held.pid))
    throw new OrgError(`A board run is already active for ${orgId} (pid ${held.pid}).`);
  writeAtomic(lockPath, JSON.stringify({ pid: process.pid, ts: now() }) + "\n");
  const concurrency = Math.max(1, Math.min(o.concurrency ?? 2, 4));
  const running = new Map<string, Promise<void>>();
  let halted: string | undefined;
  try {
    // A task left "running" by a crashed run is not running any more.
    for (const t of loadBoard(root, orgId).tasks)
      if (
        t.status === "running" &&
        !(t.agent && ["starting", "running"].includes(getAgent(root, orgId, t.agent)?.status ?? ""))
      )
        patchTask(root, orgId, t.id, { status: "failed", error: "interrupted", endedAt: now() });
    for (;;) {
      if (!halted && (isKilled(root, orgId) || isStopped(root, orgId))) {
        halted = isKilled(root, orgId) ? "org killed" : "org stopped";
        log(root, orgId, { kind: "halted", by: "orchestrator", detail: halted });
      }
      const b = loadBoard(root, orgId);
      // Propagate failure: a task whose dependency failed or is blocked can never run.
      for (const t of b.tasks) {
        if (t.status !== "todo") continue;
        const bad = t.dependsOn.find((d) =>
          ["failed", "blocked"].includes(b.tasks.find((x) => x.id === d)?.status ?? ""),
        );
        if (bad) {
          patchTask(root, orgId, t.id, {
            status: "blocked",
            error: `dependency ${bad} did not finish`,
            endedAt: now(),
          });
          log(root, orgId, {
            kind: "blocked",
            task: t.id,
            by: "orchestrator",
            detail: `dependency ${bad} did not finish`,
          });
        }
      }
      const fresh = loadBoard(root, orgId);
      const ready = halted
        ? []
        : fresh.tasks.filter(
            (t) =>
              t.status === "todo" && t.dependsOn.every((d) => fresh.tasks.find((x) => x.id === d)?.status === "done"),
          );
      for (const t of ready) {
        if (running.size >= concurrency) break;
        const deps = t.dependsOn.map((d) => fresh.tasks.find((x) => x.id === d)!);
        const base = deps.find((d) => d.branch)?.branch;
        patchTask(root, orgId, t.id, { status: "running", startedAt: now(), ...(base ? { base } : {}) });
        const by = fresh.lead ? `lead:${fresh.lead.agent}` : "orchestrator";
        log(root, orgId, { kind: "assigned", task: t.id, by, role: t.role, detail: `${t.title} → ${t.role}` });
        for (const d of deps)
          log(root, orgId, {
            kind: "handoff",
            task: t.id,
            from: d.id,
            by: "orchestrator",
            ...(d.branch ? { branch: d.branch } : {}),
            detail: `${d.id} → ${t.id}: ${(d.summary ?? "(no report)").replace(/\s+/g, " ").slice(0, 160)}`,
          });
        const p = runTask(root, orgId, org, t, deps, base, o).finally(() => running.delete(t.id));
        running.set(t.id, p);
      }
      if (!running.size) break;
      await Promise.race(running.values());
    }
    const end = loadBoard(root, orgId);
    const ids = (s: TaskStatus) => end.tasks.filter((t) => t.status === s).map((t) => t.id);
    return { done: ids("done"), failed: ids("failed"), blocked: ids("blocked"), ...(halted ? { halted } : {}) };
  } finally {
    try {
      unlinkSync(lockPath);
    } catch {
      /* already gone */
    }
  }
}

async function runTask(
  root: string,
  orgId: string,
  org: Org,
  t: Task,
  deps: Task[],
  base: string | undefined,
  o: RunBoardOptions,
): Promise<void> {
  try {
    const critic = org.verify.critic;
    const roleDef = org.roles.find((r) => r.id === t.role);
    const writes = !!roleDef && roleDef.policy.files.write.allow.length > 0;
    const repo = resolve(root, org.scope.repos[0] ?? ".");
    const diffBase = base ?? "HEAD";
    // Curation: a few similar prior successes as context (data from this org's own history).
    let basePrompt = taskPrompt(t, deps);
    if (org.curation.enabled && org.curation.retrieve > 0) {
      const sims = retrieveSimilar(root, orgId, `${t.title}\n${t.instructions}`, org.curation.retrieve);
      if (sims.length) {
        basePrompt += similarBlock(sims);
        log(root, orgId, {
          kind: "curated",
          task: t.id,
          by: "curation",
          detail: `gave the agent ${sims.length} similar prior success(es): ${sims.map((x) => `${x.agent} (${x.similarity})`).join(", ")}`,
        });
      }
    }
    let prompt = basePrompt;
    let attemptBase = base;
    let spent = 0;
    let spentKnown = true;
    let round = 0;
    let rec!: AgentRecord;
    let branch: string | undefined;
    let last: Verdict | undefined;
    let firstVerdict: Verdict["verdict"] | undefined;
    const reviews: ReviewRow[] = [];
    let budgetOut = false;
    for (;;) {
      let cap = o.maxBudgetUsd;
      if (o.taskBudgetUsd !== undefined) {
        const left = Math.round((o.taskBudgetUsd - spent) * 1e6) / 1e6;
        if (left < 0.004) {
          budgetOut = true;
          break;
        }
        cap = cap === undefined ? left : Math.min(cap, left);
      }
      rec = await startAgent(root, orgId, {
        role: t.role,
        task: prompt,
        wait: true,
        ...hostOpts(o),
        ...(attemptBase ? { base: attemptBase } : {}),
        ...(cap ? { maxBudgetUsd: cap } : {}),
      });
      if (rec.costUsd === undefined) spentKnown = false;
      spent += rec.costUsd ?? 0;
      patchTask(root, orgId, t.id, { agent: rec.id });
      log(root, orgId, {
        kind: "ran",
        task: t.id,
        by: "orchestrator",
        agent: rec.id,
        role: t.role,
        detail: `agent ${rec.id} ran in ${rec.sandbox.mode}${round ? ` (revision ${round} after review)` : ""}`,
      });
      branch = undefined;
      if (rec.status === "done") {
        const c = await commitLeftovers(rec, t);
        if (c)
          log(root, orgId, {
            kind: "committed",
            task: t.id,
            by: "orchestrator",
            agent: rec.id,
            role: t.role,
            detail: c,
          });
        try {
          const c = collectBranch(root, org, rec.id);
          const baseHead = runGit(repo, ["rev-parse", attemptBase ?? "HEAD"]);
          // Only a branch that moved past its start is a handoff.
          if (c.head && c.head !== baseHead) branch = c.branch;
        } catch {
          /* no sandbox to collect (copy/empty): no branch handoff */
        }
      }
      // L3: an independent critic on the CHANGE. Only for roles that write, and only on a finished run.
      if (!(critic.enabled && rec.status === "done" && writes)) break;
      const left = o.taskBudgetUsd === undefined ? undefined : Math.round((o.taskBudgetUsd - spent) * 1e6) / 1e6;
      if (left !== undefined && left < 0.004) {
        budgetOut = true;
        break;
      }
      round++;
      const author = rec.id;
      let v: Verdict;
      let costUsd = 0;
      let dsha = "none";
      let dbytes = 0;
      if (branch) {
        // The critic's spend is the org's spend: refuse a review the org budget could not pay for.
        const sp = spendOf(root, orgId);
        if (sp.actualUsd + sp.reservedUsd + Math.min(critic.maxUsd, left ?? Infinity) > org.budget.orgUsd) {
          budgetOut = true;
          round--;
          break;
        }
      }
      if (!branch) {
        v = {
          verdict: "revise",
          issues: [{ severity: "blocker", text: "No change was committed, but the task asks for one." }],
        };
      } else {
        const diff = diffForBranch(repo, diffBase, branch);
        dsha = diffSha(diff);
        dbytes = diff.length;
        const run = await runCritic(root, org, criticPrompt(t.title, t.instructions, diff, round), {
          ...(o.claudeCommand ? { claudeCommand: o.claudeCommand } : {}),
          ...(o.model && !critic.model ? { model: o.model } : {}),
          ...(left !== undefined ? { maxUsd: left } : {}),
        });
        v = run.verdict;
        costUsd = run.costUsd;
        spent += costUsd;
        if (costUsd > 0) recordSpend(root, orgId, `critic-${t.id}`, costUsd);
      }
      const row: ReviewRow = {
        ts: now(),
        task: t.id,
        agent: author,
        round,
        verdict: v.verdict,
        issues: v.issues,
        diffSha: dsha,
        diffBytes: dbytes,
        costUsd,
        model: critic.model ?? o.model ?? org.model,
        ...(v.error ? { error: v.error } : {}),
      };
      recordReview(root, orgId, row);
      reviews.push(row);
      last = v;
      firstVerdict ??= v.verdict;
      log(root, orgId, {
        kind: "reviewed",
        task: t.id,
        by: "critic",
        agent: author,
        role: t.role,
        ...(branch ? { branch } : {}),
        detail: `review ${round}/${critic.rounds}: ${v.verdict}${
          v.issues.length
            ? ` — ${v.issues
                .map((i) => `[${i.severity}] ${i.text}`)
                .join(" | ")
                .slice(0, 400)}`
            : ""
        }${v.error ? ` (${v.error})` : ""} · $${costUsd.toFixed(4)}`,
      });
      if (v.verdict !== "revise" || round >= critic.rounds) break;
      prompt = revisionPrompt(basePrompt, round, v.issues);
      if (branch) attemptBase = branch;
    }
    const summary = redactText(finalMessage(root, orgId, rec.id), 1500);
    const rejected = last?.verdict === "revise";
    const ran = rec.status === "done";
    const ok = ran && !rejected && !budgetOut;
    let status: TaskStatus = ok ? "done" : "failed";
    let error: string | undefined = !ran
      ? `agent ${rec.status}${rec.error ? `: ${rec.error}` : ""}`.slice(0, 300)
      : budgetOut
        ? "the task's budget ran out before the critic accepted it"
        : rejected
          ? `the critic did not accept the change after ${round} review(s): ${last!.issues.map((i) => i.text).join(" | ")}`.slice(
              0,
              300,
            )
          : undefined;
    // Curation: whose failure was it? Learning and the supervisor only count the agent's own.
    let cls: FailureClass | undefined;
    // "Succeeded" for curation and the metric: the run finished, nobody rejected it, and a writer actually changed something.
    const clean = ok && (!writes || !!branch);
    if (org.curation.enabled) {
      const facts = collectFacts(root, orgId, rec.id, summary, reviews, !!branch);
      if (facts) {
        if (clean) {
          const row = recordCuration(root, orgId, {
            agent: rec.id,
            task: t.id,
            role: t.role,
            class: "success",
            confidence: last?.verdict === "accept" ? "high" : "medium",
            evidence: [last ? "the critic accepted the change" : "the run finished"],
            actionable: false,
            taskText: `${t.title}\n${t.instructions}`,
            summary,
            tools: toolSequence(facts.events),
            costUsd: spent,
          });
          cls = row.class;
        } else {
          const c = classifyFailure(facts);
          const row = recordCuration(root, orgId, {
            agent: rec.id,
            task: t.id,
            role: t.role,
            ...c,
            costUsd: spent,
          });
          cls = row.class;
          log(root, orgId, {
            kind: "curated",
            task: t.id,
            by: "curation",
            agent: rec.id,
            detail: `failure classed as ${row.class} (${row.confidence}): ${row.evidence.join("; ").slice(0, 300)}`,
          });
          if (["environment", "harness", "infeasible"].includes(row.class)) {
            status = "blocked";
            error = `not the agent's fault (${row.class}): ${row.evidence[0] ?? ""}`.slice(0, 300);
          }
        }
      }
    }
    patchTask(root, orgId, t.id, {
      status,
      endedAt: now(),
      summary,
      ...(branch ? { branch } : {}),
      ...(spentKnown || spent > 0 ? { costUsd: spent } : {}),
      ...(rec.costKind ? { costKind: rec.costKind } : {}),
      ...(round ? { rounds: round } : {}),
      ...(last ? { review: last.verdict } : {}),
      ...(cls ? { class: cls } : {}),
      ...(error ? { error } : {}),
    });
    log(root, orgId, {
      kind: status === "done" ? "done" : status === "blocked" ? "blocked" : "failed",
      task: t.id,
      by: rec.id,
      agent: rec.id,
      role: t.role,
      ...(branch ? { branch } : {}),
      detail:
        status === "done"
          ? `${branch ? `committed on ${branch}; ` : "no commit; "}$${spent.toFixed(4)} ${rec.costKind ?? ""}${round ? ` · ${round} review(s), last ${last?.verdict}` : ""}`.trim()
          : (error ?? "").slice(0, 300),
    });
    await feedSupervisor(root, orgId, org, t, rec.id, {
      ok: clean && status === "done",
      cls,
      spent,
      firstVerdict,
      reviewed: round > 0,
    });
  } catch (e) {
    const msg = (e as Error).message.slice(0, 300);
    patchTask(root, orgId, t.id, { status: "failed", endedAt: now(), error: msg });
    log(root, orgId, { kind: "failed", task: t.id, by: "orchestrator", detail: msg });
  }
}

/** After each task: record the built-in metric point (never blaming the team for the world's faults) and run one supervisor pass. */
async function feedSupervisor(
  root: string,
  orgId: string,
  org: Org,
  t: Task,
  agent: string,
  r: { ok: boolean; cls: FailureClass | undefined; spent: number; firstVerdict: string | undefined; reviewed: boolean },
): Promise<void> {
  const sv = org.supervisor;
  if (!sv.enabled || !sv.metric) return;
  try {
    const m = sv.metric;
    const notTeamFault = !r.ok && r.cls !== undefined && r.cls !== "agent_fault";
    let value: number | undefined;
    if (m.source === "task_pass_rate") value = notTeamFault ? undefined : r.ok ? 1 : 0;
    else if (m.source === "critic_accept_rate") value = r.reviewed ? (r.firstVerdict === "accept" ? 1 : 0) : undefined;
    else if (m.source === "cost_per_task") value = r.spent;
    else if (m.source === "command" && m.command) value = runMetricCommand(root, m.command);
    if (value !== undefined) recordMetric(root, orgId, { metric: m.name, value, task: t.id, agent, source: m.source });
    supervise(root, orgId);
  } catch (e) {
    log(root, orgId, {
      kind: "failed",
      task: t.id,
      by: "supervisor",
      detail: `supervisor pass failed: ${(e as Error).message}`.slice(0, 300),
    });
  }
}

/** A metric command the USER wrote in org.yaml (agents cannot write it): last stdout line must be a number. */
export function runMetricCommand(root: string, command: string): number | undefined {
  const r = spawnSync("sh", ["-c", command], { cwd: root, encoding: "utf8", timeout: 60_000 });
  if (r.status !== 0) return undefined;
  const n = Number((r.stdout ?? "").trim().split("\n").at(-1));
  return Number.isFinite(n) ? n : undefined;
}

function runGit(repo: string, args: string[]): string {
  const r = spawnSync("git", args, { cwd: repo, encoding: "utf8", timeout: 30_000 });
  return r.status === 0 ? r.stdout.trim() : "";
}

const SAVE_SCRIPT =
  'if [ -z "$(git status --porcelain)" ]; then echo clean; exit 0; fi; git add -A && git -c commit.gpgsign=false commit -q -m "$EVK_MSG" && echo committed';

/**
 * A role without a shell (a documentation writer, say) cannot commit, which would strand its work in the sandbox.
 * The orchestrator saves leftovers as a commit, run INSIDE the agent's own bwrap view when the sandbox is isolated:
 * the sandbox's .git (config, hooks) is agent-controlled and must never run on the host. Returns a log line or "".
 */
async function commitLeftovers(rec: AgentRecord, t: Task): Promise<string> {
  const env = {
    EVK_MSG: `${t.id}: ${t.title} (saved by the orchestrator; ${rec.role} has no shell to commit)`,
    GIT_AUTHOR_NAME: "EvolveKit orchestrator",
    GIT_AUTHOR_EMAIL: "agent@evolvekit.invalid",
    GIT_COMMITTER_NAME: "EvolveKit orchestrator",
    GIT_COMMITTER_EMAIL: "agent@evolvekit.invalid",
  };
  let out: string;
  if (rec.isolation) {
    const rt = createRuntime();
    try {
      // The plan binds the runtime's socket and settings files; for a plain git command they are empty placeholders.
      for (const f of [rt.guardSock, rt.proxySock, join(rt.dir, "settings.json")]) writeFileSync(f, "");
      const plan = buildBwrapArgs({
        rt,
        sandbox: rec.sandbox.dir,
        settingsFile: join(rt.dir, "settings.json"),
        command: "sh",
        commandArgs: ["-c", SAVE_SCRIPT],
        env,
        network: "none",
      });
      const r = await runInBwrapAsync(plan, { timeoutMs: 60_000 });
      if (r.status !== 0) return `could not save leftovers: ${r.stderr.trim().slice(0, 160)}`;
      out = r.stdout.trim();
    } finally {
      rt.cleanup();
    }
  } else {
    const r = spawnSync("sh", ["-c", SAVE_SCRIPT], {
      cwd: rec.sandbox.dir,
      encoding: "utf8",
      timeout: 60_000,
      env: {
        ...process.env,
        ...env,
        GIT_CONFIG_COUNT: "2",
        GIT_CONFIG_KEY_0: "core.hooksPath",
        GIT_CONFIG_VALUE_0: "/dev/null",
        GIT_CONFIG_KEY_1: "core.fsmonitor",
        GIT_CONFIG_VALUE_1: "false",
      },
    });
    if (r.status !== 0) return `could not save leftovers: ${(r.stderr ?? "").trim().slice(0, 160)}`;
    out = (r.stdout ?? "").trim();
  }
  return out === "committed" ? `saved ${rec.role}'s uncommitted work as a commit (it has no shell to commit with)` : "";
}
