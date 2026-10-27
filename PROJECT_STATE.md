# PROJECT_STATE

_Last updated: 2026-10-27 (session 4: Orgs). Update after every major session._

## Status

- **M0 foundations: done.**
- **M1 observe & record: done** (Claude + Codex adapters, real payloads verified).
- **M2 Reflex: done** (heuristics, semantic failure detection, real providers, correction verification).
- **M3 skills & evaluation: done** (SkillForge + safety lint, A/B harness with a real Claude runner, gate/v2, promotion ladder).
- **M4 reuse & portability: done** (reversible Claude install, opt-in injection, export/import untrusted-by-default).
- **Real end-to-end demo: done**, with honest results in `docs/evidence/e2e/README.md` (1 promote, 3 holds).

- **Local UI: done** (`evolve ui`, `packages/ui`, ADR-0010, `docs/ui.md`): trajectories + timeline, lessons with evidence links, skills by lifecycle, A/B + gate decision, audit log, actions (init/attach/detach, reflect, forge, eval with cost confirm, promote, install/uninstall, export), typed-name review/trust, project picker + first-run onboarding. Real screenshots in `docs/evidence/ui/`.
- **Orgs: done** (ADR-0011, `docs/orgs.md`, packages `policy` + `org`, `evolve org …`, UI **Orgs** tab): `org.yaml` (zod, v1), 25 role templates as IAM-style policies (default deny), a policy engine with a parsed-shell evaluator (167 tests incl. bypass attempts), enforcement in a per-agent PreToolUse hook (`evolve org guard`, fails closed, every decision audited), typed-name approval queue, per-type sandboxes (worktree / copy / empty; container refused without docker), budgets + kill switch, org-scoped learning that never leaks across orgs, UI wizard + permissions grid + live view. Real run and screenshots in `docs/evidence/orgs/` (one real haiku agent, $0.0031: 1 real deny, 1 real needs-approval left **pending**).

## Health

- `pnpm build && pnpm lint && pnpm typecheck && pnpm test`: see the final numbers in the session report (last full run: all green, 405 passed + 1 skipped across 27 files).
- gitleaks clean (full history + docs/evidence).
- CI workflow still staged at `ci/github-actions-ci.yml`: **owner action** to move it into `.github/workflows/` (push token lacks `workflow` scope).

## What exists

- **CLI** (`node packages/cli/dist/bin.js`; `evolve --help`): `init status trajectories inspect doctor attach|detach claude|codex hook reflect lessons forge skills eval promote review|trust demote decay history reuse install|uninstall|inject share export import reindex`.
- **Evidence:** `docs/evidence/e2e/` (README lists every run, disclosures, results). Reproduce run 2 with `scripts/demo-e2e.sh` (≈ $0.25).
- **UI:** `evolve ui [--port 8770] [--project DIR]...` (local-only, see `docs/ui.md`). Demo data for it: `/workspace/demo-run2/ledger` (richest), `/workspace/demo-run*/ledger`, `/workspace/demo-sample` (fixture-driven, mock provider; `scripts/seed-sample.sh`), `/workspace/ui-eval-test` (copy that holds the one real eval started from the UI, HOLD, $0.033).
- **Docs:** protocol amendments, architecture, roadmap, research answers (Q1–Q11), ADR-0007 gate, ADR-0008 reuse/injection, ADR-0009 import, `docs/integrations/codex.md`.

## Key honest findings

- The evaluation gate promotes rarely. On a convention the agent can discover itself, a learned skill adds nothing (18/18 vs 18/18, never consulted).
- On an undiscoverable team preference: 0/18 → 17/18 (promote under gate/v2). The "corrections" in the demo were authored by the demo operator.
- gate/v1 → v2 was amended after an exploratory run; both are on record (ADR-0007).
- A gate **reject** has not been observed in a real run (only in scripted unit tests). A harmful-but-lint-clean skill was only held.
- Codex records no exit codes (inferred ok), project hooks need user trust.

## Known limitations / next up

1. Owner: move CI workflow; human `review`/`trust` of any skill (never simulated; nothing is reviewed/trusted).
2. Same-model, same-project evaluation. Needs multi-project suites and other models.
3. Codex skill reuse (`.agents/skills`), `evolve import gstack`, OTel export, MCP server, retention/pruning, hook latency (~150 ms/hook).
4. Correction detector precision on organic prompts (Q2) is unmeasured.
5. Skill description specificity drives whether a skill is consulted (Q9); SkillForge could add task-intent triggers.
6. `gate` holds are not written to the promotion log (only state changes).

- UI: install is clone-based only (`pnpm link --global` in `packages/cli`, verified); no npm publish, so no registry `npx`. The cost estimate is rough ($0.011/run haiku, $0.06 otherwise). No browser-automation test of the page itself (API + static checks only); screenshots are the visual check. The review/trust form has been exercised only through API tests, never submitted on demo data.

### Orgs: known limitations

- Policy guards Claude Code's tools. Code a role is allowed to run (`npm test`) runs as your OS user; only a container bounds it. **Container mode is not implemented** (this box has no docker); `sandbox.mode: container` is refused with a clear error.
- Network allowlist = checks on web tools / shell network commands, not a firewall.
- A killed/timed-out/crashed agent has unknown cost; its cap is booked as an upper bound. Org budget is a start-time reservation, no mid-run metering.
- Only Claude Code is supported as the org agent host (no Codex enforcement yet). Hooks are the enforcement point: if the host skipped them the policy would not apply (the runner pre-flights the guard and adds `--tools` as a second layer).
- Role templates are starting points, not a security audit. The 25 roles are derived from `/workspace/agent-org`.
- Org learning is deterministic over an org's own sessions; the demo run produced 0 lessons (one short session). The org approval grant flow was exercised in tests, never decided by a human on demo data.
- The UI page is exercised by a Playwright driver (`docs/evidence/orgs/*.cjs.txt`), not by an automated test in CI.

## Environment notes

- Node 20.19.2 → better-sqlite3 pinned to v11 (ADR-0005).
- Run Claude experiments with `--setting-sources project[,local]` (excludes user plugins) and `CLAUDE_CODE_DISABLE_AUTO_MEMORY=1`.
- New packages: scaffold with the package.json/tsconfig pattern of an existing package, then add aliases to root `tsconfig.build.json`, `tsconfig.test.json`, `vitest.config.ts`.
- Outside the repo: `/workspace/codex-probe` (Codex install, mock server, isolated CODEX_HOME), `/workspace/demo-run*` (raw demo dirs).
