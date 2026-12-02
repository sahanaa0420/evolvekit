# Method: how EvolveKit decides a learned skill helps

A learned skill is a hypothesis: _"an agent that has this skill does better on this project's work than one that does
not."_ EvolveKit tests it with real agent runs and a decision rule that is fixed in code before any run
(`PROMOTION_RULE_V3` in `packages/evaluate/src/gate.ts`) and recorded verbatim in every evaluation. This page defines
that rule, explains each choice, and states what it cannot tell you.

## Design

- **Suite.** A list of small tasks, each a set of files plus a shell verifier (exit 0 = pass). _Primary_ tasks are
  where the skill should help; they are held out from the sessions the skill was learned from. _Guard_ tasks are
  unrelated work that must not get worse.
- **Arms.** Every task runs `n` times without the skill (baseline) and `n` times with it (treatment: the skill is
  installed where the agent loads skills). Each trial starts from a fresh copy of the task files. All trials are
  shuffled with a seeded PRNG and run with bounded concurrency.
- **Integrity.**
  - Before any paid run, the suite itself is checked: every task's verifier must fail on the untouched files (so doing
    nothing cannot count as success), and a task's reference `solution`, when given, must pass.
  - The verifier runs on a private copy of the workdir, with the files listed in the task's `protect` (the checker
    and existing tests) rewritten from the suite. An agent cannot pass by editing the check, and nothing it left
    running in the background can touch what is checked. Claude sessions run in their own process group, which is
    killed when the session ends.
  - Infrastructure errors (crash, auth, timeout) are retried once, then excluded and counted.
  - Total spend includes every attempt (`spentUsd`), and the model id the host actually ran is recorded
    (`resolvedModel`).
- **Attribution.** A trial counts as "skill consulted" if the agent invoked it through the Skill tool or read its
  `SKILL.md`. Below 50% consultation, an improvement cannot be attributed to the skill and the gate holds.
- **Unit of analysis.** Trials are exchangeable within a task, not across tasks: tasks differ in difficulty, and
  dropping errored trials can shift the task mix between arms. Every test below is stratified by task.

## Statistics

For task _k_, let the treatment arm pass `a_k` of `n_tk` trials and the baseline `b_k` of `n_bk`.

- **Effect size: the Mantel–Haenszel risk difference**
  Δ_MH = Σ_k w_k (a_k/n_tk − b_k/n_bk) / Σ_k w_k, with w_k = n_tk·n_bk / (n_tk + n_bk).
  With balanced arms this equals the pooled pass-rate difference.
- **Interval: Newcombe's hybrid score interval** (method 10 in Newcombe, 1998) for the pooled pass-rate difference,
  built from Wilson intervals. With balanced arms that is Δ_MH; when errored trials unbalance the arms, the verdict
  names both. Unlike a Wald interval it stays informative at 0/n and n/n, which is where learned skills
  often land (0/18 → 17/18). Tested against the paper's worked example (56/70 − 48/80 → 0.0524 to 0.3339).
- **Test: the exact conditional stratified test** (the exact form of the Cochran–Mantel–Haenszel test). Under "the
  skill makes no difference in any task", given each task's total passes, the treatment passes in task _k_ follow a
  hypergeometric distribution. The per-task distributions are convolved, and the observed total Σ a_k is compared
  with the result, one-sided in each direction. With one task this is Fisher's exact test (unit-tested to agree to
  12 decimals).
- **Efficiency route.** Mean turns are compared with a permutation test that shuffles arm labels **within** each task.
- **Multiplicity.** A skill can be promoted on quality or on efficiency, so α = 0.05 is split between the two routes
  (Bonferroni, 0.025 each). Thresholds are compared with a 10⁻⁹ tolerance, so floating point cannot flip a verdict,
  and the efficiency route fails closed when cost cannot be compared.

## Decision rule (gate/v3)

- **REJECT** when any of these hold:
  - the safety lint fails;
  - the guard tasks are significantly worse (exact stratified, one-sided, p < 0.05);
  - the primary tasks are significantly worse (p < 0.05).
- **HOLD** when any of these hold:
  - the runner is scripted (a test double);
  - fewer than 6 completed primary trials in the smaller arm;
  - the infra-error rate is above 10% in any arm × primary/guard cell;
  - a guard task was not measured in both arms;
  - the guard pass rate dropped by more than 0.10 without significance ("possible regression: run more trials");
  - the skill was consulted in fewer than 50% of treatment trials;
  - there is no benefit.
- **PROMOTE** when nothing above applies and either route passes:
  - **Quality:** Δ_MH ≥ +0.15 and stratified p < 0.025.
  - **Efficiency:** Δ_MH ≥ 0, mean turns reduced by at least 25% with permutation p < 0.025, and cost up by no more
    than 10%.

A PROMOTE moves a skill from `candidate` to `validated`. Trust (`reviewed`, `trusted`) is only ever granted by a named
human.

**Integrity of the decision.**

- Only the **latest** evaluation of a skill's exact content can be applied, and its promoting p-value must survive
  a **Bonferroni correction for every evaluation of that content** (k evaluations → p · k < α). Re-running until one
  passes buys nothing; a strong result such as run B2 (p ≈ 9·10⁻⁹) is unaffected.
- Scripted evaluations never change status.
- Changing a skill's text changes its hash and voids its evaluations.
- A skill that is later rejected, deprecated or decays is uninstalled from every agent.

## Why v3 replaced v2

gate/v2 (ADR-0007) pooled all trials into one Fisher test and rejected on **any** drop in guard passes, comparing raw
counts even when the arms had different numbers of completed trials. On the demo suite's guards (2 tasks × 6 trials
per arm), with a skill that has **no effect at all**, the chance of a wrong REJECT is computed exactly over every
outcome:

| true guard pass rate | gate/v2 wrongly rejects | gate/v3 wrongly rejects | gate/v3 holds for more data |
| -------------------- | ----------------------- | ----------------------- | --------------------------- |
| 0.95                 | 29.1%                   | 0.07%                   | 7.0%                        |
| 0.90                 | 35.9%                   | 0.47%                   | 14.0%                       |
| 0.80                 | 39.8%                   | 1.52%                   | 20.4%                       |

v2's error grew with more trials (37.7% at 30 guard trials per arm, p = 0.95). The other changes in v3 are the
stratification, the interval, the α split, per-cell error caps and the fail-closed guard check. Evaluations recorded
under v1 and v2 keep their rule text.

## Power: plan before you spend

`evolve eval <skill> --suite F --plan [--baseline-rate p] [--effect d]` simulates the quality route for your suite
size and prints power and a rough cost per trial count, without running anything. For 3 primary tasks:

| trials per arm | runs (5 tasks × 2 arms) | 0.5 → 0.8 | 0.2 → 0.7 | 0.7 → 0.9 |
| -------------- | ----------------------- | --------- | --------- | --------- |
| 6              | 60                      | 0.37      | 0.84      | 0.19      |
| 10             | 100                     | 0.59      | 0.97      | 0.37      |
| 15             | 150                     | 0.81      | 1.00      | 0.58      |
| 20             | 200                     | 0.92      | 1.00      | 0.74      |
| 30             | 300                     | 0.98      | 1.00      | 0.81      |

(4,000 simulations each, seed 1.) The gate is conservative by construction: modest effects need tens of trials per
arm, and a skill that might help a little is held, not installed. With haiku a session costs about $0.004–0.011.

## Recorded runs, re-analysed

The 60 trials of the confirmatory real run (B2, `docs/evidence/e2e/run2-owner-header`, haiku) are reconstructed from
its log in `fixtures/demo/run2-trials.json`, and a test re-analyses them under v3:

- Baseline 0/18, treatment 17/18; guards 12/12 vs 12/12; skill consulted 17/18.
- Δ_MH = 0.944 (95% CI 0.677 to 0.990), exact stratified p = 8.9·10⁻⁹.
- Verdict: **PROMOTE**, the same as under v2.

The two other real evaluations hold under either rule:

- **Run 1:** 18/18 vs 18/18, Δ 0.00 (−0.18 to +0.18). The skill was never consulted.
- **Run 3:** 18/18 vs 17/18, Δ −0.06 (−0.26 to +0.13). A harmful-but-lint-clean preference that was never promoted.

## Threats to validity

- **External validity.** All real evaluations so far used one model (haiku) and one fixture project family. The
  winning skill teaches a preference that cannot be discovered from the repository, so the baseline is 0 by
  construction. That shows the mechanism transfers a correction to held-out tasks. It does not show that learned
  skills help in general, across projects or across models.
- **Who wrote the corrections.** The corrections were written by the demo operator, not by organic users.
- **Same model throughout.** Lesson verification, skill polish and evaluation used the same model family.
- **No placebo arm.** A length-matched irrelevant skill would separate "this content helps" from "any extra context
  helps". That arm is not implemented yet.
- **Attribution is a proxy.** Reading a `SKILL.md` is not the same as following it.
- **Suite validity.** The verifier defines success. A weak verifier, or one that tests exactly the string the
  correction taught, inflates effects. Protected files stop tampering, not a poorly chosen check.
- **Tasks are fixed effects.** The test conditions on this suite's tasks; it makes no claim about a population of
  tasks.
- **Discreteness.** Exact tests on small n are conservative: the real false-positive rate is below the nominal α
  (see the table above), at the cost of power.

## References

- Newcombe, R. G. (1998). Interval estimation for the difference between independent proportions: comparison of
  eleven methods. _Statistics in Medicine_, 17(8), 873–890.
- Mantel, N., & Haenszel, W. (1959). Statistical aspects of the analysis of data from retrospective studies of
  disease. _Journal of the National Cancer Institute_, 22(4), 719–748.
- Li, X., et al. (2026). SkillsBench: Benchmarking How Well Agent Skills Work Across Diverse Tasks.
  [arXiv:2602.12670](https://arxiv.org/abs/2602.12670).
- Lei, Y., et al. (2026). SkillEvolBench: Benchmarking the Evolution from Episodic Experience to Procedural Skills.
  [arXiv:2605.24117](https://arxiv.org/abs/2605.24117).
