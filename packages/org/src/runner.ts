import { spawn, spawnSync } from "node:child_process";
import { appendFileSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Org, Role } from "@evolvekit/policy";
import {
  ACTIVE,
  getAgent,
  listAgents,
  nextAgentId,
  recordSpend,
  saveAgent,
  settingsPath,
  spendOf,
  updateAgent,
  isKilled,
  isStopped,
  type AgentRecord,
  type AgentStatus,
} from "./agents.js";
import { expirePending } from "./approvals.js";
import { appendJsonl, ensureDir, now, OrgError, paths, writeAtomic } from "./layout.js";
import { installOrgSkills } from "./learn.js";
import { loadOrg } from "./orgs.js";
import { redactText, redactValue } from "./redact.js";
import { createSandbox } from "./sandbox.js";

export interface CliRef {
  node: string;
  bin: string;
}

const q = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
export const guardCommand = (cli: CliRef): string => `${q(cli.node)} ${q(cli.bin)} org guard`;
export const recordCommand = (cli: CliRef): string => `${q(cli.node)} ${q(cli.bin)} hook claude`;

const RECORD_EVENTS: { event: string; matcher?: string }[] = [
  { event: "SessionStart" },
  { event: "SessionEnd" },
  { event: "UserPromptSubmit" },
  { event: "PreToolUse", matcher: "*" },
  { event: "PostToolUse", matcher: "*" },
  { event: "PostToolUseFailure", matcher: "*" },
  { event: "Stop" },
  { event: "SubagentStop" },
];

/** Hook settings handed to the host with `--settings`. They live outside the sandbox, so the agent cannot edit them. */
export function buildSettings(cli: CliRef, org: Org): Record<string, unknown> {
  const hooks: Record<string, unknown[]> = {};
  const timeout = 30 + org.approvals.waitSeconds;
  for (const { event, matcher } of RECORD_EVENTS) {
    const groups: unknown[] = [];
    if (event === "PreToolUse")
      groups.push({ matcher: "*", hooks: [{ type: "command", command: guardCommand(cli), timeout }] });
    groups.push({
      ...(matcher ? { matcher } : {}),
      hooks: [{ type: "command", command: recordCommand(cli), timeout: 30 }],
    });
    hooks[event] = groups;
  }
  return { hooks };
}

const BUILTIN_SHELL = new Set(["Bash", "BashOutput", "KillShell"]);
const hasWild = (s: string) => /[*?[\]{}]/.test(s);

export interface ToolArgs {
  /** Undefined = do not restrict the host's built-in tool set (the role allows `*`). */
  tools?: string[];
  allowed: string[];
  disallowed: string[];
}

/** Host-side tool allowlist derived from the role. A second layer: the guard remains the authority. */
export function toolsFor(org: Org, role: Role): ToolArgs {
  const p = role.policy.tools;
  const scope = org.scope.tools;
  const wildAll = p.allow.includes("*");
  const names = p.allow.filter((t) => !t.startsWith("mcp__") && !hasWild(t));
  let builtins = wildAll ? [] : names;
  if (scope.length) builtins = builtins.filter((t) => scope.includes(t) || scope.includes("*"));
  builtins = builtins.filter((t) => !p.deny.includes(t));
  if (org.type === "marketing") builtins = builtins.filter((t) => !BUILTIN_SHELL.has(t));
  const mcp = p.allow.filter(
    (t) => t.startsWith("mcp__") && org.scope.connectors.some((c) => t.startsWith(`mcp__${c}__`) || t === `mcp__${c}`),
  );
  const disallowed = [...p.deny.filter((t) => !hasWild(t)), ...(org.type === "marketing" ? [...BUILTIN_SHELL] : [])];
  return { ...(wildAll && !scope.length ? {} : { tools: builtins }), allowed: [...builtins, ...mcp], disallowed };
}

const ENV_KEEP = [
  /^(PATH|HOME|USER|LOGNAME|LANG|TERM|TMPDIR|SHELL|TZ|COLORTERM|NO_COLOR)$/,
  /^LC_/,
  /^XDG_/,
  /^ANTHROPIC_/,
  /^CLAUDE_/,
  /^(HTTPS?_PROXY|NO_PROXY|ALL_PROXY|https?_proxy|no_proxy|SSL_CERT_FILE|NODE_EXTRA_CA_CERTS)$/,
];

/** Least-privilege environment: no tokens for GitHub, npm, cloud providers, etc. leak to the agent. */
export function agentEnv(
  base: NodeJS.ProcessEnv,
  id: { org: string; role: string; agent: string; root: string; sandbox: string },
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(base)) if (v !== undefined && ENV_KEEP.some((r) => r.test(k))) env[k] = v;
  return {
    ...env,
    EVOLVEKIT_ORG: id.org,
    EVOLVEKIT_ROLE: id.role,
    EVOLVEKIT_AGENT: id.agent,
    EVOLVEKIT_ROOT: id.root,
    EVOLVEKIT_SANDBOX: id.sandbox,
    CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1",
    GIT_AUTHOR_NAME: `EvolveKit ${id.org}/${id.role}`,
    GIT_AUTHOR_EMAIL: "agent@evolvekit.invalid",
    GIT_COMMITTER_NAME: `EvolveKit ${id.org}/${id.role}`,
    GIT_COMMITTER_EMAIL: "agent@evolvekit.invalid",
    GIT_TERMINAL_PROMPT: "0",
  };
}

export function systemPrompt(org: Org, role: Role, agent: string): string {
  return [
    `You are agent "${agent}" with role "${role.title ?? role.id}" in the org "${org.name}".`,
    `Org goal: ${org.goal}`,
    role.description ? `Your role: ${role.description}` : "",
    "Your permissions are enforced by a policy outside your control. A denied action is final: do not try to work around it with other commands, encodings or paths.",
    "If an action needs human approval it is queued automatically; do not retry it, continue with other permitted work, and mention the pending approval in your final message.",
    "Work only inside the current directory.",
  ]
    .filter(Boolean)
    .join("\n");
}

export interface StartOptions {
  role: string;
  task: string;
  cli: CliRef;
  model?: string;
  maxBudgetUsd?: number;
  /** Run the supervisor in this process and resolve when the agent has finished. */
  wait?: boolean;
  /** Override the host executable (tests). */
  claudeCommand?: string;
  timeoutMs?: number;
}

/** Verifies the very hook command the host will run: a malformed deploy must fail closed, not open. */
export function preflight(cli: CliRef, env: NodeJS.ProcessEnv, sandbox: string): { ok: boolean; detail: string } {
  const payload = JSON.stringify({
    hook_event_name: "PreToolUse",
    tool_name: "Read",
    tool_input: { file_path: ".env" },
    cwd: sandbox,
  });
  const r = spawnSync(guardCommand(cli), {
    shell: true,
    input: payload,
    encoding: "utf8",
    timeout: 20_000,
    env: { ...env, EVOLVEKIT_GUARD_PROBE: "1" },
  });
  if (r.status === 2) return { ok: true, detail: "guard denies a secret read (exit 2)" };
  return { ok: false, detail: `guard probe exited ${String(r.status)} ${(r.stderr ?? "").slice(0, 200)}` };
}

export function startAgent(root: string, orgId: string, o: StartOptions): Promise<AgentRecord> {
  try {
    return startAgentSync(root, orgId, o);
  } catch (e) {
    return Promise.reject(e instanceof Error ? e : new Error(String(e)));
  }
}

function startAgentSync(root: string, orgId: string, o: StartOptions): Promise<AgentRecord> {
  const org = loadOrg(root, orgId);
  const role = org.roles.find((r) => r.id === o.role);
  if (!role)
    throw new OrgError(`Org ${orgId} has no role "${o.role}". Roles: ${org.roles.map((r) => r.id).join(", ")}`);
  if (isKilled(root, orgId)) throw new OrgError(`Org ${orgId} was killed. Resume it first: evolve org resume ${orgId}`);
  if (isStopped(root, orgId))
    throw new OrgError(`Org ${orgId} is stopped (no new agents). Resume it first: evolve org resume ${orgId}`);
  const task = o.task.trim();
  if (!task) throw new OrgError("A task is required.");
  if (task.length > 8_000) throw new OrgError("Task is too long (max 8000 characters).");

  const sp = spendOf(root, orgId);
  const remaining = Math.round((org.budget.orgUsd - sp.actualUsd - sp.reservedUsd) * 1e6) / 1e6;
  if (remaining <= 0)
    throw new OrgError(
      `Org budget exhausted: $${sp.actualUsd.toFixed(4)} spent + $${sp.reservedUsd.toFixed(4)} reserved of $${org.budget.orgUsd}.`,
    );
  const cap = Math.min(o.maxBudgetUsd ?? org.budget.agentUsd, org.budget.agentUsd, remaining);

  const id = nextAgentId(root, orgId, role.id);
  const sandbox = createSandbox(root, org, id, role.id);
  const model = o.model ?? org.model;
  const rec: AgentRecord = {
    id,
    org: orgId,
    role: role.id,
    task,
    status: "starting",
    model,
    startedAt: now(),
    sandbox: { mode: sandbox.mode, dir: sandbox.dir, ...(sandbox.branch ? { branch: sandbox.branch } : {}) },
    reservedUsd: cap,
  };
  saveAgent(root, rec);
  try {
    const env = agentEnv(process.env, { org: orgId, role: role.id, agent: id, root, sandbox: sandbox.dir });
    const settings = settingsPath(root, orgId, id);
    writeAtomic(settings, JSON.stringify(buildSettings(o.cli, org), null, 2) + "\n");
    const pf = preflight(o.cli, env, sandbox.dir);
    if (!pf.ok) throw new OrgError(`Guard pre-flight failed, refusing to start: ${pf.detail}`);
    installOrgSkills(root, org, role.id, sandbox.dir);
  } catch (e) {
    updateAgent(root, orgId, id, { status: "failed", endedAt: now(), error: (e as Error).message.slice(0, 300) });
    throw e;
  }
  if (o.wait)
    return superviseAgent(root, orgId, id, {
      ...(o.claudeCommand ? { claudeCommand: o.claudeCommand } : {}),
      ...(o.timeoutMs ? { timeoutMs: o.timeoutMs } : {}),
    });
  const child = spawn(o.cli.node, [o.cli.bin, "org", "_worker", orgId, id], {
    cwd: root,
    detached: true,
    stdio: "ignore",
    env: {
      ...process.env,
      ...(o.claudeCommand ? { EVOLVEKIT_CLAUDE: o.claudeCommand } : {}),
      ...(o.timeoutMs ? { EVOLVEKIT_AGENT_TIMEOUT_MS: String(o.timeoutMs) } : {}),
    },
  });
  child.unref();
  const withPid = updateAgent(root, orgId, id, { workerPid: child.pid ?? 0 });
  return Promise.resolve(withPid);
}

interface ResultEvent {
  type: "result";
  subtype?: string;
  is_error?: boolean;
  total_cost_usd?: number;
  num_turns?: number;
  result?: string;
}

/** The detached worker: runs the host agent, streams a redacted run log, books the cost, records the outcome. */
export function superviseAgent(
  root: string,
  orgId: string,
  agentId: string,
  opts: { claudeCommand?: string; timeoutMs?: number } = {},
): Promise<AgentRecord> {
  const org = loadOrg(root, orgId);
  const rec = getAgent(root, orgId, agentId);
  if (!rec) throw new OrgError(`No agent ${agentId}`);
  const role = org.roles.find((r) => r.id === rec.role);
  if (!role) throw new OrgError(`No role ${rec.role}`);
  const p = paths(root, orgId);
  ensureDir(p.runs);
  const runLog = join(p.runs, `${agentId}.jsonl`);
  writeFileSync(runLog, "", { mode: 0o600 });
  const t = toolsFor(org, role);
  const args = [
    "-p",
    "--output-format",
    "stream-json",
    "--verbose",
    "--setting-sources",
    "project",
    "--settings",
    settingsPath(root, orgId, agentId),
    ...(org.scope.connectors.length ? [] : ["--strict-mcp-config"]),
    "--no-session-persistence",
    "--permission-mode",
    "acceptEdits",
    ...(t.tools ? ["--tools", t.tools.join(",")] : []),
    ...(t.allowed.length ? ["--allowedTools", t.allowed.join(",")] : []),
    ...(t.disallowed.length ? ["--disallowedTools", t.disallowed.join(",")] : []),
    "--max-turns",
    String(org.budget.maxTurns),
    "--max-budget-usd",
    String(rec.reservedUsd),
    "--model",
    rec.model,
    "--append-system-prompt",
    systemPrompt(org, role, agentId),
  ];
  const env = agentEnv(process.env, { org: orgId, role: role.id, agent: agentId, root, sandbox: rec.sandbox.dir });
  const command = opts.claudeCommand ?? process.env["EVOLVEKIT_CLAUDE"] ?? "claude";
  const timeoutMs = opts.timeoutMs ?? Number(process.env["EVOLVEKIT_AGENT_TIMEOUT_MS"] || 900_000);

  return new Promise((resolveRun) => {
    updateAgent(root, orgId, agentId, { status: "running", workerPid: process.pid });
    const child = spawn(command, args, { cwd: rec.sandbox.dir, env, detached: true, stdio: ["pipe", "pipe", "pipe"] });
    // The task goes over stdin: no argv length limit and no flag-injection through a leading dash.
    child.stdin.on("error", () => undefined);
    child.stdin.end(rec.task);
    if (child.pid) updateAgent(root, orgId, agentId, { agentPid: child.pid });
    let buf = "";
    let stderr = "";
    let result: ResultEvent | undefined;
    let sessionId: string | undefined;
    let outcome: AgentStatus | undefined;
    let lastText = "";
    const killGroup = (sig: NodeJS.Signals) => {
      try {
        if (child.pid) process.kill(-child.pid, sig);
      } catch {
        /* already gone */
      }
    };
    const handle = (line: string) => {
      let j: Record<string, unknown>;
      try {
        j = JSON.parse(line) as Record<string, unknown>;
      } catch {
        return;
      }
      if (j["type"] === "system" && j["subtype"] === "init" && typeof j["session_id"] === "string") {
        sessionId = j["session_id"];
        appendJsonl(p.sessions, { ts: now(), hostSessionId: sessionId, agent: agentId, role: role.id });
        updateAgent(root, orgId, agentId, { sessionId });
      }
      if (j["type"] === "assistant") {
        const content = (j["message"] as { content?: { type?: string; text?: string }[] } | undefined)?.content;
        for (const b of content ?? []) if (b.type === "text" && b.text) lastText = b.text;
      }
      if (j["type"] === "result") result = j as unknown as ResultEvent;
      if (j["type"] !== "system" || j["subtype"] === "init")
        appendFileSync(runLog, JSON.stringify(redactValue({ ts: now(), ...j })).slice(0, 20_000) + "\n");
    };
    child.stdout.on("data", (d: Buffer) => {
      buf += d.toString("utf8");
      let i: number;
      while ((i = buf.indexOf("\n")) >= 0) {
        handle(buf.slice(0, i));
        buf = buf.slice(i + 1);
      }
    });
    child.stderr.on("data", (d: Buffer) => (stderr = (stderr + d.toString("utf8")).slice(-400)));
    const watch = setInterval(() => {
      if (isKilled(root, orgId) && !outcome) {
        outcome = "killed";
        killGroup("SIGTERM");
        setTimeout(() => killGroup("SIGKILL"), 2_000).unref();
      }
    }, 750);
    const timer = setTimeout(() => {
      outcome ??= "timeout";
      killGroup("SIGKILL");
    }, timeoutMs);
    const onSignal = () => {
      outcome ??= "killed";
      killGroup("SIGTERM");
    };
    process.once("SIGTERM", onSignal);
    process.once("SIGINT", onSignal);
    const finish = (code: number | null, spawnError?: string) => {
      clearInterval(watch);
      clearTimeout(timer);
      process.removeListener("SIGTERM", onSignal);
      process.removeListener("SIGINT", onSignal);
      if (buf.trim()) handle(buf);
      // Claude reports its cost only in the final result. If none arrived (kill, timeout, crash) the real
      // spend is unknown, so book the agent's cap as an upper bound: the kill switch can never hide spend.
      let cost = typeof result?.total_cost_usd === "number" ? result.total_cost_usd : 0;
      if (cost > 0) recordSpend(root, orgId, agentId, cost);
      else if (!result && !spawnError) {
        cost = getAgent(root, orgId, agentId)?.reservedUsd ?? 0;
        if (cost > 0) recordSpend(root, orgId, agentId, cost, "upper-bound");
      }
      const cur = getAgent(root, orgId, agentId);
      let status: AgentStatus;
      if (cur?.status === "killed" || outcome === "killed") status = "killed";
      else if (outcome === "timeout") status = "timeout";
      else if (!result) status = "failed";
      else if (result.subtype === "error_max_budget_usd") status = "budget";
      else if (result.is_error && result.subtype !== "error_max_turns") status = "failed";
      else status = "done";
      const error =
        spawnError ??
        (!result
          ? `no result from host (exit ${String(code)}) ${stderr.replace(/\s+/g, " ")}`.slice(0, 300)
          : undefined);
      const done = updateAgent(root, orgId, agentId, {
        status,
        endedAt: now(),
        costUsd: cost,
        ...(result?.num_turns !== undefined ? { turns: result.num_turns } : {}),
        ...(result?.subtype ? { resultSubtype: result.subtype } : {}),
        ...(error ? { error: redactText(error, 300) } : {}),
        summary: redactText(result?.result ?? lastText, 800),
      });
      resolveRun(done);
    };
    child.on("error", (e) => finish(null, `spawn failed: ${e.message}`));
    child.on("close", (code) => finish(code));
  });
}

// ── stop / kill / resume ───────────────────────────────────────────────────────────────────────────────

function ours(pid: number | undefined, needles: string[]): boolean {
  if (!pid || pid <= 1) return false;
  try {
    const cmd = readFileSync(`/proc/${pid}/cmdline`, "utf8");
    return needles.some((n) => cmd.includes(n));
  } catch {
    // No /proc (or the process is gone). A vanished pid is simply not ours to signal.
    return !existsSync("/proc") && alive(pid);
  }
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** Graceful: running agents finish; no new agents may start. */
export function stopOrg(root: string, orgId: string, by = "cli"): void {
  loadOrg(root, orgId);
  writeAtomic(paths(root, orgId).stop, JSON.stringify({ ts: now(), by }) + "\n");
}

export interface KillReport {
  killed: string[];
  expiredApprovals: number;
}

/**
 * The kill switch. The flag file makes every guard call deny from this instant; process groups are then
 * signalled so agents stop instead of idling, and their records are marked killed.
 */
export function killOrg(root: string, orgId: string, by = "cli"): KillReport {
  loadOrg(root, orgId);
  writeAtomic(paths(root, orgId).kill, JSON.stringify({ ts: now(), by }) + "\n");
  const killed: string[] = [];
  for (const a of listAgents(root, orgId)) {
    if (!ACTIVE.includes(a.status)) continue;
    updateAgent(root, orgId, a.id, { status: "killed", endedAt: now(), error: `killed by ${by}` });
    if (ours(a.agentPid, ["claude"]))
      try {
        process.kill(-(a.agentPid as number), "SIGTERM");
      } catch {
        /* gone */
      }
    if (ours(a.workerPid, ["_worker"]))
      try {
        process.kill(a.workerPid as number, "SIGTERM");
      } catch {
        /* gone */
      }
    killed.push(a.id);
  }
  // Escalate after a short grace period so a stuck host cannot linger.
  if (killed.length)
    setTimeout(() => {
      for (const a of listAgents(root, orgId))
        if (killed.includes(a.id) && ours(a.agentPid, ["claude"]))
          try {
            process.kill(-(a.agentPid as number), "SIGKILL");
          } catch {
            /* gone */
          }
    }, 2_000).unref();
  return { killed, expiredApprovals: expirePending(root, orgId, "org killed") };
}

export function resumeOrg(root: string, orgId: string): void {
  loadOrg(root, orgId);
  const p = paths(root, orgId);
  rmSync(p.kill, { force: true });
  rmSync(p.stop, { force: true });
}
