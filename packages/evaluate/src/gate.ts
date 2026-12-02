import type { Evaluation } from "@evolvekit/protocol";
import { exactStratifiedP, mhRiskDifference, prng, type Stratum } from "./stats.js";

/** The decision rule is fixed in code BEFORE any real evaluation is run, and recorded verbatim in every Evaluation. */
export const GATE = {
  alpha: 0.05,
  minPassDelta: 0.15,
  minTurnsReduction: 0.25,
  maxCostIncrease: 0.1,
  minInvocationRate: 0.5,
  maxErrorRate: 0.1,
  minTrialsPerArm: 6,
  /** gate/v3: largest tolerated drop in guard pass rate before holding. */
  maxGuardDrop: 0.1,
} as const;

/**
 * gate/v1 (kept verbatim: evaluations recorded under it keep this text). Attribution (5) counted only use of the Skill tool.
 * Exploratory run B1 (docs/evidence/e2e/run2-owner-header-v1gate) showed the agent often consults an installed skill by
 * reading its file directly (baseline 0/18, treatment 18/18, Skill tool in only 5/18), so gate/v1 held a clearly
 * skill-caused improvement. gate/v2 changes ONLY (5), and was fixed before the confirmatory run B2 (new seed).
 */
export const PROMOTION_RULE_V1 =
  `gate/v1: PROMOTE only if ALL hold: (1) runner is real (scripted runners never promote); (2) safety lint passed; ` +
  `(3) ≥${GATE.minTrialsPerArm} completed primary trials per arm and infra-error rate ≤${GATE.maxErrorRate * 100}%; ` +
  `(4) no guard regression (treatment guard passes ≥ baseline guard passes); ` +
  `(5) skill was invoked in ≥${GATE.minInvocationRate * 100}% of treatment primary trials (attribution); ` +
  `(6) EITHER quality: pass-rate delta ≥ +${GATE.minPassDelta} with one-sided Fisher p < ${GATE.alpha}, ` +
  `OR efficiency: delta ≥ 0, mean turns reduced ≥${GATE.minTurnsReduction * 100}% with one-sided permutation p < ${GATE.alpha}, ` +
  `and cost not up more than ${GATE.maxCostIncrease * 100}%. ` +
  `REJECT if safety fails, guard regresses, or treatment is significantly WORSE (reverse Fisher p < ${GATE.alpha}). Otherwise HOLD.`;

export const PROMOTION_RULE_V2 =
  `gate/v2: PROMOTE only if ALL hold: (1) runner is real (scripted runners never promote); (2) safety lint passed; ` +
  `(3) ≥${GATE.minTrialsPerArm} completed primary trials per arm and infra-error rate ≤${GATE.maxErrorRate * 100}%; ` +
  `(4) no guard regression (treatment guard passes ≥ baseline guard passes); ` +
  `(5) skill was consulted (Skill tool, or its installed SKILL.md read directly) in ≥${GATE.minInvocationRate * 100}% of treatment primary trials (attribution); ` +
  `(6) EITHER quality: pass-rate delta ≥ +${GATE.minPassDelta} with one-sided Fisher p < ${GATE.alpha}, ` +
  `OR efficiency: delta ≥ 0, mean turns reduced ≥${GATE.minTurnsReduction * 100}% with one-sided permutation p < ${GATE.alpha}, ` +
  `and cost not up more than ${GATE.maxCostIncrease * 100}%. ` +
  `REJECT if safety fails, guard regresses, or treatment is significantly WORSE (reverse Fisher p < ${GATE.alpha}). Otherwise HOLD.`;

/**
 * gate/v3 fixes what v1/v2 got wrong statistically (see docs/method.md): trials are compared WITHIN each task
 * (exact stratified test instead of pooled Fisher), guards are compared as rates and only a significant drop
 * rejects (v2 rejected any one-trial wobble, ~29% of the time with identical arms), the two promotion routes
 * share alpha (Bonferroni), and every verdict carries the effect size with a 95% interval.
 */
export const PROMOTION_RULE_V3 =
  `gate/v3: per-task stratified analysis. PROMOTE only if ALL hold: (1) runner is real; (2) safety lint passed; ` +
  `(3) ≥${GATE.minTrialsPerArm} completed primary trials in the smaller arm, infra-error rate ≤${GATE.maxErrorRate * 100}% in every arm for primary and guard tasks, and every guard task measured in both arms; ` +
  `(4) guard pass rate not lower by more than ${GATE.maxGuardDrop}; ` +
  `(5) skill consulted in ≥${GATE.minInvocationRate * 100}% of treatment primary trials; ` +
  `(6) EITHER quality: Mantel–Haenszel pass-rate difference ≥ +${GATE.minPassDelta} and exact stratified (CMH) one-sided p < ${GATE.alpha / 2}, ` +
  `OR efficiency: difference ≥ 0, mean turns reduced ≥${GATE.minTurnsReduction * 100}% with a within-task permutation p < ${GATE.alpha / 2}, ` +
  `and cost not up more than ${GATE.maxCostIncrease * 100}% (alpha ${GATE.alpha} split across the two routes). ` +
  `REJECT if safety fails, or the guard or primary tasks are significantly WORSE (exact stratified p < ${GATE.alpha}). Otherwise HOLD. ` +
  `The difference is reported with a 95% Newcombe hybrid-score interval.`;

export interface GateInput {
  runnerKind: "real" | "scripted";
  safetyPassed: boolean;
  safetyFindings: string[];
  baseline: { trials: number; passes: number };
  treatment: { trials: number; passes: number; skillInvoked?: number };
  guard: { baselinePasses: number; baselineTrials: number; treatmentPasses: number; treatmentTrials: number };
  /** Highest infra-error rate over the four (arm × primary/guard) cells, so errors in one cell cannot be diluted. */
  maxCellErrorRate: number;
  /** False when the suite has guard tasks but some guard task lacks completed trials in an arm. */
  guardsMeasured: boolean;
  stats: {
    deltaMH: number | null;
    /** Pooled (unstratified) difference: the quantity `deltaCI` is an interval for. */
    passRateDelta?: number | null;
    deltaCI: [number, number] | null;
    stratifiedP: number | null;
    reverseStratifiedP: number | null;
    guardDelta: number | null;
    guardReverseP: number | null;
    turnsRelativeChange: number | null;
    turnsP: number | null;
    costRelativeChange: number | null;
  };
}

/** Thresholds are compared with a tolerance so floating point (0.15 → 0.14999999999999997) cannot flip a verdict. */
const EPS = 1e-9;
const below = (p: number, alpha: number) => p < alpha - EPS;

export function decide(i: GateInput): Evaluation["decision"] {
  const reasons: string[] = [];
  const rule = PROMOTION_RULE_V3;
  const s = i.stats;
  const g = i.guard;
  const guardText = `${g.treatmentPasses}/${g.treatmentTrials} with skill vs ${g.baselinePasses}/${g.baselineTrials} without`;
  if (!i.safetyPassed) return { verdict: "reject", rule, reasons: ["safety lint failed", ...i.safetyFindings] };
  if (s.guardReverseP !== null && below(s.guardReverseP, GATE.alpha))
    return {
      verdict: "reject",
      rule,
      reasons: [`guard regression: ${guardText} (exact stratified p=${fmt(s.guardReverseP)})`],
    };
  if (s.reverseStratifiedP !== null && below(s.reverseStratifiedP, GATE.alpha))
    return {
      verdict: "reject",
      rule,
      reasons: [`treatment significantly worse (exact stratified p=${fmt(s.reverseStratifiedP)})`],
    };

  const hold = (r: string) => reasons.push(r);
  if (i.runnerKind !== "real") hold("runner is scripted: scripted evaluations can never promote");
  const minN = Math.min(i.baseline.trials, i.treatment.trials);
  if (minN < GATE.minTrialsPerArm) hold(`only ${minN} completed trials in the smaller arm (< ${GATE.minTrialsPerArm})`);
  if (i.maxCellErrorRate > GATE.maxErrorRate)
    hold(`infra error rate ${(i.maxCellErrorRate * 100).toFixed(0)}% in one arm > ${GATE.maxErrorRate * 100}%`);
  if (!i.guardsMeasured)
    hold("guard tasks were not measured in both arms (errored trials): cannot rule out a regression");
  if (s.guardDelta !== null && s.guardDelta < -GATE.maxGuardDrop - EPS)
    hold(`possible guard regression: ${guardText} (not significant; run more trials)`);
  const invRate = i.treatment.trials ? (i.treatment.skillInvoked ?? 0) / i.treatment.trials : 0;
  if (invRate < GATE.minInvocationRate)
    hold(
      `skill consulted in only ${(invRate * 100).toFixed(0)}% of treatment trials (< ${GATE.minInvocationRate * 100}%): improvement could not be attributed to it`,
    );

  const a2 = GATE.alpha / 2;
  const quality =
    s.deltaMH !== null && s.deltaMH >= GATE.minPassDelta - EPS && s.stratifiedP !== null && below(s.stratifiedP, a2);
  const efficiency =
    s.deltaMH !== null &&
    s.deltaMH >= -EPS &&
    s.turnsRelativeChange !== null &&
    s.turnsRelativeChange <= -GATE.minTurnsReduction + EPS &&
    s.turnsP !== null &&
    below(s.turnsP, a2) &&
    // fail closed: an efficiency win must be shown not to cost more
    s.costRelativeChange !== null &&
    s.costRelativeChange <= GATE.maxCostIncrease + EPS;
  const ci = s.deltaCI ? `95% CI [${s.deltaCI[0].toFixed(3)}, ${s.deltaCI[1].toFixed(3)}]` : "";
  // The interval is Newcombe's for the pooled difference; with balanced arms that equals the stratified estimate.
  const pooledDiffers = s.passRateDelta != null && s.deltaMH !== null && Math.abs(s.passRateDelta - s.deltaMH) > 0.005;
  const effect = `pass-rate difference ${fmt(s.deltaMH)}${
    ci ? (pooledDiffers ? ` (pooled ${fmt(s.passRateDelta!)}, ${ci})` : ` (${ci})`) : ""
  }`;
  if (!quality && !efficiency)
    hold(
      `no significant benefit: ${effect}, exact stratified p=${fmt(s.stratifiedP)}; turns change ${fmt(s.turnsRelativeChange)} (permutation p=${fmt(s.turnsP)})`,
    );
  if (reasons.length) return { verdict: "hold", rule, reasons };
  return {
    verdict: "promote",
    rule,
    reasons: [
      quality
        ? `quality: ${effect}, exact stratified p=${fmt(s.stratifiedP)}`
        : `efficiency: turns ${fmt(s.turnsRelativeChange)}, permutation p=${fmt(s.turnsP)}, ${effect}`,
      `guards held (${guardText})`,
      `skill consulted in ${(invRate * 100).toFixed(0)}% of treatment trials`,
    ],
  };
}

const fmt = (x: number | null): string =>
  x === null
    ? "n/a"
    : x !== 0 && Math.abs(x) < 0.001
      ? x.toExponential(1)
      : Math.abs(x) < 10
        ? x.toFixed(3)
        : x.toFixed(1);

/**
 * Monte-Carlo power of the gate/v3 QUALITY route for a planned evaluation: the chance that a skill which
 * truly raises every task's pass rate from `baseRate` by `effect` is promoted. Deterministic for a seed.
 */
export function simulatePower(o: {
  tasks: number;
  trialsPerArm: number;
  baseRate: number;
  effect: number;
  reps?: number;
  seed?: number;
}): number {
  const rnd = prng(o.seed ?? 1);
  const pT = Math.min(1, Math.max(0, o.baseRate + o.effect));
  const bin = (n: number, p: number) => {
    let k = 0;
    for (let j = 0; j < n; j++) if (rnd() < p) k++;
    return k;
  };
  const reps = o.reps ?? 2000;
  let hits = 0;
  for (let r = 0; r < reps; r++) {
    const strata: Stratum[] = Array.from({ length: o.tasks }, () => ({
      tPass: bin(o.trialsPerArm, pT),
      tN: o.trialsPerArm,
      bPass: bin(o.trialsPerArm, o.baseRate),
      bN: o.trialsPerArm,
    }));
    const d = mhRiskDifference(strata);
    const p = exactStratifiedP(strata, "greater");
    if (d !== null && d >= GATE.minPassDelta && p !== null && p < GATE.alpha / 2) hits++;
  }
  return hits / reps;
}
