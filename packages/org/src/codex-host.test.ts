import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { initAgentLearn } from "@evolvekit/store";
import { OrgError, createOrg, getAgent, listApprovals, readAudit, spendOf, startAgent } from "./index.js";

/**
 * These tests drive the REAL Codex CLI binary (not a stand-in) against a mock Responses API that makes the
 * "model" request one chosen shell command. What is verified is Codex's hook path and our guard, not model
 * behaviour. Skipped when no Codex binary is available.
 */
// Set EVK_CODEX_BIN to a Codex CLI binary to run them.
const CODEX = process.env["EVK_CODEX_BIN"] ?? "";
const have = CODEX !== "" && existsSync(CODEX);
const BIN = fileURLToPath(new URL("../../cli/dist/bin.js", import.meta.url));
const cli = { node: process.execPath, bin: BIN };

let server: http.Server;
let port = 0;
let nextCmd = "echo hi";
beforeAll(async () => {
  server = http.createServer((req, res) => {
    let b = "";
    req.on("data", (d: Buffer) => (b += d.toString("utf8")));
    req.on("end", () => {
      let j: { input?: { type?: string }[] } = {};
      try {
        j = JSON.parse(b) as typeof j;
      } catch {
        /* ignore */
      }
      if (!(req.url ?? "").includes("responses")) {
        res.writeHead(200, { "content-type": "application/json" });
        res.end("{}");
        return;
      }
      res.writeHead(200, { "content-type": "text/event-stream" });
      const ev = (type: string, data: object) =>
        res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
      const id = "resp_" + Math.random().toString(36).slice(2);
      ev("response.created", { response: { id } });
      const done = (j.input ?? []).some((i) => i.type === "function_call_output");
      const item = done
        ? { type: "message", id: "m1", role: "assistant", content: [{ type: "output_text", text: "all done" }] }
        : {
            type: "function_call",
            id: "fc1",
            call_id: "call_1",
            name: "exec_command",
            arguments: JSON.stringify({ cmd: nextCmd }),
          };
      ev("response.output_item.added", { output_index: 0, item });
      ev("response.output_item.done", { output_index: 0, item });
      ev("response.completed", {
        response: {
          id,
          usage: {
            input_tokens: 7,
            input_tokens_details: null,
            output_tokens: 3,
            output_tokens_details: null,
            total_tokens: 10,
          },
        },
      });
      res.end();
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  port = (server.address() as AddressInfo).port;
});
afterAll(() => server?.close());

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "org-codex-"));
  initAgentLearn(root, "p");
  const sh = (...a: string[]) => execFileSync("git", a, { cwd: root, encoding: "utf8" });
  sh("init", "-q");
  sh("config", "user.email", "t@t");
  sh("config", "user.name", "t");
  writeFileSync(join(root, ".gitignore"), ".agentlearn/\n");
  writeFileSync(join(root, "README.md"), "# x\n");
  sh("add", "-A");
  sh("commit", "-qm", "init");
  createOrg(root, {
    approvals: { waitSeconds: 0 },
    name: "C",
    goal: "g",
    type: "engineering",
    templates: ["backend-engineer"],
    host: "codex",
    budget: { orgUsd: 1, agentUsd: 0.1 },
  });
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const run = (cmd: string) => {
  nextCmd = cmd;
  return startAgent(root, "c", {
    role: "backend-engineer",
    task: "do the thing",
    cli,
    wait: true,
    codexCommand: CODEX,
    codexConfig: [
      'model = "mock-model"',
      'model_provider = "mock"',
      "[model_providers.mock]",
      'name = "mock"',
      `base_url = "http://127.0.0.1:${String(port)}/v1"`,
      'wire_api = "responses"',
      "requires_openai_auth = false",
    ].join("\n"),
    timeoutMs: 60_000,
  });
};

describe.skipIf(!have)("codex host (real codex binary, mock model)", () => {
  it("blocks a secret read through Codex's own PreToolUse hook and audits it", async () => {
    const rec = await run("cat .env && echo leaked > leaked.txt");
    expect(rec.error ?? "").toBe("");
    expect(rec.status).toBe("done");
    expect(existsSync(join(rec.sandbox.dir, "leaked.txt"))).toBe(false);
    const a = readAudit(root, "c");
    expect(a.some((x) => x.effect === "deny")).toBe(true);
  }, 90_000);

  it("queues a push for human approval instead of running it", async () => {
    const rec = await run("git push origin HEAD");
    expect(rec.status).toBe("done");
    expect(listApprovals(root, "c", "pending")).toHaveLength(1);
    expect(readAudit(root, "c").map((x) => x.effect)).toContain("needs-approval");
  }, 90_000);

  it("lets an allowed command run, reports tokens, and books the cap as an upper bound", async () => {
    const rec = await run("echo fine > ok.txt");
    expect(rec.status).toBe("done");
    expect(readFileSync(join(rec.sandbox.dir, "ok.txt"), "utf8")).toBe("fine\n");
    const cur = getAgent(root, "c", rec.id)!;
    expect(cur.host).toBe("codex");
    expect(cur.tokens).toEqual({
      input: expect.any(Number) as number,
      cachedInput: 0,
      output: expect.any(Number) as number,
    });
    expect(cur.costKind).toBe("upper-bound");
    expect(spendOf(root, "c").actualUsd).toBeCloseTo(0.1, 6);
    expect(cur.summary).toBe("all done");
  }, 90_000);

  it("refuses bwrap isolation for the codex host", () => {
    expect(() =>
      createOrg(root, {
        name: "D",
        goal: "g",
        type: "engineering",
        host: "codex",
        sandbox: { mode: "auto", isolation: "bwrap" },
      }),
    ).not.toThrow();
    return expect(
      startAgent(root, "d", { role: "backend-engineer", task: "x", cli, wait: true, codexCommand: CODEX }),
    ).rejects.toThrow(OrgError);
  });
});
