# PROJECT_STATE

_Last updated: 2026-10-27 (session 1). Update after every major session._

## Status
- **M0 (foundations): done.**
  - Audit, verified interop research, protocol 0.1, 6 ADRs, monorepo, CI.
- **M1 (observe & record): core done.**
  - Claude Code adapter verified against a real `claude -p` session (22 events, 1 redaction).
- **M2 (Reflex): started.**
  - 3 deterministic heuristics, a `ModelProvider` interface and a mock.

## Health
- `pnpm build && pnpm lint && pnpm typecheck && pnpm test`: all green, **69 tests** across 10 files.
- CI: workflow staged at `ci/github-actions-ci.yml`. It is not active yet because the push token lacks `workflow` scope; see `ci/README.md`.
- gitleaks clean (test vectors allowlisted by path).

## What exists
- **CLI** (`node packages/cli/dist/bin.js`): `init`, `status`, `trajectories`, `inspect <ses|prefix|last> [--json]`, `doctor`, `attach|detach claude`, `hook claude`, `reflect [--provider mock]`, `lessons [--json]`, `reindex`.
- **Evidence:** `docs/evidence/` holds the real JSONL, inspect output and lesson. Reproduce with `scripts/demo-real-trajectory.sh` (≈$0.15).

## Known limitations / next up
1. Piped shell commands mask failures (Q3). Add an output-based failure detector at lower confidence.
2. ~150 ms per hook (a Node process each time). Consider a spool file or daemon.
3. Codex adapter: probe the real payloads first (Q5).
4. Real model providers (opt-in); skill synthesis; evaluation harness (Q1).
5. Retention and pruning; `evolve share` enforcing `privacy`.

## Environment notes
- Node 20.19.2 → better-sqlite3 pinned to v11 (ADR-0005).
- Run experiments with third-party plugins disabled: `--settings '{"enabledPlugins":{"ruflo-core@ruflo":false,"octo@nyldn-plugins":false,"superpowers@anthropic-plugin-directory":false}}'`.
- Superpowers 6.4.2 and Claude Octopus 11.15.1 are installed user-wide (Step 0). gstack, pstack and agent-org still load and work.
