/* eslint-disable @typescript-eslint/no-explicit-any -- test code reads loosely-typed JSON responses */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { initAgentLearn } from "@evolvekit/store";
import {
  cleanOrgBranches,
  guardDecision,
  listApprovals,
  listOrgBranches,
  loadOrg,
  paths,
  saveAgent,
  updateOrg,
} from "@evolvekit/org";
import { Budget, DEFAULT_AGENT_USD, DEFAULT_ORG_USD } from "@evolvekit/policy";
import { startUi, type RunningUi } from "./index.js";
import { browseDir } from "./projects.js";
import { STARTER_TEAMS } from "./orgs.js";
import { ROLE_TEMPLATES } from "@evolvekit/policy";

const REAL_CLI = fileURLToPath(new URL("../../cli/dist/bin.js", import.meta.url));
const tmp = (p: string) => realpathSync(mkdtempSync(join(tmpdir(), p)));
const git = (cwd: string, ...a: string[]) => execFileSync("git", a, { cwd, encoding: "utf8" });

let ui: RunningUi;
let root: string;
let pid: string;
let base: string;

function repo(dir: string) {
  git(dir, "init", "-q");
  git(dir, "config", "user.email", "t@t");
  git(dir, "config", "user.name", "t");
  writeFileSync(join(dir, ".gitignore"), ".agentlearn/\n");
  writeFileSync(join(dir, "README.md"), "# x\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-qm", "init");
}

beforeEach(async () => {
  root = tmp("ui-ux-");
  initAgentLearn(root, "p");
  repo(root);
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

const get = (p: string, withToken = false) =>
  fetch(base + p, { headers: withToken ? { "x-evolvekit-token": ui.token } : {} });
const post = (p: string, body: unknown = {}) =>
  fetch(base + p, {
    method: "POST",
    headers: { "content-type": "application/json", "x-evolvekit-token": ui.token },
    body: JSON.stringify(body),
  });
const j = async (r: Response) => (await r.json()) as any;
const api = (p: string) => `/api/p/${pid}/${p}`;

describe("lower default budgets", () => {
  it("the schema defaults are $1 per org and $0.25 per agent, and they are what a new org gets", async () => {
    expect(DEFAULT_ORG_USD).toBe(1);
    expect(DEFAULT_AGENT_USD).toBe(0.25);
    expect(Budget.parse(undefined)).toMatchObject({ orgUsd: 1, agentUsd: 0.25, maxTurns: 15 });
    const c = await j(
      await post(api("orgs"), { name: "Acme", goal: "ship", type: "engineering", templates: ["backend-engineer"] }),
    );
    expect(c.detail.org.budget).toMatchObject({ orgUsd: 1, agentUsd: 0.25, maxTurns: 15 });
    const t = await j(await get(api("org-templates")));
    expect(t.budgetDefaults).toEqual({ orgUsd: 1, agentUsd: 0.25, maxTurns: 15 });
  });
});

describe("folder browser", () => {
  it("lists folders only, flags git repos and projects, and needs the session token", async () => {
    const parent = tmp("ux-browse-");
    mkdirSync(join(parent, "a-repo"));
    repo(join(parent, "a-repo"));
    mkdirSync(join(parent, "plain"));
    mkdirSync(join(parent, ".hidden"));
    writeFileSync(join(parent, "file.txt"), "x");
    expect((await get(`/api/fs/list?path=${encodeURIComponent(parent)}`)).status).toBe(403);
    const r = await j(await get(`/api/fs/list?path=${encodeURIComponent(parent)}`, true));
    expect(r.path).toBe(parent);
    expect(r.entries.map((e: any) => e.name)).toEqual(["a-repo", "plain"]);
    expect(r.entries[0]).toMatchObject({ isGit: true, hasProject: false });
    expect(r.entries[1]).toMatchObject({ isGit: false });
    expect(r.parent).toBeTruthy();
    expect((await get(`/api/fs/list?path=${encodeURIComponent(join(parent, "nope"))}`, true)).status).toBe(400);
    expect((await get(`/api/fs/list?path=${encodeURIComponent(join(parent, "file.txt"))}`, true)).status).toBe(400);
    expect(browseDir().path).toBeTruthy(); // defaults to the home folder
  });

  it("new-project makes a git repo with one commit, registers it, and never overwrites a folder", async () => {
    const parent = tmp("ux-new-");
    const r = await post("/api/fs/new-project", { parent, name: "my app" });
    expect(r.status).toBe(201);
    const dir = join(parent, "my app");
    expect(existsSync(join(dir, ".git"))).toBe(true);
    expect(git(dir, "log", "--oneline").trim()).toMatch(/Initial commit/);
    expect(ui.projects.list().some((p) => p.root === dir)).toBe(true);
    expect((await post("/api/fs/new-project", { parent, name: "my app" })).status).toBe(400); // exists
    expect((await post("/api/fs/new-project", { parent, name: "../evil" })).status).toBe(400);
    expect((await post("/api/fs/new-project", { parent: "relative", name: "x" })).status).toBe(400);
  });
});

describe("first-run (quick start)", () => {
  it("every starter team is built from real role templates", () => {
    const ids = new Set(ROLE_TEMPLATES.map((t) => t.id));
    for (const t of STARTER_TEAMS) {
      for (const x of t.templates) expect(ids.has(x), `${t.id}: ${x}`).toBe(true);
      expect(t.templates).toContain(t.role);
    }
  });

  it("start-info reports git state, agent CLI and starters", async () => {
    const i = await j(await get(api("start-info")));
    expect(i.git).toEqual({ isGit: true, hasCommit: true, atTop: true });
    expect(typeof i.agentCli.claude).toBe("boolean");
    expect(i.defaults).toMatchObject({ orgUsd: 1, agentUsd: 0.25 });
    expect(i.starters.map((s: any) => s.id)).toEqual(["solo", "pair", "explorer", "docs"]);
    expect(i.orgs).toEqual([]);
  });

  it("quickstart creates an org with the small defaults, starts nothing and spends nothing", async () => {
    const r = await post(api("quickstart"), { team: "solo", task: "Add a greet() function" });
    expect(r.status).toBe(201);
    const b = await j(r);
    expect(b).toMatchObject({ org: "first-solo", role: "backend-engineer", sandbox: "auto", startCapUsd: 0.25 });
    expect(b.detail.org.budget).toMatchObject({ orgUsd: 1, agentUsd: 0.25 });
    expect(b.detail.agents).toEqual([]);
    expect(b.detail.spend.actualUsd).toBe(0);
    // a second one gets its own id
    expect((await j(await post(api("quickstart"), { team: "solo", task: "again" }))).org).toBe("first-solo-2");
    expect((await post(api("quickstart"), { team: "ghost", task: "x" })).status).toBe(400);
    expect((await post(api("quickstart"), { team: "solo", task: "  " })).status).toBe(400);
  });

  it("a folder that is not a git repository gets plain-copy sandboxes instead of failing later", async () => {
    const plain = tmp("ux-plain-");
    initAgentLearn(plain, "p");
    const { quickCreate, startInfo } = await import("./orgs.js");
    expect(startInfo(plain).git.isGit).toBe(false);
    const b = quickCreate(plain, { team: "explorer", task: "Explain this" });
    expect(b.sandbox).toBe("copy");
  });

  it("the agent starts only through the cost-confirmed action (no shortcut)", async () => {
    await post(api("quickstart"), { team: "solo", task: "t" });
    const need = await post(api("orgs/first-solo/actions/start"), { role: "backend-engineer", task: "t" });
    expect(need.status).toBe(428);
  });
});

describe("approvals inbox", () => {
  it("lists pending approvals across orgs with the waiting agent; deciding still needs a human name", async () => {
    await post(api("orgs"), { name: "Acme", goal: "ship", type: "engineering", templates: ["backend-engineer"] });
    updateOrg(root, "acme", { approvals: { waitSeconds: 0 } });
    const sbx = join(paths(root, "acme").sandboxes, "backend-engineer-1");
    mkdirSync(sbx, { recursive: true });
    saveAgent(root, {
      id: "backend-engineer-1",
      org: "acme",
      role: "backend-engineer",
      task: "publish it",
      status: "running",
      model: "haiku",
      startedAt: new Date().toISOString(),
      sandbox: { mode: "copy", dir: sbx },
      reservedUsd: 0.1,
    });
    const empty = await j(await get("/api/inbox"));
    expect(empty.pending).toEqual([]);
    await guardDecision(
      JSON.stringify({
        hook_event_name: "PreToolUse",
        tool_name: "Bash",
        tool_input: { command: "git push origin HEAD" },
        cwd: sbx,
      }),
      {
        EVOLVEKIT_ORG: "acme",
        EVOLVEKIT_ROLE: "backend-engineer",
        EVOLVEKIT_AGENT: "backend-engineer-1",
        EVOLVEKIT_ROOT: root,
        EVOLVEKIT_SANDBOX: sbx,
      },
    );
    const box = await j(await get("/api/inbox"));
    expect(box.pending).toHaveLength(1);
    const item = box.pending[0];
    expect(item).toMatchObject({
      status: "pending",
      agent: "backend-engineer-1",
      agentStatus: "running",
      agentTask: "publish it",
      project: { id: pid },
      org: { id: "acme", name: "Acme" },
    });
    expect(item.resource).toContain("git push");
    // Deciding goes through the existing action, which still insists on a real name and the confirmation.
    const act = (body: Record<string, unknown>) =>
      post(api("orgs/acme/actions/approve"), { approval: item.id, ...body });
    expect((await act({ by: "Sahana PS" })).status).toBe(428);
    for (const by of ["ui", "grok", "bot", "", "a"]) expect((await act({ by, confirm: true })).status, by).toBe(422);
    expect(listApprovals(root, "acme", "pending")).toHaveLength(1);
    const ok = await post(api("orgs/acme/actions/reject"), { approval: item.id, by: "Sahana PS", confirm: true });
    expect(ok.status).toBe(202);
    await ui.jobs.wait((await j(ok)).job.id);
    const after = await j(await get("/api/inbox"));
    expect(after.pending).toEqual([]);
    expect(after.recent[0]).toMatchObject({ id: item.id, status: "rejected" });
  });
});

describe("one-switch Verify · Curate · Evolve and its cost preview", () => {
  const mk = () =>
    post(api("orgs"), { name: "Acme", goal: "ship", type: "engineering", templates: ["backend-engineer"] });

  it("previews hard caps and the measured typical cost before anything is switched on", async () => {
    await mk();
    await post(api("orgs/acme/actions/board-clear"), {});
    const p = await j(await get(api("orgs/acme/vce-preview")));
    expect(p.enabled).toBe(false);
    // per task: author cap alone vs (author cap + one review cap) x rounds
    expect(p.perTaskMaxUsd).toEqual({ off: 0.25, on: 0.56 });
    expect(p.oneTaskMaxUsd.on).toBeGreaterThan(p.oneTaskMaxUsd.off);
    expect(p.oneTaskMaxUsd.on).toBeLessThanOrEqual(1); // never above what is left of the org budget
    expect(p.typical.extraPercent).toBe(43);
    expect(p.free.join(" ")).toMatch(/no model calls/);
    expect(loadOrg(root, "acme").verify.critic.enabled).toBe(false);
  });

  it("the switch flips all three, gives the supervisor a metric, and turns off again", async () => {
    await mk();
    const on = await j(await post(api("orgs/acme/vce-switch"), { on: true }));
    expect(on.preview.enabled).toBe(true);
    const o = loadOrg(root, "acme");
    expect([o.verify.critic.enabled, o.curation.enabled, o.supervisor.enabled]).toEqual([true, true, true]);
    expect(o.supervisor.metric).toMatchObject({ source: "task_pass_rate", direction: "up" });
    // permissions and budget are untouched by it
    expect(o.budget).toMatchObject({ orgUsd: 1, agentUsd: 0.25 });
    const off = await j(await post(api("orgs/acme/vce-switch"), { on: false }));
    expect(off.preview.enabled).toBe(false);
    expect(loadOrg(root, "acme").supervisor.metric).toBeDefined(); // the user's metric is kept
    expect((await post(api("orgs/ghost/vce-switch"), { on: true })).status).toBe(404);
  });
});

describe("leftover branch cleanup", () => {
  async function org() {
    await post(api("orgs"), { name: "Acme", goal: "ship", type: "engineering", templates: ["backend-engineer"] });
    return loadOrg(root, "acme");
  }

  it("lists merged vs unmerged agent branches and deletes only what is safe by default", async () => {
    const o = await org();
    git(root, "branch", "evolvekit/org/acme/backend-engineer-1"); // merged: same commit as HEAD
    git(root, "checkout", "-q", "-b", "evolvekit/org/acme/backend-engineer-2");
    writeFileSync(join(root, "work.txt"), "agent work\n");
    git(root, "add", "work.txt");
    git(root, "commit", "-qm", "agent work");
    git(root, "checkout", "-q", "-");
    git(root, "branch", "unrelated-feature");
    const list = listOrgBranches(root, o);
    expect(list.map((b) => [b.agent, b.merged, b.ahead])).toEqual([
      ["backend-engineer-1", true, 0],
      ["backend-engineer-2", false, 1],
    ]);
    const detail = await j(await get(api("orgs/acme")));
    expect(detail.branches).toMatchObject({ total: 2, merged: 1, unmerged: 1 });
    const dry = cleanOrgBranches(root, o, { dryRun: true });
    expect(dry.deleted).toEqual(["evolvekit/org/acme/backend-engineer-1"]);
    expect(git(root, "branch", "--list", "evolvekit/org/acme/*")).toMatch(/engineer-1/);
    const r = cleanOrgBranches(root, o);
    expect(r.deleted).toEqual(["evolvekit/org/acme/backend-engineer-1"]);
    expect(r.kept).toEqual([
      { name: "evolvekit/org/acme/backend-engineer-2", reason: expect.stringMatching(/only here/) },
    ]);
    expect(git(root, "branch", "--list")).toMatch(/unrelated-feature/); // never touches other branches
  });

  it("a running agent's branch is never deleted, and unmerged ones need an explicit flag and a confirmation", async () => {
    const o = await org();
    git(root, "branch", "evolvekit/org/acme/backend-engineer-1");
    git(root, "checkout", "-q", "-b", "evolvekit/org/acme/backend-engineer-2");
    writeFileSync(join(root, "w.txt"), "x\n");
    git(root, "add", "w.txt");
    git(root, "commit", "-qm", "w");
    git(root, "checkout", "-q", "-");
    const busy = cleanOrgBranches(root, o, { busyAgents: ["backend-engineer-1"] });
    expect(busy.deleted).toEqual([]);
    expect(busy.kept.find((k) => k.name.endsWith("-1"))?.reason).toMatch(/still running/);
    // UI: unmerged deletion is refused without confirmation
    expect((await post(api("orgs/acme/actions/clean"), { branches: true, includeUnmerged: true })).status).toBe(428);
    const ok = await post(api("orgs/acme/actions/clean"), { branches: true });
    expect(ok.status).toBe(202);
    const job = await ui.jobs.wait((await j(ok)).job.id);
    expect(job?.status, job?.output).toBe("done");
    expect(git(root, "branch", "--list", "evolvekit/org/acme/*")).not.toMatch(/engineer-1/);
    expect(git(root, "branch", "--list", "evolvekit/org/acme/*")).toMatch(/engineer-2/);
    const all = await post(api("orgs/acme/actions/clean"), { branches: true, includeUnmerged: true, confirm: true });
    const job2 = await ui.jobs.wait((await j(all)).job.id);
    expect(job2?.status, job2?.output).toBe("done");
    expect(git(root, "branch", "--list", "evolvekit/org/acme/*").trim()).toBe("");
  });
});
