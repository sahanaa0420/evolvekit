import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { AGENTLEARN_DIR } from "@evolvekit/protocol";
import { Store, listEvaluations, listPromotions, listSkills } from "@evolvekit/store";
import { createProvider } from "@evolvekit/providers";
import { forgeSkills } from "@evolvekit/skillforge";
import {
  ClaudeAgentRunner,
  loadSuite,
  roughCostPerRunUsd,
  runEvaluation,
  simulatePower,
  checkSuite,
} from "@evolvekit/evaluate";
import { PromotionError, applyEvaluation, demote, demoteDecayed, review, trust } from "@evolvekit/promote";
import {
  disableInjection,
  enableInjection,
  injectionEnabled,
  installSkills,
  readManifest,
  uninstallSkills,
  REUSE_HOSTS,
  type ReuseHost,
} from "@evolvekit/reuse";
import {
  BundleError,
  exportBundle,
  importBundle,
  readBundleFile,
  setPrivacy,
  writeBundle,
} from "@evolvekit/portability";

import { assertHumanName } from "@evolvekit/org";

export type Values = Record<string, string | boolean | (string | boolean)[] | undefined>;

export interface CmdCtx {
  cmd: string;
  positionals: string[];
  values: Values;
  out: (s: string) => void;
  err: (s: string) => void;
  cwd: string;
  root: () => string;
}

const str = (v: Values[string]): string | undefined => (typeof v === "string" ? v : undefined);
const num = (v: Values[string], dflt: number): number => {
  const n = Number(str(v));
  return Number.isFinite(n) && str(v) !== undefined ? n : dflt;
};

export class CommandError extends Error {}

const need = (ctx: CmdCtx, i: number, what: string): string => {
  const v = ctx.positionals[i];
  if (!v) throw new CommandError(`Missing ${what}. Usage: evolve ${ctx.cmd} <${what}>`);
  return v;
};

/** Returns an exit code if it handled the command, otherwise undefined. */
export async function learnCommand(ctx: CmdCtx): Promise<number | undefined> {
  const { cmd, values, out } = ctx;
  const json = values["json"] === true;
  try {
    switch (cmd) {
      case "forge": {
        const store = Store.open(ctx.root());
        try {
          let provider;
          try {
            provider = str(values["provider"]) ? createProvider(str(values["provider"])!) : undefined;
          } catch (e) {
            throw new CommandError(e instanceof Error ? e.message : String(e));
          }
          const r = await forgeSkills(store, provider ? { provider } : {});
          if (json) out(JSON.stringify(r));
          else {
            if (!r.length) out("No eligible lessons. Run `evolve reflect` first.");
            for (const e of r) {
              out(`${e.action.padEnd(16)} ${e.name}  (${e.lessons} lesson(s))`);
              for (const n of e.notes) out(`    - ${n}`);
            }
          }
          return r.some((e) => e.action === "rejected-by-lint") ? 3 : 0;
        } finally {
          store.close();
        }
      }
      case "skills": {
        const ss = listSkills(ctx.root());
        if (json)
          out(
            JSON.stringify(
              ss.map((s) => s.skill),
              null,
              2,
            ),
          );
        else {
          if (!ss.length) out("No skills yet. Run `evolve forge`.");
          for (const s of ss)
            out(
              `${s.skill.name}  [${s.skill.validation.status}] trust=${s.skill.trust} privacy=${s.skill.privacy} lessons=${s.skill.lessonIds.length}\n    ${s.skill.description}`,
            );
        }
        return 0;
      }
      case "eval": {
        const root = ctx.root();
        const ref = need(ctx, 0, "skill");
        const skill = listSkills(root).find((s) => s.skill.name === ref || s.skill.id === ref);
        if (!skill) throw new CommandError(`No skill "${ref}".`);
        const suitePath = resolve(
          ctx.cwd,
          str(values["suite"]) ?? join(root, AGENTLEARN_DIR, "suites", "default.json"),
        );
        if (!existsSync(suitePath)) throw new CommandError(`Suite not found: ${suitePath} (use --suite <file>)`);
        const suite = loadSuite(suitePath);
        const runnerName = str(values["runner"]) ?? "claude";
        if (runnerName !== "claude") throw new CommandError(`Unknown runner "${runnerName}" (available: claude)`);
        const model = str(values["model"]);
        const budget = num(values["max-budget-usd"], 1);
        const trials = num(values["trials"], 6);
        if (!(budget > 0)) throw new CommandError(`--max-budget-usd must be greater than 0 (got ${budget}).`);
        if (!Number.isInteger(trials) || trials < 1 || trials > 1000)
          throw new CommandError(`--trials must be a whole number from 1 to 1000 (got ${trials}).`);
        const perRun = num(values["cost-per-run"], roughCostPerRunUsd(model));
        const primaries = suite.tasks.filter((t) => t.kind === "primary").length;
        // The suite check runs the suite's own shell commands (no agent, no model), so only with consent:
        // --check-suite asks for it, and --yes (which runs those commands in every trial anyway) implies it.
        const suiteCheck = async (): Promise<{ ok: boolean; text: string }> => {
          const check = await checkSuite(suite);
          if (!check.ok)
            return {
              ok: false,
              text: check.tasks.flatMap((t) => t.problems.map((p) => `  ${t.id}: ${p}`)).join("\n"),
            };
          const solved = check.tasks.filter((t) => t.solutionPasses).length;
          return {
            ok: true,
            text:
              `Suite check: all ${check.tasks.length} task checks fail before any work` +
              (solved ? `; ${solved} reference solution(s) pass.` : " (no reference solutions given)."),
          };
        };
        const reportCheck = async (): Promise<number> => {
          const r = await suiteCheck();
          out(r.ok ? r.text : `Suite check FAILED (fix these before any paid run):\n${r.text}`);
          return r.ok ? 0 : 1;
        };
        if (values["plan"] === true) {
          const baseRate = num(values["baseline-rate"], 0.5);
          const effect = num(values["effect"], 0.3);
          out(
            `Suite "${suite.name}": ${primaries} primary task(s), ${suite.tasks.length - primaries} guard task(s). ` +
              `Assumed: baseline pass rate ${baseRate}, true improvement +${effect}, about $${perRun}/session (${model ?? "default model"}).`,
          );
          out("  trials/arm  runs  power  est. cost");
          for (const n of [6, 10, 15, 20, 30]) {
            const runs = suite.tasks.length * n * 2;
            const power = simulatePower({ tasks: primaries, trialsPerArm: n, baseRate, effect, reps: 4000, seed: 1 });
            out(
              `  ${String(n).padStart(10)}  ${String(runs).padStart(4)}  ${power.toFixed(2).padStart(5)}  $${(runs * perRun).toFixed(2)}`,
            );
          }
          out(
            "Power = the chance gate/v3 promotes a skill that truly has this improvement. Choose --trials with power ≥ 0.8.",
          );
          if (values["check-suite"] === true) return reportCheck();
          out(
            "Suite check: not run (it executes the suite's check commands). Add --check-suite; it also runs automatically before a paid run.",
          );
          return 0;
        }
        if (values["check-suite"] === true && values["yes"] !== true) return reportCheck();
        const runs = suite.tasks.length * trials * 2;
        if (values["yes"] !== true)
          throw new CommandError(
            `This runs ${runs} real agent sessions with ${model ?? "your default Claude model"} ` +
              `(rough estimate $${(runs * perRun).toFixed(2)}; each session is capped at $${budget} and an infra error is retried once, so at most $${(2 * runs * budget).toFixed(2)}). ` +
              `Re-run with --yes to proceed, or add --plan to see statistical power and cost first.`,
          );
        const valid = await suiteCheck();
        if (!valid.ok) throw new CommandError(`The suite is not valid, so nothing was run:\n${valid.text}`);
        const runner = new ClaudeAgentRunner({ ...(model ? { model } : {}), maxBudgetUsd: budget });
        out(
          `Evaluating ${skill.skill.name} on suite "${suite.name}" (${suite.tasks.length} tasks × ${trials} trials × 2 arms) with ${runner.name}${model ? ` / ${model}` : ""}…`,
        );
        const ev = await runEvaluation({
          root,
          skill,
          suite,
          runner,
          trialsPerArm: trials,
          concurrency: num(values["concurrency"], 2),
          seed: num(values["seed"], 1),
          onTrial: (t) =>
            out(
              `  ${t.arm.padEnd(9)} ${t.taskId} #${t.trial} ${t.error ? "ERROR " + t.error : t.passed ? "pass" : "FAIL"} turns=${t.turns ?? "?"}`,
            ),
        });
        out(formatEvaluation(ev));
        if (json) out(JSON.stringify(ev));
        return 0;
      }
      case "evaluations": {
        const evs = listEvaluations(ctx.root());
        if (json) out(JSON.stringify(evs));
        else
          for (const e of evs)
            out(`${e.id}  ${e.createdAt}  ${e.subject.id}  ${e.harness.runner.kind}  ${e.decision.verdict}`);
        return 0;
      }
      case "promote": {
        const r = applyEvaluation(ctx.root(), need(ctx, 0, "skill"), str(values["evaluation"]));
        out(`${r.skill}: ${r.verdict} → ${r.changed ? `${r.from} → ${r.to}` : `no change (${r.from})`}`);
        for (const x of r.reasons) out(`  - ${x}`);
        if (r.changed && (r.to === "rejected" || r.to === "deprecated")) withdraw(ctx.root(), [r.skill], out);
        return 0;
      }
      case "review":
      case "trust": {
        const by0 = str(values["by"]);
        if (!by0) throw new CommandError(`\`evolve ${cmd}\` is a human decision: pass --by <your name>.`);
        const by = assertHumanName(by0);
        const ref = need(ctx, 0, "skill");
        const note = str(values["note"]);
        const s = (cmd === "review" ? review : trust)(ctx.root(), ref, by, note);
        out(`${s.skill.name}: trust=${s.skill.trust} (by ${by})`);
        return 0;
      }
      case "demote": {
        const r = demote(ctx.root(), need(ctx, 0, "skill"), `human:${str(values["by"]) ?? "unknown"}`, [
          str(values["reason"]) ?? "manual demotion",
        ]);
        out(r.changed ? `${r.skill}: ${r.from} → ${r.to}` : r.reasons.join("; "));
        if (r.changed) withdraw(ctx.root(), [r.skill], out);
        return 0;
      }
      case "decay": {
        const store = Store.open(ctx.root());
        try {
          const r = demoteDecayed(store, num(values["min-weight"], 0.15));
          out(r.length ? r.map((x) => `${x.skill}: ${x.from} → ${x.to}`).join("\n") : "No skills demoted.");
          if (r.length)
            withdraw(
              ctx.root(),
              r.map((x) => x.skill),
              out,
            );
          return 0;
        } finally {
          store.close();
        }
      }
      case "history": {
        const ps = listPromotions(ctx.root());
        if (json) out(JSON.stringify(ps));
        else if (!ps.length) out("No promotions recorded.");
        for (const p of ps)
          out(
            `${p.ts}  ${p.subject.id}  ${p.field}: ${p.from} → ${p.to}  by ${p.actor}${p.evaluationId ? `  (${p.evaluationId})` : ""}`,
          );
        return 0;
      }
      case "reuse": {
        const root = ctx.root();
        const sub = ctx.positionals[0];
        if (sub === "install") {
          const names = ctx.positionals.slice(1);
          const skipped = new Map<string, string>();
          for (const host of reuseHosts(values["host"])) {
            const r = installSkills(root, {
              ...(names.length ? { names } : {}),
              includeCandidates: values["include-candidates"] === true,
              host,
            });
            out(
              `${hostDir(host)}  installed: ${r.installed.join(", ") || "-"}  updated: ${r.updated.join(", ") || "-"}  removed: ${r.removed.join(", ") || "-"}`,
            );
            for (const s of r.skipped) if (s.reason !== "not requested") skipped.set(s.name, s.reason);
          }
          for (const [name, reason] of skipped) out(`skipped ${name}: ${reason}`);
          return 0;
        }
        if (sub === "uninstall") {
          for (const host of reuseHosts(values["host"])) {
            const r = uninstallSkills(root, { host });
            out(
              `${hostDir(host)}  removed: ${r.removed.join(", ") || "-"}${r.kept.length ? `  kept (edited by you): ${r.kept.join(", ")}` : ""}`,
            );
          }
          return 0;
        }
        if (sub === "inject") {
          const mode = ctx.positionals[1];
          if (mode === "on")
            out(
              `SessionStart injection enabled (cap ${enableInjection(root).maxChars} chars). Undo: evolve reuse inject off`,
            );
          else if (mode === "off")
            out(disableInjection(root) ? "SessionStart injection disabled." : "Injection was not enabled.");
          else throw new CommandError("Usage: evolve reuse inject on|off");
          return 0;
        }
        if (sub === "status" || sub === undefined) {
          for (const host of REUSE_HOSTS)
            out(
              `${hostDir(host)}: ${
                readManifest(root, host)
                  ?.entries.map((e) => e.name)
                  .join(", ") || "-"
              }`,
            );
          out(`injection: ${injectionEnabled(root) ? "on" : "off"}`);
          return 0;
        }
        throw new CommandError(
          "Usage: evolve reuse install [skill…] [--include-candidates] | uninstall | inject on|off | status",
        );
      }
      case "share": {
        const level = str(values["privacy"]);
        if (level !== "private" && level !== "team" && level !== "public")
          throw new CommandError("Usage: evolve share <lesson|skill> --privacy private|team|public");
        const store = Store.open(ctx.root());
        try {
          out(`${setPrivacy(store, need(ctx, 0, "lesson|skill"), level)} is now ${level}.`);
          return 0;
        } finally {
          store.close();
        }
      }
      case "export": {
        const aud = str(values["audience"]) ?? "self";
        if (aud !== "self" && aud !== "team" && aud !== "public")
          throw new CommandError("--audience must be self, team or public");
        const store = Store.open(ctx.root());
        try {
          const r = exportBundle(store, { audience: aud, ...(str(values["org"]) ? { org: str(values["org"])! } : {}) });
          const file = resolve(ctx.cwd, str(values["out"]) ?? `${store.manifest.project.name}.agentlearn.json`);
          writeBundle(file, r.bundle);
          out(`Exported ${r.lessons} lesson(s), ${r.skills} skill(s) for audience "${aud}" → ${file}`);
          for (const o of r.omitted) out(`  omitted ${o.kind} ${o.id}: ${o.reason}`);
          return 0;
        } finally {
          store.close();
        }
      }
      case "import": {
        const file = resolve(ctx.cwd, need(ctx, 0, "bundle-file"));
        const store = Store.open(ctx.root());
        try {
          const r = importBundle(store, readBundleFile(file), {
            ...(str(values["from"]) ? { from: str(values["from"])! } : {}),
            dryRun: values["dry-run"] === true,
          });
          out(
            `${values["dry-run"] === true ? "[dry run] " : ""}bundle ${r.bundleId}\nlessons imported: ${r.lessons.imported.length}, skipped: ${r.lessons.skipped.length}\nskills imported:  ${r.skills.imported.join(", ") || "0"}, skipped: ${r.skills.skipped.length}`,
          );
          for (const s of r.lessons.skipped) out(`  skipped lesson ${s.id}: ${s.reason}`);
          for (const s of r.skills.skipped) out(`  skipped skill ${s.name}: ${s.reason}`);
          out("Imported artifacts are untrusted candidates: evaluate them here before reuse.");
          return 0;
        } finally {
          store.close();
        }
      }
      default:
        return undefined;
    }
  } catch (err) {
    if (err instanceof CommandError || err instanceof PromotionError || err instanceof BundleError) {
      ctx.err(err.message);
      return 2;
    }
    throw err;
  }
}

import type { Evaluation } from "@evolvekit/protocol";

/** `--host claude|agents|all` (default all): where reuse installs skills. */
function reuseHosts(v: unknown): ReuseHost[] {
  if (v === undefined || v === "all") return [...REUSE_HOSTS];
  if (v === "claude" || v === "agents") return [v];
  throw new CommandError(`Unknown --host "${String(v)}" (claude, agents or all).`);
}
const hostDir = (h: ReuseHost) => (h === "claude" ? ".claude/skills" : ".agents/skills");

/** A skill that lost its validation must stop being loaded by every agent it was installed for. */
function withdraw(root: string, names: string[], out: (s: string) => void): void {
  for (const host of REUSE_HOSTS) {
    const r = uninstallSkills(root, { host, names });
    if (r.removed.length) out(`  uninstalled from ${hostDir(host)}: ${r.removed.join(", ")}`);
    if (r.kept.length) out(`  left in ${hostDir(host)} (edited by you, remove it yourself): ${r.kept.join(", ")}`);
  }
}

export function formatEvaluation(ev: Evaluation): string {
  const f = (x: number | null | undefined, d = 3) => (x === null || x === undefined ? "n/a" : x.toFixed(d));
  const p = (x: number | null | undefined) =>
    x === null || x === undefined ? "n/a" : x !== 0 && x < 0.0001 ? x.toExponential(1) : x.toFixed(4);
  const rate = (a: { passes: number; trials: number }) => `${a.passes}/${a.trials}`;
  return [
    `evaluation ${ev.id}  runner=${ev.harness.runner.kind}:${ev.harness.runner.name}${ev.harness.runner.model ? "/" + ev.harness.runner.model : ""}`,
    `  baseline  pass ${rate(ev.baseline)}  mean turns ${f(ev.baseline.meanTurns, 1)}  mean cost $${f(ev.baseline.meanCostUsd, 4)}`,
    `  treatment pass ${rate(ev.treatment)}  mean turns ${f(ev.treatment.meanTurns, 1)}  mean cost $${f(ev.treatment.meanCostUsd, 4)}  skill consulted ${ev.treatment.skillInvoked ?? 0}/${ev.treatment.trials}${ev.treatment.skillTool === undefined ? "" : ` (Skill tool ${ev.treatment.skillTool})`}`,
    `  guard     baseline ${ev.guard.baselinePasses}/${ev.guard.baselineTrials ?? ev.guard.trials}  treatment ${ev.guard.treatmentPasses}/${ev.guard.treatmentTrials ?? ev.guard.trials}`,
    ev.stats.deltaMH === undefined
      ? `  pass-rate delta ${f(ev.stats.passRateDelta)}  Fisher p=${f(ev.stats.fisherP, 4)}  turns change ${f(ev.stats.turnsRelativeChange)} (p=${f(ev.stats.turnsP, 4)})`
      : `  pass-rate difference ${f(ev.stats.deltaMH)}${ev.stats.deltaCI ? ` (95% CI ${f(ev.stats.deltaCI[0])} to ${f(ev.stats.deltaCI[1])})` : ""}  exact stratified p=${p(ev.stats.stratifiedP)}  turns change ${f(ev.stats.turnsRelativeChange)} (p=${p(ev.stats.turnsP)})`,
    ...(typeof ev.spentUsd === "number"
      ? [
          `  spent $${ev.spentUsd.toFixed(4)} in total (all attempts)${ev.unpricedAttempts ? `, plus ${ev.unpricedAttempts} attempt(s) whose cost was not reported` : ""}`,
        ]
      : []),
    `  VERDICT: ${ev.decision.verdict.toUpperCase()}`,
    ...ev.decision.reasons.map((r) => `    - ${r}`),
  ].join("\n");
}
