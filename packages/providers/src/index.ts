import { execFile } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Redactor } from "@evolvekit/trajectory";

/**
 * Minimal, host-agnostic model interface. Providers are opt-in and side-effect free:
 * they never get tools, files or the project directory, and only ever see redacted text.
 */
export interface CompletionRequest {
  system: string;
  prompt: string;
  maxTokens?: number;
}
export interface CompletionResult {
  text: string;
  costUsd?: number;
  inputTokens?: number;
  outputTokens?: number;
}
export interface ModelProvider {
  readonly name: string;
  /** `real` providers call an actual model; `mock` ones are for tests/offline and are labelled as such in provenance. */
  readonly kind: "real" | "mock";
  complete(req: CompletionRequest): Promise<CompletionResult>;
}

/** Deterministic provider for tests and offline use. */
export class MockProvider implements ModelProvider {
  readonly name = "mock";
  readonly kind = "mock" as const;
  readonly calls: CompletionRequest[] = [];
  constructor(private readonly respond: (prompt: string) => string = (p) => `[mock] ${p.split("\n")[0] ?? ""}`) {}
  async complete(req: CompletionRequest): Promise<CompletionResult> {
    this.calls.push(req);
    return { text: this.respond(req.prompt) };
  }
}

/** Wraps a provider so secrets are stripped from what it receives and from what it returns. */
export class RedactingProvider implements ModelProvider {
  readonly name: string;
  readonly kind: "real" | "mock";
  /** Number of redactions applied to inputs so far (for audit). */
  redactions = 0;
  constructor(
    private readonly inner: ModelProvider,
    private readonly redactor = new Redactor({ maxFieldChars: 60_000 }),
  ) {
    this.name = inner.name;
    this.kind = inner.kind;
  }
  private clean(s: string): string {
    const report = new Map<string, number>();
    const out = this.redactor.redactString(s, report);
    for (const n of report.values()) this.redactions += n;
    return out;
  }
  async complete(req: CompletionRequest): Promise<CompletionResult> {
    const r = await this.inner.complete({ ...req, system: this.clean(req.system), prompt: this.clean(req.prompt) });
    return { ...r, text: this.clean(r.text) };
  }
}

export interface ClaudeCliOptions {
  command?: string;
  model?: string;
  timeoutMs?: number;
  /** Extra environment; the process env (incl. CLAUDE_CODE_OAUTH_TOKEN) is inherited. */
  env?: NodeJS.ProcessEnv;
  /** Hard spend cap per call, passed as --max-budget-usd. */
  maxBudgetUsd?: number;
}

/**
 * Calls the Claude Code CLI in print mode: `claude -p "…" < /dev/null`.
 * Isolation: runs in a throwaway cwd (so no project hooks/CLAUDE.md load and EvolveKit never records itself),
 * with no tools, no skills, no MCP, no setting sources, and no session persistence.
 * Authentication comes from the inherited environment (e.g. CLAUDE_CODE_OAUTH_TOKEN); we never read or log it.
 * Only the final `result` text is used: no transcript or reasoning is read.
 */
export class ClaudeCliProvider implements ModelProvider {
  readonly name = "claude-cli";
  readonly kind = "real" as const;
  constructor(private readonly opts: ClaudeCliOptions = {}) {}

  async complete(req: CompletionRequest): Promise<CompletionResult> {
    const prompt = req.prompt.length > 100_000 ? req.prompt.slice(0, 100_000) : req.prompt;
    const args = [
      "-p",
      prompt,
      "--output-format",
      "json",
      "--tools",
      "",
      "--disable-slash-commands",
      "--no-session-persistence",
      "--strict-mcp-config",
      "--setting-sources",
      "",
      "--system-prompt",
      req.system,
      ...(this.opts.model ? ["--model", this.opts.model] : []),
      ...(this.opts.maxBudgetUsd ? ["--max-budget-usd", String(this.opts.maxBudgetUsd)] : []),
    ];
    const cwd = mkdtempSync(join(tmpdir(), "evolvekit-llm-"));
    try {
      const stdout = await new Promise<string>((resolve, reject) => {
        const child = execFile(
          this.opts.command ?? process.env["EVOLVEKIT_CLAUDE"] ?? "claude",
          args,
          {
            cwd,
            env: { ...process.env, ...this.opts.env },
            timeout: this.opts.timeoutMs ?? 180_000,
            maxBuffer: 16 * 1024 * 1024,
          },
          (err, out, errOut) => {
            if (err && !out)
              reject(new Error(`claude CLI failed: ${err.message.split("\n")[0]} ${errOut.slice(0, 200)}`));
            else resolve(out);
          },
        );
        child.stdin?.end(); // equivalent of `< /dev/null`
      });
      const j = JSON.parse(stdout) as {
        result?: string;
        is_error?: boolean;
        total_cost_usd?: number;
        usage?: { input_tokens?: number; output_tokens?: number };
      };
      if (j.is_error || typeof j.result !== "string")
        throw new Error(`claude CLI returned an error: ${String(j.result).slice(0, 200)}`);
      return {
        text: j.result,
        ...(j.total_cost_usd !== undefined ? { costUsd: j.total_cost_usd } : {}),
        ...(j.usage?.input_tokens !== undefined ? { inputTokens: j.usage.input_tokens } : {}),
        ...(j.usage?.output_tokens !== undefined ? { outputTokens: j.usage.output_tokens } : {}),
      };
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  }
}

export interface OpenAICompatibleOptions {
  baseUrl: string;
  apiKey?: string;
  model: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

/** Any OpenAI-compatible `/chat/completions` endpoint (OpenAI, Ollama, LM Studio, vLLM…). */
export class OpenAICompatibleProvider implements ModelProvider {
  readonly name: string;
  readonly kind = "real" as const;
  constructor(private readonly o: OpenAICompatibleOptions) {
    this.name = `openai-compatible:${o.model}`;
  }
  async complete(req: CompletionRequest): Promise<CompletionResult> {
    const f = this.o.fetchImpl ?? fetch;
    const res = await f(`${this.o.baseUrl.replace(/\/$/, "")}/chat/completions`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(this.o.apiKey ? { authorization: `Bearer ${this.o.apiKey}` } : {}),
      },
      body: JSON.stringify({
        model: this.o.model,
        max_tokens: req.maxTokens ?? 1024,
        messages: [
          { role: "system", content: req.system },
          { role: "user", content: req.prompt },
        ],
      }),
      signal: AbortSignal.timeout(this.o.timeoutMs ?? 120_000),
    });
    if (!res.ok) throw new Error(`OpenAI-compatible endpoint returned HTTP ${res.status}`);
    const j = (await res.json()) as {
      choices?: { message?: { content?: string } }[];
      usage?: { prompt_tokens?: number; completion_tokens?: number };
    };
    const text = j.choices?.[0]?.message?.content;
    if (typeof text !== "string") throw new Error("OpenAI-compatible response had no message content");
    return {
      text,
      ...(j.usage?.prompt_tokens !== undefined ? { inputTokens: j.usage.prompt_tokens } : {}),
      ...(j.usage?.completion_tokens !== undefined ? { outputTokens: j.usage.completion_tokens } : {}),
    };
  }
}

export const PROVIDER_NAMES = ["mock", "claude", "openai"] as const;

/** Builds an opt-in provider by name. Always wrapped so inputs are redacted. */
export function createProvider(name: string, env: NodeJS.ProcessEnv = process.env): ModelProvider {
  switch (name) {
    case "mock":
      return new MockProvider();
    case "claude":
      // Lesson refinement is short text work: the cheapest model, with a hard cap per call.
      return new RedactingProvider(
        new ClaudeCliProvider({
          model: env["EVOLVE_CLAUDE_MODEL"] ?? "haiku",
          maxBudgetUsd: 0.05,
          ...(env["EVOLVEKIT_CLAUDE"] ? { command: env["EVOLVEKIT_CLAUDE"] } : {}),
        }),
      );
    case "openai": {
      const baseUrl = env["EVOLVE_OPENAI_BASE_URL"] ?? "https://api.openai.com/v1";
      const model = env["EVOLVE_OPENAI_MODEL"];
      if (!model)
        throw new Error("openai provider needs EVOLVE_OPENAI_MODEL (and EVOLVE_OPENAI_API_KEY for hosted endpoints)");
      return new RedactingProvider(
        new OpenAICompatibleProvider({
          baseUrl,
          model,
          ...(env["EVOLVE_OPENAI_API_KEY"] ? { apiKey: env["EVOLVE_OPENAI_API_KEY"] } : {}),
        }),
      );
    }
    default:
      throw new Error(`Unknown provider "${name}" (available: ${PROVIDER_NAMES.join(", ")})`);
  }
}
