import { describe, expect, it } from "vitest";
import {
  exactStratifiedP,
  fisherOneSided,
  mhRiskDifference,
  newcombeInterval,
  permutationLowerStratified,
} from "./stats.js";
import { simulatePower } from "./gate.js";

describe("exact stratified (CMH) test", () => {
  it("one stratum equals fisherOneSided", () => {
    for (const [tp, tn, bp, bn] of [
      [5, 5, 0, 5],
      [3, 4, 1, 4],
      [17, 18, 0, 18],
      [4, 6, 3, 7],
    ] as const) {
      expect(exactStratifiedP([{ tPass: tp, tN: tn, bPass: bp, bN: bn }], "greater")).toBeCloseTo(
        fisherOneSided(tp, tn, bp, bn)!,
        12,
      );
      expect(exactStratifiedP([{ tPass: tp, tN: tn, bPass: bp, bN: bn }], "less")).toBeCloseTo(
        fisherOneSided(bp, bn, tp, tn)!,
        12,
      );
    }
  });
  it("two strata: hand-computed p", () => {
    // X1, X2 ~ Hypergeom(6,3,3): P(k) = C(3,k)^2/20. Observed S = 3 + 2. P(S ≥ 5) = (2·1·9 + 1)/400.
    const p = exactStratifiedP(
      [
        { tPass: 3, tN: 3, bPass: 0, bN: 3 },
        { tPass: 2, tN: 3, bPass: 1, bN: 3 },
      ],
      "greater",
    );
    expect(p).toBeCloseTo(19 / 400, 12);
  });
  it("drops strata with an empty arm and returns null when nothing is left", () => {
    expect(exactStratifiedP([{ tPass: 0, tN: 0, bPass: 2, bN: 3 }], "greater")).toBeNull();
    expect(
      exactStratifiedP(
        [
          { tPass: 0, tN: 0, bPass: 2, bN: 3 },
          { tPass: 5, tN: 5, bPass: 0, bN: 5 },
        ],
        "greater",
      ),
    ).toBeCloseTo(1 / 252, 12);
  });
});

describe("effect size", () => {
  it("Mantel–Haenszel risk difference weights strata by n", () => {
    expect(
      mhRiskDifference([
        { tPass: 3, tN: 3, bPass: 0, bN: 3 },
        { tPass: 2, tN: 3, bPass: 1, bN: 3 },
      ]),
    ).toBeCloseTo(2 / 3, 12);
    expect(mhRiskDifference([])).toBeNull();
  });
  it("Newcombe hybrid score interval matches the published example", () => {
    // Newcombe (1998), Stat Med 17:873, example (a): 56/70 − 48/80, method 10 → (0.0524, 0.3339)
    const [lo, hi] = newcombeInterval(56, 70, 48, 80)!;
    expect(lo).toBeCloseTo(0.0524, 4);
    expect(hi).toBeCloseTo(0.3339, 4);
  });
  it("is not degenerate at 0/n and n/n", () => {
    const [lo, hi] = newcombeInterval(17, 18, 0, 18)!;
    expect(lo).toBeGreaterThan(0.6);
    expect(hi).toBeLessThan(1);
    expect(newcombeInterval(1, 0, 1, 1)).toBeNull();
  });
});

describe("stratified permutation test", () => {
  it("only permutes within a task", () => {
    // Inside each task the arms are identical, so no within-task permutation can change the statistic.
    const groups = [
      { t: [1, 1, 1], b: [1, 1, 1] },
      { t: [9, 9], b: [9, 9, 9, 9] },
    ];
    expect(permutationLowerStratified(groups, 2000, 3)).toBe(1);
  });
  it("detects a consistent reduction and is deterministic", () => {
    const groups = [
      { t: [2, 3, 2, 3], b: [8, 9, 8, 9] },
      { t: [4, 5, 4, 5], b: [10, 11, 10, 12] },
    ];
    const p = permutationLowerStratified(groups, 5000, 7)!;
    expect(p).toBeLessThan(0.01);
    expect(permutationLowerStratified(groups, 5000, 7)).toBe(p);
  });
});

describe("power of the gate/v3 quality rule", () => {
  it("is near 1 for a large effect and near 0 with no effect", () => {
    expect(
      simulatePower({ tasks: 3, trialsPerArm: 6, baseRate: 0.05, effect: 0.9, reps: 1000, seed: 1 }),
    ).toBeGreaterThan(0.95);
    expect(simulatePower({ tasks: 3, trialsPerArm: 6, baseRate: 0.5, effect: 0, reps: 1000, seed: 1 })).toBeLessThan(
      0.05,
    );
  });
  it("grows with trials", () => {
    const at = (n: number) =>
      simulatePower({ tasks: 3, trialsPerArm: n, baseRate: 0.5, effect: 0.3, reps: 800, seed: 2 });
    expect(at(20)).toBeGreaterThan(at(6));
  });
});
