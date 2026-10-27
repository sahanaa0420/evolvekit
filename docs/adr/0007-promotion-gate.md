# ADR-0007: Evaluation-gated promotion (gate/v1 → gate/v2)

- Status: accepted (2026-10-27)

## Decision

A skill moves `candidate → validated` **only** through a recorded A/B evaluation (`evolve eval` → `evolve promote`), under a rule fixed in code and stored verbatim in every `Evaluation`.

- Arms: same tasks, same prompt; treatment installs the skill at `<workdir>/.claude/skills/<name>/SKILL.md`. Seeded random trial order, infra-error retry (errors excluded from stats), clean temp workdirs, mechanical verifiers (never a model judge).
- Promote only if: real runner (scripted never promotes); safety lint passed; ≥ 6 trials/arm and ≤ 10% infra errors; no guard regression; the skill was **consulted** in ≥ 50% of treatment trials; AND either quality (pass-rate Δ ≥ +0.15, one-sided Fisher p < 0.05) or efficiency (Δ ≥ 0, turns −25%, permutation p < 0.05, cost not up > 10%).
- Reject on safety failure, guard regression, or significantly worse treatment. Otherwise hold.
- `validated → reviewed → trusted` is **human-only** (`evolve review|trust --by NAME`); the gate never touches trust. Demotion: rejected re-evaluation, decay, or manual; a changed skill (new content hash) re-enters as `candidate`; stale evaluations and tampered skills are refused.

## Amendment: gate/v2 (what changed and why)

gate/v1 counted attribution only when the agent used the `Skill` tool. Exploratory run B1 (`docs/evidence/e2e/run2-owner-header/eval-B1-exploratory-gatev1.out`) measured baseline 0/18 vs treatment 18/18, but the Skill tool was used in only 5/18 trials (the agent otherwise read the installed `SKILL.md` directly), so gate/v1 held a clearly skill-caused improvement. gate/v2 changes **only** criterion (5): "consulted" = Skill tool **or** a tool call whose input references `skills/<name>`. Only a boolean is derived; tool inputs are never stored. The change was made after seeing B1, so B1 stays recorded as exploratory (verdict under v1: HOLD) and a **confirmatory** run B2 (new seed) was evaluated under v2.

## Consequences

Holds are common and expected (see the null result in run1). A hold is not logged as a promotion; only state changes are.
