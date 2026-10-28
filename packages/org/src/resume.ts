import { existsSync } from "node:fs";
import { getAgent, ACTIVE, type AgentRecord } from "./agents.js";
import { listApprovals, type Approval } from "./approvals.js";
import { isKilled, isStopped } from "./agents.js";
import { OrgError } from "./layout.js";
import { redactText } from "./redact.js";
import { readOrgTrace } from "./trace-read.js";
import { startAgent, type CliRef, type StartOptions } from "./runner.js";

/**
 * "Resume run" (ADR-0014).
 *
 * Org agents run the host with `--no-session-persistence` on purpose (no transcript is left on disk for anything to
 * read back), so `claude --resume <session>` is not available. The equivalent EvolveKit offers is a context-carrying
 * relaunch: a NEW agent record (own budget cap, own trace, linked both ways) that reuses the old agent's sandbox, so its
 * files and git branch are exactly as the old agent left them, and whose task carries what it needs to carry on: the
 * original task, how the last run ended, its recent activity, and every human decision since (an approved action is
 * allowed once for the role, so the resumed agent simply retries it).
 */

export interface ResumeInfo {
  agent: string;
  canResume: boolean;
  /** Why not, or a one-line description of what a resume would do. */
  reason: string;
  approved: Approval[];
  rejected: Approval[];
  pending: Approval[];
}

const TERMINAL = ["done", "failed", "timeout", "budget", "killed"];

export function resumeInfo(root: string, orgId: string, agentId: string): ResumeInfo {
  const a = getAgent(root, orgId, agentId);
  const none = (reason: string): ResumeInfo => ({
    agent: agentId,
    canResume: false,
    reason,
    approved: [],
    rejected: [],
    pending: [],
  });
  if (!a) return none(`No agent ${agentId}.`);
  const mine = listApprovals(root, orgId).filter((x) => x.agent === agentId);
  const approved = mine.filter((x) => x.status === "approved");
  const rejected = mine.filter((x) => x.status === "rejected");
  const pending = mine.filter((x) => x.status === "pending");
  const base = { agent: agentId, approved, rejected, pending };
  const no = (reason: string): ResumeInfo => ({ ...base, canResume: false, reason });
  if (ACTIVE.includes(a.status)) return no("This agent is still running; there is nothing to resume.");
  if (!TERMINAL.includes(a.status)) return no(`Agent status is ${a.status}.`);
  if (a.resumedBy) return no(`Already resumed as ${a.resumedBy}.`);
  if (a.host === "codex") return no("Resume is only implemented for the Claude host.");
  if (isKilled(root, orgId)) return no("The org is killed. Resume the org first.");
  if (isStopped(root, orgId)) return no("The org is stopped (no new agents). Resume the org first.");
  if (!existsSync(a.sandbox.dir)) return no("This agent's sandbox was cleaned, so there is nothing to continue.");
  return {
    ...base,
    canResume: true,
    reason: approved.length
      ? `${approved.length} approved action(s) are waiting for the agent to retry them.`
      : "Relaunch this agent in its own sandbox with what it did so far.",
  };
}

const cut = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + "…" : s);

/** The task text the resumed agent receives. Everything in it comes from records EvolveKit already wrote (redacted). */
export function buildResumeBrief(root: string, a: AgentRecord, note?: string): string {
  const info = resumeInfo(root, a.org, a.id);
  const lines: string[] = [
    `RESUMED RUN. You are continuing the work of agent ${a.id} (role ${a.role}), whose run ended with status "${a.status}". ` +
      `Its files${a.sandbox.branch ? ` and git branch ${a.sandbox.branch}` : ""} are in your current directory exactly as it left them. Do not start over.`,
    "",
    "ORIGINAL TASK:",
    cut(a.task, 3_000),
    "",
    `HOW THE LAST RUN ENDED: ${cut(redactText(a.error ?? a.summary ?? "(no final message)", 700), 700)}`,
  ];
  const tr = readOrgTrace(root, a.org, a.id);
  if (tr) {
    const calls = tr.events.filter((e) => e.kind === "tool_call").slice(-10);
    if (calls.length) lines.push("", "ITS LAST ACTIONS:", ...calls.map((e) => `- ${cut(e.title, 160)}`));
    const blocked = tr.events
      .filter((e) => e.kind === "decision" && (e.effect === "deny" || e.effect === "needs-approval"))
      .slice(-5);
    if (blocked.length)
      lines.push(
        "",
        "ACTIONS THAT WERE BLOCKED:",
        ...blocked.map((e) => `- ${cut(`${e.resource ?? e.tool} (${e.effect}: ${e.reason ?? ""})`, 200)}`),
      );
  }
  const decisions: string[] = [];
  for (const x of info.approved)
    decisions.push(
      `- ${x.id} (${x.approvalClass}) APPROVED by ${x.resolvedBy ?? "a human"}: ${cut(x.resource, 200)}\n  It is allowed once for your role. Retry exactly that action now, as the very next step of the work it belongs to.`,
    );
  for (const x of info.rejected)
    decisions.push(
      `- ${x.id} (${x.approvalClass}) REJECTED by ${x.resolvedBy ?? "a human"}${x.note ? ` ("${cut(redactText(x.note, 200), 200)}")` : ""}: ${cut(x.resource, 200)}\n  Do not do this or look for a way around it.`,
    );
  for (const x of info.pending)
    decisions.push(`- ${x.id} (${x.approvalClass}) is STILL PENDING: ${cut(x.resource, 200)}\n  Do not attempt it.`);
  if (decisions.length) lines.push("", "HUMAN DECISIONS SINCE THEN:", ...decisions);
  if (note?.trim())
    lines.push("", `NOTE FROM THE HUMAN WHO RESUMED THIS RUN: ${cut(redactText(note.trim(), 600), 600)}`);
  lines.push(
    "",
    "First check where things stand (git status, git log --oneline -5), then finish the task. Report what you did in your final message.",
  );
  return lines.join("\n");
}

export interface ResumeOptions {
  cli: CliRef;
  note?: string;
  wait?: boolean;
  model?: string;
  maxBudgetUsd?: number;
  claudeCommand?: string;
  timeoutMs?: number;
}

/** Relaunches an ended agent with context. Throws an OrgError saying why when it cannot. */
export function resumeRun(root: string, orgId: string, agentId: string, o: ResumeOptions): Promise<AgentRecord> {
  const info = resumeInfo(root, orgId, agentId);
  if (!info.canResume) return Promise.reject(new OrgError(`Cannot resume ${agentId}: ${info.reason}`));
  const a = getAgent(root, orgId, agentId) as AgentRecord;
  const opts: StartOptions = {
    role: a.role,
    task: buildResumeBrief(root, a, o.note),
    cli: o.cli,
    resume: { from: a.id },
    ...(o.wait ? { wait: true } : {}),
    ...(o.model ? { model: o.model } : {}),
    ...(o.maxBudgetUsd ? { maxBudgetUsd: o.maxBudgetUsd } : {}),
    ...(o.claudeCommand ? { claudeCommand: o.claudeCommand } : {}),
    ...(o.timeoutMs ? { timeoutMs: o.timeoutMs } : {}),
  };
  return startAgent(root, orgId, opts);
}
