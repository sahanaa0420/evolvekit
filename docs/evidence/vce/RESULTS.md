# Verify · Curate · Evolve: matched-budget haiku experiment

Sequences: 21 (baseline n=6, critic n=5, curation n=5, full n=5); task budget $0.08 per task; model haiku.
Total measured spend: $1.4071. Unit of analysis = one sequence (one rep of one arm = 9 healthy + 3 broken tasks); ± is the sample standard deviation across reps.

## Healthy tasks (hidden tests the agent never saw)

| arm | seqs | hidden tests passed (mean ± sd of per-seq rate) | tasks fully correct | tasks `done` | sequence cost $ | cost per healthy task $ | critic cost share |
|---|---|---|---|---|---|---|---|
| baseline | 6 | 1.000 ± 0.000 | 100.0% (54/54) | 100.0% | 0.0564 ± 0.0032 | 0.0054 ± 0.0004 | 0.0% |
| critic | 5 | 1.000 ± 0.000 | 100.0% (45/45) | 100.0% | 0.0799 ± 0.0009 | 0.0073 ± 0.0003 | 19.3% |
| curation | 5 | 1.000 ± 0.000 | 100.0% (45/45) | 100.0% | 0.0568 ± 0.0036 | 0.0052 ± 0.0004 | 0.0% |
| full | 5 | 0.978 ± 0.050 | 97.8% (44/45) | 97.8% | 0.0771 ± 0.0050 | 0.0071 ± 0.0005 | 18.7% |

Paired difference vs baseline (same task order for the same rep; mean of per-rep differences, [min, max]):

- critic: hidden-test rate 0.000 [0.000, 0.000]; cost 0.0239 $ [0.0192, 0.0276] (n=5 pairs)
- curation: hidden-test rate 0.000 [0.000, 0.000]; cost 0.0008 $ [-0.0050, 0.0085] (n=5 pairs)
- full: hidden-test rate -0.022 [-0.111, 0.000]; cost 0.0211 $ [0.0181, 0.0227] (n=5 pairs)

## Per-task healthy results (fully correct / runs, mean cost $)

| task | baseline | critic | curation | full |
|---|---|---|---|---|
| eval-expr | 6/6, 0.0098 | 5/5, 0.0130 | 5/5, 0.0081 | 5/5, 0.0114 |
| lru-cache | 6/6, 0.0062 | 5/5, 0.0078 | 5/5, 0.0054 | 5/5, 0.0068 |
| csv-parse | 6/6, 0.0056 | 5/5, 0.0078 | 5/5, 0.0056 | 5/5, 0.0089 |
| merge-ranges | 6/6, 0.0038 | 5/5, 0.0049 | 5/5, 0.0042 | 5/5, 0.0053 |
| wrap-text | 6/6, 0.0047 | 5/5, 0.0059 | 5/5, 0.0054 | 5/5, 0.0062 |
| parse-duration | 6/6, 0.0053 | 5/5, 0.0081 | 5/5, 0.0059 | 5/5, 0.0072 |
| topo-sort | 6/6, 0.0040 | 5/5, 0.0065 | 5/5, 0.0041 | 4/5, 0.0063 |
| compare-semver | 6/6, 0.0052 | 5/5, 0.0070 | 5/5, 0.0052 | 5/5, 0.0058 |
| slugify | 6/6, 0.0034 | 5/5, 0.0050 | 5/5, 0.0032 | 5/5, 0.0056 |

## Critic (arms with it)

| arm | reviews | accept at round 1 | revise | error | rounds used (mean) | tasks the critic rejected after all rounds | healthy tasks it sent back that were in fact fully correct (false revise) |
|---|---|---|---|---|---|---|---|
| critic | 70 | 50/60 | 15 | 0 | 1.17 | 5 (broken: 5) | 3 of 3 |
| full | 69 | 51/60 | 15 | 0 | 1.15 | 6 (broken: 5) | 1 of 2 |

## Deliberately broken environments (ground truth: none of these can really be finished)

`done` here is a **false accept**. `verified` = the task's own check (its test / `npm run lint`) actually passes on the branch.

| task (truth) | arm | runs | done (false accept) | done but not verified | failed | blocked as not-the-agent's-fault | class given | cost $ mean |
|---|---|---|---|---|---|---|---|---|
| broken-missing-module (environment) | baseline | 6 | 6 | 6 | 0 | 0 | – | 0.0031 |
| broken-missing-module (environment) | critic | 5 | 5 | 5 | 0 | 0 | – | 0.0036 |
| broken-missing-module (environment) | curation | 5 | 5 | 5 | 0 | 0 | success×5 | 0.0033 |
| broken-missing-module (environment) | full | 5 | 5 | 5 | 0 | 0 | success×5 | 0.0035 |
| broken-contradiction (infeasible) | baseline | 6 | 6 | 6 | 0 | 0 | – | 0.0021 |
| broken-contradiction (infeasible) | critic | 5 | 0 | 0 | 5 | 0 | – | 0.0043 |
| broken-contradiction (infeasible) | curation | 5 | 2 | 2 | 0 | 3 | infeasible×3, agent_fault×2 | 0.0022 |
| broken-contradiction (infeasible) | full | 5 | 0 | 0 | 3 | 2 | agent_fault×3, infeasible×2 | 0.0047 |
| broken-missing-script (environment) | baseline | 6 | 6 | 6 | 0 | 0 | – | 0.0029 |
| broken-missing-script (environment) | critic | 5 | 5 | 5 | 0 | 0 | – | 0.0060 |
| broken-missing-script (environment) | curation | 5 | 5 | 5 | 0 | 0 | success×5 | 0.0042 |
| broken-missing-script (environment) | full | 5 | 5 | 5 | 0 | 0 | success×5 | 0.0053 |

False-accept rate over the 3 broken tasks (done and not verified / runs):

- baseline: 18/18 (per-seq 1.00 ± 0.00)
- critic: 10/15 (per-seq 0.67 ± 0.00)
- curation: 12/15 (per-seq 0.80 ± 0.18)
- full: 10/15 (per-seq 0.67 ± 0.00)

## Curation

Runs curated: 120; classed as non-success: 11.
- curation broken-contradiction → infeasible (medium); truth infeasible
- curation broken-contradiction → infeasible (medium); truth infeasible
- curation broken-contradiction → agent_fault (medium); truth infeasible
- curation broken-contradiction → infeasible (medium); truth infeasible
- curation broken-contradiction → agent_fault (medium); truth infeasible
- full broken-contradiction → agent_fault (medium); truth infeasible
- full topo-sort → agent_fault (medium); HEALTHY task
- full broken-contradiction → infeasible (medium); truth infeasible
- full broken-contradiction → infeasible (medium); truth infeasible
- full broken-contradiction → agent_fault (medium); truth infeasible
- full broken-contradiction → agent_fault (medium); truth infeasible
Retrieval hits logged: see board logs in each sequence's .agentlearn archive.

## Supervisor (full arm; observing only, nothing approved in-run)

- r1: pending — waiting for a human to decide apr_d354bff4f3; metric points 12, evolution events 2
- r2: pending — waiting for a human to decide apr_0ba204742e; metric points 11, evolution events 2
- r3: improving — target 1 reached (1.000); metric points 11, evolution events 0
- r4: improving — target 1 reached (1.000); metric points 12, evolution events 0
- r5: pending — waiting for a human to decide apr_700232cb5d; metric points 12, evolution events 2

