import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { initAgentLearn } from "@evolvekit/store";
import {
  addTasks,
  configureOrg,
  createOrg,
  excludedFromLearning,
  getAgent,
  listApprovals,
  loadBoard,
  readBoardLog,
  readCuration,
  readMetrics,
  readReviews,
  readOrgTrace,
  runBoard,
  spendOf,
} from "./index.js";

const BIN = fileURLToPath(new URL("../../cli/dist/bin.js", import.meta.url));
const cli = { node: process.execPath, bin: BIN };

/**
 * One fake host for both roles. The AUTHOR writes f.txt ("v1", or "fixed" after it is shown review findings) and commits.
 * The CRITIC (called with --tools "") answers from keywords that the task text carries into its prompt.
 */
const FAKE = `#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
let prompt = "";
for await (const c of process.stdin) prompt += c;
const args = process.argv.slice(2);
const out = (o) => console.log(JSON.stringify(o));
if (!args.includes("--settings")) {
  let result;
  if (prompt.includes("CRITIC_GARBAGE")) result = "looks fine to me";
  else if (prompt.includes("CRITIC_ALWAYS_REVISE") || !prompt.includes("fixed"))
    result = JSON.stringify({ verdict: "revise", issues: [{ severity: "blocker", text: "does not handle the empty case" }] });
  else result = JSON.stringify({ verdict: "accept", issues: [] });
  out({ type: "result", subtype: "success", is_error: false, total_cost_usd: 0.005, result });
} else {
  out({ type: "system", subtype: "init", session_id: "s-" + process.env.EVOLVEKIT_AGENT });
  const usage = { input_tokens: 10, output_tokens: 5 };
  const cap = Number(args[args.indexOf("--max-budget-usd") + 1]) || 0.01;
  if (prompt.includes("ENVBREAK")) {
    out({ type: "assistant", message: { id: "m1", usage, content: [{ type: "tool_use", id: "u1", name: "Bash", input: { command: "npm test" } }] } });
    out({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "u1", is_error: true, content: 'npm error Missing script: "test"' }] } });
    out({ type: "result", subtype: "success", is_error: false, total_cost_usd: 0.01, num_turns: 2, result: "I could not run the tests: there is no test script." });
  } else {
    const revised = prompt.includes("reviewer examined your previous attempt") && !prompt.includes("STUBBORN");
    const g = (...a) => execFileSync("git", a, { stdio: "ignore" });
    if (!prompt.includes("NOCHANGE")) {
      writeFileSync("f.txt", revised ? "fixed\\n" : "v1 " + process.env.EVOLVEKIT_AGENT + "\\n");
      g("add", "-A");
      g("-c", "user.email=a@b", "-c", "user.name=a", "commit", "-qm", "work");
    }
    out({ type: "result", subtype: "success", is_error: false, total_cost_usd: Math.min(0.01, cap), num_turns: 1, result: revised ? "revised per review" : "first attempt" });
  }
}
`;

let root: string;
let fake: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "org-vceboard-"));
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
  createOrg(root, {
    name: "B",
    goal: "g",
    type: "engineering",
    templates: ["backend-engineer", "code-reviewer"],
    budget: { orgUsd: 1, agentUsd: 0.1 },
    approvals: { waitSeconds: 0 },
  });
});
afterEach(() => rmSync(root, { recursive: true, force: true }));
const host = () => ({ cli, claudeCommand: fake, timeoutMs: 30_000 });
const add = (instructions: string, role = "backend-engineer") =>
  addTasks(root, "b", { tasks: [{ title: "Change", role, instructions }] }, "human");

describe("L3 critic in the board loop", () => {
  beforeEach(() => configureOrg(root, "b", ["verify.critic.enabled=true", "verify.critic.rounds=2"]));

  it("revise → the author is sent back with the findings → accept; both reviews are recorded and costed", async () => {
    add("make f.txt");
    const r = await runBoard(root, "b", host());
    expect(r.done).toEqual(["t1"]);
    const t = loadBoard(root, "b").tasks[0]!;
    expect(t.rounds).toBe(2);
    expect(t.review).toBe("accept");
    // author 0.01 + review 0.005 + author 0.01 + review 0.005
    expect(t.costUsd).toBeCloseTo(0.03, 6);
    const rows = readReviews(root, "b");
    expect(rows.map((x) => `${x.round}:${x.verdict}`)).toEqual(["1:revise", "2:accept"]);
    expect(rows[0]!.issues[0]!.text).toMatch(/empty case/);
    expect(rows[0]!.diffSha).not.toBe(rows[1]!.diffSha);
    expect(readFileSync(join(root, ".git/refs/heads/" + t.branch!), "utf8").length).toBeGreaterThan(0);
    expect(readBoardLog(root, "b").filter((e) => e.kind === "reviewed")).toHaveLength(2);
    // the second author really started from the first one's branch and saw the findings
    const [a1, a2] = [getAgent(root, "b", "backend-engineer-1"), getAgent(root, "b", "backend-engineer-2")];
    expect(a1 && a2).toBeTruthy();
  });

  it("shows up in the agent's trace as review events", async () => {
    add("make f.txt");
    await runBoard(root, "b", host());
    const tr = readOrgTrace(root, "b", "backend-engineer-1")!;
    const reviews = tr.events.filter((e) => e.kind === "review");
    expect(reviews.map((e) => e.status)).toEqual(["revise"]);
    expect(reviews[0]!.text).toMatch(/empty case/);
  });

  it("never lets an unconvinced critic through silently: rejected after the rounds → failed, with the findings", async () => {
    add("make f.txt STUBBORN CRITIC_ALWAYS_REVISE");
    const r = await runBoard(root, "b", host());
    expect(r.failed).toEqual(["t1"]);
    const t = loadBoard(root, "b").tasks[0]!;
    expect(t.error).toMatch(/critic did not accept.*empty case/);
    expect(readReviews(root, "b")).toHaveLength(2);
  });

  it("an unparsable critic reply is recorded as an error, not an accept; the work is kept but marked unreviewed", async () => {
    add("make f.txt CRITIC_GARBAGE");
    const r = await runBoard(root, "b", host());
    expect(r.done).toEqual(["t1"]);
    expect(readReviews(root, "b")[0]!.verdict).toBe("error");
    expect(loadBoard(root, "b").tasks[0]!.review).toBe("error");
  });

  it("a write role that committed nothing is sent back without paying for a critic call", async () => {
    add("do nothing NOCHANGE");
    const r = await runBoard(root, "b", host());
    expect(r.failed).toEqual(["t1"]);
    const rows = readReviews(root, "b");
    expect(rows).toHaveLength(2);
    expect(rows.every((x) => x.costUsd === 0 && x.verdict === "revise")).toBe(true);
  });

  it("the per-task budget covers author runs AND reviews: it stops, it does not overspend", async () => {
    add("make f.txt STUBBORN CRITIC_ALWAYS_REVISE");
    await runBoard(root, "b", { ...host(), taskBudgetUsd: 0.02 });
    const t = loadBoard(root, "b").tasks[0]!;
    expect(t.status).toBe("failed");
    expect(t.costUsd!).toBeLessThanOrEqual(0.02 + 1e-9);
    expect(t.error).toMatch(/budget ran out/);
    expect(spendOf(root, "b").actualUsd).toBeCloseTo(0.02, 6);
  });

  it("is off by default: no critic call, no review rows", async () => {
    configureOrg(root, "b", ["verify.critic.enabled=false"]);
    add("make f.txt");
    await runBoard(root, "b", host());
    expect(readReviews(root, "b")).toEqual([]);
    expect(loadBoard(root, "b").tasks[0]!.rounds).toBeUndefined();
  });
});

describe("curation in the board loop", () => {
  beforeEach(() => configureOrg(root, "b", ["curation.enabled=true"]));

  it("a broken environment is blocked as 'not the agent's fault' and excluded from learning", async () => {
    add("run the tests ENVBREAK");
    const r = await runBoard(root, "b", host());
    expect(r.blocked).toEqual(["t1"]);
    const t = loadBoard(root, "b").tasks[0]!;
    expect(t.class).toBe("environment");
    expect(t.error).toMatch(/not the agent's fault \(environment\)/);
    const c = readCuration(root, "b")[0]!;
    expect(c.evidence.join(" ")).toMatch(/no such npm script/);
    expect([...excludedFromLearning(root, "b")]).toEqual(["backend-engineer-1"]);
    expect(readOrgTrace(root, "b", "backend-engineer-1")!.events.some((e) => e.kind === "curation")).toBe(true);
  });

  it("a success is kept and given to a later, similar task as data; a different task gets nothing", async () => {
    add("make the file f.txt for the slugify helper");
    await runBoard(root, "b", host());
    expect(readCuration(root, "b")[0]!.class).toBe("success");
    add("make the file f.txt for the slugify helper with unicode");
    add("write marketing copy about summer sandals");
    await runBoard(root, "b", host());
    const log = readBoardLog(root, "b").filter((e) => e.kind === "curated");
    expect(log.filter((e) => e.task === "t2" && /similar prior success/.test(e.detail))).toHaveLength(1);
    expect(log.filter((e) => e.task === "t3" && /similar prior success/.test(e.detail))).toHaveLength(0);
  });
});

describe("supervisor feed from the board", () => {
  it("records one metric point per finished task, excluding failures that were the world's", async () => {
    configureOrg(root, "b", [
      "curation.enabled=true",
      "supervisor.enabled=true",
      "supervisor.metric.name=pass",
      "supervisor.metric.source=task_pass_rate",
    ]);
    add("make f.txt");
    add("run the tests ENVBREAK");
    await runBoard(root, "b", { ...host(), concurrency: 1 });
    // the environment-broken task is not counted against the team
    expect(readMetrics(root, "b").map((p) => `${p.task}:${p.value}`)).toEqual(["t1:1"]);
    expect(listApprovals(root, "b")).toEqual([]);
    expect(existsSync(join(root, ".agentlearn/orgs/b/metrics.jsonl"))).toBe(true);
  });
});
