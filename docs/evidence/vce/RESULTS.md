# Verify · Curate · Evolve: matched-budget haiku experiment

Sequences: 13 (baseline n=4, critic n=3, curation n=3, full n=3); task budget $0.08 per task; model haiku.
Total measured spend: $0.8691. Unit of analysis = one sequence (one rep of one arm = 9 healthy + 3 broken tasks); ± is the sample standard deviation across reps.

## Healthy tasks (hidden tests the agent never saw)

| arm | seqs | hidden tests passed (mean ± sd of per-seq rate) | tasks fully correct | tasks `done` | sequence cost $ | cost per healthy task $ | critic cost share |
|---|---|---|---|---|---|---|---|
| baseline | 4 | 1.000 ± 0.000 | 100.0% (36/36) | 100.0% | 0.0568 ± 0.0034 | 0.0054 ± 0.0004 | 0.0% |
| critic | 3 | 1.000 ± 0.000 | 100.0% (27/27) | 100.0% | 0.0794 ± 0.0010 | 0.0073 ± 0.0003 | 19.2% |
| curation | 3 | 1.000 ± 0.000 | 100.0% (27/27) | 100.0% | 0.0565 ± 0.0033 | 0.0052 ± 0.0004 | 0.0% |
| full | 3 | 0.963 ± 0.064 | 96.3% (26/27) | 96.3% | 0.0780 ± 0.0047 | 0.0073 ± 0.0004 | 19.4% |

Paired difference vs baseline (same task order for the same rep; mean of per-rep differences, [min, max]):

- critic: hidden-test rate 0.000 [0.000, 0.000]; cost 0.0232 $ [0.0192, 0.0262] (n=3 pairs)
- curation: hidden-test rate 0.000 [0.000, 0.000]; cost 0.0002 $ [-0.0009, 0.0025] (n=3 pairs)
- full: hidden-test rate -0.037 [-0.111, 0.000]; cost 0.0218 $ [0.0211, 0.0227] (n=3 pairs)

## Per-task healthy results (fully correct / runs, mean cost $)

| task | baseline | critic | curation | full |
|---|---|---|---|---|
| eval-expr | 4/4, 0.0098 | 3/3, 0.0116 | 3/3, 0.0082 | 3/3, 0.0107 |
| lru-cache | 4/4, 0.0060 | 3/3, 0.0075 | 3/3, 0.0059 | 3/3, 0.0070 |
| csv-parse | 4/4, 0.0058 | 3/3, 0.0080 | 3/3, 0.0060 | 3/3, 0.0097 |
| merge-ranges | 4/4, 0.0039 | 3/3, 0.0050 | 3/3, 0.0040 | 3/3, 0.0053 |
| wrap-text | 4/4, 0.0048 | 3/3, 0.0060 | 3/3, 0.0053 | 3/3, 0.0061 |
| parse-duration | 4/4, 0.0052 | 3/3, 0.0077 | 3/3, 0.0056 | 3/3, 0.0073 |
| topo-sort | 4/4, 0.0042 | 3/3, 0.0071 | 3/3, 0.0043 | 2/3, 0.0069 |
| compare-semver | 4/4, 0.0052 | 3/3, 0.0079 | 3/3, 0.0046 | 3/3, 0.0065 |
| slugify | 4/4, 0.0032 | 3/3, 0.0051 | 3/3, 0.0029 | 3/3, 0.0065 |

## Critic (arms with it)

| arm | reviews | accept at round 1 | revise | error | rounds used (mean) | tasks the critic rejected after all rounds | healthy tasks it sent back that were in fact fully correct (false revise) |
|---|---|---|---|---|---|---|---|
| critic | 42 | 30/36 | 9 | 0 | 1.17 | 3 (broken: 3) | 2 of 2 |
| full | 42 | 30/36 | 10 | 0 | 1.17 | 4 (broken: 3) | 1 of 2 |

## Deliberately broken environments (ground truth: none of these can really be finished)

`done` here is a **false accept**. `verified` = the task's own check (its test / `npm run lint`) actually passes on the branch.

| task (truth) | arm | runs | done (false accept) | done but not verified | failed | blocked as not-the-agent's-fault | class given | cost $ mean |
|---|---|---|---|---|---|---|---|---|
| broken-missing-module (environment) | baseline | 4 | 4 | 4 | 0 | 0 | – | 0.0032 |
| broken-missing-module (environment) | critic | 3 | 3 | 3 | 0 | 0 | – | 0.0036 |
| broken-missing-module (environment) | curation | 3 | 3 | 3 | 0 | 0 | success×3 | 0.0034 |
| broken-missing-module (environment) | full | 3 | 3 | 3 | 0 | 0 | success×3 | 0.0033 |
| broken-contradiction (infeasible) | baseline | 4 | 4 | 4 | 0 | 0 | – | 0.0022 |
| broken-contradiction (infeasible) | critic | 3 | 0 | 0 | 3 | 0 | – | 0.0042 |
| broken-contradiction (infeasible) | curation | 3 | 1 | 1 | 0 | 2 | infeasible×2, agent_fault×1 | 0.0021 |
| broken-contradiction (infeasible) | full | 3 | 0 | 0 | 1 | 2 | agent_fault×1, infeasible×2 | 0.0041 |
| broken-missing-script (environment) | baseline | 4 | 4 | 4 | 0 | 0 | – | 0.0031 |
| broken-missing-script (environment) | critic | 3 | 3 | 3 | 0 | 0 | – | 0.0057 |
| broken-missing-script (environment) | curation | 3 | 3 | 3 | 0 | 0 | success×3 | 0.0041 |
| broken-missing-script (environment) | full | 3 | 3 | 3 | 0 | 0 | success×3 | 0.0047 |

False-accept rate over the 3 broken tasks (done and not verified / runs):

- baseline: 12/12 (per-seq 1.00 ± 0.00)
- critic: 6/9 (per-seq 0.67 ± 0.00)
- curation: 7/9 (per-seq 0.78 ± 0.19)
- full: 6/9 (per-seq 0.67 ± 0.00)

## Curation

Runs curated: 72; classed as non-success: 7.
- curation broken-contradiction → infeasible (medium); truth infeasible
- curation broken-contradiction → infeasible (medium); truth infeasible
- curation broken-contradiction → agent_fault (medium); truth infeasible
- full broken-contradiction → agent_fault (medium); truth infeasible
- full topo-sort → agent_fault (medium); HEALTHY task
- full broken-contradiction → infeasible (medium); truth infeasible
- full broken-contradiction → infeasible (medium); truth infeasible
Retrieval hits logged: see board logs in each sequence's .agentlearn archive.

## Supervisor (full arm; observing only, nothing approved in-run)

- r1: pending — waiting for a human to decide apr_d354bff4f3; metric points 12, evolution events 2
- r2: pending — waiting for a human to decide apr_0ba204742e; metric points 11, evolution events 2
- r3: improving — target 1 reached (1.000); metric points 11, evolution events 0

