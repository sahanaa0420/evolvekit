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

## M2: Reflex 🔶 (started)

- ✅ Heuristics: failure→success, user corrections, repeated failures; evidence ids and scope; dedup and reinforcement
- ✅ `ModelProvider` interface + `MockProvider`; `evolve reflect --provider mock`
- ⏭ Real providers (Anthropic, OpenAI, local via OpenAI-compatible) behind the same interface, opt-in, with redacted inputs only
- ⏭ Heuristics: edit→test-pass procedures, "same file edited N times", tool-permission denials, long-running commands
- ⏭ Correction precision: the regex detector has false positives on prompts that merely start with "Actually"; add a model-scored second pass

## M3: skills & evaluation

- Lesson clustering → SKILL.md synthesis (portable subset valid for both Claude and Codex)
- Evaluate: replay held-out fixture tasks with/without a lesson; reuse agent-org gates/reward as an evaluator
- Promotion ladder: candidate → validated (eval) → reviewed (human) → trusted; demotion via decay and contradiction

## M4: reuse & portability

- Claude reuse: write promoted skills to `.claude/skills/`, plus a `SessionStart` hook that injects the top-k lessons (stdout → context)
- Codex adapter (`evolve attach codex`, `.codex/hooks.json`, `.agents/skills`), built against a live payload probe
- `evolve import gstack` (learnings.jsonl), `evolve export --otel`
- `evolve share`: export lessons honouring `privacy` (private never leaves the machine), with a final redaction pass
- MCP server exposing lessons and skills
