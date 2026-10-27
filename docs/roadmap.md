# Roadmap

## M0: foundations ✅ (2026-10-27)

Environment audit, verified interop research, protocol 0.1, ADRs, monorepo, CI.

## M1: observe & record ✅ (core) / 🔶 (hardening)

- ✅ Trajectory schema, redaction, `.agentlearnignore`, Observer, JSONL+SQLite store
- ✅ CLI: `init status trajectories inspect doctor reindex attach/detach hook`
- ✅ Claude Code adapter (9 hook events), reversible project-local attach
- ✅ Real trajectory captured from `claude -p` (docs/evidence)
- 🔶 Perf: a ~150 ms Node cold start per hook. Option: a tiny long-lived local daemon, or appending raw to a spool file and normalizing lazily.
- 🔶 Exit-code blind spots for piped shell commands (Q3)
- 🔶 Retention: max size/age for trajectories, `evolve prune`

## M2: Reflex ✅ (2026-10-27)

- ✅ Heuristics: failure→success, user corrections, repeated failures, fix-procedure; evidence ids, scope, dedup/reinforcement
- ✅ Semantic failure detection for piped commands and hosts without exit codes (Q3)
- ✅ Providers: Claude CLI, OpenAI-compatible, mock, redacting wrapper; `reflect --provider X --verify` (correction verification)
- ⏭ More heuristics (edit→test-pass procedures, edit churn tuning, permission denials), correction precision on organic prompts (Q2)

## M3: skills & evaluation ✅ (2026-10-27)

- ✅ SkillForge: clustering, deterministic synthesis, grounded model polish, safety lint (secrets, dangerous commands incl. destructive git/rm, injection phrases, URLs, policy conflicts), rule-level dropping
- ✅ Evaluate: A/B with mechanical verifiers, seeded order, real Claude runner, Fisher/permutation stats, guard tasks
- ✅ Promotion: gate/v2 (ADR-0007), human-only review/trust, decay/conflict demotion, audit log
- ⏭ Larger, multi-project suites; model-diverse evaluation; a judge for non-mechanical tasks

## M4: reuse & portability ✅ (2026-10-27)

- ✅ Claude reuse: reversible `.claude/skills/` install; opt-in capped SessionStart injection (live verified)
- ✅ Codex adapter built against a live payload probe (record only)
- ✅ `evolve share`, audience-filtered `export`, untrusted-by-default `import`
- ⏭ Codex skill reuse (`.agents/skills`), `evolve import gstack`, `evolve export --otel`, MCP server, retention/pruning, hook latency
- ⏭ Move `ci/github-actions-ci.yml` to `.github/workflows/` (needs a token with `workflow` scope: owner action)
