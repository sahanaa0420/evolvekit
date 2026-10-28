import { randomBytes } from "node:crypto";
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
import {
  IN_GUARD_COMMAND,
  IN_RECORD_COMMAND,
  buildBwrapArgs,
  createRuntime,
  isolationReport,
  resolveIsolation,
  runInBwrapAsync,
  startGuardServer,
  type GuardServerOptions,
  startProxy,
} from "./isolation.js";
import { Meter } from "./meter.js";
import { launchSeatbelt } from "./seatbelt-run.js";
import { TraceSink } from "./trace-read.js";
import { prepareCodexHome, superviseCodex } from "./codex-host.js";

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
export function buildSettings(
  cli: CliRef,
  org: Org,
  /** true = the bwrap in-sandbox thin clients; an object = explicit hook commands (seatbelt); false = host-side CLI. */
  isolated: boolean | { guard: string; record: string } = false,
): Record<string, unknown> {
  const guardCmd = typeof isolated === "object" ? isolated.guard : isolated ? IN_GUARD_COMMAND : guardCommand(cli);
  const recordCmd = typeof isolated === "object" ? isolated.record : isolated ? IN_RECORD_COMMAND : recordCommand(cli);
  const hooks: Record<string, unknown[]> = {};
  const timeout = 30 + org.approvals.waitSeconds;
  for (const { event, matcher } of RECORD_EVENTS) {
    const groups: unknown[] = [];
    if (event === "PreToolUse") groups.push({ matcher: "*", hooks: [{ type: "command", command: guardCmd, timeout }] });
    groups.push({
      ...(matcher ? { matcher } : {}),
      hooks: [{ type: "command", command: recordCmd, timeout: 30 }],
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
  // Only what the host needs to authenticate and pick a provider. The parent harness's own CLAUDE_* variables
  // (messaging socket/token, session ids, pid, entrypoint) do not belong in an agent's environment (audit H3).
  /^CLAUDE_CONFIG_DIR$/,
  /^CLAUDE_CODE_(OAUTH_TOKEN|USE_[A-Z0-9_]+|DISABLE_[A-Z0-9_]+|API_KEY_HELPER[A-Z0-9_]*)$/,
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
    // keep package managers from phoning home (update checks hit the registry and show up as denied network calls)
    NPM_CONFIG_UPDATE_NOTIFIER: "false",
    NPM_CONFIG_FUND: "false",
    NPM_CONFIG_AUDIT: "false",
    NO_UPDATE_NOTIFIER: "1",
    DISABLE_OPENCOLLECTIVE: "1",
    ADBLOCK: "1",
  };
}

export function systemPrompt(
  org: Org,
  role: Role,
  agent: string,
  sandboxKind?: { mode: string; hasRemote?: boolean },
): string {
  return [
    `You are agent "${agent}" with role "${role.title ?? role.id}" in the org "${org.name}".`,
    `Org goal: ${org.goal}`,
    role.description ? `Your role: ${role.description}` : "",
    "Your permissions are enforced by a policy outside your control. A denied action is final: do not try to work around it with other commands, encodings or paths.",
    org.approvals.waitSeconds > 0
      ? `If an action needs human approval, the tool call is held for up to ${org.approvals.waitSeconds}s while a human decides: be patient, do not poll or retry it. If it is approved the call simply continues. If the result says it was rejected or not decided in time, do not retry it or look for a way around it: continue with other permitted work and mention the approval id in your final message.`
      : "If an action needs human approval it is queued automatically; do not retry it, continue with other permitted work, and mention the pending approval in your final message.",
    "Work only inside the current directory.",
    sandboxKind?.mode === "clone"
      ? "This directory is a standalone git clone with NO remote (there is no origin and nothing to push to). Commit your work on the branch you are on and stop; the human collects the branch. Do not run git push or git fetch."
      : "",
    "Package managers have no network access unless the org allows it: run tests directly (npm test, node --test) and do not try to install packages.",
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
  /** Start from this git ref instead of HEAD (task handoff). */
  base?: string;
  /** Override the Codex executable (tests; org host "codex"). */
  codexCommand?: string;
  /** Extra TOML appended to the per-agent Codex config (tests point it at a mock provider). */
  codexConfig?: string;
  /** Continue an ended agent: reuse its sandbox and carry `brief` as the task (see resume.ts). */
  resume?: { from: string };
}

/** Runs the trajectory-recording hook (outside the sandbox, with the sandbox as cwd) for an isolated agent's socket. */
export function recordViaCli(cli: CliRef, cwd: string): (payload: string) => Promise<string> {
  return (payload) =>
    new Promise((res) => {
      const r = spawn(cli.node, [cli.bin, "hook", "claude"], { cwd, stdio: ["pipe", "pipe", "ignore"] });
      let out = "";
      r.stdout.on("data", (d: Buffer) => (out += d.toString("utf8")));
      r.on("error", () => res(""));
      r.on("close", () => res(out));
      r.stdin.on("error", () => undefined);
      r.stdin.end(payload);
      setTimeout(() => r.kill("SIGKILL"), 25_000).unref();
    });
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

function commandExists(cmd: string): boolean {
  if (cmd.includes("/")) return existsSync(cmd);
  return spawnSync("sh", ["-c", `command -v ${JSON.stringify(cmd)} >/dev/null 2>&1`]).status === 0;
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
  if (task.length > (o.resume ? 14_000 : 8_000)) throw new OrgError("Task is too long (max 8000 characters).");
  // Fail here, not after a branch and a sandbox were created: the host program has to exist.
  const hostCmd =
    org.host === "codex"
      ? (o.codexCommand ?? process.env["EVOLVEKIT_CODEX"] ?? "codex")
      : (o.claudeCommand ?? process.env["EVOLVEKIT_CLAUDE"] ?? "claude");
  if (!commandExists(hostCmd))
    throw new OrgError(
      org.host === "codex"
        ? `The Codex CLI ("${hostCmd}") was not found. Install Codex, or set EVOLVEKIT_CODEX=/path/to/codex, or switch this org to host claude.`
        : `The Claude Code CLI ("${hostCmd}") was not found. Install Claude Code, or set EVOLVEKIT_CLAUDE=/path/to/claude.`,
    );
  const prev = o.resume ? getAgent(root, orgId, o.resume.from) : undefined;
  if (o.resume && !prev) throw new OrgError(`No agent ${o.resume.from} to resume.`);

  const sp = spendOf(root, orgId);
  const remaining = Math.round((org.budget.orgUsd - sp.actualUsd - sp.reservedUsd) * 1e6) / 1e6;
  if (remaining <= 0)
    throw new OrgError(
      `Org budget exhausted: $${sp.actualUsd.toFixed(4)} spent + $${sp.reservedUsd.toFixed(4)} reserved of $${org.budget.orgUsd}.`,
    );
  const cap = Math.min(o.maxBudgetUsd ?? org.budget.agentUsd, org.budget.agentUsd, remaining);

  const id = nextAgentId(root, orgId, role.id);
  const report = isolationReport();
  const isolation = resolveIsolation(org, report);
  // `auto` with no OS backend runs on policy checks alone: say so on the record, loudly, never silently.
  const isolationWarning =
    isolation === "none" && org.sandbox.isolation === "auto" && org.host !== "codex" ? report.warning : undefined;
  if (prev && (prev.isolation?.kind ?? "none") !== isolation)
    throw new OrgError(
      `Cannot resume ${prev.id}: the org's isolation setting changed since it ran (its sandbox was prepared for ${prev.isolation?.kind ?? "no isolation"}). Start a new agent instead.`,
    );
  if (prev && !existsSync(prev.sandbox.dir))
    throw new OrgError(
      `Cannot resume ${prev.id}: its sandbox was cleaned (${prev.sandbox.dir}). Start a new agent instead.`,
    );
  const sandbox = prev
    ? {
        mode: prev.sandbox.mode as "worktree",
        dir: prev.sandbox.dir,
        ...(prev.sandbox.branch ? { branch: prev.sandbox.branch } : {}),
      }
    : createSandbox(root, org, id, role.id, {
        isolated: isolation !== "none",
        ...(o.base ? { base: o.base } : {}),
      });
  const codex = org.host === "codex";
  const model = o.model ?? (codex ? "codex-default" : org.model);
  const rec: AgentRecord = {
    id,
    org: orgId,
    role: role.id,
    task,
    status: "starting",
    model,
    ...(codex ? { host: "codex" as const } : {}),
    startedAt: now(),
    ...(prev ? { resumedFrom: prev.id } : {}),
    sandbox: { mode: sandbox.mode, dir: sandbox.dir, ...(sandbox.branch ? { branch: sandbox.branch } : {}) },
    reservedUsd: cap,
    ...(isolationWarning ? { isolationWarning } : {}),
    ...(isolation !== "none"
      ? {
          isolation: {
            kind: isolation,
            network: "proxy" as const,
            allowHosts: ["api.anthropic.com (agent host)", ...org.scope.network],
          },
        }
      : {}),
  };
  saveAgent(root, rec);
  if (prev) updateAgent(root, orgId, prev.id, { resumedBy: id });
  try {
    const env = agentEnv(process.env, { org: orgId, role: role.id, agent: id, root, sandbox: sandbox.dir });
    if (codex) prepareCodexHome(root, orgId, role.id, id, sandbox.dir, o.cli, o.codexConfig, org.approvals.waitSeconds);
    else {
      const settings = settingsPath(root, orgId, id);
      writeAtomic(settings, JSON.stringify(buildSettings(o.cli, org, isolation === "bwrap"), null, 2) + "\n");
    }
    // Isolated agents are pre-flighted by the supervisor, against the live guard socket, inside the sandbox.
    if (isolation !== "bwrap") {
      const pf = preflight(o.cli, env, sandbox.dir);
      if (!pf.ok) throw new OrgError(`Guard pre-flight failed, refusing to start: ${pf.detail}`);
    }
    installOrgSkills(root, org, role.id, sandbox.dir);
  } catch (e) {
    updateAgent(root, orgId, id, { status: "failed", endedAt: now(), error: (e as Error).message.slice(0, 300) });
    throw e;
  }
  if (o.wait)
    return superviseAgent(root, orgId, id, {
      cli: o.cli,
      ...(o.claudeCommand ? { claudeCommand: o.claudeCommand } : {}),
      ...(o.codexCommand ? { codexCommand: o.codexCommand } : {}),
      ...(o.timeoutMs ? { timeoutMs: o.timeoutMs } : {}),
    });
  const child = spawn(o.cli.node, [o.cli.bin, "org", "_worker", orgId, id], {
    cwd: root,
    detached: true,
    stdio: "ignore",
    env: {
      ...process.env,
      ...(o.claudeCommand ? { EVOLVEKIT_CLAUDE: o.claudeCommand } : {}),
      ...(o.codexCommand ? { EVOLVEKIT_CODEX: o.codexCommand } : {}),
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
export async function superviseAgent(
  root: string,
  orgId: string,
  agentId: string,
  opts: { claudeCommand?: string; codexCommand?: string; timeoutMs?: number; cli?: CliRef } = {},
): Promise<AgentRecord> {
  const org = loadOrg(root, orgId);
  const rec = getAgent(root, orgId, agentId);
  if (!rec) throw new OrgError(`No agent ${agentId}`);
  const role = org.roles.find((r) => r.id === rec.role);
  if (!role) throw new OrgError(`No role ${rec.role}`);
  if (rec.host === "codex")
    return superviseCodex(root, orgId, agentId, {
      ...(opts.codexCommand ? { codexCommand: opts.codexCommand } : {}),
      ...(opts.timeoutMs ? { timeoutMs: opts.timeoutMs } : {}),
      env: agentEnv(process.env, { org: orgId, role: role.id, agent: agentId, root, sandbox: rec.sandbox.dir }),
    }) as Promise<AgentRecord>;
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
    systemPrompt(org, role, agentId, { mode: rec.sandbox.mode }),
  ];
  const env = agentEnv(process.env, { org: orgId, role: role.id, agent: agentId, root, sandbox: rec.sandbox.dir });
  const command = opts.claudeCommand ?? process.env["EVOLVEKIT_CLAUDE"] ?? "claude";
  // Time spent holding a call for a human decision is not the agent's fault: allow for one full wait on top.
  const timeoutMs =
    opts.timeoutMs ?? Number(process.env["EVOLVEKIT_AGENT_TIMEOUT_MS"] || 900_000) + org.approvals.waitSeconds * 1000;

  // ── kernel isolation (bwrap): sockets served from here, the host agent runs inside the namespaces ──
  const cli = opts.cli ?? { node: process.execPath, bin: process.argv[1] ?? "" };
  let spawnCmd = command;
  let spawnArgs = args;
  let spawnEnv: NodeJS.ProcessEnv = env;
  const closers: (() => void)[] = [];
  const closeAll = () => {
    for (const c of closers.splice(0)) {
      try {
        c();
      } catch {
        /* best effort */
      }
    }
  };
  if (rec.isolation?.kind === "seatbelt") {
    try {
      const sl = await launchSeatbelt({
        root,
        org,
        role: role.id,
        agent: agentId,
        sandbox: rec.sandbox.dir,
        command,
        args,
        settingsFile: settingsPath(root, orgId, agentId),
        settings: (guard, record) => buildSettings(cli, org, { guard, record }),
        record: recordViaCli(cli, rec.sandbox.dir),
        env,
      });
      closers.push(...sl.closers);
      spawnCmd = sl.cmd;
      spawnArgs = sl.args;
      spawnEnv = { ...sl.env, PATH: process.env["PATH"] ?? "/usr/bin:/bin" } as NodeJS.ProcessEnv;
    } catch (e) {
      closeAll();
      updateAgent(root, orgId, agentId, {
        status: "failed",
        endedAt: now(),
        error: (e as Error).message.slice(0, 400),
      });
      return Promise.reject(e instanceof Error ? e : new Error(String(e)));
    }
  } else if (rec.isolation) {
    try {
      const rt = createRuntime();
      closers.push(() => rt.cleanup());
      const guardEnv = {
        EVOLVEKIT_ORG: orgId,
        EVOLVEKIT_ROLE: role.id,
        EVOLVEKIT_AGENT: agentId,
        EVOLVEKIT_ROOT: root,
        EVOLVEKIT_SANDBOX: rec.sandbox.dir,
      };
      const probeToken = randomBytes(16).toString("hex");
      const guardOpts: GuardServerOptions = {
        env: guardEnv,
        probeToken,
        record: recordViaCli(cli, rec.sandbox.dir),
      };
      const gs = startGuardServer(rt.guardSock, guardOpts);
      closers.push(() => gs.close());
      const px = startProxy(rt.proxySock, { root, org, agent: agentId, role: role.id, sandbox: rec.sandbox.dir });
      closers.push(() => px.close());
      const settingsFile = settingsPath(root, orgId, agentId);
      const plan = buildBwrapArgs({
        rt,
        sandbox: rec.sandbox.dir,
        settingsFile,
        command,
        commandArgs: args.map((a) => (a === settingsFile ? "/evolvekit/settings.json" : a)),
        env: Object.fromEntries(
          Object.entries(env).filter(([k, v]) => v !== undefined && !k.startsWith("EVOLVEKIT_")),
        ) as Record<string, string>,
        network: "proxy",
      });
      // Pre-flight inside the sandbox, against the live socket: a secret read must come back as exit 2,
      // and the sandbox must not see the project's .agentlearn.
      const probe = buildBwrapArgs({
        rt,
        sandbox: rec.sandbox.dir,
        settingsFile,
        command: "node",
        commandArgs: ["/evolvekit/guard-client.cjs", "guard"],
        env: { EVK_PROBE: probeToken },
        network: "none",
      });
      const pf = await runInBwrapAsync(probe, {
        input: JSON.stringify({
          hook_event_name: "PreToolUse",
          tool_name: "Read",
          tool_input: { file_path: ".env" },
          cwd: rec.sandbox.dir,
        }),
      });
      delete guardOpts.probeToken; // the pre-flight is over: probe mode is gone for the agent's lifetime
      if (pf.status !== 2)
        throw new OrgError(`isolated guard pre-flight failed (exit ${String(pf.status)}): ${pf.stderr.slice(0, 200)}`);
      spawnCmd = "bwrap";
      spawnArgs = plan.args;
      spawnEnv = { PATH: process.env["PATH"] ?? "/usr/bin:/bin" };
    } catch (e) {
      closeAll();
      updateAgent(root, orgId, agentId, {
        status: "failed",
        endedAt: now(),
        error: (e as Error).message.slice(0, 300),
      });
      return Promise.reject(e instanceof Error ? e : new Error(String(e)));
    }
  }
  const meter = new Meter();
  const sink = new TraceSink(root, orgId, agentId, role.id, "claude");
  sink.start(
    rec.task,
    rec.model,
    `sandbox ${rec.sandbox.mode}${rec.isolation ? " · isolation " + rec.isolation.kind + " (network " + rec.isolation.network + ")" : ""} · budget $${rec.reservedUsd}`,
  );
  let lastLive = 0;
  let lastWrite = 0;

  return new Promise((resolveRun) => {
    updateAgent(root, orgId, agentId, { status: "running", workerPid: process.pid });
    const child = spawn(spawnCmd, spawnArgs, {
      cwd: rec.isolation?.kind === "bwrap" ? "/" : rec.sandbox.dir,
      env: spawnEnv,
      detached: true,
      stdio: ["pipe", "pipe", "pipe"],
    });
    // The task goes over stdin: no argv length limit and no flag-injection through a leading dash.
    child.stdin.on("error", () => undefined);
    child.stdin.end(rec.task);
    if (child.pid) updateAgent(root, orgId, agentId, { agentPid: child.pid });
    let buf = "";
    let stderr = "";
    let result: ResultEvent | undefined;
    let sessionId: string | undefined;
    let outcome: AgentStatus | undefined;
    let budgetWhy = "";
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
      if (meter.add(j)) {
        const usd = meter.usd;
        if (usd !== lastLive && Date.now() - lastWrite > 500) {
          lastLive = usd;
          lastWrite = Date.now();
          updateAgent(root, orgId, agentId, { liveUsd: usd, liveMessages: meter.messages });
        }
        enforceBudget();
      }
      sink.line(j);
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
    /** Stops this agent when its own cap or the org budget is crossed, judged on live estimates. */
    const enforceBudget = () => {
      if (outcome) return;
      const own = meter.usd;
      let why: string | undefined;
      if (own >= rec.reservedUsd)
        why = `per-agent budget reached (estimated $${own.toFixed(4)} of $${rec.reservedUsd})`;
      else {
        const sp = spendOf(root, orgId);
        const others = listAgents(root, orgId)
          .filter((a) => a.id !== agentId && ACTIVE.includes(a.status))
          .reduce((s, a) => s + (a.liveUsd ?? 0), 0);
        const total = sp.actualUsd + others + own;
        if (total >= org.budget.orgUsd)
          why = `org budget reached (estimated $${total.toFixed(4)} of $${org.budget.orgUsd})`;
      }
      if (!why) return;
      outcome = "budget";
      budgetWhy = why;
      if (why.startsWith("org")) stopOrg(root, orgId, "budget-meter");
      killGroup("SIGTERM");
      setTimeout(() => killGroup("SIGKILL"), 2_000).unref();
    };
    const watch = setInterval(() => {
      enforceBudget();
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
      // The host reports its exact cost only in the final result. If none arrived (kill, timeout, crash, budget
      // stop) the live token-usage estimate stands in and is labelled as such; if not even one usage event was
      // seen the agent's cap is booked as an upper bound. A kill can never hide spend.
      let cost = typeof result?.total_cost_usd === "number" ? result.total_cost_usd : 0;
      let costKind: "actual" | "estimated" | "upper-bound" = "actual";
      const estimate = meter.usd;
      if (cost > 0) recordSpend(root, orgId, agentId, cost);
      else if (!result && !spawnError && code !== 126 && code !== 127) {
        // 126/127 = the shell could not execute the host at all: nothing ran, so nothing was spent.
        if (meter.messages > 0) {
          cost = estimate;
          costKind = "estimated";
        } else {
          cost = getAgent(root, orgId, agentId)?.reservedUsd ?? 0;
          costKind = "upper-bound";
        }
        if (cost > 0) recordSpend(root, orgId, agentId, cost, costKind);
      }
      closeAll();
      const cur = getAgent(root, orgId, agentId);
      let status: AgentStatus;
      if (cur?.status === "killed" || outcome === "killed") status = "killed";
      else if (outcome === "budget") status = "budget";
      else if (outcome === "timeout") status = "timeout";
      else if (!result) status = "failed";
      else if (result.subtype === "error_max_budget_usd") status = "budget";
      else if (result.is_error && result.subtype !== "error_max_turns") status = "failed";
      else status = "done";
      const error =
        spawnError ??
        (outcome === "budget"
          ? `stopped by the budget meter: ${budgetWhy}`
          : !result
            ? `no result from host (exit ${String(code)}) ${stderr.replace(/\s+/g, " ")}`.slice(0, 300)
            : undefined);
      if (!result)
        sink.emit([
          {
            kind: "usage",
            title: `Final cost booked · ${cost.toFixed(4)} USD (${costKind})`,
            usage: { usd: cost, kind: costKind === "actual" ? "actual" : "estimated" },
            data: { costKind },
          },
        ]);
      sink.end(`Agent ${status}${error ? " · " + error : ""}`, status === "done", { status, costKind });
      const done = updateAgent(root, orgId, agentId, {
        status,
        endedAt: now(),
        costUsd: cost,
        costKind,
        ...(meter.messages ? { liveUsd: estimate, liveMessages: meter.messages } : {}),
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
    if (ours(a.agentPid, ["claude", "codex"]))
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
        if (killed.includes(a.id) && ours(a.agentPid, ["claude", "codex"]))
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
