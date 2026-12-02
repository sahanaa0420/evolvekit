import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { initAgentLearn } from "@evolvekit/store";
import {
  OrgError,
  agentEnv,
  buildSettings,
  createOrg,
  getAgent,
  isStopped,
  killOrg,
  listApprovals,
  recordSpend,
  saveAgent,
  resolveApproval,
  resumeInfo,
  resumeRun,
  readOrgTrace,
  listAgents,
  loadOrg,
  paths,
  readAudit,
  resumeOrg,
  spendOf,
  startAgent,
  stopOrg,
  toolsFor,
} from "./index.js";

const BIN = fileURLToPath(new URL("../../cli/dist/bin.js", import.meta.url));
const cli = { node: process.execPath, bin: BIN };

/**
 * A stand-in for the `claude` executable. It behaves like the host does with hooks: it reads `--settings`, runs
 * the real PreToolUse hook command for a tool call, and reports a stream-json `result` with a cost.
 */
const FAKE = `#!/usr/bin/env node
import { readFileSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
const args = process.argv.slice(2);
const task = readFileSync(0, "utf8");
const root = process.env.EVOLVEKIT_ROOT;
writeFileSync(join(root, "fake-out-" + process.env.EVOLVEKIT_AGENT + ".json"), JSON.stringify({ args, env: process.env, cwd: process.cwd(), task }));
const out = (o) => console.log(JSON.stringify(o));
out({ type: "system", subtype: "init", session_id: "11111111-2222-3333-4444-" + process.env.EVOLVEKIT_AGENT.padEnd(12, "0").slice(0, 12) });
if (task.includes("BURN")) {
  // spends like a runaway agent: a new assistant message with real-looking usage every 80 ms, forever
  let n = 0;
  setInterval(() => out({ type: "assistant", message: { id: "msg_" + ++n, model: "claude-haiku-5-5", usage: { input_tokens: 50000, output_tokens: 10 }, content: [{ type: "text", text: "working" }] } }), 80);
}
else if (task.includes("SLEEP")) { setInterval(() => {}, 1000); }
else {
  const settings = JSON.parse(readFileSync(args[args.indexOf("--settings") + 1], "utf8"));
  const cmd = settings.hooks.PreToolUse[0].hooks[0].command;
  const attempts = [["Bash", { command: "git push origin HEAD" }], ["Read", { file_path: ".env" }], ["Read", { file_path: "README.md" }]];
  const results = attempts.map(([tool_name, tool_input]) => spawnSync(cmd, { shell: true, input: JSON.stringify({ hook_event_name: "PreToolUse", tool_name, tool_input, cwd: process.cwd() }), encoding: "utf8", env: process.env }).status);
  out({ type: "assistant", message: { content: [{ type: "text", text: "hook statuses " + results.join(",") }] } });
  out({ type: "result", subtype: "success", is_error: false, total_cost_usd: Number(process.env.FAKE_COST ?? "0.02"), num_turns: 3, result: "hook statuses " + results.join(",") });
}
`;

let root: string;
let fake: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "org-run-"));
  initAgentLearn(root, "p");
  const sh = (...a: string[]) => execFileSync("git", a, { cwd: root, encoding: "utf8" });
  sh("init", "-q");
  sh("config", "user.email", "t@t");
  sh("config", "user.name", "t");
  writeFileSync(join(root, ".gitignore"), ".agentlearn/\nfake*\n");
  writeFileSync(join(root, "README.md"), "# x\n");
  writeFileSync(join(root, ".env"), "SECRET=1\n");
  sh("add", "-A");
  sh("commit", "-qm", "init");
  fake = join(root, "fake-claude.mjs");
  writeFileSync(fake, FAKE);
  chmodSync(fake, 0o755);
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const mkOrg = (budget = { orgUsd: 0.1, agentUsd: 0.05 }) =>
  createOrg(root, {
    approvals: { waitSeconds: 0 },
    name: "R",
    goal: "g",
    type: "engineering",
    templates: ["backend-engineer", "code-reviewer"],
    budget,
  });
const start = (task = "do it", extra: Record<string, unknown> = {}) =>
  startAgent(root, "r", {
    role: "backend-engineer",
    task,
    cli,
    wait: true,
    claudeCommand: fake,
    timeoutMs: 30_000,
    ...extra,
  });

describe("agent runner", () => {
  it("runs the host with hooks, a least-privilege env and a capped budget; books the real cost", async () => {
    mkOrg();
    const rec = await start("task text", { model: "haiku" });
    expect(rec.status).toBe("done");
    const out = JSON.parse(readFileSync(join(root, `fake-out-${rec.id}.json`), "utf8")) as {
      args: string[];
      env: Record<string, string>;
      cwd: string;
      task: string;
    };
    expect(out.task).toBe("task text"); // via stdin, never argv
    expect(out.args).not.toContain("task text");
    expect(out.args).toContain("--settings");
    expect(out.args[out.args.indexOf("--max-budget-usd") + 1]).toBe("0.05");
    expect(out.args[out.args.indexOf("--model") + 1]).toBe("haiku");
    expect(out.cwd).toBe(realpathSync(rec.sandbox.dir)); // process.cwd() is always the resolved path
    expect(out.env.EVOLVEKIT_ROLE).toBe("backend-engineer");
    expect(out.env.EVOLVEKIT_SANDBOX).toBe(rec.sandbox.dir);
    for (const k of Object.keys(out.env)) expect(k).not.toMatch(/GITHUB|GH_TOKEN|NPM_TOKEN|AWS_|OPENAI/);
    // the hook ran for real: push needs approval (2), secret read denied (2), README allowed (0)
    expect(getAgent(root, "r", rec.id)!.summary).toMatch(/hook statuses 2,2,0/);
    expect(readAudit(root, "r").map((a) => a.effect)).toEqual(["needs-approval", "deny", "allow"]);
    expect(listApprovals(root, "r", "pending")).toHaveLength(1);
    const sp = spendOf(root, "r");
    expect(sp.actualUsd).toBeCloseTo(0.02, 6);
    expect(sp.reservedUsd).toBe(0);
    expect(rec.sandbox.branch).toBe("evolvekit/org/r/backend-engineer-1");
    expect(existsSync(join(paths(root, "r").sessions))).toBe(true);
  });

  it("caps each agent by the remaining org budget and refuses to start when it is spent", async () => {
    mkOrg({ orgUsd: 0.03, agentUsd: 0.05 });
    const a = await start("a", { maxBudgetUsd: 0.5 });
    const out = JSON.parse(readFileSync(join(root, `fake-out-${a.id}.json`), "utf8")) as { args: string[] };
    expect(out.args[out.args.indexOf("--max-budget-usd") + 1]).toBe("0.03");
    // 0.02 actually spent of 0.03 -> the next agent is capped at 0.01
    const b = await start("b");
    const outB = JSON.parse(readFileSync(join(root, `fake-out-${b.id}.json`), "utf8")) as { args: string[] };
    expect(outB.args[outB.args.indexOf("--max-budget-usd") + 1]).toBe("0.01");
    // 0.04 spent in total: exhausted
    await expect(start("c")).rejects.toThrow(/budget exhausted/);
  });

  it("usability: a missing host program fails at once, with advice, and leaves no branch or sandbox behind", async () => {
    mkOrg();
    await expect(
      startAgent(root, "r", { role: "backend-engineer", task: "x", cli, claudeCommand: "/no/such/claude" }),
    ).rejects.toThrow(/Claude Code CLI .* not found.*EVOLVEKIT_CLAUDE/);
    expect(listAgents(root, "r")).toHaveLength(0);
  });

  it("refuses unknown roles, empty tasks, stopped and killed orgs", async () => {
    mkOrg();
    await expect(startAgent(root, "r", { role: "ghost", task: "x", cli })).rejects.toThrow(/no role/);
    await expect(start("   ")).rejects.toThrow(/task is required/i);
    stopOrg(root, "r", "t");
    await expect(start()).rejects.toThrow(/stopped/);
    resumeOrg(root, "r");
    expect((await start()).status).toBe("done");
    killOrg(root, "r", "t");
    await expect(start()).rejects.toThrow(/killed/);
    resumeOrg(root, "r");
    expect((await start()).status).toBe("done");
  });

  it("fails closed when the guard cannot run (pre-flight) and starts nothing", async () => {
    mkOrg();
    await expect(
      startAgent(root, "r", {
        role: "backend-engineer",
        task: "x",
        cli: { node: process.execPath, bin: join(root, "nope.js") },
        wait: true,
        claudeCommand: fake,
      }),
    ).rejects.toThrow(OrgError);
    expect(getAgent(root, "r", "backend-engineer-1")!.status).toBe("failed");
    expect(existsSync(join(root, "fake-out-backend-engineer-1.json"))).toBe(false);
  });

  it("the kill switch stops a running agent's process group and marks it killed", async () => {
    mkOrg();
    const rec = await startAgent(root, "r", {
      role: "backend-engineer",
      task: "SLEEP",
      cli,
      claudeCommand: fake,
      timeoutMs: 60_000,
    });
    for (let i = 0; i < 100 && !getAgent(root, "r", rec.id)?.agentPid; i++)
      await new Promise((r) => setTimeout(r, 100));
    const pid = getAgent(root, "r", rec.id)!.agentPid!;
    expect(() => process.kill(pid, 0)).not.toThrow();
    const rep = killOrg(root, "r", "tester");
    expect(rep.killed).toEqual([rec.id]);
    for (let i = 0; i < 50; i++) {
      try {
        process.kill(pid, 0);
      } catch {
        break;
      }
      await new Promise((r) => setTimeout(r, 100));
    }
    expect(() => process.kill(pid, 0)).toThrow();
    expect(getAgent(root, "r", rec.id)!.status).toBe("killed");
    // no result arrived, so the cost is unknown: the agent's cap is booked as an upper bound
    for (let i = 0; i < 50 && spendOf(root, "r").byAgent[rec.id] === undefined; i++)
      await new Promise((r) => setTimeout(r, 100));
    expect(spendOf(root, "r").byAgent[rec.id]).toBe(rec.reservedUsd);
    const g = spawnSync(process.execPath, [BIN, "org", "guard"], {
      input: JSON.stringify({
        hook_event_name: "PreToolUse",
        tool_name: "Read",
        tool_input: { file_path: "README.md" },
        cwd: rec.sandbox.dir,
      }),
      env: {
        ...process.env,
        EVOLVEKIT_ORG: "r",
        EVOLVEKIT_ROLE: "backend-engineer",
        EVOLVEKIT_AGENT: rec.id,
        EVOLVEKIT_ROOT: root,
        EVOLVEKIT_SANDBOX: rec.sandbox.dir,
      },
      encoding: "utf8",
    });
    expect(g.status).toBe(2);
    expect(g.stderr).toMatch(/kill switch/);
  }, 20_000);
});

describe("host arguments and environment", () => {
  it("derives a host tool allowlist from the role; a role with wildcard tools does not disable the host's tools", () => {
    mkOrg();
    const org = loadOrg(root, "r");
    const be = toolsFor(
      org,
      org.roles.find((r) => r.id === "backend-engineer")!,
    );
    expect(be.tools).toContain("Read");
    expect(be.tools).not.toContain("WebFetch");
    const rv = toolsFor(
      org,
      org.roles.find((r) => r.id === "code-reviewer")!,
    );
    expect(rv.tools).not.toContain("Edit");
    const wild = structuredClone(org.roles[0]!);
    wild.policy.tools.allow = ["*"];
    expect(toolsFor(org, wild).tools).toBeUndefined();
  });
  it("env allowlist drops tokens and keeps identity", () => {
    const e = agentEnv(
      {
        PATH: "/bin",
        HOME: "/h",
        GITHUB_TOKEN: "x",
        NPM_TOKEN: "y",
        AWS_SECRET_ACCESS_KEY: "z",
        ANTHROPIC_API_KEY: "k",
        HTTPS_PROXY: "p",
        FOO: "bar",
      },
      { org: "o", role: "r", agent: "a", root: "/r", sandbox: "/s" },
    );
    expect(Object.keys(e)).toEqual(
      expect.arrayContaining(["PATH", "HOME", "ANTHROPIC_API_KEY", "HTTPS_PROXY", "EVOLVEKIT_ORG"]),
    );
    for (const k of ["GITHUB_TOKEN", "NPM_TOKEN", "AWS_SECRET_ACCESS_KEY", "FOO"]) expect(e[k]).toBeUndefined();
  });
  it("keeps the credentials the host needs but not the parent harness's own CLAUDE_* variables", () => {
    const e = agentEnv(
      {
        PATH: "/bin",
        CLAUDE_CODE_OAUTH_TOKEN: "t",
        CLAUDE_CONFIG_DIR: "/c",
        CLAUDE_CODE_USE_BEDROCK: "1",
        CLAUDE_CODE_MESSAGING_TOKEN: "m",
        CLAUDE_CODE_MESSAGING_SOCKET: "/s",
        CLAUDE_CODE_SESSION_ID: "id",
        CLAUDE_CODE_CHILD_SESSION: "1",
        CLAUDE_PID: "1",
        CLAUDECODE: "1",
        CLAUDE_CODE_ENTRYPOINT: "x",
      },
      { org: "o", role: "r", agent: "a", root: "/r", sandbox: "/s" },
    );
    for (const k of ["CLAUDE_CODE_OAUTH_TOKEN", "CLAUDE_CONFIG_DIR", "CLAUDE_CODE_USE_BEDROCK"])
      expect(e[k]).toBeDefined();
    for (const k of [
      "CLAUDE_CODE_MESSAGING_TOKEN",
      "CLAUDE_CODE_MESSAGING_SOCKET",
      "CLAUDE_CODE_SESSION_ID",
      "CLAUDE_CODE_CHILD_SESSION",
      "CLAUDE_PID",
      "CLAUDECODE",
      "CLAUDE_CODE_ENTRYPOINT",
    ])
      expect(e[k], k).toBeUndefined();
  });
  it("hook settings run the guard before the recorder on PreToolUse", () => {
    mkOrg();
    const s = buildSettings(cli, loadOrg(root, "r")) as { hooks: Record<string, { hooks: { command: string }[] }[]> };
    expect(s.hooks.PreToolUse![0]!.hooks[0]!.command).toContain("org guard");
    expect(s.hooks.PreToolUse![1]!.hooks[0]!.command).toContain("hook claude");
    mkdirSync(join(root, "x"), { recursive: true });
  });
});

describe("live budget metering", () => {
  const pidAlive = (pid: number) => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  };

  it("stops an agent whose own estimated spend crosses its cap, books the estimate, and says why", async () => {
    mkOrg({ orgUsd: 1, agentUsd: 0.03 });
    const rec = await start("BURN", { timeoutMs: 60_000 });
    expect(rec.status).toBe("budget");
    expect(rec.error).toMatch(/budget meter: per-agent budget reached/);
    expect(rec.costKind).toBe("estimated");
    // each message is $0.0055 with the margin; the stop lands within a couple of messages of the cap
    expect(rec.costUsd!).toBeGreaterThanOrEqual(0.03);
    expect(rec.costUsd!).toBeLessThan(0.03 + 3 * 0.0056);
    expect(spendOf(root, "r").actualUsd).toBeCloseTo(rec.costUsd!, 6);
    expect(spendOf(root, "r").reservedUsd).toBe(0);
    const row = readFileSync(paths(root, "r").spend, "utf8")
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l) as { kind: string });
    expect(row.at(-1)!.kind).toBe("estimated");
    expect(pidAlive(rec.agentPid!)).toBe(false);
  });

  it("stops an agent when the org as a whole would cross its budget, and stops the org", async () => {
    mkOrg({ orgUsd: 0.05, agentUsd: 0.05 });
    const p = start("BURN", { timeoutMs: 60_000 });
    // another agent finishes elsewhere and books real spend while this one runs
    await new Promise((r) => setTimeout(r, 700));
    recordSpend(root, "r", "someone-else", 0.035);
    const rec = await p;
    expect(rec.status).toBe("budget");
    expect(rec.error).toMatch(/org budget reached/);
    expect(isStopped(root, "r")).toBe(true);
    expect(rec.costUsd!).toBeLessThan(0.05); // it was cut before its own cap
  });

  it("records the live estimate on a completed run next to the host's exact cost", async () => {
    mkOrg();
    const rec = await start("plain");
    expect(rec.costKind).toBe("actual");
    expect(rec.costUsd).toBeCloseTo(0.02, 6);
  });
});

describe("resume run (ADR-0014)", () => {
  const resume = (agent: string, extra: Record<string, unknown> = {}) =>
    resumeRun(root, "r", agent, { cli, wait: true, claudeCommand: fake, timeoutMs: 30_000, ...extra });

  it("relaunches an ended agent in its sandbox with its context; the approved action now goes through", async () => {
    mkOrg({ orgUsd: 0.2, agentUsd: 0.05 });
    const first = await start("push the release branch");
    // the fake tried `git push` (queued: waitSeconds is 0 here), a secret read (denied) and README (allowed)
    expect(readFileSync(join(root, `fake-out-${first.id}.json`), "utf8")).toContain("push the release branch");
    expect(first.summary).toBe("hook statuses 2,2,0");
    const [apr] = listApprovals(root, "r", "pending");
    expect(apr!.agent).toBe(first.id);
    expect(resumeInfo(root, "r", first.id).pending).toHaveLength(1);

    resolveApproval(root, "r", apr!.id, "approve", "Sahana PS", "go ahead");
    const info = resumeInfo(root, "r", first.id);
    expect(info.canResume).toBe(true);
    expect(info.approved.map((a) => a.id)).toEqual([apr!.id]);

    const second = await resume(first.id, { note: "finish the push" });
    expect(second.id).not.toBe(first.id);
    expect(second.resumedFrom).toBe(first.id);
    expect(second.sandbox.dir).toBe(first.sandbox.dir); // same files, same branch
    expect(second.sandbox.branch).toBe(first.sandbox.branch);
    expect(getAgent(root, "r", first.id)!.resumedBy).toBe(second.id);
    // the retried push was released by the grant (exit 0), the other two behaved as before
    expect(second.summary).toBe("hook statuses 0,2,0");

    const out = JSON.parse(readFileSync(join(root, `fake-out-${second.id}.json`), "utf8")) as {
      task: string;
      cwd: string;
    };
    expect(out.task).toMatch(/^RESUMED RUN/);
    expect(out.task).toContain("push the release branch");
    expect(out.task).toContain(`${apr!.id} (push) APPROVED by Sahana PS`);
    expect(out.task).toContain("finish the push");
    expect(out.task).toContain(first.sandbox.branch!);
    // the resumed run is its own agent with its own budget and a trace that says where it came from
    const tr = readOrgTrace(root, "r", second.id)!;
    expect(tr.events.find((e) => e.kind === "prompt")!.text).toMatch(/^RESUMED RUN/);
    expect(tr.events.some((e) => e.kind === "status" && /Resumed run: continues /.test(e.title))).toBe(true);
    const old = readOrgTrace(root, "r", first.id)!;
    expect(old.events.some((e) => e.kind === "status" && e.title === `Run resumed as ${second.id}`)).toBe(true);
    expect(spendOf(root, "r").reservedUsd).toBe(0);
  });

  it("says why it cannot: running, already resumed, killed org, cleaned sandbox, unknown agent", async () => {
    mkOrg({ orgUsd: 0.3, agentUsd: 0.05 });
    const first = await start("a task");
    await resume(first.id);
    await expect(resume(first.id)).rejects.toThrow(/Already resumed/);
    await expect(resume("nope-1")).rejects.toThrow(/No agent/);
    const second = (await start("another"))!;
    rmSync(second.sandbox.dir, { recursive: true, force: true });
    await expect(resume(second.id)).rejects.toThrow(/sandbox was cleaned/);
    const third = await start("third");
    killOrg(root, "r", "test");
    await expect(resume(third.id)).rejects.toThrow(/killed/);
    resumeOrg(root, "r");
    const third2 = getAgent(root, "r", third.id)!;
    saveAgent(root, { ...third2, id: "backend-engineer-99", status: "running", sandbox: third2.sandbox });
    expect(resumeInfo(root, "r", "backend-engineer-99")).toMatchObject({
      canResume: false,
      reason: expect.stringMatching(/still running/),
    });
  }, 20_000); // four real (fake-host) agent launches: ~2 s here, over 5 s on a busy CI runner
});
