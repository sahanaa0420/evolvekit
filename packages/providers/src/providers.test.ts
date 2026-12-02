import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  ClaudeCliProvider,
  MockProvider,
  OpenAICompatibleProvider,
  RedactingProvider,
  createProvider,
} from "./index.js";

const cleanups: (() => void)[] = [];
afterEach(() => cleanups.splice(0).forEach((f) => f()));
const tmp = () => {
  const d = mkdtempSync(join(tmpdir(), "ek-prov-"));
  cleanups.push(() => rmSync(d, { recursive: true, force: true }));
  return d;
};

/** A stand-in `claude` executable that records argv/cwd and prints a Claude-style JSON result. */
function fakeClaude(reply: string, extra = "") {
  const d = tmp();
  const bin = join(d, "claude");
  writeFileSync(
    bin,
    `#!/usr/bin/env bash\nprintf '%s\\n' "$@" > "${d}/argv"\npwd > "${d}/cwd"\nenv | grep -c CLAUDE_CODE_OAUTH_TOKEN > "${d}/hastoken" || true\n[ -t 0 ] && echo tty > "${d}/stdin" || echo notty > "${d}/stdin"\ncat <<'J'\n{"result":${JSON.stringify(reply)},"is_error":false,"total_cost_usd":0.001,"usage":{"input_tokens":10,"output_tokens":3}${extra}}\nJ\n`,
  );
  chmodSync(bin, 0o755);
  return { bin, d };
}

describe("ClaudeCliProvider (argument/isolation contract, fake binary)", () => {
  it("invokes claude -p with no tools/skills/settings, from a throwaway cwd, stdin closed", async () => {
    const f = fakeClaude("hello");
    const p = new ClaudeCliProvider({ command: f.bin, env: { CLAUDE_CODE_OAUTH_TOKEN: "x" } });
    const r = await p.complete({ system: "SYS", prompt: "PROMPT" });
    expect(r).toMatchObject({ text: "hello", costUsd: 0.001, inputTokens: 10, outputTokens: 3 });
    const argv = readFileSync(join(f.d, "argv"), "utf8").split("\n");
    expect(argv.slice(0, 2)).toEqual(["-p", "PROMPT"]);
    for (const a of [
      "--tools",
      "--disable-slash-commands",
      "--no-session-persistence",
      "--setting-sources",
      "--system-prompt",
    ])
      expect(argv).toContain(a);
    expect(argv[argv.indexOf("--system-prompt") + 1]).toBe("SYS");
    expect(readFileSync(join(f.d, "cwd"), "utf8").trim()).toContain("evolvekit-llm-");
    expect(readFileSync(join(f.d, "stdin"), "utf8").trim()).toBe("notty");
    expect(Number(readFileSync(join(f.d, "hastoken"), "utf8").trim())).toBeGreaterThanOrEqual(1);
  });

  it("createProvider('claude') defaults to haiku with a per-call budget cap; EVOLVE_CLAUDE_MODEL overrides", async () => {
    const f = fakeClaude("ok");
    await createProvider("claude", { EVOLVEKIT_CLAUDE: f.bin }).complete({ system: "s", prompt: "p" });
    let argv = readFileSync(join(f.d, "argv"), "utf8").split("\n");
    expect(argv[argv.indexOf("--model") + 1]).toBe("haiku");
    expect(Number(argv[argv.indexOf("--max-budget-usd") + 1])).toBeLessThanOrEqual(0.05);
    await createProvider("claude", { EVOLVEKIT_CLAUDE: f.bin, EVOLVE_CLAUDE_MODEL: "sonnet" }).complete({
      system: "s",
      prompt: "p",
    });
    argv = readFileSync(join(f.d, "argv"), "utf8").split("\n");
    expect(argv[argv.indexOf("--model") + 1]).toBe("sonnet");
  });

  it("surfaces is_error without leaking more than a short excerpt", async () => {
    const d = tmp();
    const bin = join(d, "claude");
    writeFileSync(bin, `#!/usr/bin/env bash\necho '{"result":"Not logged in","is_error":true}'\n`);
    chmodSync(bin, 0o755);
    await expect(new ClaudeCliProvider({ command: bin }).complete({ system: "s", prompt: "p" })).rejects.toThrow(
      /Not logged in/,
    );
  });

  it("fails clearly when the binary is missing", async () => {
    await expect(
      new ClaudeCliProvider({ command: "/nonexistent/claude" }).complete({ system: "s", prompt: "p" }),
    ).rejects.toThrow(/claude CLI failed/);
  });
});

describe("RedactingProvider", () => {
  it("strips secrets from prompts and replies", async () => {
    const inner = new MockProvider(() => "token is ghp_" + "a".repeat(36));
    const p = new RedactingProvider(inner);
    const r = await p.complete({ system: "s", prompt: "use key sk-ant-api03-" + "b".repeat(40) });
    expect(inner.calls[0]?.prompt).not.toContain("sk-ant-api03");
    expect(inner.calls[0]?.prompt).toContain("[REDACTED");
    expect(r.text).not.toContain("ghp_aaaa");
    expect(p.redactions).toBeGreaterThanOrEqual(2);
    expect(p.kind).toBe("mock");
  });
});

describe("OpenAICompatibleProvider (local stub server)", () => {
  it("posts chat/completions with bearer auth and parses the reply", async () => {
    let seen: { auth?: string; body?: { model: string; messages: { role: string }[] } } = {};
    const srv = createServer((req, res) => {
      let b = "";
      req.on("data", (c) => (b += c));
      req.on("end", () => {
        seen = { auth: req.headers.authorization, body: JSON.parse(b) };
        res.setHeader("content-type", "application/json");
        res.end(
          JSON.stringify({
            choices: [{ message: { content: "ok!" } }],
            usage: { prompt_tokens: 5, completion_tokens: 2 },
          }),
        );
      });
    });
    await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
    cleanups.push(() => srv.close());
    const port = (srv.address() as AddressInfo).port;
    const p = new OpenAICompatibleProvider({ baseUrl: `http://127.0.0.1:${port}/v1`, apiKey: "k", model: "m1" });
    const r = await p.complete({ system: "s", prompt: "p" });
    expect(r).toMatchObject({ text: "ok!", inputTokens: 5, outputTokens: 2 });
    expect(seen.auth).toBe("Bearer k");
    expect(seen.body?.model).toBe("m1");
    expect(seen.body?.messages.map((m) => m.role)).toEqual(["system", "user"]);
  });

  it("reports HTTP errors", async () => {
    const p = new OpenAICompatibleProvider({
      baseUrl: "http://x",
      model: "m",
      fetchImpl: (async () => new Response("no", { status: 401 })) as typeof fetch,
    });
    await expect(p.complete({ system: "s", prompt: "p" })).rejects.toThrow(/HTTP 401/);
  });
});

describe("createProvider", () => {
  it("builds known providers and rejects unknown ones", () => {
    expect(createProvider("mock").kind).toBe("mock");
    expect(createProvider("claude", {}).kind).toBe("real");
    expect(() => createProvider("openai", {})).toThrow(/EVOLVE_OPENAI_MODEL/);
    expect(createProvider("openai", { EVOLVE_OPENAI_MODEL: "m" }).name).toContain("openai-compatible");
    expect(() => createProvider("nope")).toThrow(/Unknown provider/);
  });
});

// Live check against the real CLI; opt-in because it spends tokens: EVOLVE_LIVE=1 pnpm test
describe.runIf(process.env["EVOLVE_LIVE"] === "1")("ClaudeCliProvider (live)", () => {
  it("answers through the real Claude Code CLI", async () => {
    const r = await new ClaudeCliProvider().complete({ system: "Be terse.", prompt: "Reply with exactly: pong" });
    expect(r.text.toLowerCase()).toContain("pong");
  }, 120_000);
});
