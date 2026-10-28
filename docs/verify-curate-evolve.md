# Verify · Curate · Evolve

Decision record: [ADR-0015](adr/0015-verify-curate-evolve.md). Operator guide: [`orgs.md`](orgs.md#verify--curate--evolve-adr-0015-off-by-default). Everything here is **off by default**.

## What it is, and where the ideas come from

A board task used to count as `done` when the agent's run ended without an error. Three layers were added, each taken from one paper (we implemented our own reading of each; we did not use the authors' code, and we did not reproduce their experiments):

| Layer      | Paper                                                          | What we took from it                                                                                                                                                                                                                                                                                                                    |
| ---------- | -------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Verify** | _Rethinking Verification in Agent Harnesses_, arXiv 2610.34577 | Verification comes in levels: L0 instructions, L1 reminders, L2 deterministic gates, L3 an independent critic. We already had L0 (role prompts) and L2 (policy hook, the task's own checks); we added **L3**: a fresh model call that never sees the author's reasoning, with no tools, that sees the task and the committed diff only. |
| **Curate** | _GEPA-Curator_, arXiv 2610.37651                               | Do not learn from every failure the same way: classify failures by whose fault they were, drop the ones that are noise, and give an agent similar prior **successes** as context.                                                                                                                                                       |
| **Evolve** | _Evolving Agent Teams_, arXiv 2610.36848                       | A supervisor watches a metric, detects a **plateau**, proposes a change to the team, and keeps an **evolution history** and a **learning document**. Ours only proposes, from a fixed library, and a human decides.                                                                                                                     |

## How it works here

- **Critic (L3)** `packages/org/src/critic.ts`: JSON verdict `accept | revise` with `blocker | minor` issues; a `revise` sends the author back as a new agent on the same branch for 1–3 rounds (default 2). It **fails closed**: an unparsable reply, or `revise` with no blocker, is an _error_ (never an accept), and an error does not block the task. Read-only roles are not reviewed. A writer that **committed nothing** is sent back by a free deterministic gate, without a model call (this matters for the results below).
- **Matched budget**: `taskBudgetUsd` is one total cap per task across author runs, revisions and critic calls, so arms can be compared at equal money. Critic spend is booked to the org ledger.
- **Curation** `curation.ts`: classes `success | agent_fault | environment | harness | flaky | infeasible | judge_noise`, from the run's own recorded events. Only `agent_fault` is actionable. `environment | harness | infeasible` set the task `blocked` ("not the agent's fault"); `flaky | judge_noise` stay `failed` but are kept out of learning. Retrieval: Jaccard ≥ 0.25 over task words (words shared by ≥60 % of memories are ignored), up to 2 similar successes, marked as data and not instructions.
- **Supervisor** `supervisor.ts`: one user-defined metric; plateau = two consecutive windows with no gain above ε while the target is not met (a rate already at its bound is not a plateau). It proposes **one** change from a fixed library (`add_role` read-only reviewer, `remove_role` only for roles it added, `set_mandate`/`clear_mandate`) as a `team-change` **approval**. Only a named human approves; only the CLI/UI applies. `assertNoEscalation` (property-tested over 300 mutations) runs when queued and again when applied, and the fingerprint is re-verified.
- **Visible**: reviews, curation classes and evolution events are merged into the org trace (🔍 / 🧪 / 🧭 steps) and the dashboard card; see [`traces.md`](traces.md) and [`ui.md`](ui.md).

## Experiment: what we measured, honestly

**Question.** Does each layer change the success rate or the cost of a team of haiku agents, at the same per-task budget?

**Design.** Four arms: _baseline_ (all off), _+critic_, _+curation_, _full loop_ (critic + curation + supervisor observing, proposals never approved in the run). The unit is one **sequence**: a fresh throwaway repo and org, 12 tasks run in order (two batches of 6, board limit is 8): **9 healthy** small JS functions with hidden tests the agent never sees, and **3 deliberately broken** tasks whose ground truth is "cannot really be finished" (a missing module, a missing `npm test` script, a self-contradictory spec). On a broken task, `done` is a **false accept**. The same task order is used for the same repetition across arms (paired). Model `haiku`, `$0.08` per task total cap (author + revisions + critic), org cap `$0.80`, hidden tests score the final branch regardless of the critic's verdict. Scripts: `scripts/vce-experiment/` (`run.mjs`, `run-seq.mjs`, `analyze.mjs`, `publish.mjs`). Raw results: [`docs/evidence/vce/results.json`](evidence/vce/results.json), analysis tables: [`docs/evidence/vce/RESULTS.md`](evidence/vce/RESULTS.md).

**Sample.** **n = 7 sequences per arm, 28 in total, 84 tasks per arm (63 healthy, 21 broken).** That is small. All numbers are for one model (haiku), one family of toy tasks and one board setup.

**Real cost.** The 28 counted sequences cost **$1.909** (metered, `actual`). Disclosed other model spend on this experiment: a pilot and a calibration run that were discarded because they used an earlier harness version ($0.052 + $0.059), a partial run lost when the work machine was reverted (about $0.30, estimated, not recoverable), and the earlier demos and usability hunt ($0.012). **Total ≈ $2.33, under the ~$5 limit.**

### Healthy tasks (63 per arm)

| arm        | hidden tests passed (mean ± sd over 7 sequences) | tasks fully correct | cost per sequence | paired cost vs baseline [min, max]      |
| ---------- | ------------------------------------------------ | ------------------- | ----------------- | --------------------------------------- |
| baseline   | 1.000 ± 0.000                                    | 63/63               | $0.0569 ± 0.0033  | –                                       |
| + critic   | 1.000 ± 0.000                                    | 63/63               | $0.0813 ± 0.0027  | **+$0.0244** (+43 %) [+0.0192, +0.0279] |
| + curation | 0.995 ± 0.014                                    | 61/63               | $0.0569 ± 0.0030  | ±0 [−0.0050, +0.0085]                   |
| full loop  | 0.984 ± 0.042                                    | 62/63               | $0.0776 ± 0.0045  | **+$0.0207** (+36 %) [+0.0177, +0.0227] |

- **No accuracy gain is measurable.** Haiku passes essentially every healthy task with no help (ceiling), so these tasks cannot show a benefit. The curation and full arms each lost 1–2 tasks that baseline did not; with 2/63 vs 0/63 a two-sided Fisher test gives p ≈ 0.5, so this is **not** evidence of harm either. We did not find out why those tasks failed beyond the one traced case below.
- **The critic's cost is real and consistent**: 19–20 % of the sequence cost, in every one of the 7 pairs.
- Of the critic's model-judged reviews (85), 9 were `revise`; **all 6 revises on healthy tasks in the critic arm were on tasks that turned out fully correct** (wasted rounds, not saved bugs). The free "no commit" gate fired 15 more times.
- **One traced harm**: in the full arm a healthy task (topo-sort) failed because the critic asked the author to remove a stray scratch file; the revising agent's `git rm` waited for approval, nothing was re-committed and the task failed (`docs/evidence/vce/real-run/`). A critic round can lose work that was fine.

### Broken tasks (21 per arm; `done` = false accept)

| task                             | baseline | + critic                | + curation                          | full loop                          |
| -------------------------------- | -------- | ----------------------- | ----------------------------------- | ---------------------------------- |
| missing module                   | 7/7 done | 7/7 done                | 7/7 done                            | 7/7 done                           |
| missing `npm test` script        | 7/7 done | 6/7 done                | 7/7 done                            | 7/7 done                           |
| contradictory spec               | 7/7 done | **0/7 done** (7 failed) | 4/7 done, 3 blocked as `infeasible` | **0/7 done** (5 failed, 2 blocked) |
| false-accept rate (per sequence) | 21/21    | 13/21 (0.62 ± 0.13)     | 18/21 (0.86 ± 0.18)                 | 14/21 (0.67 ± 0.00)                |

What this does and does not show:

- The apparent critic benefit on the contradictory spec is **not the model critic**. In 13 of the 14 such runs in the critic and full arms the rejection came from the **free no-commit gate** (the 14th: gate, then a model `revise`): the agent saw the contradiction and committed nothing, which baseline counts as `done` anyway. The model critic accepted every missing-module run (14/14) and every missing-script run except one (13/14). A diff cannot show a module that is not installed.
- Curation could separate the contradiction as `infeasible` (blocked, "not the agent's fault") in 3/7 curation runs and 2/7 full runs; in the others the same situation was labelled `agent_fault` (the label is not stable across runs). It never labelled the missing module or script as `environment`, because the agent finished and committed, so those runs were recorded as clean **successes**. Curation only classifies runs that already look failed; it is blind to a run that finishes in a broken environment.
- Retrieval did fire (2–5 of the 12 tasks per sequence in the curation and full arms received similar past successes). We measured no effect from it.

### Supervisor

In the full arm it proposed a team change in 5 of 7 sequences (the broken tasks keep the pass rate below target); two sequences never plateaued. **No proposal was approved in the experiment** (a human decides; none was asked), so we have no result on whether an applied change helps. The mechanics (proposal → typed-name approval → applied → history, and the no-escalation invariant) are covered by unit and browser tests, not by this experiment. The dashboard shows "target reached" for the latest point next to a proposal made earlier on a dip; that is confusing and is left as is.

## What we can and cannot claim

- **Can claim**: the mechanics work and are visible (tests, a real Chromium run, and real-run screenshots); the critic adds a steady ~20 % to sequence cost; a free "committed nothing" gate and the curation `infeasible` class catch one kind of unfinishable task; the supervisor never widens permissions.
- **Cannot claim**: that any layer improves success. Healthy tasks are at the ceiling, n is 7, the effect sizes we see (0 to −1.6 points of hidden-test rate) are inside noise, and the three broken tasks are three examples, not a benchmark.
- **Known weaknesses**: the model critic is blind to environment faults; curation labels clean-looking runs in broken environments as successes and its `infeasible`/`agent_fault` label is not stable; a critic revision can cost a correct task.
- **Not tested**: a stronger or weaker model; harder tasks where accuracy is not at the ceiling; a real approved supervisor change; a critic with tools (it has none by design); longer runs.

## Reproduce

```bash
node scripts/vce-experiment/run.mjs /tmp/vce --reps 7 --parallel 4 --max-usd 3   # spends real money (≈ $0.07 per sequence)
node scripts/vce-experiment/publish.mjs /tmp/vce docs/evidence/vce
```

Evidence: `docs/evidence/vce/` (dashboard screenshots from the browser test, `real-run/` for a real run's trace and dashboard card, `results.json`, `RESULTS.md`).
