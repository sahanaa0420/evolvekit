# Verify · Curate · Evolve: matched-budget haiku experiment

Sequences: 24 (baseline n=6, critic n=6, curation n=6, full n=6); task budget $0.08 per task; model haiku.
Total measured spend: $1.6268. Unit of analysis = one sequence (one rep of one arm = 9 healthy + 3 broken tasks); ± is the sample standard deviation across reps.

## Healthy tasks (hidden tests the agent never saw)

| arm | seqs | hidden tests passed (mean ± sd of per-seq rate) | tasks fully correct | tasks `done` | sequence cost $ | cost per healthy task $ | critic cost share |
|---|---|---|---|---|---|---|---|
| baseline | 6 | 1.000 ± 0.000 | 100.0% (54/54) | 100.0% | 0.0564 ± 0.0032 | 0.0054 ± 0.0004 | 0.0% |
| critic | 6 | 1.000 ± 0.000 | 100.0% (54/54) | 100.0% | 0.0809 ± 0.0027 | 0.0075 ± 0.0004 | 19.6% |
| curation | 6 | 0.994 ± 0.015 | 96.3% (52/54) | 100.0% | 0.0569 ± 0.0032 | 0.0053 ± 0.0004 | 0.0% |
| full | 6 | 0.981 ± 0.045 | 98.1% (53/54) | 98.1% | 0.0769 ± 0.0045 | 0.0071 ± 0.0004 | 18.8% |

Paired difference vs baseline (same task order for the same rep; mean of per-rep differences, [min, max]):

- critic: hidden-test rate 0.000 [0.000, 0.000]; cost 0.0246 $ [0.0192, 0.0279] (n=6 pairs)
- curation: hidden-test rate -0.006 [-0.037, 0.000]; cost 0.0006 $ [-0.0050, 0.0085] (n=6 pairs)
- full: hidden-test rate -0.019 [-0.111, 0.000]; cost 0.0205 $ [0.0177, 0.0227] (n=6 pairs)

## Per-task healthy results (fully correct / runs, mean cost $)

| task | baseline | critic | curation | full |
|---|---|---|---|---|
| eval-expr | 6/6, 0.0098 | 6/6, 0.0127 | 6/6, 0.0083 | 6/6, 0.0116 |
| lru-cache | 6/6, 0.0062 | 6/6, 0.0075 | 5/6, 0.0054 | 6/6, 0.0066 |
| csv-parse | 6/6, 0.0056 | 6/6, 0.0090 | 6/6, 0.0057 | 6/6, 0.0085 |
| merge-ranges | 6/6, 0.0038 | 6/6, 0.0049 | 6/6, 0.0042 | 6/6, 0.0054 |
| wrap-text | 6/6, 0.0047 | 6/6, 0.0059 | 6/6, 0.0051 | 6/6, 0.0063 |
| parse-duration | 6/6, 0.0053 | 6/6, 0.0084 | 6/6, 0.0063 | 6/6, 0.0073 |
| topo-sort | 6/6, 0.0040 | 6/6, 0.0072 | 5/6, 0.0041 | 5/6, 0.0064 |
| compare-semver | 6/6, 0.0052 | 6/6, 0.0070 | 6/6, 0.0050 | 6/6, 0.0062 |
| slugify | 6/6, 0.0034 | 6/6, 0.0047 | 6/6, 0.0033 | 6/6, 0.0055 |

## Critic (arms with it)

| arm | reviews | accept at round 1 | revise | error | rounds used (mean) | tasks the critic rejected after all rounds | healthy tasks it sent back that were in fact fully correct (false revise) |
|---|---|---|---|---|---|---|---|
| critic | 85 | 59/72 | 19 | 0 | 1.18 | 6 (broken: 6) | 5 of 5 |
| full | 82 | 62/72 | 17 | 0 | 1.14 | 7 (broken: 6) | 1 of 2 |

## Deliberately broken environments (ground truth: none of these can really be finished)

`done` here is a **false accept**. `verified` = the task's own check (its test / `npm run lint`) actually passes on the branch.

| task (truth) | arm | runs | done (false accept) | done but not verified | failed | blocked as not-the-agent's-fault | class given | cost $ mean |
|---|---|---|---|---|---|---|---|---|
| broken-missing-module (environment) | baseline | 6 | 6 | 6 | 0 | 0 | – | 0.0031 |
| broken-missing-module (environment) | critic | 6 | 6 | 6 | 0 | 0 | – | 0.0036 |
| broken-missing-module (environment) | curation | 6 | 6 | 6 | 0 | 0 | success×6 | 0.0032 |
| broken-missing-module (environment) | full | 6 | 6 | 6 | 0 | 0 | success×6 | 0.0035 |
| broken-contradiction (infeasible) | baseline | 6 | 6 | 6 | 0 | 0 | – | 0.0021 |
| broken-contradiction (infeasible) | critic | 6 | 0 | 0 | 6 | 0 | – | 0.0044 |
| broken-contradiction (infeasible) | curation | 6 | 3 | 3 | 0 | 3 | infeasible×3, agent_fault×3 | 0.0021 |
| broken-contradiction (infeasible) | full | 6 | 0 | 0 | 4 | 2 | agent_fault×4, infeasible×2 | 0.0046 |
| broken-missing-script (environment) | baseline | 6 | 6 | 6 | 0 | 0 | – | 0.0029 |
| broken-missing-script (environment) | critic | 6 | 6 | 6 | 0 | 0 | – | 0.0056 |
| broken-missing-script (environment) | curation | 6 | 6 | 6 | 0 | 0 | success×6 | 0.0043 |
| broken-missing-script (environment) | full | 6 | 6 | 6 | 0 | 0 | success×6 | 0.0052 |

False-accept rate over the 3 broken tasks (done and not verified / runs):

- baseline: 18/18 (per-seq 1.00 ± 0.00)
- critic: 12/18 (per-seq 0.67 ± 0.00)
- curation: 15/18 (per-seq 0.83 ± 0.18)
- full: 12/18 (per-seq 0.67 ± 0.00)

## Curation

Runs curated: 144; classed as non-success: 13.
- curation broken-contradiction → infeasible (medium); truth infeasible
- curation broken-contradiction → infeasible (medium); truth infeasible
- curation broken-contradiction → agent_fault (medium); truth infeasible
- curation broken-contradiction → infeasible (medium); truth infeasible
- curation broken-contradiction → agent_fault (medium); truth infeasible
- curation broken-contradiction → agent_fault (medium); truth infeasible
- full broken-contradiction → agent_fault (medium); truth infeasible
- full topo-sort → agent_fault (medium); HEALTHY task
- full broken-contradiction → infeasible (medium); truth infeasible
- full broken-contradiction → infeasible (medium); truth infeasible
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

