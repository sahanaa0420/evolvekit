/**
 * Codex as an agent host (experimental).
 *
 * What is enforced: every tool call Codex routes through its hook path (shell/exec, apply_patch, MCP, other local
 * function tools) goes through the same fail-closed `evolve org guard` as the Claude host; exit 2 blocks the call.
 * Verified against the real Codex binary driven by a mock Responses server (see docs/orgs.md, "Codex host").
 *
 * What is NOT: no kernel isolation (bwrap is refused for this host), no live USD metering (Codex reports tokens,
 * not dollars: the agent's cap is booked as an upper bound), hosted tools such as web search bypass hooks, and
 * Codex's own docs call hooks "a useful guardrail, not a complete enforcement boundary". A real-model run has not
 * been made (no credentials on the box).
 */
import { spawn } from "node:child_process";
import { TraceSink } from "./trace-read.js";
import { appendFileSync, chmodSync, copyFileSync, existsSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { getAgent, recordSpend, updateAgent, isKilled, type AgentStatus } from "./agents.js";
import { ensureDir, now, OrgError, paths } from "./layout.js";
import { redactText, redactValue } from "./redact.js";
import { loadOrg } from "./orgs.js";
import { systemPrompt, guardCommand, type CliRef } from "./runner.js";

const q = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

export const codexHomeDir = (root: string, org: string, agent: string): string =>
  join(paths(root, org).agents, `${agent}.codex`);

/** Env baked into every hook command, so a hook never depends on what the host chooses to pass on. */
function hookEnv(root: string, org: string, role: string, agent: string, sandbox: string): string {
  return Object.entries({
    EVOLVEKIT_ORG: org,
    EVOLVEKIT_ROLE: role,
    EVOLVEKIT_AGENT: agent,
    EVOLVEKIT_ROOT: root,
    EVOLVEKIT_SANDBOX: sandbox,
  })
    .map(([k, v]) => `${k}=${q(v)}`)
    .join(" ");
}

export interface CodexPrep {
  home: string;
}

/**
 * Writes the per-agent CODEX_HOME (outside the sandbox): config, hooks, and (if the user is logged in) a copy of
 * the credential file. `extraConfig` is TOML appended verbatim (tests point it at a mock provider).
 */
export function prepareCodexHome(
  root: string,
  org: string,
  role: string,
  agent: string,
  sandbox: string,
  cli: CliRef,
  extraConfig = "",
  approvalWaitSeconds = 0,
): CodexPrep {
  const home = codexHomeDir(root, org, agent);
  ensureDir(home);
  writeFileSync(
    join(home, "config.toml"),
    [
      'approval_policy = "never"',
      'sandbox_mode = "workspace-write"',
      // Top-level keys first, then the caller's TOML, then our tables (a table header ends the previous table).
      extraConfig,
      "[features]",
      "hooks = true",
      "[sandbox_workspace_write]",
      "network_access = false",
    ].join("\n") + "\n",
    { mode: 0o600 },
  );
  const env = hookEnv(root, org, role, agent, sandbox);
  const guard = `${env} ${guardCommand(cli)}`;
  const record = `${env} ${q(cli.node)} ${q(cli.bin)} hook codex`;
  const entry = (command: string, matcher?: string) => [
    { ...(matcher ? { matcher } : {}), hooks: [{ type: "command", command, timeout: 30 + approvalWaitSeconds }] },
  ];
  writeFileSync(
    join(home, "hooks.json"),
    JSON.stringify(
      {
        hooks: {
          // The guard must come first and is the only hook whose exit code matters.
          PreToolUse: [...entry(guard, "*"), ...entry(record, "*")],
          PostToolUse: entry(record, "*"),
          SessionStart: entry(record),
          UserPromptSubmit: entry(record),
          Stop: entry(record),
        },
      },
      null,
      2,
    ) + "\n",
    { mode: 0o600 },
  );
  const realHome = process.env["CODEX_HOME"] ?? join(homedir(), ".codex");
  const auth = join(realHome, "auth.json");
  if (realHome !== home && existsSync(auth)) {
    copyFileSync(auth, join(home, "auth.json"));
    chmodSync(join(home, "auth.json"), 0o600);
  }
  return { home };
}

export function codexArgs(sandbox: string, model?: string): string[] {
  return [
    "exec",
    "--json",
    "--skip-git-repo-check",
    "--ephemeral",
    // The hook sources are written by us into a per-agent home the agent cannot reach: they are vetted.
    "--dangerously-bypass-hook-trust",
    "-C",
    sandbox,
    "-s",
    "workspace-write",
    ...(model && model !== "codex-default" ? ["-m", model] : []),
  ];
}

const ENV_CODEX = /^(OPENAI_API_KEY|CODEX_API_KEY|OPENAI_BASE_URL)$/;

/** Runs a Codex agent to completion. The agent record was created by startAgent. */
export async function superviseCodex(
  root: string,
  orgId: string,
  agentId: string,
  opts: { codexCommand?: string; timeoutMs?: number; cli?: CliRef; env: NodeJS.ProcessEnv } = { env: {} },
) {
  const org = loadOrg(root, orgId);
  const rec = getAgent(root, orgId, agentId);
  if (!rec) throw new OrgError(`No agent ${agentId}`);
  const role = org.roles.find((r) => r.id === rec.role);
  if (!role) throw new OrgError(`No role ${rec.role}`);
  const p = paths(root, orgId);
  ensureDir(p.runs);
  const runLog = join(p.runs, `${agentId}.jsonl`);
  writeFileSync(runLog, "", { mode: 0o600 });
  const home = codexHomeDir(root, orgId, agentId);
  const env: NodeJS.ProcessEnv = { ...opts.env, CODEX_HOME: home };
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && ENV_CODEX.test(k)) env[k] = v;
  const command = opts.codexCommand ?? process.env["EVOLVEKIT_CODEX"] ?? "codex";
  const timeoutMs = opts.timeoutMs ?? Number(process.env["EVOLVEKIT_AGENT_TIMEOUT_MS"] || 900_000);
  const prompt = `${systemPrompt(org, role, agentId, { mode: rec.sandbox.mode })}\n\nTask:\n${rec.task}\n`;

  const sink = new TraceSink(root, orgId, agentId, role.id, "codex");
  sink.start(
    rec.task,
    rec.model,
    `sandbox ${rec.sandbox.mode} · budget $${rec.reservedUsd} (Codex reports tokens, not dollars)`,
  );
  return new Promise<ReturnType<typeof updateAgent>>((resolveRun) => {
    updateAgent(root, orgId, agentId, { status: "running", workerPid: process.pid });
    const child = spawn(command, codexArgs(rec.sandbox.dir, rec.model), {
      cwd: rec.sandbox.dir,
      env,
      detached: true,
      stdio: ["pipe", "pipe", "pipe"],
    });
    child.stdin.on("error", () => undefined);
    child.stdin.end(prompt);
    if (child.pid) updateAgent(root, orgId, agentId, { agentPid: child.pid });
    let buf = "";
    let stderr = "";
    let lastText = "";
    let turns = 0;
    let completed = false;
    let failedTurn = "";
    let outcome: AgentStatus | undefined;
    let tokens: { input: number; cachedInput: number; output: number } | undefined;
    const killGroup = (sig: NodeJS.Signals) => {
      try {
        if (child.pid) process.kill(-child.pid, sig);
      } catch {
        /* gone */
      }
    };
    const handle = (line: string) => {
      let j: Record<string, unknown>;
      try {
        j = JSON.parse(line) as Record<string, unknown>;
      } catch {
        return;
      }
      const item = j["item"] as { type?: string; text?: string } | undefined;
      if (j["type"] === "item.completed" && item?.type === "agent_message" && item.text) lastText = item.text;
      if (j["type"] === "turn.started") turns++;
      if (j["type"] === "turn.failed") failedTurn = JSON.stringify(j["error"] ?? "turn failed");
      if (j["type"] === "turn.completed") {
        completed = true;
        const u = j["usage"] as Record<string, number> | undefined;
        if (u)
          tokens = {
            input: (tokens?.input ?? 0) + (u["input_tokens"] ?? 0),
            cachedInput: (tokens?.cachedInput ?? 0) + (u["cached_input_tokens"] ?? 0),
            output: (tokens?.output ?? 0) + (u["output_tokens"] ?? 0),
          };
      }
      sink.line(j);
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
      // Codex reports tokens, never dollars. Whatever ran is booked at the agent's cap as an upper bound;
      // nothing is booked if the host never started a turn (it could not have spent anything).
      let cost = 0;
      if (turns > 0 && !spawnError) {
        cost = getAgent(root, orgId, agentId)?.reservedUsd ?? 0;
        if (cost > 0) recordSpend(root, orgId, agentId, cost, "upper-bound");
      }
      const cur = getAgent(root, orgId, agentId);
      let status: AgentStatus;
      if (cur?.status === "killed" || outcome === "killed") status = "killed";
      else if (outcome === "timeout") status = "timeout";
      else if (!completed || failedTurn) status = "failed";
      else status = "done";
      const error =
        spawnError ??
        (status === "failed"
          ? `codex did not complete a turn (exit ${String(code)}) ${failedTurn || stderr.replace(/\s+/g, " ")}`.slice(
              0,
              300,
            )
          : undefined);
      sink.end(`Agent ${status}${error ? " · " + error : ""}`, status === "done", { status, costKind: "upper-bound" });
      resolveRun(
        updateAgent(root, orgId, agentId, {
          status,
          endedAt: now(),
          costUsd: cost,
          costKind: "upper-bound",
          turns,
          ...(tokens ? { tokens } : {}),
          ...(error ? { error: redactText(error, 300) } : {}),
          summary: redactText(lastText, 800),
        }),
      );
    };
    child.on("error", (e) => finish(null, `spawn failed: ${e.message}`));
    child.on("close", (code) => finish(code));
  });
}
