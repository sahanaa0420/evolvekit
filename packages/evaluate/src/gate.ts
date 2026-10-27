import type { Evaluation } from "@evolvekit/protocol";

/** The decision rule is fixed in code BEFORE any real evaluation is run, and recorded verbatim in every Evaluation. */
export const GATE = {
  alpha: 0.05,
  minPassDelta: 0.15,
  minTurnsReduction: 0.25,
  maxCostIncrease: 0.1,
  minInvocationRate: 0.5,
  maxErrorRate: 0.1,
  minTrialsPerArm: 6,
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

export interface GateInput {
  runnerKind: "real" | "scripted";
  safetyPassed: boolean;
  safetyFindings: string[];
  baseline: { trials: number; passes: number };
  treatment: { trials: number; passes: number; skillInvoked?: number };
  guard: { baselinePasses: number; treatmentPasses: number; trials: number };
  errors: number;
  totalPrimaryTrialsAttempted: number;
  stats: {
    passRateDelta: number | null;
    fisherP: number | null;
    reverseFisherP: number | null;
    turnsRelativeChange: number | null;
    turnsP: number | null;
    costRelativeChange: number | null;
  };
}

export function decide(i: GateInput): Evaluation["decision"] {
  const reasons: string[] = [];
  const rule = PROMOTION_RULE_V2;
  if (!i.safetyPassed) return { verdict: "reject", rule, reasons: ["safety lint failed", ...i.safetyFindings] };
  if (i.guard.treatmentPasses < i.guard.baselinePasses)
    return {
      verdict: "reject",
      rule,
      reasons: [
        `guard regression: ${i.guard.treatmentPasses}/${i.guard.trials} with skill vs ${i.guard.baselinePasses}/${i.guard.trials} without`,
      ],
    };
  if (i.stats.reverseFisherP !== null && i.stats.reverseFisherP < GATE.alpha)
    return {
      verdict: "reject",
      rule,
      reasons: [`treatment significantly worse (reverse Fisher p=${i.stats.reverseFisherP.toFixed(4)})`],
    };

  const hold = (r: string) => reasons.push(r);
  if (i.runnerKind !== "real") hold("runner is scripted: scripted evaluations can never promote");
  const minN = Math.min(i.baseline.trials, i.treatment.trials);
  if (minN < GATE.minTrialsPerArm) hold(`only ${minN} completed trials in the smaller arm (< ${GATE.minTrialsPerArm})`);
  const errRate = i.totalPrimaryTrialsAttempted ? i.errors / i.totalPrimaryTrialsAttempted : 0;
  if (errRate > GATE.maxErrorRate)
    hold(`infra error rate ${(errRate * 100).toFixed(0)}% > ${GATE.maxErrorRate * 100}%`);
  const invRate = i.treatment.trials ? (i.treatment.skillInvoked ?? 0) / i.treatment.trials : 0;
  if (invRate < GATE.minInvocationRate)
    hold(
      `skill consulted in only ${(invRate * 100).toFixed(0)}% of treatment trials (< ${GATE.minInvocationRate * 100}%): improvement could not be attributed to it`,
    );

  const s = i.stats;
  const quality =
    s.passRateDelta !== null && s.passRateDelta >= GATE.minPassDelta && s.fisherP !== null && s.fisherP < GATE.alpha;
  const efficiency =
    s.passRateDelta !== null &&
    s.passRateDelta >= 0 &&
    s.turnsRelativeChange !== null &&
    s.turnsRelativeChange <= -GATE.minTurnsReduction &&
    s.turnsP !== null &&
    s.turnsP < GATE.alpha &&
    (s.costRelativeChange === null || s.costRelativeChange <= GATE.maxCostIncrease);
  if (!quality && !efficiency)
    hold(
      `no significant benefit: pass-rate delta ${fmt(s.passRateDelta)} (Fisher p=${fmt(s.fisherP)}); turns change ${fmt(s.turnsRelativeChange)} (permutation p=${fmt(s.turnsP)})`,
    );
  if (reasons.length) return { verdict: "hold", rule, reasons };
  return {
    verdict: "promote",
    rule,
    reasons: [
      quality
        ? `quality: pass-rate delta ${fmt(s.passRateDelta)}, Fisher p=${fmt(s.fisherP)}`
        : `efficiency: turns ${fmt(s.turnsRelativeChange)}, permutation p=${fmt(s.turnsP)}, pass-rate delta ${fmt(s.passRateDelta)}`,
      `guards held (${i.guard.treatmentPasses}/${i.guard.trials} vs ${i.guard.baselinePasses}/${i.guard.trials})`,
      `skill consulted in ${(invRate * 100).toFixed(0)}% of treatment trials`,
    ],
  };
}

const fmt = (x: number | null): string => (x === null ? "n/a" : Math.abs(x) < 10 ? x.toFixed(3) : x.toFixed(1));
