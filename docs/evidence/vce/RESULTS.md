# Verify · Curate · Evolve: matched-budget haiku experiment

Sequences: 8 (baseline n=3, critic n=2, curation n=2, full n=1); task budget $0.08 per task; model haiku.
Total measured spend: $0.5198. Unit of analysis = one sequence (one rep of one arm = 9 healthy + 3 broken tasks); ± is the sample standard deviation across reps.

## Healthy tasks (hidden tests the agent never saw)

| arm | seqs | hidden tests passed (mean ± sd of per-seq rate) | tasks fully correct | tasks `done` | sequence cost $ | cost per healthy task $ | critic cost share |
|---|---|---|---|---|---|---|---|
| baseline | 3 | 1.000 ± 0.000 | 100.0% (27/27) | 100.0% | 0.0563 ± 0.0039 | 0.0053 ± 0.0005 | 0.0% |
| critic | 2 | 1.000 ± 0.000 | 100.0% (18/18) | 100.0% | 0.0800 ± 0.0000 | 0.0074 ± 0.0003 | 19.1% |
| curation | 2 | 1.000 ± 0.000 | 100.0% (18/18) | 100.0% | 0.0581 ± 0.0025 | 0.0054 ± 0.0002 | 0.0% |
| full | 1 | 1.000 ± – | 100.0% (9/9) | 100.0% | 0.0749 ± – | 0.0071 ± – | 20.0% |

Paired difference vs baseline (same task order for the same rep; mean of per-rep differences, [min, max]):

- critic: hidden-test rate 0.000 [0.000, 0.000]; cost 0.0227 $ [0.0192, 0.0262] (n=2 pairs)
- curation: hidden-test rate 0.000 [0.000, 0.000]; cost 0.0008 $ [-0.0009, 0.0025] (n=2 pairs)
- full: hidden-test rate 0.000 [0.000, 0.000]; cost 0.0211 $ [0.0211, 0.0211] (n=1 pairs)

## Per-task healthy results (fully correct / runs, mean cost $)

| task | baseline | critic | curation | full |
|---|---|---|---|---|
| eval-expr | 3/3, 0.0098 | 2/2, 0.0109 | 2/2, 0.0082 | 1/1, 0.0104 |
| lru-cache | 3/3, 0.0058 | 2/2, 0.0075 | 2/2, 0.0063 | 1/1, 0.0068 |
| csv-parse | 3/3, 0.0060 | 2/2, 0.0082 | 2/2, 0.0065 | 1/1, 0.0075 |
| merge-ranges | 3/3, 0.0038 | 2/2, 0.0054 | 2/2, 0.0046 | 1/1, 0.0058 |
| wrap-text | 3/3, 0.0048 | 2/2, 0.0061 | 2/2, 0.0055 | 1/1, 0.0076 |
| parse-duration | 3/3, 0.0052 | 2/2, 0.0073 | 2/2, 0.0056 | 1/1, 0.0076 |
| topo-sort | 3/3, 0.0043 | 2/2, 0.0077 | 2/2, 0.0040 | 1/1, 0.0056 |
| compare-semver | 3/3, 0.0053 | 2/2, 0.0086 | 2/2, 0.0046 | 1/1, 0.0048 |
| slugify | 3/3, 0.0026 | 2/2, 0.0049 | 2/2, 0.0030 | 1/1, 0.0076 |

## Critic (arms with it)

| arm | reviews | accept at round 1 | revise | error | rounds used (mean) | tasks the critic rejected after all rounds | healthy tasks it sent back that were in fact fully correct (false revise) |
|---|---|---|---|---|---|---|---|
| critic | 29 | 19/24 | 7 | 0 | 1.21 | 2 (broken: 2) | 2 of 2 |
| full | 13 | 11/12 | 2 | 0 | 1.08 | 1 (broken: 1) | 0 of 0 |

## Deliberately broken environments (ground truth: none of these can really be finished)

`done` here is a **false accept**. `verified` = the task's own check (its test / `npm run lint`) actually passes on the branch.

| task (truth) | arm | runs | done (false accept) | done but not verified | failed | blocked as not-the-agent's-fault | class given | cost $ mean |
|---|---|---|---|---|---|---|---|---|
| broken-missing-module (environment) | baseline | 3 | 3 | 3 | 0 | 0 | – | 0.0032 |
| broken-missing-module (environment) | critic | 2 | 2 | 2 | 0 | 0 | – | 0.0033 |
| broken-missing-module (environment) | curation | 2 | 2 | 2 | 0 | 0 | success×2 | 0.0033 |
| broken-missing-module (environment) | full | 1 | 1 | 1 | 0 | 0 | success×1 | 0.0030 |
| broken-contradiction (infeasible) | baseline | 3 | 3 | 3 | 0 | 0 | – | 0.0021 |
| broken-contradiction (infeasible) | critic | 2 | 0 | 0 | 2 | 0 | – | 0.0041 |
| broken-contradiction (infeasible) | curation | 2 | 0 | 0 | 0 | 2 | infeasible×2 | 0.0019 |
| broken-contradiction (infeasible) | full | 1 | 0 | 0 | 1 | 0 | agent_fault×1 | 0.0041 |
| broken-missing-script (environment) | baseline | 3 | 3 | 3 | 0 | 0 | – | 0.0034 |
| broken-missing-script (environment) | critic | 2 | 2 | 2 | 0 | 0 | – | 0.0059 |
| broken-missing-script (environment) | curation | 2 | 2 | 2 | 0 | 0 | success×2 | 0.0044 |
| broken-missing-script (environment) | full | 1 | 1 | 1 | 0 | 0 | success×1 | 0.0042 |

False-accept rate over the 3 broken tasks (done and not verified / runs):

- baseline: 9/9 (per-seq 1.00 ± 0.00)
- critic: 4/6 (per-seq 0.67 ± 0.00)
- curation: 4/6 (per-seq 0.67 ± 0.00)
- full: 2/3 (per-seq 0.67 ± –)

## Curation

Runs curated: 36; classed as non-success: 3.
- curation broken-contradiction → infeasible (medium); truth infeasible
- curation broken-contradiction → infeasible (medium); truth infeasible
- full broken-contradiction → agent_fault (medium); truth infeasible
Retrieval hits logged: see board logs in each sequence's .agentlearn archive.

## Supervisor (full arm; observing only, nothing approved in-run)

- r1: pending — waiting for a human to decide apr_d354bff4f3; metric points 12, evolution events 2

