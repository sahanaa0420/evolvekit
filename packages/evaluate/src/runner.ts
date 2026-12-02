import { spawn } from "node:child_process";
import type { Task } from "./suite.js";

export interface RunnerContext {
  task: Task;
  arm: "baseline" | "treatment";
  /** Fresh temp project (fixture files, plus the skill under `.claude/skills/` for treatment). */
  workdir: string;
  skillName?: string;
}

export interface RunnerOutcome {
  turns: number | null;
  costUsd: number | null;
  durationMs: number | null;
  skillInvoked?: boolean;
  skillTool?: boolean;
  /** Tool NAMES only: never their inputs/outputs, never model reasoning. */
  toolNames: string[];
  /** Infrastructure failure (timeout, crash, auth). Not a task failure. */
  error?: string;
  /** Model id the host reported running (may differ from the alias requested). */
  model?: string;
}

export interface Runner {
  /** `real` drives an actual agent; `scripted` is for tests and can never promote. */
  readonly kind: "real" | "scripted";
  readonly name: string;
  readonly model?: string;
  run(ctx: RunnerContext): Promise<RunnerOutcome>;
}

/** Deterministic stand-in used by unit tests. Its results are never evidence about a real agent. */
export class ScriptedRunner implements Runner {
  readonly kind = "scripted" as const;
  readonly name = "scripted";
  constructor(
    private readonly behave: (ctx: RunnerContext) => Promise<Partial<RunnerOutcome>> | Partial<RunnerOutcome>,
  ) {}
  async run(ctx: RunnerContext): Promise<RunnerOutcome> {
    const o = await this.behave(ctx);
    return { turns: 1, costUsd: 0, durationMs: 1, toolNames: [], ...o };
  }
}

export interface ClaudeAgentOptions {
  command?: string;
  model?: string;
  timeoutMs?: number;
  maxBudgetUsd?: number;
  env?: NodeJS.ProcessEnv;
}

/**
 * Drives the real Claude Code CLI headlessly in the trial's temp project.
 * Isolation: only the project's own settings/skills load (`--setting-sources project`), no MCP, no session
 * persistence. Authentication is inherited from the environment and never read or logged. Only tool names,
 * turn count, cost and duration are extracted from the stream; assistant text and reasoning are discarded.
 */
export class ClaudeAgentRunner implements Runner {
  readonly kind = "real" as const;
  readonly name = "claude-code-cli";
  readonly model?: string;
  constructor(private readonly o: ClaudeAgentOptions = {}) {
    if (o.model) this.model = o.model;
  }

  run(ctx: RunnerContext): Promise<RunnerOutcome> {
    const args = [
      "-p",
      ctx.task.prompt,
      "--output-format",
      "stream-json",
      "--verbose",
      "--setting-sources",
      "project",
      "--strict-mcp-config",
      "--no-session-persistence",
      "--permission-mode",
      "acceptEdits",
      "--allowedTools",
      "Bash,Read,Edit,Write,Glob,Grep,Skill",
      "--max-turns",
      String(ctx.task.maxTurns),
      ...(this.o.maxBudgetUsd !== undefined ? ["--max-budget-usd", String(this.o.maxBudgetUsd)] : []),
      ...(this.o.model ? ["--model", this.o.model] : []),
    ];
    const started = Date.now();
    return new Promise((resolve) => {
      const child = spawn(this.o.command ?? process.env["EVOLVEKIT_CLAUDE"] ?? "claude", args, {
        cwd: ctx.workdir,
        // Auto-memory is disabled so trials neither read nor write ~/.claude/projects (confound + isolation).
        env: { ...process.env, CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1", ...this.o.env },
        stdio: ["ignore", "pipe", "pipe"],
        // Own process group, so whatever the agent started in the background dies with the session.
        detached: process.platform !== "win32",
      });
      const killGroup = () => {
        try {
          if (child.pid && process.platform !== "win32") process.kill(-child.pid, "SIGKILL");
          else child.kill("SIGKILL");
        } catch {
          /* already gone */
        }
      };
      // Leftover background processes keep stdout open; end them when the session's own process exits.
      child.on("exit", killGroup);
      let buf = "";
      let stderr = "";
      const toolNames: string[] = [];
      let skillInvoked = false;
      let skillTool = false;
      let model: string | undefined;
      let result:
        | { num_turns?: number; total_cost_usd?: number; duration_ms?: number; is_error?: boolean; subtype?: string }
        | undefined;
      const handle = (line: string) => {
        let j: { type?: string; message?: { content?: unknown } } & Record<string, unknown>;
        try {
          j = JSON.parse(line);
        } catch {
          return;
        }
        if (j.type === "assistant" && Array.isArray(j.message?.content)) {
          for (const b of j.message!.content as { type?: string; name?: string; input?: unknown }[]) {
            if (b.type !== "tool_use" || typeof b.name !== "string") continue; // thinking/text blocks are never read
            toolNames.push(b.name);
            if (!ctx.skillName) continue;
            // Only a boolean is derived from the tool input; the input itself is never stored.
            const input = JSON.stringify(b.input ?? {});
            if (b.name === "Skill" && input.includes(ctx.skillName)) skillInvoked = skillTool = true;
            else if (input.includes(`skills/${ctx.skillName}`)) skillInvoked = true; // read the installed skill file directly
          }
        } else if (j.type === "system" && j["subtype"] === "init" && typeof j["model"] === "string") {
          model = j["model"];
        } else if (j.type === "result") {
          result = j as typeof result;
        }
      };
      child.stdout.on("data", (d: Buffer) => {
        buf += d.toString("utf8");
        let i: number;
        while ((i = buf.indexOf("\n")) >= 0) {
          handle(buf.slice(0, i));
          buf = buf.slice(i + 1);
        }
      });
      child.stderr.on("data", (d: Buffer) => (stderr = (stderr + d.toString("utf8")).slice(-500)));
      const timer = setTimeout(killGroup, this.o.timeoutMs ?? 600_000);
      child.on("error", (e) => {
        clearTimeout(timer);
        resolve({ turns: null, costUsd: null, durationMs: null, toolNames, error: `spawn failed: ${e.message}` });
      });
      child.on("close", (code) => {
        clearTimeout(timer);
        if (buf.trim()) handle(buf);
        const durationMs = result?.duration_ms ?? Date.now() - started;
        if (!result)
          return resolve({
            turns: null,
            costUsd: null,
            durationMs,
            toolNames,
            error: `no result from claude (exit ${code}) ${stderr.replace(/\s+/g, " ").slice(0, 200)}`,
          });
        // Hitting max turns / budget is a legitimate task outcome (the verifier decides), not an infra error.
        const infra = result.is_error === true && !/max_turns|max_budget/.test(result.subtype ?? "");
        resolve({
          turns: result.num_turns ?? null,
          costUsd: result.total_cost_usd ?? null,
          durationMs,
          skillInvoked,
          skillTool,
          toolNames,
          ...(model ? { model } : {}),
          ...(infra ? { error: `claude reported error (${result.subtype ?? "unknown"})` } : {}),
        });
      });
    });
  }
}
