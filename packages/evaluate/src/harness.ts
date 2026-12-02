import { execFile } from "node:child_process";
import { cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { SCHEMA_VERSION, type Evaluation, type TrialRecord } from "@evolvekit/protocol";
import { readSkill, sha256, writeEvaluation, type StoredSkill } from "@evolvekit/store";
import { sortableId } from "@evolvekit/trajectory";
import { lintSkill, readPolicyTexts } from "@evolvekit/skillforge";
import { decide, GATE } from "./gate.js";
import type { Runner, RunnerOutcome } from "./runner.js";
import {
  exactStratifiedP,
  fisherOneSided,
  mean,
  mhRiskDifference,
  newcombeInterval,
  permutationLowerStratified,
  prng,
  shuffle,
  type Stratum,
} from "./stats.js";
import type { Suite, Task } from "./suite.js";

export const HARNESS = { name: "evolvekit-eval", version: "0.2.0" } as const;

/** Deliberately rough cost of one agent session (measured on the demo suite); real spend is in `spentUsd`. */
export const roughCostPerRunUsd = (model?: string): number => (/haiku/i.test(model ?? "") ? 0.011 : 0.06);

export interface EvalOptions {
  root: string;
  skill: StoredSkill;
  suite: Suite;
  runner: Runner;
  trialsPerArm: number;
  seed?: number;
  concurrency?: number;
  /** Re-run a trial once if the runner reports an infrastructure error. */
  retryInfra?: boolean;
  onTrial?: (t: TrialRecord) => void;
  now?: () => Date;
  keepWorkdirs?: boolean;
}

function writeTaskDir(task: Task, files: Record<string, string>, prefix = "evk-trial"): string {
  const dir = mkdtempSync(join(tmpdir(), `${prefix}-${task.id}-`));
  for (const [p, content] of Object.entries(files)) {
    const full = join(dir, p);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, content);
  }
  return dir;
}

function prepareWorkdir(task: Task, arm: "baseline" | "treatment", skill: StoredSkill): string {
  const dir = writeTaskDir(task, task.files);
  if (arm === "treatment") {
    const sdir = join(dir, ".claude", "skills", skill.skill.name);
    mkdirSync(sdir, { recursive: true });
    writeFileSync(join(sdir, "SKILL.md"), skill.markdown);
  }
  return dir;
}

const lstatOrUndefined = (p: string) => {
  try {
    return lstatSync(p);
  } catch {
    return undefined;
  }
};

/**
 * Runs the verifier on a private COPY of the workdir with protected files restored: anything the agent left
 * running in the workdir cannot touch what is checked. A copy or restore the agent made impossible fails the trial.
 */
// ponytail: copies the whole workdir per trial; fine for fixture-sized tasks, use a reflink/overlay copy if tasks grow.
async function verify(task: Task, workdir: string): Promise<{ passed: boolean; output: string }> {
  const dir = mkdtempSync(join(tmpdir(), `evk-verify-${task.id}-`));
  try {
    try {
      cpSync(workdir, dir, { recursive: true, verbatimSymlinks: true });
      for (const p of task.protect) {
        const full = join(dir, p);
        // Every folder on the way must be a real folder inside the copy: through a symlink the restore would land
        // (and the checker be read) outside it, where the agent's leftovers can still change it.
        let cur = dir;
        for (const part of dirname(p)
          .split("/")
          .filter((x) => x && x !== ".")) {
          cur = join(cur, part);
          if (existsSync(cur) || lstatOrUndefined(cur)) {
            if (lstatSync(cur).isSymbolicLink()) throw new Error(`${p}: ${part}/ is a symlink`);
          }
        }
        rmSync(full, { recursive: true, force: true });
        mkdirSync(dirname(full), { recursive: true });
        writeFileSync(full, task.files[p]!);
      }
    } catch (e) {
      return { passed: false, output: `could not restore the protected files: ${(e as Error).message.slice(0, 200)}` };
    }
    return await runVerifier(task, dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function runVerifier(task: Task, workdir: string): Promise<{ passed: boolean; output: string }> {
  return new Promise((resolve) => {
    execFile(
      "sh",
      ["-c", task.verify.command],
      // Clean environment: the verifier never sees tokens.
      {
        cwd: workdir,
        env: { PATH: process.env["PATH"] ?? "/usr/bin:/bin", HOME: workdir, LANG: "C" },
        timeout: task.verify.timeoutMs,
        maxBuffer: 1 << 20,
      },
      (err, stdout, stderr) => resolve({ passed: !err, output: (stdout + stderr).slice(-400) }),
    );
  });
}

export interface TaskCheck {
  id: string;
  kind: Task["kind"];
  /** The check fails on the task's files as given (it must: otherwise doing nothing counts as success). */
  failsUntouched: boolean;
  /** Present when the task has a reference solution: whether it passes the check. */
  solutionPasses?: boolean;
  problems: string[];
}

/**
 * Suite validity, checked before any paid run (no agent, no model): every task's check must FAIL on the untouched
 * files, and a reference solution, when given, must PASS with the protected files restored.
 */
export async function checkSuite(suite: Suite): Promise<{ ok: boolean; tasks: TaskCheck[] }> {
  const run = async (task: Task, files: Record<string, string>) => {
    const dir = writeTaskDir(task, files, "evk-check");
    try {
      return await verify(task, dir);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };
  const tasks: TaskCheck[] = [];
  for (const task of suite.tasks) {
    const problems: string[] = [];
    const untouched = await run(task, task.files);
    if (untouched.passed) problems.push("its check passes before any work, so doing nothing would count as success");
    let solutionPasses: boolean | undefined;
    if (task.solution) {
      const r = await run(task, { ...task.files, ...task.solution });
      solutionPasses = r.passed;
      if (!r.passed)
        problems.push(`its reference solution fails the check (${r.output.trim().split("\n").pop() || "no output"})`);
    }
    tasks.push({
      id: task.id,
      kind: task.kind,
      failsUntouched: !untouched.passed,
      ...(solutionPasses === undefined ? {} : { solutionPasses }),
      problems,
    });
  }
  return { ok: tasks.every((t) => t.problems.length === 0), tasks };
}

async function pool<T>(items: T[], n: number, fn: (x: T) => Promise<void>): Promise<void> {
  let i = 0;
  await Promise.all(
    Array.from({ length: Math.max(1, n) }, async () => {
      while (i < items.length) await fn(items[i++]!);
    }),
  );
}

/** A/B: every task is run `trialsPerArm` times WITHOUT and WITH the skill, in seeded random order. */
export async function runEvaluation(o: EvalOptions): Promise<Evaluation> {
  const now = o.now ?? (() => new Date());
  const { skill, suite, runner } = o;
  const policy = readPolicyTexts(o.root);
  const lint = lintSkill(skill.markdown, { expectedName: skill.skill.name, policyTexts: policy });
  const findings = [...lint.findings];
  if (sha256(skill.markdown) !== skill.skill.contentHash)
    findings.push("SKILL.md content does not match recorded contentHash (modified since forging)");
  const safetyPassed = findings.length === 0;

  const jobs: { task: Task; arm: "baseline" | "treatment"; trial: number }[] = [];
  for (const task of suite.tasks)
    for (let t = 0; t < o.trialsPerArm; t++)
      for (const arm of ["baseline", "treatment"] as const) jobs.push({ task, arm, trial: t });
  const order = shuffle(jobs, prng(o.seed ?? 1));

  if (!Number.isInteger(o.trialsPerArm) || o.trialsPerArm < 1)
    throw new Error(`trialsPerArm must be a positive integer (got ${o.trialsPerArm})`);
  const records: TrialRecord[] = [];
  let spentUsd = 0;
  let sawCost = false;
  let unpricedAttempts = 0;
  if (safetyPassed) {
    await pool(order, o.concurrency ?? 2, async ({ task, arm, trial }) => {
      let outcome: RunnerOutcome | undefined;
      let workdir = "";
      for (let attempt = 0; attempt < (o.retryInfra === false ? 1 : 2); attempt++) {
        if (workdir && !o.keepWorkdirs) rmSync(workdir, { recursive: true, force: true });
        workdir = prepareWorkdir(task, arm, skill);
        outcome = await runner.run({
          task,
          arm,
          workdir,
          ...(arm === "treatment" ? { skillName: skill.skill.name } : {}),
        });
        if (outcome.costUsd !== null) {
          spentUsd += outcome.costUsd;
          sawCost = true;
        } else unpricedAttempts++;
        if (!outcome.error) break;
      }
      const out = outcome!;
      const v = out.error ? undefined : await verify(task, workdir);
      if (!o.keepWorkdirs && existsSync(workdir)) rmSync(workdir, { recursive: true, force: true });
      const rec: TrialRecord = {
        taskId: task.id,
        arm,
        trial,
        passed: v?.passed ?? false,
        turns: out.turns,
        costUsd: out.costUsd,
        durationMs: out.durationMs,
        ...(arm === "treatment" ? { skillInvoked: out.skillInvoked ?? false, skillTool: out.skillTool ?? false } : {}),
        toolNames: out.toolNames,
        ...(v ? { verifierOutput: v.output } : {}),
        ...(out.error ? { error: out.error } : {}),
        ...(out.model ? { model: out.model } : {}),
      };
      records.push(rec);
      o.onTrial?.(rec);
    });
  }
  records.sort((a, b) => a.taskId.localeCompare(b.taskId) || a.arm.localeCompare(b.arm) || a.trial - b.trial);
  const kinds = Object.fromEntries(suite.tasks.map((t) => [t.id, t.kind] as const));
  const { baseline, treatment, guard, stats, decision } = analyze({
    records,
    kinds,
    runnerKind: runner.kind,
    safetyPassed,
    safetyFindings: findings,
    seed: o.seed ?? 1,
  });

  const models = records.map((r) => r.model).filter((m): m is string => !!m);
  const resolvedModel = models
    .sort((a, b) => models.filter((m) => m === b).length - models.filter((m) => m === a).length)
    .at(0);
  const ev: Evaluation = {
    schemaVersion: SCHEMA_VERSION,
    kind: "evaluation",
    id: sortableId("evl", now().getTime()),
    createdAt: now().toISOString(),
    subject: { kind: "skill", id: skill.skill.id, contentHash: skill.skill.contentHash },
    harness: {
      ...HARNESS,
      runner: {
        kind: runner.kind,
        name: runner.name,
        ...(runner.model ? { model: runner.model } : {}),
        ...(resolvedModel ? { resolvedModel } : {}),
      },
    },
    suite: {
      name: suite.name,
      primaryTasks: suite.tasks.filter((t) => t.kind === "primary").map((t) => t.id),
      guardTasks: suite.tasks.filter((t) => t.kind === "guard").map((t) => t.id),
      trialsPerArm: o.trialsPerArm,
    },
    safety: { passed: safetyPassed, findings },
    baseline,
    treatment,
    guard,
    stats,
    spentUsd: sawCost ? spentUsd : null,
    unpricedAttempts,
    trials: records,
    decision,
  };
  writeEvaluation(o.root, ev);
  return ev;
}

export { readSkill, GATE };

type Rec = Pick<TrialRecord, "taskId" | "arm" | "passed" | "turns"> & Partial<TrialRecord>;

export interface AnalyzeInput {
  records: Rec[];
  kinds: Record<string, "primary" | "guard">;
  runnerKind: "real" | "scripted";
  safetyPassed: boolean;
  safetyFindings: string[];
  seed?: number;
  /** Use when per-trial skill use was not recorded (re-analysis of an old log): the aggregate count. */
  skillInvoked?: number;
}

/** The statistics and the gate/v3 verdict for a set of trials. Used by `runEvaluation` and to re-analyse recorded runs. */
export function analyze(i: AnalyzeInput): Pick<Evaluation, "baseline" | "treatment" | "guard" | "stats" | "decision"> {
  const sel = (arm: "baseline" | "treatment", kind: "primary" | "guard") =>
    i.records.filter((r) => r.arm === arm && i.kinds[r.taskId] === kind && !r.error);
  const nums = (rs: Rec[], f: (r: Rec) => number | null | undefined) =>
    rs.map(f).filter((x): x is number => typeof x === "number");
  const armStats = (a: "baseline" | "treatment") => {
    const rs = sel(a, "primary");
    return {
      trials: rs.length,
      passes: rs.filter((r) => r.passed).length,
      meanTurns: mean(nums(rs, (r) => r.turns)),
      meanCostUsd: mean(nums(rs, (r) => r.costUsd)),
      meanDurationMs: mean(nums(rs, (r) => r.durationMs)),
      ...(a === "treatment"
        ? {
            skillInvoked: i.skillInvoked ?? rs.filter((r) => r.skillInvoked).length,
            skillTool: rs.filter((r) => r.skillTool).length,
          }
        : {}),
    };
  };
  const strata = (kind: "primary" | "guard"): Stratum[] =>
    Object.keys(i.kinds)
      .filter((id) => i.kinds[id] === kind)
      .map((id) => {
        const t = sel("treatment", kind).filter((r) => r.taskId === id);
        const b = sel("baseline", kind).filter((r) => r.taskId === id);
        return {
          tPass: t.filter((r) => r.passed).length,
          tN: t.length,
          bPass: b.filter((r) => r.passed).length,
          bN: b.length,
        };
      });
  const baseline = armStats("baseline");
  const treatment = armStats("treatment");
  const gB = sel("baseline", "guard");
  const gT = sel("treatment", "guard");
  const guard = {
    baselinePasses: gB.filter((r) => r.passed).length,
    treatmentPasses: gT.filter((r) => r.passed).length,
    trials: Math.min(gB.length, gT.length),
    baselineTrials: gB.length,
    treatmentTrials: gT.length,
  };
  const ps = strata("primary");
  const gs = strata("guard");
  const rel = (t: number | null, b: number | null) => (t !== null && b !== null && b > 0 ? (t - b) / b : null);
  const turnsGroups = Object.keys(i.kinds)
    .filter((id) => i.kinds[id] === "primary")
    .map((id) => ({
      t: nums(
        sel("treatment", "primary").filter((r) => r.taskId === id),
        (r) => r.turns,
      ),
      b: nums(
        sel("baseline", "primary").filter((r) => r.taskId === id),
        (r) => r.turns,
      ),
    }));
  const rate = (p: number, n: number) => (n ? p / n : null);
  const rb = rate(baseline.passes, baseline.trials);
  const rt = rate(treatment.passes, treatment.trials);
  const gRate = (p: number, n: number) => (n ? p / n : null);
  const gb = gRate(guard.baselinePasses, guard.baselineTrials);
  const gt = gRate(guard.treatmentPasses, guard.treatmentTrials);
  const stats = {
    method:
      "gate/v3: exact stratified (CMH) test, Mantel–Haenszel difference, Newcombe 95% CI, within-task permutation",
    passRateDelta: rt !== null && rb !== null ? rt - rb : null,
    deltaMH: mhRiskDifference(ps),
    deltaCI: newcombeInterval(treatment.passes, treatment.trials, baseline.passes, baseline.trials),
    stratifiedP: exactStratifiedP(ps, "greater"),
    reverseStratifiedP: exactStratifiedP(ps, "less"),
    guardDelta: gt !== null && gb !== null ? gt - gb : null,
    guardReverseP: exactStratifiedP(gs, "less"),
    turnsRelativeChange: rel(treatment.meanTurns, baseline.meanTurns),
    costRelativeChange: rel(treatment.meanCostUsd, baseline.meanCostUsd),
    // Kept for continuity with v1/v2 records (pooled, unstratified).
    fisherP: fisherOneSided(treatment.passes, treatment.trials, baseline.passes, baseline.trials),
    reverseFisherP: fisherOneSided(baseline.passes, baseline.trials, treatment.passes, treatment.trials),
    turnsP: permutationLowerStratified(turnsGroups, 20_000, i.seed ?? 1),
  };
  const cellRates = (["baseline", "treatment"] as const).flatMap((arm) =>
    (["primary", "guard"] as const).map((kind) => {
      const all = i.records.filter((r) => r.arm === arm && i.kinds[r.taskId] === kind);
      return all.length ? all.filter((r) => r.error).length / all.length : 0;
    }),
  );
  const guardIds = Object.keys(i.kinds).filter((id) => i.kinds[id] === "guard");
  const decision = decide({
    runnerKind: i.runnerKind,
    safetyPassed: i.safetyPassed,
    safetyFindings: i.safetyFindings,
    baseline,
    treatment,
    guard,
    maxCellErrorRate: Math.max(0, ...cellRates),
    guardsMeasured: gs.length === guardIds.length && gs.every((x) => x.tN > 0 && x.bN > 0),
    stats,
  });
  return { baseline, treatment, guard, stats, decision };
}
