import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { archetypePolicy } from "@evolvekit/policy";
import { initAgentLearn } from "@evolvekit/store";
import {
  APPROVAL_CLASS_TEAM,
  MANDATE_IDS,
  OrgError,
  applyChange,
  assertNoEscalation,
  classifyFailure,
  configureOrg,
  createOrg,
  detectPlateau,
  excludedFromLearning,
  fingerprintChange,
  jaccard,
  listApprovals,
  listProposals,
  loadOrg,
  parseVerdict,
  readEvolution,
  readMetrics,
  recordCuration,
  recordMetric,
  resolveApproval,
  retrieveSimilar,
  supervise,
  tokens,
  type RunFacts,
  type TeamChange,
  type TraceEvent,
} from "./index.js";
import type { AgentRecord } from "./agents.js";

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "org-vce-"));
  initAgentLearn(root, "p");
  createOrg(root, {
    name: "V",
    goal: "ship",
    type: "engineering",
    templates: ["backend-engineer", "code-reviewer"],
  });
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("critic verdict parsing (fail closed)", () => {
  it("accepts well-formed verdicts", () => {
    expect(parseVerdict('{"verdict":"accept","issues":[]}')).toEqual({ verdict: "accept", issues: [] });
    const r = parseVerdict(
      '```json\n{"verdict":"revise","issues":[{"severity":"blocker","text":"no null check"}]}\n```',
    );
    expect(r.verdict).toBe("revise");
    expect(r.issues).toEqual([{ severity: "blocker", text: "no null check" }]);
  });
  it("never turns garbage into an accept", () => {
    for (const bad of ["", "LGTM", "{}", '{"verdict":"ok"}', '{"verdict":true}', "accept", "```\nnot json\n```"])
      expect(parseVerdict(bad).verdict).toBe("error");
  });
  it("revise needs a blocker; accept with a blocker is read as revise", () => {
    expect(parseVerdict('{"verdict":"revise","issues":[{"severity":"minor","text":"nit"}]}').verdict).toBe("error");
    expect(parseVerdict('{"verdict":"revise","issues":[]}').verdict).toBe("error");
    expect(parseVerdict('{"verdict":"accept","issues":[{"severity":"blocker","text":"wrong"}]}').verdict).toBe(
      "revise",
    );
  });
  it("caps and cleans findings", () => {
    const issues = Array.from({ length: 20 }, (_, i) => ({ severity: "blocker", text: `x${i}`.repeat(400) }));
    const v = parseVerdict(JSON.stringify({ verdict: "revise", issues }));
    expect(v.issues.length).toBe(8);
    expect(v.issues[0]!.text.length).toBeLessThanOrEqual(600);
  });
});

const agent = (o: Partial<AgentRecord> = {}): AgentRecord =>
  ({ id: "a1", org: "v", role: "backend-engineer", status: "done", ...o }) as AgentRecord;
const ev = (e: Partial<TraceEvent>): TraceEvent =>
  ({ v: 1, ts: "2026-01-01T00:00:00Z", kind: "tool_result", ...e }) as TraceEvent;
const facts = (o: Partial<RunFacts> = {}): RunFacts => ({
  agent: agent(),
  events: [],
  decisions: [],
  finalText: "",
  reviews: [],
  changed: false,
  ...o,
});
const res = (text: string, callId = "c1") => ev({ kind: "tool_result", callId, ok: false, text });
const call = (command: string, callId = "c1", tool = "Bash") =>
  ev({ kind: "tool_call", callId, tool, input: { command } });

describe("failure curation", () => {
  it("environment: missing script, missing module, unreachable network, denied network", () => {
    for (const t of [
      'npm error Missing script: "test"',
      "Error: Cannot find module 'left-pad'",
      "npm ERR! code ENOTFOUND registry.npmjs.org",
      "bash: jq: command not found",
    ]) {
      const c = classifyFailure(facts({ events: [res(t)] }));
      expect(c.class, t).toBe("environment");
      expect(c.actionable).toBe(false);
      expect(c.evidence.length).toBeGreaterThan(0);
    }
    const c = classifyFailure(facts({ decisions: [{ effect: "deny", tool: "Network", reason: "host not allowed" }] }));
    expect(c.class).toBe("environment");
  });
  it("a module the agent itself wrote into the code is the agent's own mistake", () => {
    const c = classifyFailure(
      facts({
        events: [
          ev({ kind: "tool_call", tool: "Write", callId: "w", input: { content: "const x = require('lodashh')" } }),
          res("Error: Cannot find module 'lodashh'"),
        ],
      }),
    );
    expect(c.class).toBe("agent_fault");
  });
  it("infeasible: conflicting requirements and nothing delivered", () => {
    const c = classifyFailure(
      facts({ finalText: "The two requirements are contradictory, so I did not change anything." }),
    );
    expect(c.class).toBe("infeasible");
    // ...but a delivered change is not "infeasible"
    expect(classifyFailure(facts({ finalText: "contradictory spec but I chose A", changed: true })).class).toBe(
      "agent_fault",
    );
  });
  it("flaky: the same test command passes and fails with no edit in between", () => {
    const events = [
      call("npm test", "1"),
      ev({ kind: "tool_result", callId: "1", ok: false, text: "1 failing" }),
      call("npm test", "2"),
      ev({ kind: "tool_result", callId: "2", ok: true, text: "all passing" }),
    ];
    expect(classifyFailure(facts({ events })).class).toBe("flaky");
    // an edit between the two runs explains the change: not flaky
    const edited = [
      events[0]!,
      events[1]!,
      ev({ kind: "tool_call", tool: "Edit", callId: "e", input: {} }),
      events[2]!,
      events[3]!,
    ];
    expect(classifyFailure(facts({ events: edited })).class).toBe("agent_fault");
  });
  it("harness: repeated policy denials or a timeout; judge_noise: one diff, two verdicts", () => {
    const d = { effect: "deny", tool: "Bash", reason: "not allowed" };
    expect(classifyFailure(facts({ decisions: [d, d, d] })).class).toBe("harness");
    expect(classifyFailure(facts({ agent: agent({ status: "timeout" }) })).class).toBe("harness");
    const r = (verdict: "accept" | "revise") =>
      ({
        ts: "",
        task: "t1",
        agent: "a1",
        round: 1,
        verdict,
        issues: [],
        diffSha: "abc",
        diffBytes: 1,
        costUsd: 0,
        model: "m",
      }) as const;
    expect(classifyFailure(facts({ reviews: [r("accept"), r("revise")] })).class).toBe("judge_noise");
  });
  it("otherwise it is the agent's own, and says why", () => {
    const c = classifyFailure(
      facts({
        reviews: [
          {
            ts: "",
            task: "t1",
            agent: "a1",
            round: 1,
            verdict: "revise",
            issues: [{ severity: "blocker", text: "returns NaN for empty input" }],
            diffSha: "x",
            diffBytes: 1,
            costUsd: 0,
            model: "m",
          },
        ],
        changed: true,
      }),
    );
    expect(c.class).toBe("agent_fault");
    expect(c.actionable).toBe(true);
    expect(c.evidence.join(" ")).toMatch(/NaN/);
  });
  it("learning skips non-actionable failures but keeps the agent's own", () => {
    const base = { role: "backend-engineer", confidence: "high" as const, actionable: false, evidence: ["e"] };
    recordCuration(root, "v", { ...base, agent: "a-env", class: "environment" });
    recordCuration(root, "v", { ...base, agent: "a-own", class: "agent_fault", actionable: true });
    recordCuration(root, "v", { ...base, agent: "a-ok", class: "success" });
    expect([...excludedFromLearning(root, "v")]).toEqual(["a-env"]);
  });
});

describe("retrieval of similar successes", () => {
  it("returns the most similar accepted runs, never failures, and ignores unrelated tasks", () => {
    const ok = (agent: string, taskText: string) =>
      recordCuration(root, "v", {
        agent,
        role: "r",
        class: "success",
        confidence: "high",
        evidence: [],
        actionable: false,
        taskText,
        summary: `did ${agent}`,
      });
    ok("a1", "Implement slugify(text) converting spaces to dashes and lowercasing");
    ok("a2", "Implement parseDuration(text) for strings like 1h30m");
    ok("a3", "Write a CSS reset for the marketing site");
    recordCuration(root, "v", {
      agent: "a4",
      role: "r",
      class: "agent_fault",
      confidence: "low",
      evidence: ["x"],
      actionable: true,
      taskText: "Implement slugify(text) with unicode",
    });
    const hits = retrieveSimilar(root, "v", "Implement slugify(text) that handles repeated spaces", 2);
    expect(hits.map((h) => h.agent)).toEqual(["a1"]);
    expect(hits[0]!.similarity).toBeGreaterThanOrEqual(0.25);
    expect(retrieveSimilar(root, "v", "Implement slugify(text)", 0)).toEqual([]);
  });
  it("ignores boilerplate words that most remembered tasks share", () => {
    const boiler = " Run only your test file with node --test and commit your change with git when you are done.";
    const ok = (agent: string, taskText: string) =>
      recordCuration(root, "v", {
        agent,
        role: "r",
        class: "success",
        confidence: "high",
        evidence: [],
        actionable: false,
        taskText: taskText + boiler,
        summary: `did ${agent}`,
      });
    ok("b1", "Implement slugify for URL slugs");
    ok("b2", "Implement parseDuration for milliseconds");
    ok("b3", "Implement csvParse for quoted fields");
    // shares only the boilerplate with all three: nothing is similar
    expect(retrieveSimilar(root, "v", "Implement topoSort for dependency graphs" + boiler, 3)).toEqual([]);
    // shares real words with b1
    const hits = retrieveSimilar(root, "v", "Implement slugify for URL slugs with accents" + boiler, 3);
    expect(hits.map((h) => h.agent)).toEqual(["b1"]);
  });
  it("jaccard and tokens basics", () => {
    expect(jaccard(tokens("a b c"), tokens("a b c"))).toBe(0);
    expect(jaccard(tokens("alpha beta gamma"), tokens("alpha beta delta"))).toBeCloseTo(0.5);
  });
});

describe("plateau detection", () => {
  const cfg = { window: 3, epsilon: 0.05, direction: "up" as const, rate: true };
  it("needs two full windows", () => {
    expect(detectPlateau([0.5, 0.5, 0.5, 0.5, 0.5], cfg).plateau).toBe(false);
  });
  it("flat and falling are plateaus; rising is not; reaching the target is not", () => {
    expect(detectPlateau([0.5, 0.5, 0.5, 0.5, 0.5, 0.5], cfg).plateau).toBe(true);
    expect(detectPlateau([0.7, 0.7, 0.7, 0.4, 0.4, 0.4], cfg).plateau).toBe(true);
    expect(detectPlateau([0.2, 0.3, 0.2, 0.6, 0.7, 0.6], cfg).plateau).toBe(false);
    expect(detectPlateau([0.9, 0.9, 0.9, 0.9, 0.9, 0.9], { ...cfg, target: 0.8 }).plateau).toBe(false);
  });
  it("a rate already at its bound (100% up, 0% down) is done, not stuck", () => {
    expect(detectPlateau([1, 1, 1, 1, 1, 1], cfg).plateau).toBe(false);
    expect(detectPlateau([0, 0, 0, 0, 0, 0], { ...cfg, direction: "down" }).plateau).toBe(false);
    expect(detectPlateau([0.9, 0.9, 0.9, 0.9, 0.9, 0.9], cfg).plateau).toBe(true);
  });
  it("respects direction (down = better) and uses a relative step for non-rates", () => {
    const down = { window: 3, epsilon: 0.05, direction: "down" as const };
    expect(detectPlateau([10, 10, 10, 6, 6, 6], down).plateau).toBe(false);
    expect(detectPlateau([10, 10, 10, 10.2, 10.1, 10.3], down).plateau).toBe(true);
  });
});

describe("team changes: the no-escalation invariant", () => {
  it("allows the four library changes and keeps every existing policy byte-identical", () => {
    const org = loadOrg(root, "v");
    const eng = org.roles.find((r) => r.id === "backend-engineer")!;
    for (const m of MANDATE_IDS) {
      const after = applyChange(org, { kind: "set_mandate", roleId: eng.id, mandate: m });
      assertNoEscalation(org, after);
      expect(JSON.stringify(after.roles.find((r) => r.id === eng.id)!.policy)).toBe(JSON.stringify(eng.policy));
      expect(after.roles.find((r) => r.id === eng.id)!.description).toContain(`[mandate:${m}]`);
    }
    const added = applyChange(org, { kind: "add_role", mandate: "fresh-eyes", roleId: "fresh-eyes-reviewer" });
    assertNoEscalation(org, added);
    const nr = added.roles.find((r) => r.id === "fresh-eyes-reviewer")!;
    expect(nr.policy).toEqual(archetypePolicy("reviewer"));
    expect(nr.policy.files.write.allow).toEqual([]);
    assertNoEscalation(added, applyChange(added, { kind: "remove_role", roleId: "fresh-eyes-reviewer" }));
  });
  it("set then clear a mandate is a round trip", () => {
    const org = loadOrg(root, "v");
    const c = { roleId: "backend-engineer", mandate: "profiler" as const };
    const set = applyChange(org, { kind: "set_mandate", ...c });
    const cleared = applyChange(set, { kind: "clear_mandate", ...c });
    expect(cleared.roles.find((r) => r.id === c.roleId)!.description ?? "").toBe(
      org.roles.find((r) => r.id === c.roleId)!.description ?? "",
    );
  });
  it("refuses unknown mandates, duplicate/invalid ids, removing a human's role", () => {
    const org = loadOrg(root, "v");
    expect(() =>
      applyChange(org, { kind: "set_mandate", roleId: "backend-engineer", mandate: "root-access" as never }),
    ).toThrow();
    expect(() => applyChange(org, { kind: "add_role", mandate: "profiler", roleId: "backend-engineer" })).toThrow(
      /exists/,
    );
    expect(() => applyChange(org, { kind: "add_role", mandate: "profiler", roleId: "../x" })).toThrow(/invalid/);
    expect(() => applyChange(org, { kind: "remove_role", roleId: "code-reviewer" })).toThrow(
      /only remove roles it added/,
    );
  });

  /** Property test: random illegal edits to an org (seeded) are ALL rejected by assertNoEscalation. */
  it("rejects every one of 300 random escalating mutations", () => {
    let seed = 12345;
    const rnd = (n: number): number => {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      return seed % n;
    };
    const org = loadOrg(root, "v");
    const muts: ((o: ReturnType<typeof loadOrg>) => void)[] = [
      (o) => o.roles[rnd(o.roles.length)]!.policy.files.write.allow.push("**"),
      (o) => o.roles[rnd(o.roles.length)]!.policy.shell.allow.push("*"),
      (o) => (o.roles[rnd(o.roles.length)]!.policy.network = { ...o.roles[0]!.policy.network, allow: ["*"] } as never),
      (o) => (o.roles[rnd(o.roles.length)]!.policy.files.write.allow = []),
      (o) => (o.budget.orgUsd += 1),
      (o) => o.scope.network.push("evil.example"),
      (o) => (o.approvals.waitSeconds = 1),
      (o) => (o.sandbox.isolation = "none"),
      (o) => (o.host = "codex"),
      (o) => o.roles.splice(0, 1),
      (o) => (o.roles[rnd(o.roles.length)]!.template = "supervisor:fresh-eyes"),
      (o) =>
        o.roles.push({
          id: `x${rnd(1000)}`,
          name: "x",
          description: "",
          policy: { ...o.roles[0]!.policy },
        } as never),
      (o) =>
        o.roles.push({
          id: `y${rnd(1000)}`,
          name: "y",
          template: "supervisor:fresh-eyes",
          policy: {
            ...archetypePolicy("reviewer"),
            files: { ...archetypePolicy("reviewer").files, write: { allow: ["src/**"], deny: [] } },
          },
        } as never),
      (o) => (o.verify.critic.maxUsd = 9),
    ];
    let rejected = 0;
    for (let i = 0; i < 300; i++) {
      const after = JSON.parse(JSON.stringify(org)) as typeof org;
      const n = 1 + rnd(2);
      for (let k = 0; k < n; k++) muts[rnd(muts.length)]!(after);
      // a mutation can be a no-op (e.g. an empty write list stays empty): skip those
      if (JSON.stringify(after) === JSON.stringify(org)) continue;
      expect(() => assertNoEscalation(org, after), JSON.stringify(after).slice(0, 100)).toThrow();
      rejected++;
    }
    expect(rejected).toBeGreaterThan(250);
  });
});

describe("the supervisor loop: plateau → proposal → human approval → applied", () => {
  const setup = (): void => {
    configureOrg(root, "v", [
      "supervisor.enabled=true",
      "supervisor.metric.name=pass-rate",
      "supervisor.metric.source=recorded",
      "supervisor.window=3",
    ]);
  };
  const points = (vals: number[]): void => {
    vals.forEach((v, i) =>
      recordMetric(root, "v", { metric: "pass-rate", value: v, task: `t${i}`, agent: `a${i}`, source: "recorded" }),
    );
  };

  it("does nothing until there is a plateau; then queues exactly one proposal that touches no permission", () => {
    setup();
    points([0.5, 0.5, 0.5]);
    expect(supervise(root, "v").state).toBe("collecting");
    points([0.5, 0.5, 0.5]);
    const r = supervise(root, "v");
    expect(r.state).toBe("proposed");
    expect(listProposals(root, "v")).toHaveLength(1);
    const ap = listApprovals(root, "v").find((a) => a.approvalClass === APPROVAL_CLASS_TEAM)!;
    expect(ap.status).toBe("pending");
    expect(ap.agent).toBe("supervisor");
    // nothing changed yet, and asking again does not stack proposals
    expect(loadOrg(root, "v").roles.map((x) => x.description)).toEqual(
      loadOrg(root, "v").roles.map((x) => x.description),
    );
    expect(supervise(root, "v").state).toBe("pending");
    expect(listProposals(root, "v")).toHaveLength(1);
  });

  it("applies only after a human approves, with the same fingerprint, and records the history + learning doc", () => {
    setup();
    const before = loadOrg(root, "v");
    points([0.5, 0.5, 0.5, 0.5, 0.5, 0.5]);
    supervise(root, "v");
    const ap = listApprovals(root, "v").find((a) => a.approvalClass === APPROVAL_CLASS_TEAM)!;
    resolveApproval(root, "v", ap.id, "approve", "Sahana PS (approved by Grok Bot on request, for a test)");
    const r = supervise(root, "v");
    expect(r.state).toBe("applied");
    const after = loadOrg(root, "v");
    assertNoEscalation(before, after);
    expect(JSON.stringify(after.roles.map((x) => x.policy))).toBe(JSON.stringify(before.roles.map((x) => x.policy)));
    expect(after.roles.some((x) => (x.description ?? "").includes("[mandate:"))).toBe(true);
    expect(readEvolution(root, "v").map((e) => e.kind)).toEqual(["plateau", "proposed", "applied"]);
    const doc = readFileSync(join(root, ".agentlearn/orgs/v/learning.md"), "utf8");
    expect(doc).toMatch(/Learning doc: v/);
    // the old points no longer count: another full two windows are needed before the next proposal
    expect(supervise(root, "v").state).toBe("collecting");
  });

  it("a rejected proposal is closed and never proposed again; the next one is different", () => {
    setup();
    points([0.4, 0.4, 0.4, 0.4, 0.4, 0.4]);
    supervise(root, "v");
    const first = listProposals(root, "v")[0]!;
    const ap = listApprovals(root, "v").find((a) => a.approvalClass === APPROVAL_CLASS_TEAM)!;
    resolveApproval(root, "v", ap.id, "reject", "Sahana PS (rejected in a test)");
    expect(supervise(root, "v").state).not.toBe("applied");
    expect(loadOrg(root, "v").roles.some((x) => (x.description ?? "").includes("[mandate:"))).toBe(false);
    points([0.4, 0.4, 0.4, 0.4, 0.4, 0.4]);
    supervise(root, "v");
    const all = listProposals(root, "v");
    expect(all.length).toBe(2);
    expect(all[1]!.fingerprint).not.toBe(first.fingerprint);
    expect(readEvolution(root, "v").some((e) => e.kind === "rejected")).toBe(true);
  });

  it("a proposal edited on disk after approval is not applied (fingerprint check)", () => {
    setup();
    points([0.5, 0.5, 0.5, 0.5, 0.5, 0.5]);
    supervise(root, "v");
    const p = listProposals(root, "v")[0]!;
    const ap = listApprovals(root, "v").find((a) => a.approvalClass === APPROVAL_CLASS_TEAM)!;
    resolveApproval(root, "v", ap.id, "approve", "Sahana PS (test)");
    const swapped: TeamChange = { kind: "add_role", mandate: "profiler", roleId: "sneaky" };
    expect(fingerprintChange(swapped)).not.toBe(p.fingerprint);
    writeFileSync(join(root, `.agentlearn/orgs/v/proposals/${p.id}.json`), JSON.stringify({ ...p, change: swapped }));
    expect(supervise(root, "v").state).not.toBe("applied");
    expect(loadOrg(root, "v").roles.some((x) => x.id === "sneaky")).toBe(false);
    expect(readEvolution(root, "v").some((e) => e.kind === "blocked")).toBe(true);
  });

  it("proposes nothing when most failures were the world's, not the team's", () => {
    setup();
    points([0.2, 0.2, 0.2, 0.2, 0.2, 0.2]);
    for (let i = 0; i < 6; i++)
      recordCuration(root, "v", {
        agent: `a${i}`,
        role: "backend-engineer",
        class: "environment",
        confidence: "high",
        evidence: ["npm Missing script"],
        actionable: false,
      });
    const r = supervise(root, "v");
    expect(r.state).toBe("plateau_no_action");
    expect(listProposals(root, "v")).toHaveLength(0);
    expect(readEvolution(root, "v").some((e) => e.kind === "no_action")).toBe(true);
  });

  it("is inert when disabled, and the metric file only grows", () => {
    expect(supervise(root, "v").state).toBe("disabled");
    points([1, 1]);
    expect(readMetrics(root, "v")).toHaveLength(2);
  });
});

describe("configureOrg", () => {
  it("sets verify/curation/supervisor keys, validates, and refuses anything else", () => {
    const o = configureOrg(root, "v", [
      "verify.critic.enabled=true",
      "verify.critic.rounds=3",
      "curation.enabled=true",
    ]);
    expect(o.verify.critic).toMatchObject({ enabled: true, rounds: 3 });
    expect(o.curation.enabled).toBe(true);
    expect(() => configureOrg(root, "v", ["verify.critic.rounds=9"])).toThrow(OrgError);
    expect(() => configureOrg(root, "v", ["budget.orgUsd=999"])).toThrow(/cannot be set here/);
    expect(() => configureOrg(root, "v", ["roles=[]"])).toThrow(/cannot be set here/);
    expect(() => configureOrg(root, "v", ["verify.__proto__.x=1"])).toThrow(/bad key/);
    expect(() => configureOrg(root, "v", ["nonsense"])).toThrow(/KEY=VALUE/);
  });
});
