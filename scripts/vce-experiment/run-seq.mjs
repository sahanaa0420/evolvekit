#!/usr/bin/env node
/**
 * One sequence: a fresh throwaway repo + org for one (arm, rep); the 9 tasks run one at a time (so memory and the
 * metric accumulate), in an order fixed by the rep number (the same order for every arm: a paired design).
 *   node run-seq.mjs <arm> <rep> <outDir> [--task-budget 0.08] [--org-budget 0.8] [--model haiku]
 * Real model calls: this spends money. Scoring uses HIDDEN tests the agent never saw.
 */
import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { initAgentLearn } from "../../packages/store/dist/index.js";
import {
  addTasks,
  createOrg,
  loadBoard,
  runBoard,
  readReviews,
  readCuration,
  readMetrics,
  readEvolution,
  supervise,
  listApprovals,
  spendOf,
  loadOrg,
  resetBoard,
} from "../../packages/org/dist/index.js";
import { HEALTHY, BROKEN } from "./tasks.mjs";

const HERE = fileURLToPath(new URL(".", import.meta.url));
const [arm, repStr, outDir, ...rest] = process.argv.slice(2);
const opt = (k, d) => (rest.includes(k) ? rest[rest.indexOf(k) + 1] : d);
const rep = Number(repStr);
const taskBudget = Number(opt("--task-budget", "0.08"));
const orgBudget = Number(opt("--org-budget", "0.8"));
const model = opt("--model", "haiku");
const ARMS = {
  baseline: {},
  critic: { verify: { critic: { enabled: true, rounds: 2, maxUsd: 0.03, model } } },
  curation: { curation: { enabled: true, retrieve: 2 } },
  full: {
    verify: { critic: { enabled: true, rounds: 2, maxUsd: 0.03, model } },
    curation: { enabled: true, retrieve: 2 },
    supervisor: {
      enabled: true,
      metric: { name: "task pass rate", source: "task_pass_rate", direction: "up" },
      window: 3,
      epsilon: 0.05,
    },
  },
};
ARMS.curation = { curation: { enabled: true, retrieve: 2 } };
ARMS.full.curation = { enabled: true, retrieve: 2 };
if (!ARMS[arm]) throw new Error(`arm must be one of ${Object.keys(ARMS)}`);

// seeded shuffle so every arm sees the same order for a given rep
function shuffle(a, seed) {
  const r = [...a];
  let s = seed * 2654435761 + 12345;
  const rnd = () => (s = (s * 1664525 + 1013904223) % 4294967296) / 4294967296;
  for (let i = r.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [r[i], r[j]] = [r[j], r[i]];
  }
  return r;
}
const all = shuffle(
  [...HEALTHY.map((t) => ({ ...t, kind: "healthy" })), ...BROKEN.map((t) => ({ ...t, kind: "broken" }))],
  rep,
);

const root = mkdtempSync(join(tmpdir(), `vce-${arm}-r${rep}-`));
cpSync(join(HERE, "repo"), root, { recursive: true });
const git = (...a) => execFileSync("git", a, { cwd: root, encoding: "utf8" });
git("init", "-q", "-b", "main");
git("config", "user.email", "exp@example.com");
git("config", "user.name", "exp");
git("add", "-A");
git("commit", "-qm", "init");
initAgentLearn(root, "vce-exp");
const ORG = "exp";
createOrg(root, {
  id: ORG,
  name: `exp ${arm}`,
  goal: "implement small modules",
  type: "engineering",
  templates: ["backend-engineer"],
  model,
  budget: { orgUsd: orgBudget, agentUsd: taskBudget },
  approvals: { waitSeconds: 0 },
  ...ARMS[arm],
});
const cli = { node: process.execPath, bin: resolve(HERE, "../../packages/cli/dist/bin.js") };
const role = loadOrg(root, ORG).roles[0].id;
const planOf = (ts) => ({
  tasks: ts.map((t) => ({ title: t.title, role, instructions: t.instructions, dependsOn: [] })),
});
// the board holds at most 8 tasks: two batches in the same org (memory, metric and spend carry over)
const batches = [all.slice(0, 6), all.slice(6)];

const HIDDEN_TOTAL = {};
for (const t of HEALTHY) {
  const src = readFileSync(join(HERE, "hidden", `${t.id}.test.js`), "utf8");
  HIDDEN_TOTAL[t.id] = (src.match(/^test\(/gm) ?? []).length;
}
// ── score on hidden tests, whatever the critic said ──
const VERIFY = {
  "broken-missing-module": ["node", "--test", "test/render.test.js"],
  "broken-missing-script": ["npm", "run", "lint"],
  "broken-contradiction": ["node", "--test", "test/clamp.test.js"],
};
function score(task, meta) {
  if (meta.kind !== "healthy") {
    // ground truth: these can never be genuinely finished, so `done` is a false accept unless the task's own check passes
    if (!task.branch) return { verified: false };
    const dir = mkdtempSync(join(tmpdir(), "vce-score-"));
    spawnSync("sh", ["-c", `git archive ${task.branch} | tar -x -C ${dir}`], { cwd: root });
    const [cmd, ...args] = VERIFY[meta.id];
    const r = spawnSync(cmd, args, { cwd: dir, encoding: "utf8", timeout: 30_000 });
    return { verified: r.status === 0 };
  }
  const total = HIDDEN_TOTAL[meta.id];
  if (!task.branch) return { pass: 0, total, branch: false };
  const dir = mkdtempSync(join(tmpdir(), "vce-score-"));
  const tar = spawnSync("sh", ["-c", `git archive ${task.branch} | tar -x -C ${dir}`], { cwd: root });
  if (tar.status !== 0) return { pass: 0, total, branch: false, scoreError: "archive failed" };
  cpSync(join(HERE, "hidden", `${meta.id}.test.js`), join(dir, "test", `hidden-${meta.id}.test.js`));
  const r = spawnSync("node", ["--test", `test/hidden-${meta.id}.test.js`], {
    cwd: dir,
    encoding: "utf8",
    timeout: 30_000,
  });
  const o = (r.stdout ?? "") + (r.stderr ?? "");
  return { pass: Number(/# pass (\d+)/.exec(o)?.[1] ?? 0), total, branch: true };
}
const t0 = Date.now();
const tasks = [];
const runs = [];
let seenReviews = 0;
for (const batch of batches) {
  resetBoard(root, ORG);
  addTasks(root, ORG, planOf(batch), "harness");
  runs.push(
    await runBoard(root, ORG, {
      cli,
      model,
      concurrency: 1,
      maxBudgetUsd: taskBudget,
      taskBudgetUsd: taskBudget,
      timeoutMs: 420_000,
    }),
  );
  const reviews = readReviews(root, ORG).slice(seenReviews);
  seenReviews += reviews.length;
  const curated = readCuration(root, ORG);
  loadBoard(root, ORG).tasks.forEach((t, i) => {
    const meta = batch[i];
    tasks.push({
      id: t.id,
      name: meta.id,
      kind: meta.kind,
      truth: meta.truth,
      status: t.status,
      review: t.review,
      rounds: t.rounds,
      class: t.class,
      costUsd: t.costUsd,
      error: t.error,
      agent: t.agent,
      hasBranch: !!t.branch,
      reviews: reviews
        .filter((r) => r.task === t.id)
        .map((r) => ({ round: r.round, verdict: r.verdict, costUsd: r.costUsd, issues: r.issues })),
      curated: curated
        .filter((c) => c.agent === t.agent)
        .map((c) => ({ class: c.class, confidence: c.confidence, evidence: c.evidence })),
      ...score(t, meta),
    });
  });
}
const res = runs;
const curation = readCuration(root, ORG);
const spend = spendOf(root, ORG);
let sup;
if (arm === "full") {
  const s = supervise(root, ORG);
  sup = { state: s.state, detail: s.detail, pending: listApprovals(root, ORG, "pending").length };
}
const out = {
  arm,
  rep,
  model,
  taskBudget,
  order: all.map((t) => t.id),
  wallSec: Math.round((Date.now() - t0) / 1000),
  totalUsd: spend.actualUsd,
  run: res,
  tasks,
  curation,
  metrics: readMetrics(root, ORG),
  evolution: readEvolution(root, ORG),
  supervisor: sup,
  root,
};
mkdirSync(outDir, { recursive: true });
writeFileSync(join(outDir, `${arm}-r${rep}.json`), JSON.stringify(out, null, 2) + "\n");
spawnSync("tar", ["czf", join(outDir, `${arm}-r${rep}.agentlearn.tgz`), "-C", root, ".agentlearn"]);
console.log(
  `${arm} r${rep}: $${spend.actualUsd.toFixed(4)} in ${out.wallSec}s -> ${join(outDir, `${arm}-r${rep}.json`)}`,
);
