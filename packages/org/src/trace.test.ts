import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { initAgentLearn } from "@evolvekit/store";
import {
  StreamTracer,
  callEffects,
  createOrg,
  filterTrace,
  finalize,
  listOrgTraceRuns,
  orgTraceFile,
  readOrgTrace,
  resolveApproval,
  sanitizeEvent,
  sessionTrace,
  startAgent,
  summarize,
  traceSignature,
  type TraceEvent,
} from "./index.js";
import type { TrajectoryEvent } from "@evolvekit/trajectory";

const BIN = fileURLToPath(new URL("../../cli/dist/bin.js", import.meta.url));
const cli = { node: process.execPath, bin: BIN };

// Synthetic, obviously fake secrets (allow-listed in .gitleaks.toml by path).
const FAKE_KEY = "sk-ant-api03-" + "A1b2C3d4E5f6G7h8I9j0K1l2M3n4";

/** A host that streams text, a thinking block, tool calls (through the real hook with a tool_use_id) and a result. */
const FAKE = `#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
const args = process.argv.slice(2);
const task = readFileSync(0, "utf8");
const out = (o) => console.log(JSON.stringify(o));
out({ type: "system", subtype: "init", model: "claude-haiku-5-5", session_id: "aaaaaaaa-2222-3333-4444-555555555555", tools: ["Read", "Edit", "Bash", "Skill"], skills: ["review"] });
const settings = JSON.parse(readFileSync(args[args.indexOf("--settings") + 1], "utf8"));
const cmd = settings.hooks.PreToolUse[0].hooks[0].command;
const guard = (tool_name, tool_input, tool_use_id) => spawnSync(cmd, { shell: true, input: JSON.stringify({ hook_event_name: "PreToolUse", tool_name, tool_input, tool_use_id, cwd: process.cwd() }), encoding: "utf8", env: process.env }).status;
const usage = { input_tokens: 1000, output_tokens: 50, cache_read_input_tokens: 0 };
out({ type: "assistant", message: { id: "m1", model: "claude-haiku-5-5", usage, content: [{ type: "thinking", thinking: "Plan: read the README first, then try a push.", signature: "x" }] } });
out({ type: "assistant", message: { id: "m1", model: "claude-haiku-5-5", usage, content: [{ type: "text", text: "I'll read the README. key=${FAKE_KEY}" }] } });
out({ type: "assistant", message: { id: "m1", model: "claude-haiku-5-5", usage, content: [{ type: "tool_use", id: "toolu_1", name: "Read", input: { file_path: "README.md" } }] } });
const s1 = guard("Read", { file_path: "README.md" }, "toolu_1");
out({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "toolu_1", content: "# x" }] } });
out({ type: "assistant", message: { id: "m2", model: "claude-haiku-5-5", usage, content: [{ type: "tool_use", id: "toolu_2", name: "Bash", input: { command: "git push origin HEAD" } }] } });
const s2 = guard("Bash", { command: "git push origin HEAD" }, "toolu_2");
out({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "toolu_2", is_error: true, content: "blocked by guard" }] } });
out({ type: "assistant", message: { id: "m3", model: "claude-haiku-5-5", usage, content: [{ type: "tool_use", id: "toolu_3", name: "Edit", input: { file_path: "a.txt", old_string: "a", new_string: "b" } }] } });
out({ type: "assistant", message: { id: "m3", model: "claude-haiku-5-5", usage, content: [{ type: "tool_use", id: "toolu_4", name: "Skill", input: { skill: "review" } }] } });
out({ type: "result", subtype: "success", is_error: false, total_cost_usd: 0.0123, num_turns: 3, result: "done " + s1 + s2, usage: { input_tokens: 3000, output_tokens: 150 } });
`;

let root: string;
let fake: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "org-trace-"));
  initAgentLearn(root, "p");
  const sh = (...a: string[]) => execFileSync("git", a, { cwd: root, encoding: "utf8" });
  sh("init", "-q");
  sh("config", "user.email", "t@t");
  sh("config", "user.name", "t");
  writeFileSync(join(root, ".gitignore"), ".agentlearn/\nfake*\n");
  writeFileSync(join(root, "README.md"), "# x\n");
  sh("add", "-A");
  sh("commit", "-qm", "init");
  fake = join(root, "fake-claude.mjs");
  writeFileSync(fake, FAKE);
  chmodSync(fake, 0o755);
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const mkOrg = () =>
  createOrg(root, {
    approvals: { waitSeconds: 0 },
    name: "T",
    goal: "g",
    type: "engineering",
    templates: ["backend-engineer"],
    budget: { orgUsd: 0.5, agentUsd: 0.2 },
  });
const run = (task = "do the thing") =>
  startAgent(root, "t", { role: "backend-engineer", task, cli, wait: true, claudeCommand: fake, timeoutMs: 30_000 });

describe("StreamTracer", () => {
  it("maps host events to trace events and de-duplicates repeated blocks", () => {
    const t = new StreamTracer({ agent: "a-1", role: "r" });
    const ts = "2026-01-01T00:00:00.000Z";
    const msg = (content: unknown[]) => ({
      type: "assistant",
      message: { id: "m", model: "claude-haiku-4-5", usage: { input_tokens: 10, output_tokens: 5 }, content },
    });
    const a = t.convert(msg([{ type: "text", text: "hello" }]), ts);
    expect(a.map((e) => e.kind)).toEqual(["text", "usage"]);
    // the host re-sends the same message id with the same block: no duplicate text
    expect(t.convert(msg([{ type: "text", text: "hello" }]), ts).map((e) => e.kind)).toEqual([]);
    const c = t.convert(
      msg([{ type: "tool_use", id: "u1", name: "Write", input: { file_path: "x.ts", content: "1" } }]),
      ts,
    );
    expect(c.map((e) => e.kind)).toEqual(["tool_call", "diff", "usage"]);
    const r = t.convert(
      {
        type: "user",
        message: { content: [{ type: "tool_result", tool_use_id: "u1", content: [{ type: "text", text: "ok!" }] }] },
      },
      ts,
    );
    expect(r[0]).toMatchObject({ kind: "tool_result", tool: "Write", callId: "u1", ok: true, text: "ok!" });
  });

  it("shows thinking only when the host emitted readable text, and never invents it", () => {
    const t = new StreamTracer();
    const ts = "2026-01-01T00:00:00.000Z";
    const m = (b: unknown) => ({ type: "assistant", message: { id: "x" + Math.random(), content: [b] } });
    const shown = t.convert(m({ type: "thinking", thinking: "summary text" }), ts)[0]!;
    expect(shown.text).toBe("summary text");
    const empty = t.convert(m({ type: "thinking", thinking: "", signature: "abc" }), ts)[0]!;
    expect(empty.text).toBeUndefined();
    expect(empty.title).toMatch(/no readable text/);
    const red = t.convert(m({ type: "redacted_thinking", data: "ENCRYPTED" }), ts)[0]!;
    expect(red.text).toBeUndefined();
    expect(JSON.stringify(red)).not.toContain("ENCRYPTED");
  });

  it("can switch thinking text off", () => {
    process.env["EVOLVEKIT_TRACE_THINKING"] = "0";
    try {
      const e = new StreamTracer().convert(
        { type: "assistant", message: { id: "q", content: [{ type: "thinking", thinking: "private plan" }] } },
        "2026-01-01T00:00:00.000Z",
      )[0]!;
      expect(e.text).toBeUndefined();
    } finally {
      delete process.env["EVOLVEKIT_TRACE_THINKING"];
    }
  });

  it("derives skills and file diffs from tool calls", () => {
    const ev = callEffects(
      "MultiEdit",
      {
        file_path: "f",
        edits: [
          { old_string: "a", new_string: "b" },
          { old_string: "c", new_string: "d" },
        ],
      },
      { ts: "t", callId: "c" },
    );
    expect(ev[0]).toMatchObject({ kind: "diff", file: "f" });
    expect(ev[0]!.diff!.hunks).toHaveLength(2);
    expect(callEffects("Skill", { skill: "review" }, { ts: "t" })[0]).toMatchObject({ kind: "skill", skill: "review" });
    expect(callEffects("Read", { file_path: "f" }, { ts: "t" })).toEqual([]);
  });

  it("maps Codex messages, commands and turn usage", () => {
    const t = new StreamTracer({ host: "codex" });
    const ts = "2026-01-01T00:00:00.000Z";
    expect(t.convert({ type: "item.completed", item: { type: "agent_message", text: "hi" } }, ts)[0]!.kind).toBe(
      "text",
    );
    const c = t.convert(
      {
        type: "item.completed",
        item: { id: "i1", type: "command_execution", command: "ls", exit_code: 1, aggregated_output: "no" },
      },
      ts,
    );
    expect(c.map((e) => e.kind)).toEqual(["tool_call", "tool_result"]);
    expect(c[1]!.ok).toBe(false);
    expect(
      t.convert({ type: "turn.completed", usage: { input_tokens: 5, output_tokens: 2 } }, ts)[0]!.usage!.inputTokens,
    ).toBe(5);
  });
});

describe("sanitizeEvent", () => {
  it("redacts secrets in every field and bounds huge lines", () => {
    const e = sanitizeEvent({
      v: 1,
      ts: "t",
      kind: "tool_call",
      title: `curl -H "Authorization: Bearer ${"a".repeat(40)}"`,
      input: { command: `echo ${FAKE_KEY}`, big: "x".repeat(100_000) },
      text: `token ${FAKE_KEY}`,
    });
    const line = JSON.stringify(e);
    expect(line).not.toContain(FAKE_KEY);
    expect(line).not.toContain("a".repeat(40));
    expect(line.length).toBeLessThan(45_000);
  });
});

describe("filter and summary", () => {
  const evs: TraceEvent[] = finalize([
    { v: 1, ts: "2026-01-01T00:00:01Z", kind: "tool_call", title: "Bash ls", tool: "Bash", input: { command: "ls" } },
    {
      v: 1,
      ts: "2026-01-01T00:00:02Z",
      kind: "tool_result",
      title: "Bash FAILED",
      tool: "Bash",
      ok: false,
      text: "boom",
    },
    {
      v: 1,
      ts: "2026-01-01T00:00:03Z",
      kind: "decision",
      title: "DENY",
      tool: "Read",
      effect: "deny",
      rule: "files.read.deny",
      reason: "secret file",
    },
    {
      v: 1,
      ts: "2026-01-01T00:00:04Z",
      kind: "usage",
      title: "m",
      usage: { usd: 0.01, kind: "estimated", inputTokens: 5 },
    },
    { v: 1, ts: "2026-01-01T00:00:05Z", kind: "result", title: "done", usage: { usd: 0.02, kind: "actual" } },
  ]);
  it("filters by kind, text, tool and problems", () => {
    expect(filterTrace(evs, { kinds: ["decision"] })).toHaveLength(1);
    expect(filterTrace(evs, { q: "SECRET FILE" })).toHaveLength(1);
    expect(filterTrace(evs, { q: "files.read" })[0]!.kind).toBe("decision");
    expect(filterTrace(evs, { tool: "Bash" })).toHaveLength(2);
    expect(filterTrace(evs, { onlyProblems: true }).map((e) => e.kind)).toEqual(["tool_result", "decision"]);
  });
  it("summarises tools, decisions, series and the final cost", () => {
    const s = summarize(evs);
    expect(s.tools["Bash"]).toEqual({ calls: 1, errors: 1 });
    expect(s.decisions["deny"]).toBe(1);
    expect(s.series).toHaveLength(2);
    expect(s.finalUsd).toBe(0.02);
    expect(s.finalKind).toBe("actual");
    expect(s.durationMs).toBe(4000);
    expect(evs.map((e) => e.seq)).toEqual([0, 1, 2, 3, 4]);
    expect(new Set(evs.map((e) => e.id)).size).toBe(5);
  });
});

describe("live org trace", () => {
  it("persists a redacted JSONL trace and merges decisions, approvals and metering", async () => {
    mkOrg();
    const rec = await run("do the thing");
    expect(rec.status).toBe("done");
    const file = orgTraceFile(root, "t", rec.id);
    expect(existsSync(file)).toBe(true);
    const raw = readFileSync(file, "utf8");
    expect(raw).not.toContain(FAKE_KEY); // redacted before write
    expect(raw).toContain("[REDACTED");
    expect(raw).toContain("Plan: read the README first"); // the emitted thinking text, shown as emitted

    const tr = readOrgTrace(root, "t", rec.id)!;
    expect(tr.persisted).toBe(true);
    const kinds = tr.events.map((e) => e.kind);
    for (const k of [
      "prompt",
      "status",
      "thinking",
      "text",
      "tool_call",
      "tool_result",
      "decision",
      "approval",
      "diff",
      "skill",
      "usage",
      "result",
    ])
      expect(kinds).toContain(k);
    // the push attempt: a decision linked to the call by the host's tool_use id, waiting on an approval
    const dec = tr.events.find((e) => e.kind === "decision" && e.callId === "toolu_2")!;
    expect(dec).toMatchObject({ effect: "needs-approval", tool: "Bash" });
    expect(dec.approvalClass).toBe("push");
    expect(dec.reason).toBeTruthy();
    expect(dec.title).toMatch(/approval class: push/);
    expect(dec.approvalId).toMatch(/^apr_/);
    const apr = tr.events.filter((e) => e.kind === "approval");
    expect(apr.map((e) => e.status)).toEqual(["pending"]);
    expect(tr.summary.approvals.pending).toBe(1);
    expect(tr.summary.finalUsd).toBeCloseTo(0.0123, 6);
    expect(tr.summary.finalKind).toBe("actual");
    expect(tr.summary.skills).toEqual(["review"]);
    expect(tr.summary.files).toEqual(["a.txt"]);
    expect(tr.live).toBe(false);

    // resolving the approval shows up in the merged timeline with the wait
    resolveApproval(root, "t", dec.approvalId!, "approve", "Sahana", "ok");
    const after = readOrgTrace(root, "t", rec.id)!;
    const resolved = after.events.find((e) => e.kind === "approval" && e.status === "approved")!;
    expect(resolved).toMatchObject({ by: "Sahana", approvalId: dec.approvalId });
    expect(resolved.waitedMs).toBeGreaterThanOrEqual(0);
    expect(after.summary.approvals.pending).toBe(0);
    expect(traceSignature(root, "t", rec.id)).not.toBe("");
    expect(listOrgTraceRuns(root).find((r) => r.agent === rec.id)).toMatchObject({
      org: "t",
      persisted: true,
      live: false,
    });
  });

  it("rebuilds an old run from its run log when no trace file exists", async () => {
    mkOrg();
    const rec = await run();
    rmSync(orgTraceFile(root, "t", rec.id));
    const tr = readOrgTrace(root, "t", rec.id)!;
    expect(tr.persisted).toBe(false);
    const kinds = tr.events.map((e) => e.kind);
    expect(kinds).toContain("tool_call");
    expect(kinds).toContain("result");
    expect(tr.events.find((e) => e.kind === "status" && e.data?.["legacy"])).toBeTruthy();
    // the run log never kept thinking text
    expect(tr.events.find((e) => e.kind === "thinking")?.text).toBeUndefined();
  });

  it("does not trace when disabled", async () => {
    process.env["EVOLVEKIT_TRACE"] = "0";
    try {
      mkOrg();
      const rec = await run();
      expect(existsSync(orgTraceFile(root, "t", rec.id))).toBe(false);
    } finally {
      delete process.env["EVOLVEKIT_TRACE"];
    }
  });
});

describe("sessionTrace", () => {
  const ev = (seq: number, type: string, data: Record<string, unknown>): TrajectoryEvent =>
    ({
      schemaVersion: 1,
      id: `evt_${seq}`,
      sessionId: "ses_a",
      seq,
      ts: `2026-01-01T00:00:0${seq}.000Z`,
      host: { name: "claude-code" },
      source: { hostSessionId: "h", hostEvent: "x" },
      type,
      data,
      redactions: [],
    }) as unknown as TrajectoryEvent;
  it("maps hook-recorded trajectories", () => {
    const t = sessionTrace([
      ev(0, "session.start", { reason: "startup" }),
      ev(1, "user.prompt", { text: "fix it" }),
      ev(2, "tool.call", {
        toolName: "Edit",
        toolCallId: "c1",
        input: { file_path: "a", old_string: "x", new_string: "y" },
      }),
      ev(3, "tool.result", { toolName: "Edit", toolCallId: "c1", ok: false, error: "nope" }),
      ev(4, "agent.stop", { lastMessage: "done" }),
      ev(5, "session.end", {}),
    ]);
    expect(t.map((e) => e.kind)).toEqual(["status", "prompt", "tool_call", "diff", "tool_result", "text", "status"]);
    expect(t[4]).toMatchObject({ ok: false, text: "nope", callId: "c1" });
  });
});
