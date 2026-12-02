/* eslint-disable @typescript-eslint/no-explicit-any -- test code reads loosely-typed JSON responses */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Evaluation, Lesson, SCHEMA_VERSION } from "@evolvekit/protocol";
import { Store, appendPromotion, initAgentLearn, readSkill, writeEvaluation, writeSkill } from "@evolvekit/store";
import { forgeSkills } from "@evolvekit/skillforge";
import { startUi, type RunningUi } from "./index.js";

const FAKE_SECRET = "gh" + "p_" + "a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8";
const REAL_CLI = fileURLToPath(new URL("../../cli/dist/bin.js", import.meta.url));

const tmp = (p: string) => realpathSync(mkdtempSync(join(tmpdir(), p)));

/** A stand-in for `evolve` that records its argv, so action planning is tested without spawning real agents. */
function fakeCli(): string {
  const f = join(tmp("fake-cli-"), "bin.mjs");
  writeFileSync(f, `console.log("ARGS " + JSON.stringify(process.argv.slice(2)));console.log("token ${FAKE_SECRET}");`);
  return f;
}

async function seed(root: string) {
  initAgentLearn(root, "demo");
  const store = Store.open(root);
  store.append(
    {
      id: "evt_a1",
      schemaVersion: SCHEMA_VERSION,
      sessionId: "ses_aaaa",
      ts: new Date().toISOString(),
      host: { name: "claude-code" },
      source: { hostSessionId: "h1", hostEvent: "UserPromptSubmit" },
      type: "user.prompt",
      data: { text: "hello" },
      redactions: [],
    } as never,
    "h1",
  );
  store.putLesson(
    Lesson.parse({
      schemaVersion: SCHEMA_VERSION,
      kind: "lesson",
      id: "les_u1",
      fingerprint: "fpfpfpfp99",
      title: "use pnpm",
      body: `\`pnpm install\` worked; \`npm install\` failed.`,
      trigger: "Bash:npm install",
      scope: { level: "project" },
      provenance: {
        source: "reflex.heuristic:failure-success",
        generator: "t",
        sessionIds: ["ses_aaaa"],
        evidence: ["evt_a1"],
        createdAt: new Date().toISOString(),
      },
      confidence: 0.8,
      validation: { status: "candidate" },
      decay: { halfLifeDays: 30, lastReinforcedAt: new Date().toISOString(), reinforcements: 0 },
    }),
  );
  const [e] = await forgeSkills(store);
  // A secret that slipped into a lesson body after the fact: the UI must still not display it.
  store.putLesson({ ...store.getLesson("les_u1")!, body: `key ${FAKE_SECRET}` });
  const s = readSkill(root, e!.name)!;
  writeSkill(root, { ...s.skill, validation: { status: "validated", evaluationIds: ["evl_t1"] } }, s.markdown);
  const ev = Evaluation.parse({
    schemaVersion: SCHEMA_VERSION,
    kind: "evaluation",
    id: "evl_t1",
    createdAt: new Date().toISOString(),
    subject: { kind: "skill", id: s.skill.id },
    harness: {
      name: "evolvekit-evaluate",
      version: "0.1",
      runner: { kind: "real", name: "claude-cli", model: "haiku" },
    },
    suite: { name: "s", primaryTasks: ["t1"], guardTasks: [], trialsPerArm: 1 },
    safety: { passed: true, findings: [] },
    baseline: { trials: 1, passes: 0, meanTurns: 3, meanCostUsd: 0.01, meanDurationMs: 1 },
    treatment: { trials: 1, passes: 1, meanTurns: 2, meanCostUsd: 0.01, meanDurationMs: 1 },
    guard: { baselinePasses: 0, treatmentPasses: 0, trials: 0 },
    stats: { passRateDelta: 1, turnsRelativeChange: -0.3, costRelativeChange: 0, fisherP: 0.5 },
    trials: [
      { taskId: "t1", arm: "baseline", trial: 0, passed: false, turns: 3, costUsd: 0.01, durationMs: 1, toolNames: [] },
      { taskId: "t1", arm: "treatment", trial: 0, passed: true, turns: 2, costUsd: 0.01, durationMs: 1, toolNames: [] },
    ],
    decision: { verdict: "hold", rule: "gate/v2", reasons: ["not enough trials"] },
  });
  writeEvaluation(root, ev);
  appendPromotion(root, {
    schemaVersion: SCHEMA_VERSION,
    kind: "promotion",
    id: "prm_t1",
    ts: new Date().toISOString(),
    subject: { kind: "skill", id: s.skill.id },
    field: "validation",
    from: "candidate",
    to: "validated",
    actor: "gate:v2",
    evaluationId: "evl_t1",
    reasons: ["test"],
  });
  store.close();
  return { skill: e!.name };
}

interface Ctx {
  ui: RunningUi;
  root: string;
  pid: string;
  skill: string;
  get: (path: string, headers?: Record<string, string>) => Promise<Response>;
  post: (path: string, body?: unknown, headers?: Record<string, string>) => Promise<Response>;
  action: (name: string, body?: unknown) => Promise<{ status: number; body: Record<string, any> }>;
  finish: (res: { status: number; body: Record<string, any> }) => Promise<Record<string, any>>;
}

let ctx: Ctx;
let home: string;

async function setup(
  opts: { cliPath?: string; seeded?: boolean; cwd?: string; projects?: string[] } = {},
): Promise<Ctx> {
  const root = opts.projects?.[0] ?? tmp("ui-proj-");
  const seeded = opts.seeded === false ? { skill: "" } : await seed(root);
  const registryFile = join(home, "projects.json");
  const ui = await startUi({
    cliPath: opts.cliPath ?? fakeCli(),
    port: 0,
    projects: opts.projects ?? [root],
    ...(opts.cwd ? { cwd: opts.cwd } : {}),
    registryFile,
  });
  const base = `http://127.0.0.1:${ui.port}`;
  const pid = (ui.projects.list().find((p) => p.root === root) ?? ui.projects.list()[0]!).id;
  const post = (path: string, body: unknown = {}, headers: Record<string, string> = {}) =>
    fetch(base + path, {
      method: "POST",
      headers: { "content-type": "application/json", "x-evolvekit-token": ui.token, ...headers },
      body: JSON.stringify(body),
    });
  const action = async (name: string, body: unknown = {}) => {
    const r = await post(`/api/p/${pid}/actions/${name}`, body);
    return { status: r.status, body: (await r.json()) as Record<string, any> };
  };
  const finish = async (res: { status: number; body: Record<string, any> }) => {
    expect(res.status, JSON.stringify(res.body)).toBe(202);
    return (await ui.jobs.wait(res.body["job"].id)) as unknown as Record<string, any>;
  };
  return {
    ui,
    root,
    pid,
    skill: seeded.skill,
    get: (p, h) => fetch(base + p, h ? { headers: h } : {}),
    post,
    action,
    finish,
  };
}

beforeEach(async () => {
  home = tmp("evk-home-");
  ctx = await setup();
});
afterEach(async () => {
  await ctx.ui.close();
});

describe("local-only hardening", () => {
  it("serves one self-contained page with no external resources", async () => {
    const r = await ctx.get("/");
    const html = await r.text();
    expect(r.status).toBe(200);
    expect(html).toContain(ctx.ui.token);
    expect(html).not.toMatch(/(?:src|href)=["']https?:/i);
    expect(html).not.toMatch(/cdn\.|googleapis|unpkg|jsdelivr/i);
    expect(r.headers.get("content-security-policy")).toMatch(/default-src 'none'/);
    // the display face is embedded in the page; fonts may come only from data: URLs, never the network
    expect(r.headers.get("content-security-policy")).toMatch(/font-src data:(;|$)/);
    expect(ctx.ui.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/$/);
    expect((ctx.ui.server.address() as { address: string }).address).toBe("127.0.0.1");
  });

  it("refuses foreign Host headers (DNS rebinding)", async () => {
    const res = await new Promise<number>((resolve, reject) => {
      import("node:http").then(({ request }) => {
        const r = request(
          { host: "127.0.0.1", port: ctx.ui.port, path: "/api/projects", headers: { host: "evil.example" } },
          (x) => resolve(x.statusCode ?? 0),
        );
        r.on("error", reject);
        r.end();
      }, reject);
    });
    expect(res).toBe(403);
  });

  it("POST needs the session token, a local Origin and JSON", async () => {
    const path = `/api/p/${ctx.pid}/actions/init`;
    const base = `http://127.0.0.1:${ctx.ui.port}`;
    const noToken = await fetch(base + path, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });
    expect(noToken.status).toBe(403);
    const badOrigin = await ctx.post(path, {}, { origin: "http://evil.example" });
    expect(badOrigin.status).toBe(403);
    const form = await fetch(base + path, {
      method: "POST",
      headers: { "content-type": "text/plain", "x-evolvekit-token": ctx.ui.token },
      body: "{}",
    });
    expect(form.status).toBe(415);
    const del = await fetch(base + path, { method: "DELETE" });
    expect(del.status).toBe(405);
  });
});

describe("read API", () => {
  it("reports status, trajectories, lessons with evidence, skills by lifecycle, evaluations and audit", async () => {
    const st = (await (await ctx.get(`/api/p/${ctx.pid}/status`)).json()) as any;
    expect(st.initialized).toBe(true);
    expect(st.counts).toMatchObject({ sessions: 1, lessons: 1 });
    expect(st.skills.byState.validated).toBe(1);
    expect(st.claude.attached).toBe(false);

    const { sessions } = (await (await ctx.get(`/api/p/${ctx.pid}/sessions`)).json()) as any;
    expect(sessions).toHaveLength(1);
    const detail = (await (await ctx.get(`/api/p/${ctx.pid}/sessions/${sessions[0].id}`)).json()) as any;
    expect(detail.events[0].id).toBe("evt_a1");
    expect((await ctx.get(`/api/p/${ctx.pid}/sessions/ses_nope`)).status).toBe(404);

    const { lessons } = (await (await ctx.get(`/api/p/${ctx.pid}/lessons`)).json()) as any;
    expect(lessons[0].provenance.evidence).toEqual(["evt_a1"]);

    const { skills } = (await (await ctx.get(`/api/p/${ctx.pid}/skills`)).json()) as any;
    expect(skills[0]).toMatchObject({ lifecycle: "validated", name: ctx.skill });

    const { evaluations } = (await (await ctx.get(`/api/p/${ctx.pid}/evaluations`)).json()) as any;
    expect(evaluations[0]).toMatchObject({ id: "evl_t1", subjectName: ctx.skill });
    expect(evaluations[0].trials).toBeUndefined();
    const one = (await (await ctx.get(`/api/p/${ctx.pid}/evaluations/evl_t1`)).json()) as any;
    expect(one.evaluation.trials).toHaveLength(2);
    expect(one.evaluation.decision.verdict).toBe("hold");

    const { rows } = (await (await ctx.get(`/api/p/${ctx.pid}/audit`)).json()) as any;
    expect(rows[0].actor).toBe("gate:v2");
  });

  it("redacts secrets in everything it displays", async () => {
    const text = await (await ctx.get(`/api/p/${ctx.pid}/lessons`)).text();
    expect(text).not.toContain(FAKE_SECRET);
    expect(text).toContain("[REDACTED");
  });

  it("lists bundled example suites and estimates eval cost", async () => {
    const { suites } = (await (await ctx.get(`/api/p/${ctx.pid}/suites`)).json()) as any;
    expect(suites.map((s: any) => s.id)).toContain("example:suite.json");
    const e = (await (
      await ctx.get(`/api/p/${ctx.pid}/eval-estimate?suite=example:suite.json&trials=3&model=haiku`)
    ).json()) as any;
    expect(e.runs).toBe(e.tasks * 3 * 2);
    expect(e.estimateUsd).toBeGreaterThan(0);
    expect((await ctx.get(`/api/p/${ctx.pid}/eval-estimate?suite=nope.json`)).status).toBe(400);
  });
});

describe("bundled examples", () => {
  it("match the demo suites in fixtures/ (regenerate with scripts/build-eval-suite.mjs)", () => {
    for (const f of ["suite.json", "suite-owner.json"]) {
      const a = readFileSync(fileURLToPath(new URL(`../assets/examples/${f}`, import.meta.url)), "utf8");
      const b = readFileSync(fileURLToPath(new URL(`../../../fixtures/demo/${f}`, import.meta.url)), "utf8");
      expect(a).toBe(b);
    }
  });
});

describe("projects", () => {
  it("auto-detects a project from a sub-directory of the working directory", async () => {
    const root = tmp("ui-cwd-");
    initAgentLearn(root, "x");
    const sub = join(root, "src", "deep");
    mkdirSync(sub, { recursive: true });
    const c = await setup({ projects: [], cwd: sub, seeded: false });
    try {
      const { projects } = (await (await c.get("/api/projects")).json()) as any;
      expect(projects.find((p: any) => p.root === root)).toMatchObject({ initialized: true, source: "cwd" });
    } finally {
      await c.ui.close();
    }
  });

  it("offers an uninitialised cwd for onboarding and accepts --project pointing at .agentlearn", async () => {
    const empty = tmp("ui-empty-");
    const other = tmp("ui-other-");
    initAgentLearn(other, "o");
    const c = await setup({ projects: [join(other, ".agentlearn")], cwd: empty, seeded: false });
    try {
      const { projects } = (await (await c.get("/api/projects")).json()) as any;
      expect(projects.find((p: any) => p.root === empty)).toMatchObject({ initialized: false });
      expect(projects.find((p: any) => p.root === other)).toMatchObject({ initialized: true, source: "flag" });
    } finally {
      await c.ui.close();
    }
  });

  it("adds and forgets projects in a local registry without touching the project", async () => {
    const dir = tmp("ui-add-");
    expect((await ctx.post("/api/projects/add", { path: "relative/dir" })).status).toBe(400);
    expect((await ctx.post("/api/projects/add", { path: join(dir, "missing") })).status).toBe(400);
    const r = (await (await ctx.post("/api/projects/add", { path: dir })).json()) as any;
    expect(r.project).toMatchObject({ root: dir, initialized: false, source: "added" });
    expect(JSON.parse(readFileSync(join(home, "projects.json"), "utf8")).projects).toContain(dir);
    const rm = (await (await ctx.post("/api/projects/remove", { id: r.project.id })).json()) as any;
    expect(rm.removed).toBe(true);
    expect(existsSync(dir)).toBe(true);
    expect(existsSync(join(dir, ".agentlearn"))).toBe(false);
  });

  it("answers 404 for unknown projects and 409 for actions before init", async () => {
    expect((await ctx.get("/api/p/nope/status")).status).toBe(404);
    const dir = tmp("ui-uninit-");
    const r = (await (await ctx.post("/api/projects/add", { path: dir })).json()) as any;
    const res = await ctx.post(`/api/p/${r.project.id}/actions/reflect`, {});
    expect(res.status).toBe(409);
    const st = (await (await ctx.get(`/api/p/${r.project.id}/status`)).json()) as any;
    expect(st.initialized).toBe(false);
  });
});

describe("actions", () => {
  it("maps buttons to fixed evolve commands and records them in the audit log", async () => {
    const job = await ctx.finish(await ctx.action("reflect", { provider: "mock", verify: true }));
    expect(job["status"]).toBe("done");
    expect(job["output"]).toContain('ARGS ["reflect","--provider","mock","--verify"]');
    const forge = await ctx.finish(await ctx.action("forge", { provider: "claude" }));
    expect(forge["output"]).toContain('["forge","--provider","claude"]');
    const { rows } = (await (await ctx.get(`/api/p/${ctx.pid}/audit`)).json()) as any;
    expect(rows.some((r: any) => r.actor === "ui" && /evolve forge/.test(r.action))).toBe(true);
  });

  it("redacts secrets in job output and rejects bad input", async () => {
    const job = await ctx.finish(await ctx.action("reflect", {}));
    expect(job["output"]).not.toContain(FAKE_SECRET);
    expect((await ctx.action("reflect", { provider: "rm -rf" })).status).toBe(400);
    expect((await ctx.action("nonsense")).status).toBe(404);
    expect((await ctx.action("attach", { host: "../etc" })).status).toBe(400);
    expect((await ctx.action("promote", { skill: "no-such-skill" })).status).toBe(404);
    expect((await ctx.action("install", { skills: ["--include-candidates"] })).status).toBe(400);
  });

  it("export writes under .agentlearn/exports and only that directory is downloadable", async () => {
    const job = await ctx.finish(await ctx.action("export", { audience: "team" }));
    expect(job["output"]).toMatch(/"export","--audience","team","--out","[^"]*\.agentlearn\/exports\/team-/);
    expect((await ctx.get(`/api/p/${ctx.pid}/exports/..%2Fmanifest.json`)).status).toBe(400);
    expect((await ctx.action("export", { audience: "everyone" })).status).toBe(400);
  });

  it("A/B evaluation needs an explicit cost confirmation matching the shown estimate", async () => {
    const body = { skill: ctx.skill, suite: "example:suite.json", trials: 2, model: "haiku" };
    const none = await ctx.action("eval", body);
    expect(none.status).toBe(428);
    expect(none.body["error"]).toMatch(/real agent trials/);
    const est = (await (
      await ctx.get(`/api/p/${ctx.pid}/eval-estimate?suite=example:suite.json&trials=2&model=haiku`)
    ).json()) as any;
    expect(
      (await ctx.action("eval", { ...body, confirmCost: true, confirmedEstimateUsd: est.estimateUsd + 1 })).status,
    ).toBe(428);
    expect(
      (
        await ctx.action("eval", {
          ...body,
          confirmCost: true,
          confirmedEstimateUsd: est.estimateUsd,
          maxBudgetUsd: 99,
        })
      ).status,
    ).toBe(400);
    const job = await ctx.finish(
      await ctx.action("eval", {
        ...body,
        confirmCost: true,
        confirmedEstimateUsd: est.estimateUsd,
        maxBudgetUsd: 0.4,
      }),
    );
    expect(job["output"]).toMatch(
      /"eval","[a-z0-9-]+","--suite","[^"]*suite\.json","--runner","claude","--model","haiku","--trials","2"/,
    );
    expect(job["output"]).toContain('"--max-budget-usd","0.4"');
  });

  it("review and trust are human-only: typed name plus explicit confirmation, never automatic", async () => {
    for (const name of ["review", "trust"]) {
      const noConfirm = await ctx.action(name, { skill: ctx.skill, by: "Ada Lovelace" });
      expect(noConfirm.status).toBe(428);
      for (const by of ["", " ", "a", "ui", "Auto", "gate", "claude", "evolvekit"]) {
        expect(
          (await ctx.action(name, { skill: ctx.skill, by, confirm: true })).status,
          `by=${JSON.stringify(by)}`,
        ).toBe(422);
      }
      expect((await ctx.action(name, { skill: ctx.skill, confirm: true })).status).toBe(422);
    }
    const ok = await ctx.finish(
      await ctx.action("review", { skill: ctx.skill, by: "Ada Lovelace", note: "read it", confirm: true }),
    );
    expect(ok["output"]).toContain(`["review","${ctx.skill}","--by","Ada Lovelace","--note","read it"]`);
  });

  it("the page never submits review or trust by itself", () => {
    const html = readFileSync(fileURLToPath(new URL("../assets/index.html", import.meta.url)), "utf8");
    const calls = [...html.matchAll(/runAction\(\s*["'](review|trust)["']|go\(["'](review|trust)["']\)/g)];
    expect(calls.length).toBe(2); // both only inside the typed-name form handlers
    expect(html).toMatch(/confirm:ck\.checked/);
  });
});

describe.skipIf(!existsSync(REAL_CLI))("onboarding with the real CLI", () => {
  it("init → attach claude → detach is reversible and project-local", async () => {
    const dir = tmp("ui-onboard-");
    const c = await setup({ cliPath: REAL_CLI, projects: [dir], seeded: false });
    const pid = c.ui.projects.list().find((p) => p.root === dir)!.id;
    const act = async (n: string, b: unknown = {}) => {
      const r = await c.post(`/api/p/${pid}/actions/${n}`, b);
      const j = ((await r.json()) as any).job;
      return (await c.ui.jobs.wait(j.id))!;
    };
    try {
      const init = await act("init");
      expect(init.status, init.output).toBe("done");
      expect(existsSync(join(dir, ".agentlearn", "manifest.json"))).toBe(true);
      const attach = await act("attach", { host: "claude" });
      expect(attach.status, attach.output).toBe("done");
      let st = (await (await c.get(`/api/p/${pid}/status`)).json()) as any;
      expect(st.claude.attached).toBe(true);
      expect(existsSync(join(dir, ".claude", "settings.local.json"))).toBe(true);
      const detach = await act("detach", { host: "claude" });
      expect(detach.status, detach.output).toBe("done");
      st = (await (await c.get(`/api/p/${pid}/status`)).json()) as any;
      expect(st.claude.attached).toBe(false);
      expect(existsSync(join(dir, ".claude", "settings.local.json"))).toBe(false);
    } finally {
      await c.ui.close();
    }
  }, 30_000);
});
