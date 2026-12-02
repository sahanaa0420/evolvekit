# Roadmap

## M0: foundations ✅ (2026-10-27)

Verified interop research, protocol 0.1, ADRs, monorepo, CI (Linux + macOS).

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
- ✅ Promotion: gate/v2 (ADR-0007) → **gate/v3** (ADR-0017: stratified exact test, Newcombe CI, rate-based guards), human-only review/trust, decay/conflict demotion, audit log
- ✅ `evolve eval --plan` (power and cost), `--yes` cost guard, latest-evaluation-only promotion, protected verifier files
- ⏭ Larger, multi-project suites; model-diverse evaluation; a judge for non-mechanical tasks

## M4: reuse & portability ✅ (2026-10-27)

- ✅ Claude reuse: reversible `.claude/skills/` install; opt-in capped SessionStart injection (live verified)
- ✅ Codex adapter built against a live payload probe (record only)
- ✅ `evolve share`, audience-filtered `export`, untrusted-by-default `import`
- ✅ Skills for every agent: `.agents/skills` (Codex, Cursor, Gemini CLI, Copilot, OpenCode, Goose); `evolve mcp` (MCP server); `evolve ingest` (OpenAI / Anthropic transcripts) — ADR-0017
- ⏭ `evolve import gstack`, `evolve export --otel`, retention/pruning, hook latency

## M5: open-source launch ✅ (2026-12-02)

- ✅ `evolve demo` / `npx evolvekit demo`, publish-ready packages, CI on Linux and macOS, community files, method doc
- ⏭ Placebo-skill arm; multi-project, multi-model benchmark (`evolve bench`); correction-detector precision on organic prompts; publish to npm (owner)

## M6: proposed next

- 🔷 **Evaluate on every agent.** A Codex runner (`codex exec --json`) beside the Claude one, so a skill is promoted per
  agent and a skill learned from one agent is measured on the others before it is installed there.
- 🔷 **Project facts for new sessions.** Mined from recorded sessions, not written by a model: the commands that build
  and test the project, files that change together, where the last session stopped. Served over MCP and the
  session-start reminder, labelled as untested, with evidence links and decay, so a new session does not start from
  scratch.
