/* eslint-disable @typescript-eslint/no-explicit-any -- test code reads loosely-typed JSON responses */
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { initAgentLearn } from "@evolvekit/store";
import { guardDecision, listApprovals, loadOrg, paths, recordCuration, recordMetric } from "@evolvekit/org";
import { startUi, type RunningUi } from "./index.js";

const REAL_CLI = fileURLToPath(new URL("../../cli/dist/bin.js", import.meta.url));
const tmp = (p: string) => realpathSync(mkdtempSync(join(tmpdir(), p)));

let ui: RunningUi;
let root: string;
let pid: string;
let base: string;

beforeEach(async () => {
  root = tmp("ui-org-");
  initAgentLearn(root, "p");
  const sh = (...a: string[]) => execFileSync("git", a, { cwd: root, encoding: "utf8" });
  sh("init", "-q");
  sh("config", "user.email", "t@t");
  sh("config", "user.name", "t");
  writeFileSync(join(root, ".gitignore"), ".agentlearn/\n");
  writeFileSync(join(root, "README.md"), "# x\n");
  sh("add", "-A");
  sh("commit", "-qm", "init");
  ui = await startUi({
    cliPath: REAL_CLI,
    port: 0,
    projects: [root],
    registryFile: join(tmp("evk-home-"), "projects.json"),
  });
  base = `http://127.0.0.1:${ui.port}`;
  pid = ui.projects.list()[0]!.id;
});
afterEach(async () => {
  await ui.close();
});

const get = (p: string) => fetch(base + p);
const post = (p: string, body: unknown = {}, headers: Record<string, string> = {}) =>
  fetch(base + p, {
    method: "POST",
    headers: { "content-type": "application/json", "x-evolvekit-token": ui.token, ...headers },
    body: JSON.stringify(body),
  });
const j = async (r: Response) => (await r.json()) as any;
const api = (p: string) => `/api/p/${pid}/${p}`;
const create = async (body: Record<string, unknown> = {}) =>
  post(api("orgs"), { name: "Acme", goal: "ship", type: "engineering", ...body });

describe("orgs API", () => {
  it("isolation: advertised, defaults to auto, validated, editable", async () => {
    const t = await j(await get(api("org-templates")));
    expect(t.isolationModes).toEqual(["none", "auto", "required", "bwrap", "seatbelt"]);
    expect(t.isolation).toMatchObject({
      platform: process.platform,
      best: expect.stringMatching(/^(bwrap|seatbelt|none)$/),
    });
    expect(typeof t.isolation.seatbelt.available).toBe("boolean");
    expect(typeof t.bwrap.available).toBe("boolean");
    const c = await j(await create({ templates: ["backend-engineer"] }));
    expect(c.detail.org.sandbox.isolation).toBe("auto");
    expect((await create({ name: "Bad", isolation: "docker" })).status).toBe(400);
    const u = await post(api("orgs/acme/settings"), { isolation: "none" });
    expect(u.status).toBe(200);
    expect((await j(await get(api("orgs/acme")))).org.sandbox.isolation).toBe("none");
    expect((await post(api("orgs/acme/settings"), { isolation: "nope" })).status).toBe(400);
  });

  it("templates + empty list, then create → detail → list", async () => {
    const t = await j(await get(api("org-templates")));
    expect(t.templates.length).toBeGreaterThanOrEqual(25);
    expect(t.defaults.engineering).toContain("backend-engineer");
    expect(typeof t.docker.available).toBe("boolean");
    expect((await j(await get(api("orgs")))).orgs).toEqual([]);
    const r = await create({
      templates: ["backend-engineer", "code-reviewer"],
      budget: { orgUsd: 1, agentUsd: 0.2 },
      scope: { network: [] },
    });
    expect(r.status).toBe(201);
    const c = await j(r);
    expect(c.org).toBe("acme");
    expect(c.detail.org.roles.map((x: any) => x.id)).toEqual(["backend-engineer", "code-reviewer"]);
    const d = await j(await get(api("orgs/acme")));
    expect(d.summary).toMatchObject({ state: "active", pendingApprovals: 0 });
    expect(d.spend.actualUsd).toBe(0);
    expect((await j(await get(api("orgs")))).orgs).toHaveLength(1);
    // the file is the source of truth
    expect(readFileSync(paths(root, "acme").org, "utf8")).toMatch(/version: 1/);
  });

  it("rejects invalid input with a readable 400/409 and never writes", async () => {
    for (const bad of [
      { name: "" },
      { goal: "" },
      { type: "hacking" },
      { id: "../x" },
      { templates: ["nope"] },
      { budget: { orgUsd: -1 } },
      { scope: { evil: [] } },
      { sandbox: "x" },
    ]) {
      const r = await create(bad);
      expect(r.status, JSON.stringify(bad)).toBe(400);
      expect((await j(r)).error.length).toBeGreaterThan(3);
    }
    expect((await j(await get(api("orgs")))).orgs).toEqual([]);
    await create();
    expect((await create()).status).toBe(400); // duplicate
  });

  it("edits a role through the API, and the guard honours the edit immediately", async () => {
    await create({ templates: ["backend-engineer"] });
    const org = loadOrg(root, "acme");
    const role = structuredClone(org.roles[0]!);
    role.policy.tools.allow = role.policy.tools.allow.filter((x) => x !== "Write");
    role.policy.files.read.deny.push("README.md");
    const r = await post(api("orgs/acme/roles"), { role });
    expect(r.status).toBe(200);
    const body = await j(r);
    expect(Array.isArray(body.warnings)).toBe(true);
    expect(loadOrg(root, "acme").roles[0]!.policy.tools.allow).not.toContain("Write");
    expect((await post(api("orgs/acme/roles"), { role: { id: "Bad Id", policy: {} } })).status).toBe(400);
    expect((await post(api("orgs/acme/roles"), { role: "x" })).status).toBe(400);
    expect((await post(api("orgs/acme/roles/remove"), { id: "backend-engineer" })).status).toBe(400); // last role
    await post(api("orgs/acme/roles"), { role: { ...role, id: "second" } });
    expect((await post(api("orgs/acme/roles/remove"), { id: "second" })).status).toBe(200);
  });

  it("updates settings; unknown orgs 404", async () => {
    await create();
    const r = await post(api("orgs/acme/settings"), {
      budget: { orgUsd: 3 },
      scope: { network: ["registry.npmjs.org"] },
    });
    expect(r.status).toBe(200);
    const o = loadOrg(root, "acme");
    expect(o.budget.orgUsd).toBe(3);
    expect(o.budget.agentUsd).toBe(0.25); // untouched fields survive
    expect(o.scope.network).toEqual(["registry.npmjs.org"]);
    expect((await get(api("orgs/ghost"))).status).toBe(404);
    expect((await get(api("orgs/..%2F..%2Fetc"))).status).toBeGreaterThanOrEqual(400);
  });

  it("every mutation needs the session token and a loopback origin", async () => {
    const noTok = await fetch(base + api("orgs"), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });
    expect(noTok.status).toBe(403);
    expect(
      (await post(api("orgs"), { name: "A", goal: "g", type: "custom" }, { origin: "https://evil.example" })).status,
    ).toBe(403);
    expect(
      (await post(api("orgs/acme/actions/kill"), { confirm: true }, { origin: "https://evil.example" })).status,
    ).toBe(403);
  });
});

describe("org actions", () => {
  it("start is cost-confirmed, role-checked, and capped by the remaining budget", async () => {
    await create({ templates: ["backend-engineer"], budget: { orgUsd: 0.3, agentUsd: 0.5 } });
    const bad = await post(api("orgs/acme/actions/start"), { role: "ghost", task: "x" });
    expect(bad.status).toBe(400);
    expect((await post(api("orgs/acme/actions/start"), { role: "backend-engineer", task: "  " })).status).toBe(400);
    const need = await post(api("orgs/acme/actions/start"), { role: "backend-engineer", task: "do it" });
    expect(need.status).toBe(428);
    expect((await j(need)).error).toMatch(/\$0\.3000/);
    // a wrong confirmed amount is refused too
    const wrong = await post(api("orgs/acme/actions/start"), {
      role: "backend-engineer",
      task: "do it",
      confirmCost: true,
      confirmedCapUsd: 5,
    });
    expect(wrong.status).toBe(428);
  });

  it("kill needs confirmation and then denies the org's agents; stop/resume flip state", async () => {
    await create();
    expect((await post(api("orgs/acme/actions/kill"), {})).status).toBe(428);
    const k = await post(api("orgs/acme/actions/kill"), { confirm: true });
    expect(k.status).toBe(202);
    const job = await ui.jobs.wait((await j(k)).job.id);
    expect(job?.status).toBe("done");
    expect((await j(await get(api("orgs/acme")))).summary.state).toBe("killed");
    const rs = await post(api("orgs/acme/actions/resume"));
    await ui.jobs.wait((await j(rs)).job.id);
    expect((await j(await get(api("orgs/acme")))).summary.state).toBe("active");
    const st = await post(api("orgs/acme/actions/stop"));
    await ui.jobs.wait((await j(st)).job.id);
    expect((await j(await get(api("orgs/acme")))).summary.state).toBe("stopped");
    expect((await post(api("orgs/acme/actions/nope"))).status).toBe(404);
  });

  it("approvals are human-only: typed name, confirmation, pending item; the decision is recorded", async () => {
    await create({ templates: ["backend-engineer"] });
    // this test is about the human-only decision, not the wait (the default hold is covered in org.test.ts)
    const { updateOrg } = await import("@evolvekit/org");
    updateOrg(root, "acme", { approvals: { waitSeconds: 0 } });
    // a real guard decision creates the pending item (as an agent's hook would)
    const sbx = join(paths(root, "acme").sandboxes, "backend-engineer-1");
    execFileSync("mkdir", ["-p", sbx]);
    // register an agent record the way the runner does
    const { saveAgent } = await import("@evolvekit/org");
    saveAgent(root, {
      id: "backend-engineer-1",
      org: "acme",
      role: "backend-engineer",
      task: "t",
      status: "running",
      model: "haiku",
      startedAt: new Date().toISOString(),
      sandbox: { mode: "copy", dir: sbx },
      reservedUsd: 0.1,
    });
    const env = {
      EVOLVEKIT_ORG: "acme",
      EVOLVEKIT_ROLE: "backend-engineer",
      EVOLVEKIT_AGENT: "backend-engineer-1",
      EVOLVEKIT_ROOT: root,
      EVOLVEKIT_SANDBOX: sbx,
    };
    const g = await guardDecision(
      JSON.stringify({
        hook_event_name: "PreToolUse",
        tool_name: "Bash",
        tool_input: { command: "git push origin HEAD" },
        cwd: sbx,
      }),
      env,
    );
    expect(g.effect).toBe("needs-approval");
    const [apr] = listApprovals(root, "acme", "pending");
    expect(apr).toBeDefined();
    const d = await j(await get(api("orgs/acme")));
    expect(d.approvals).toHaveLength(1);
    expect(d.audit.at(-1).effect).toBe("needs-approval");
    const act = (body: Record<string, unknown>, name = "approve") =>
      post(api(`orgs/acme/actions/${name}`), { approval: apr!.id, ...body });
    expect((await act({ by: "Sahana PS" })).status).toBe(428); // no confirmation
    for (const by of ["ui", "claude", "a", "", "bot"]) expect((await act({ by, confirm: true })).status, by).toBe(422);
    expect(
      (await post(api("orgs/acme/actions/approve"), { approval: "apr_zzzz", by: "Sahana PS", confirm: true })).status,
    ).toBe(400);
    expect(
      (await post(api("orgs/acme/actions/approve"), { approval: "apr_0000000000", by: "Sahana PS", confirm: true }))
        .status,
    ).toBe(404);
    expect(listApprovals(root, "acme", "pending")).toHaveLength(1);
    const ok = await act({ by: "Sahana PS", confirm: true, note: "fine" }, "reject");
    expect(ok.status).toBe(202);
    const job = await ui.jobs.wait((await j(ok)).job.id);
    expect(job?.status, job?.output).toBe("done");
    const after = listApprovals(root, "acme").find((a) => a.id === apr!.id)!;
    expect(after).toMatchObject({ status: "rejected", resolvedBy: "Sahana PS", note: "fine" });
    expect((await act({ by: "Sahana PS", confirm: true })).status).toBe(409); // already resolved
  });

  it("task board: the detail carries it, plan/run need cost confirmation, and nothing runs without it", async () => {
    await create({ id: "acme", templates: ["orchestrator", "backend-engineer"], budget: { orgUsd: 1, agentUsd: 0.2 } });
    const d0 = (await j(await get(api("orgs/acme")))).detail ?? (await j(await get(api("orgs/acme"))));
    expect(d0.board).toMatchObject({ tasks: [], log: [], run: { open: 0 } });
    const act = (name: string, body: Record<string, unknown> = {}) => post(api(`orgs/acme/actions/${name}`), body);
    expect((await act("board-plan", { goal: "" })).status).toBe(400);
    expect((await act("board-plan", { goal: "--evil" })).status).toBe(400);
    expect((await act("board-plan", { goal: "do it", lead: "ceo" })).status).toBe(400);
    expect((await act("board-plan", { goal: "do it" })).status).toBe(428); // not confirmed
    expect((await act("board-plan", { goal: "do it", confirmCost: true, confirmedCapUsd: 99 })).status).toBe(428);
    expect((await act("board-run")).status).toBe(409); // nothing open
    execFileSync(
      process.execPath,
      [
        REAL_CLI,
        "org",
        "board",
        "acme",
        "add",
        JSON.stringify({ tasks: [{ title: "a", role: "backend-engineer", instructions: "do" }] }),
      ],
      { cwd: root },
    );
    const d1 = await j(await get(api("orgs/acme")));
    const board = (d1.detail ?? d1).board;
    expect(board.tasks).toHaveLength(1);
    expect(board.run).toMatchObject({ open: 1, capUsd: 0.2, maxUsd: 0.2 });
    expect((await act("board-run")).status).toBe(428);
    expect((await act("board-run", { confirmCost: true, confirmedMaxUsd: 5 })).status).toBe(428);
    const clear = await act("board-clear");
    expect(clear.status).toBe(202);
    const job = await ui.jobs.wait((await j(clear)).job.id);
    expect(job?.status, job?.output).toBe("done");
  });

  it("resume run: cost-confirmed, only for an ended agent, and the detail says who is holding a call", async () => {
    await create({ templates: ["backend-engineer"] });
    const sbx = join(paths(root, "acme").sandboxes, "backend-engineer-1");
    execFileSync("mkdir", ["-p", sbx]);
    const { saveAgent, requestApproval } = await import("@evolvekit/org");
    const agent = {
      id: "backend-engineer-1",
      org: "acme",
      role: "backend-engineer",
      task: "t",
      status: "running" as const,
      model: "haiku",
      startedAt: new Date().toISOString(),
      sandbox: { mode: "copy", dir: sbx },
      reservedUsd: 0.1,
    };
    saveAgent(root, agent);
    const apr = requestApproval(root, {
      org: "acme",
      role: "backend-engineer",
      agent: agent.id,
      tool: "Bash",
      resource: "git push origin HEAD",
      approvalClass: "push",
      reason: "push",
      fingerprint: "fp1",
    });
    const act = (body: Record<string, unknown>) => post(api("orgs/acme/actions/resume-run"), body);
    // running: the approval shows the agent is holding the call (default wait 300s) and cannot be resumed
    let d = await j(await get(api("orgs/acme")));
    const row = d.approvals.find((a: { id: string }) => a.id === apr.id);
    expect(row.holdingSeconds).toBeGreaterThan(250);
    expect(row.agentStatus).toBe("running");
    expect(d.agents[0].resume.canResume).toBe(false);
    expect((await act({ agent: agent.id })).status).toBe(409);
    // ended: it can be resumed, but not without the cost confirmation
    saveAgent(root, { ...agent, status: "done", endedAt: new Date().toISOString() });
    d = await j(await get(api("orgs/acme")));
    expect(d.approvals.find((a: { id: string }) => a.id === apr.id).holdingSeconds).toBe(0);
    expect(d.agents[0].resume.canResume).toBe(true);
    const r = await act({ agent: agent.id });
    expect(r.status).toBe(428);
    expect((await j(r)).error).toMatch(/up to \$/);
    expect((await act({ agent: agent.id, confirmCost: true, confirmedCapUsd: 99 })).status).toBe(428);
    expect((await act({ agent: "nope-1", confirmCost: true, confirmedCapUsd: 0.2 })).status).toBe(409);
  });

  it("collect: an unknown agent is a 404; a known one starts the fetch job (the UI used to have no way to bring a branch home)", async () => {
    await create({ templates: ["backend-engineer"] });
    const { saveAgent } = await import("@evolvekit/org");
    saveAgent(root, {
      id: "backend-engineer-1",
      org: "acme",
      role: "backend-engineer",
      task: "t",
      status: "done",
      model: "haiku",
      startedAt: new Date().toISOString(),
      sandbox: { mode: "clone", dir: join(paths(root, "acme").sandboxes, "backend-engineer-1") },
      reservedUsd: 0.1,
    });
    const act = (body: Record<string, unknown>) => post(api("orgs/acme/actions/collect"), body);
    expect((await act({ agent: "nope-1" })).status).toBe(404);
    const ok = await act({ agent: "backend-engineer-1" });
    expect(ok.status).toBeLessThan(300);
    expect((await j(ok)).job.command).toMatch(/collect/);
  });
});

describe("Verify · Curate · Evolve in the dashboard (ADR-0015)", () => {
  const act = (name: string, body: Record<string, unknown> = {}) => post(api(`orgs/acme/actions/${name}`), body);
  const detail = async () => {
    const d = await j(await get(api("orgs/acme")));
    return d.detail ?? d;
  };
  beforeEach(async () => {
    await create({
      id: "acme",
      templates: ["backend-engineer", "code-reviewer"],
      budget: { orgUsd: 1, agentUsd: 0.2 },
    });
  });

  it("the detail carries the vce view, everything off by default", async () => {
    const d = await detail();
    expect(d.vce.config.verify.critic.enabled).toBe(false);
    expect(d.vce.config.curation.enabled).toBe(false);
    expect(d.vce.config.supervisor.enabled).toBe(false);
    expect(d.vce).toMatchObject({ reviews: [], curation: [], metrics: [], proposals: [], evolution: [] });
  });

  it("settings toggle the three features, validated; nothing else can be set through it", async () => {
    const ok = await post(api("orgs/acme/settings"), {
      vce: { "verify.critic.enabled": true, "verify.critic.rounds": 3, "curation.enabled": true },
    });
    expect(ok.status).toBe(200);
    const o = loadOrg(root, "acme");
    expect(o.verify.critic).toMatchObject({ enabled: true, rounds: 3 });
    expect(o.curation.enabled).toBe(true);
    expect((await post(api("orgs/acme/settings"), { vce: { "verify.critic.rounds": 9 } })).status).toBe(400);
    expect((await post(api("orgs/acme/settings"), { vce: { "budget.orgUsd": 99 } })).status).toBe(400);
    expect((await post(api("orgs/acme/settings"), { vce: { roles: [] } })).status).toBe(400);
    expect(loadOrg(root, "acme").budget.orgUsd).toBe(1);
  });

  it("the cost bound shown for a board run includes revisions and reviews when the critic is on", async () => {
    execFileSync(
      process.execPath,
      [
        REAL_CLI,
        "org",
        "board",
        "acme",
        "add",
        JSON.stringify({ tasks: [{ title: "a", role: "backend-engineer", instructions: "do" }] }),
      ],
      { cwd: root },
    );
    expect((await detail()).board.run).toMatchObject({ open: 1, maxUsd: 0.2, perTaskUsd: 0.2 });
    await post(api("orgs/acme/settings"), { vce: { "verify.critic.enabled": true, "verify.critic.rounds": 2 } });
    // (0.2 author + 0.03 review) × 2 rounds
    expect((await detail()).board.run).toMatchObject({ open: 1, maxUsd: 0.46, perTaskUsd: 0.46 });
    const r = await act("board-run", { confirmCost: true, confirmedMaxUsd: 0.2 });
    expect(r.status).toBe(428);
    expect((await j(r)).error).toMatch(/critic is on|critic review/);
  });

  it("curated runs and supervisor state are visible; a team change is decided in the approval queue and applied by the CLI", async () => {
    await post(api("orgs/acme/settings"), {
      vce: {
        "supervisor.enabled": true,
        "supervisor.metric.name": "pass",
        "supervisor.metric.source": "recorded",
        "supervisor.window": 3,
      },
    });
    recordCuration(root, "acme", {
      agent: "backend-engineer-9",
      role: "backend-engineer",
      class: "environment",
      confidence: "high",
      evidence: ["the project has no such npm script"],
      actionable: false,
    });
    for (let i = 0; i < 6; i++)
      recordMetric(root, "acme", { metric: "pass", value: 0.5, task: `t${i}`, agent: `x${i}`, source: "recorded" });
    let d = await detail();
    expect(d.vce.byClass).toEqual({ environment: 1 });
    expect(d.vce.plateau.plateau).toBe(true);
    expect(d.vce.metrics).toHaveLength(6);

    const run = await act("supervise");
    expect(run.status).toBe(202);
    const job = await ui.jobs.wait((await j(run)).job.id);
    expect(job?.status, job?.output).toBe("done");
    d = await detail();
    expect(d.vce.proposals).toHaveLength(1);
    expect(d.vce.proposals[0]).toMatchObject({ status: "pending" });
    const apr = d.approvals.find((a: any) => a.approvalClass === "team-change");
    expect(apr).toMatchObject({ status: "pending", agent: "supervisor" });
    const before = JSON.stringify(loadOrg(root, "acme").roles.map((r) => r.policy));

    // a bot-like name is refused; a human decision applies it
    const bad = await act("approve", { approval: apr.id, by: "auto", confirm: true });
    expect(bad.status).toBe(422);
    const ok = await act("approve", { approval: apr.id, by: "Sahana PS (UI test)", confirm: true });
    expect(ok.status).toBe(202);
    const job2 = await ui.jobs.wait((await j(ok)).job.id);
    expect(job2?.status, job2?.output).toBe("done");
    d = await detail();
    expect(d.vce.proposals[0].status).toBe("applied");
    expect(d.vce.evolution.map((e: any) => e.kind).reverse()).toEqual(["plateau", "proposed", "applied"]);
    expect(d.vce.evolution[0].by).toBe("Sahana PS (UI test)");
    expect(d.vce.learningDoc).toMatch(/Learning doc: acme/);
    expect(JSON.stringify(loadOrg(root, "acme").roles.map((r) => r.policy))).toBe(before);
    expect(loadOrg(root, "acme").roles.some((r) => (r.description ?? "").includes("[mandate:"))).toBe(true);
  });
});
