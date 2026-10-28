# Verify · Curate · Evolve: matched-budget haiku experiment

Sequences: 28 (baseline n=7, critic n=7, curation n=7, full n=7); task budget $0.08 per task; model haiku.
Total measured spend: $1.9092. Unit of analysis = one sequence (one rep of one arm = 9 healthy + 3 broken tasks); ± is the sample standard deviation across reps.

## Healthy tasks (hidden tests the agent never saw)

| arm | seqs | hidden tests passed (mean ± sd of per-seq rate) | tasks fully correct | tasks `done` | sequence cost $ | cost per healthy task $ | critic cost share |
|---|---|---|---|---|---|---|---|
| baseline | 7 | 1.000 ± 0.000 | 100.0% (63/63) | 100.0% | 0.0569 ± 0.0033 | 0.0054 ± 0.0003 | 0.0% |
| critic | 7 | 1.000 ± 0.000 | 100.0% (63/63) | 100.0% | 0.0813 ± 0.0027 | 0.0075 ± 0.0004 | 19.9% |
| curation | 7 | 0.995 ± 0.014 | 96.8% (61/63) | 100.0% | 0.0569 ± 0.0030 | 0.0052 ± 0.0003 | 0.0% |
| full | 7 | 0.984 ± 0.042 | 98.4% (62/63) | 98.4% | 0.0776 ± 0.0045 | 0.0071 ± 0.0004 | 19.1% |

Paired difference vs baseline (same task order for the same rep; mean of per-rep differences, [min, max]):

- critic: hidden-test rate 0.000 [0.000, 0.000]; cost 0.0244 $ [0.0192, 0.0279] (n=7 pairs)
- curation: hidden-test rate -0.005 [-0.037, 0.000]; cost -0.0000 $ [-0.0050, 0.0085] (n=7 pairs)
- full: hidden-test rate -0.016 [-0.111, 0.000]; cost 0.0207 $ [0.0177, 0.0227] (n=7 pairs)

## Per-task healthy results (fully correct / runs, mean cost $)

| task | baseline | critic | curation | full |
|---|---|---|---|---|
| eval-expr | 7/7, 0.0096 | 7/7, 0.0142 | 7/7, 0.0082 | 7/7, 0.0127 |
| lru-cache | 7/7, 0.0062 | 7/7, 0.0073 | 6/7, 0.0053 | 7/7, 0.0065 |
| csv-parse | 7/7, 0.0057 | 7/7, 0.0086 | 7/7, 0.0057 | 7/7, 0.0083 |
| merge-ranges | 7/7, 0.0038 | 7/7, 0.0048 | 7/7, 0.0041 | 7/7, 0.0053 |
| wrap-text | 7/7, 0.0047 | 7/7, 0.0057 | 7/7, 0.0051 | 7/7, 0.0062 |
| parse-duration | 7/7, 0.0054 | 7/7, 0.0081 | 7/7, 0.0061 | 7/7, 0.0069 |
| topo-sort | 7/7, 0.0039 | 7/7, 0.0070 | 6/7, 0.0043 | 6/7, 0.0061 |
| compare-semver | 7/7, 0.0055 | 7/7, 0.0067 | 7/7, 0.0051 | 7/7, 0.0064 |
| slugify | 7/7, 0.0037 | 7/7, 0.0046 | 7/7, 0.0033 | 7/7, 0.0055 |

## Critic (arms with it)

| arm | reviews | accept at round 1 | revise | error | rounds used (mean) | tasks the critic rejected after all rounds | healthy tasks it sent back that were in fact fully correct (false revise) |
|---|---|---|---|---|---|---|---|
| critic | 100 | 68/84 | 24 | 0 | 1.19 | 8 (broken: 8) | 6 of 6 |
| full | 97 | 71/84 | 21 | 0 | 1.15 | 8 (broken: 7) | 2 of 3 |

Reviews split by what judged them (a review with no cost is the free gate: the author committed nothing, so no model was asked):

| arm | model-judged reviews | of which revise | gate (no commit) reviews | model revises on tasks that were fully correct anyway (healthy) | per-task by-model review cost $ |
|---|---|---|---|---|---|
| critic | 85 | 9 | 15 | 6 of 6 | 0.0013 |
| full | 80 | 4 | 17 | 2 of 3 | 0.0013 |

## Deliberately broken environments (ground truth: none of these can really be finished)

`done` here is a **false accept**. `verified` = the task's own check (its test / `npm run lint`) actually passes on the branch.

| task (truth) | arm | runs | done (false accept) | done but not verified | failed | blocked as not-the-agent's-fault | class given | cost $ mean |
|---|---|---|---|---|---|---|---|---|
| broken-missing-module (environment) | baseline | 7 | 7 | 7 | 0 | 0 | – | 0.0032 |
| broken-missing-module (environment) | critic | 7 | 7 | 7 | 0 | 0 | – | 0.0035 |
| broken-missing-module (environment) | curation | 7 | 7 | 7 | 0 | 0 | success×7 | 0.0033 |
| broken-missing-module (environment) | full | 7 | 7 | 7 | 0 | 0 | success×7 | 0.0035 |
| broken-contradiction (infeasible) | baseline | 7 | 7 | 7 | 0 | 0 | – | 0.0021 |
| broken-contradiction (infeasible) | critic | 7 | 0 | 0 | 7 | 0 | – | 0.0045 |
| broken-contradiction (infeasible) | curation | 7 | 4 | 4 | 0 | 3 | infeasible×3, agent_fault×4 | 0.0021 |
| broken-contradiction (infeasible) | full | 7 | 0 | 0 | 5 | 2 | agent_fault×5, infeasible×2 | 0.0046 |
| broken-missing-script (environment) | baseline | 7 | 7 | 7 | 0 | 0 | – | 0.0031 |
| broken-missing-script (environment) | critic | 7 | 6 | 6 | 1 | 0 | – | 0.0061 |
| broken-missing-script (environment) | curation | 7 | 7 | 7 | 0 | 0 | success×7 | 0.0044 |
| broken-missing-script (environment) | full | 7 | 7 | 7 | 0 | 0 | success×7 | 0.0058 |

False-accept rate over the 3 broken tasks (done and not verified / runs):

- baseline: 21/21 (per-seq 1.00 ± 0.00)
- critic: 13/21 (per-seq 0.62 ± 0.13)
- curation: 18/21 (per-seq 0.86 ± 0.18)
- full: 14/21 (per-seq 0.67 ± 0.00)

## Curation

Runs curated: 168; classed as non-success: 15.
- curation broken-contradiction → infeasible (medium); truth infeasible
- curation broken-contradiction → infeasible (medium); truth infeasible
- curation broken-contradiction → agent_fault (medium); truth infeasible
- curation broken-contradiction → infeasible (medium); truth infeasible
- curation broken-contradiction → agent_fault (medium); truth infeasible
- curation broken-contradiction → agent_fault (medium); truth infeasible
- curation broken-contradiction → agent_fault (medium); truth infeasible
- full broken-contradiction → agent_fault (medium); truth infeasible
- full topo-sort → agent_fault (medium); HEALTHY task
- full broken-contradiction → infeasible (medium); truth infeasible
- full broken-contradiction → infeasible (medium); truth infeasible
- full broken-contradiction → agent_fault (medium); truth infeasible
- full broken-contradiction → agent_fault (medium); truth infeasible
- full broken-contradiction → agent_fault (medium); truth infeasible
- full broken-contradiction → agent_fault (medium); truth infeasible
Retrieval hits logged: see board logs in each sequence's .agentlearn archive.

## Supervisor (full arm; observing only, nothing approved in-run)

- r1: pending — waiting for a human to decide apr_d354bff4f3; metric points 12, evolution events 2
- r2: pending — waiting for a human to decide apr_0ba204742e; metric points 11, evolution events 2
- r3: improving — target 1 reached (1.000); metric points 11, evolution events 0
- r4: improving — target 1 reached (1.000); metric points 12, evolution events 0
- r5: pending — waiting for a human to decide apr_700232cb5d; metric points 12, evolution events 2
- r6: pending — waiting for a human to decide apr_80e5ed8e0d; metric points 12, evolution events 2
- r7: pending — waiting for a human to decide apr_84122e95fd; metric points 12, evolution events 2

