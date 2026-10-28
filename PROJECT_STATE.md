# PROJECT_STATE

_Last updated: 2026-10-29 (session 8: UX pass). Update after every major session._

## Status

- **M0 foundations: done.**
- **M1 observe & record: done** (Claude + Codex adapters, real payloads verified).
- **M2 Reflex: done** (heuristics, semantic failure detection, real providers, correction verification).
- **M3 skills & evaluation: done** (SkillForge + safety lint, A/B harness with a real Claude runner, gate/v2, promotion ladder).
- **M4 reuse & portability: done** (reversible Claude install, opt-in injection, export/import untrusted-by-default).
- **Real end-to-end demo: done**, with honest results in `docs/evidence/e2e/README.md` (1 promote, 3 holds).

- **Local UI: done** (`evolve ui`, `packages/ui`, ADR-0010, `docs/ui.md`): trajectories + timeline, lessons with evidence links, skills by lifecycle, A/B + gate decision, audit log, actions (init/attach/detach, reflect, forge, eval with cost confirm, promote, install/uninstall, export), typed-name review/trust, project picker + first-run onboarding. Real screenshots in `docs/evidence/ui/`.
- **Orgs: done** (ADR-0011, `docs/orgs.md`, packages `policy` + `org`, `evolve org …`, UI **Orgs** tab): `org.yaml` (zod, v1), 29 role templates (25 engineering + 4 marketing) as IAM-style policies (default deny), a policy engine with a parsed-shell evaluator (251 tests incl. bypass attempts and the audit regressions), enforcement in a per-agent PreToolUse hook (`evolve org guard`, fails closed, every decision audited), typed-name approval queue, per-type sandboxes (worktree / copy / empty; container refused without docker), budgets + kill switch, org-scoped learning that never leaks across orgs, UI wizard + permissions grid + live view. Real run and screenshots in `docs/evidence/orgs/` (one real haiku agent, $0.0031: 1 real deny, 1 real needs-approval left **pending**).
- **Audit remediation: done** (`docs/audit-remediation.md`; full audit in `/workspace/evolvekit-audit/AUDIT.md`): 6 HIGH + the top-10 list fixed, each with a regression test: undeclared `zod` deps (+ `tests/deps.test.ts`), flag-aware shell analysis (`packages/policy/src/flags.ts`: output flags, in-place rewriters, `find -delete`, jq/awk env, `rg --pre`, `git grep -O`, `sort --compress-program`), secret paths in git arguments, canonical approval fingerprints, a stricter agent env allowlist, `guard.sock` hardening (probe token, gated `record`), human-name hardening, redactor formats, IPv6/reserved ranges, `expandGlobWord` cwd, docs. Open items are listed under Limitations.
- **Orgs v2: done** (ADR-0012, `docs/orgs.md`, evidence `docs/evidence/orgs-v2/`): bubblewrap isolation (`evolve org doctor --probe` 8/8; real network namespace + allowlisted proxy; container mode still refused, no docker/podman), live budget metering that stops agents mid-run (calibration ±6%), Playwright e2e of the Orgs UI (`pnpm test:e2e`), experimental Codex host (real codex binary + mock model only), task board (`evolve org board`; real demo with 3 haiku agents + lead, $0.0083, all actual).

- **Run traces: done** (ADR-0013, `docs/traces.md`, evidence `docs/evidence/trace/`): a normalised, redacted-before-write JSONL trace per org agent run (`.agentlearn/orgs/<org>/traces/`) and per hook-recorded session; the UI **Traces** tab (plus a Trace badge on org agents and Open-as-trace in Trajectories) shows prompt, assistant text, thinking **only as emitted by the host**, tool calls with results, each policy decision with its rule and reason, approvals waited on and who resolved them, skills, diffs, board handoffs and cost/tokens over time; filters, search, problems-only, step-through replay, live SSE for running agents, JSON/HTML export (`evolve trace list|export`). Real evidence: 4 haiku agents, total $0.0093 (all `actual`).
- **Approval resume, macOS Seatbelt, compound shell, git classification, usability pass: done** (ADR-0014, `docs/orgs.md`, `docs/usability-review.md`, evidence `docs/evidence/approval-resume/`): approvals pause the agent by default (300 s, `waitSeconds` override, 0 = old) and release, reject or time out cleanly; resume-run for agents that already ended; a `sandbox-exec` backend with `auto|required|bwrap|seatbelt|none` selection, doctor report and loud no-isolation warnings (**profile/plan/selection unit-tested only, never run on a real Mac**); `&&`, `||`, `;`, pipes, subshells, simple loops and in-sandbox `cd` evaluated per sub-command with every audit attack re-tested; stash/worktree/branch -D/reflog/gc/clean etc. need approval; 14 usability fixes. Real haiku spend for demos: $0.0122.

- **Verify · Curate · Evolve: done** (ADR-0015, `docs/verify-curate-evolve.md`, evidence `docs/evidence/vce/`): optional L3 critic (no tools, task + diff only, fail-closed, 1–3 rounds, per-task matched budget), failure curation (7 classes, only `agent_fault` is learned from; similar-success retrieval), a plateau supervisor that only proposes `team-change` approvals and can never escalate permissions, evolution history and learning doc, all shown in traces and the dashboard card. Experiment: haiku, 4 arms × 7 sequences × 12 tasks, $1.91 counted (≈ $2.33 with discarded and lost runs): **no measurable accuracy gain** (healthy tasks at the ceiling), critic +$0.024 per sequence (+43 %), the contradictory-spec win came from the free no-commit gate, the model critic and curation missed missing-module/script environments.

- **UX pass: done** (ADR-0016, `docs/ux-review.md`, evidence `docs/evidence/ux/{before,after,journey}/`): the dashboard opens on a guided **Start here** (folder picker → one of four starter teams → task → live run with inline approvals and the real cost), grouped navigation (Start / Work / Learning / Project; Orgs → Teams, Traces → Runs), a design system (`packages/ui/assets/ux.css`: light/dark/auto, AA contrast tested, focus ring, empty/loading/error states), a global **Approvals inbox** + bell/toast/title count (same approve/reject endpoints; still a typed human name + "I decide this myself"), plain-language Verify · Curate · Evolve explainers with **one switch and a cost preview**, the outdated-proposal / "Goal reached" wording fix, friendly actionable errors, lower default budgets ($0.25 agent / $1 team / 15 turns), `evolve org clean --branches`, and a phone-sized drawer layout. Tests: `packages/ui/src/ui-ux.test.ts`, `ui-assets.test.ts`, `tests/e2e/ux-ui.e2e.ts` (a stand-in `claude` via `EVOLVEKIT_CLAUDE`; real guard, real approvals). A real first run with `haiku` on a fresh project cost about $0.001 (`docs/evidence/ux/journey/journey.json`); recorded video: `/workspace/ux-journey/first-run.webm` (not committed).

## Health

- `pnpm build && pnpm lint && pnpm typecheck && pnpm test`: see the final numbers in the session report (last full run (Node 20.19, 2026-10-29): all green, 878 passed + 5 skipped across 42 files (4 Codex-host tests skip without the `codex` binary, 1 live-Claude test skips by default); `pnpm test:e2e` 10/10 in real Chromium; a fresh-clone check was not repeated this session: no dependencies changed).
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

- Isolation is bubblewrap process isolation, not a VM: no seccomp, no cgroup limits, no uid separation; the API credential is visible to the host agent inside; nested userns possible; partial /etc; a kernel/bwrap bug breaks it. Needs a host where bwrap + user namespaces work (else `auto` → none, visibly). **Container mode (docker/podman) is not implemented**: they cannot be installed here; `sandbox.mode: container` is refused.
- Collected branches from agents are untrusted code. Review before merging.
- Metering is an estimate (±6% measured on 4 runs). Parallel agents can overshoot the org budget by what they spend between two usage events. An agent killed before any usage is seen is booked at its cap (`upper-bound`).
- **Codex host is experimental**: verified with the real binary but a mock model only (no OpenAI credentials here); `apply_patch` enforcement untested (upstream issue #27833); hosted tools (web search) bypass hooks; no bwrap; tokens not dollars; hook trust bypass flag is used.
- **Task board**: planning quality is not evaluated; handoff = git branch + report; parallel branches are not merged; the board cannot give a role more authority than its policy. Demo scale: 3 tiny tasks.
- Role templates are starting points, not a security audit. Org learning is deterministic over an org's own sessions; the demo produced 0 lessons.
- **Open after the audit:** (1) CI: `ci/github-actions-ci.yml` is still staged, not active (the push token has no `workflow` scope): copy it to `.github/workflows/` yourself. (2) Git history: `git show <sha>` of a commit that once touched `.env`, and secrets under an otherwise allowed path in history, are not blocked by name; rotate anything that was ever committed. (3) The "human" check is a typed-name guard, not authentication (`isolation: none` agents can write approval files); `guard.sock` is unauthenticated against a same-user process in the sandbox (it validates and audits instead). (4) The agent host's own credential is still in the host process environment; the policy denies shell dumps of it. (5) Roles that may run code (`npm test`, `node x.js`, `make`) run that code under the sandbox, with the policy only at the hook. (6) `198.18.0.0/15` is not treated as private because fake-IP DNS (this box) resolves public hosts into it. (7) Not done: `.claude/settings.local.json` gitignore on attach (M5), UI GET endpoints without a token (L3), tiny-cap budget overshoot (L4).
- The `slug-fixers` pending push approval (`apr_c9d4c24348`) is deliberately left for the owner to decide; the e2e test approves only throwaway data.
- `pnpm test:e2e` needs Playwright's Chromium (`npx playwright install chromium`); it is not wired into CI.

### ADR-0014: known limitations

- **Seatbelt is untested on real macOS** (Linux unit tests only); `sandbox-exec` is deprecated; HOME is private there, so auth needs an env token/API key.
- Resume-run carries context in the prompt (new agent, same sandbox), not the old conversation. Long approval waits are wall-clock only (no cost) but nobody is notified.
- Open usability items: no CLI trace viewer, `${PIPESTATUS[0]}`-style expansions still refused, Codex host with a real model and Windows unchecked (`docs/usability-review.md`).

### Traces: known limitations

- Hidden reasoning is not shown and never reconstructed: the haiku runs emitted thinking blocks without readable text, and the UI says so.
- Hook-recorded single-agent sessions have no intermediate text, thinking, token metering or policy decisions. Codex traces carry tokens only. Runs from before traces existed are rebuilt from the run log (no thinking, no per-call links).
- Redaction is pattern-based; trace files are local and gitignored. An SSE reconnect re-sends a snapshot. An org agent's own hook session also shows as a labelled row in the list.
- Not measured: very long traces (thousands of steps) in the browser; the viewer renders every step.

### Verify · Curate · Evolve: known limitations

- No accuracy benefit was shown (n = 7 per arm, ceiling on healthy tasks, one model). The model critic cannot see environment faults from a diff; curation records a run that finishes in a broken environment as a success and its `infeasible`/`agent_fault` label is unstable; a critic revision can lose a correct task (traced once). No supervisor proposal was ever approved in an experiment.
- The critic has no tools by design. Supervisor changes are limited to a fixed library (reviewer role, mandate line).
- Not run: Codex host with a real model, Seatbelt on a real Mac, Windows. Codex-host tests are skipped on a machine without the `codex` binary.

## Environment notes

- Node 20.19.2 → better-sqlite3 pinned to v11 (ADR-0005).
- Run Claude experiments with `--setting-sources project[,local]` (excludes user plugins) and `CLAUDE_CODE_DISABLE_AUTO_MEMORY=1`.
- New packages: scaffold with the package.json/tsconfig pattern of an existing package, then add aliases to root `tsconfig.build.json`, `tsconfig.test.json`, `vitest.config.ts`.
- Outside the repo: `/workspace/codex-probe` (Codex install, mock server, isolated CODEX_HOME), `/workspace/demo-run*` (raw demo dirs).

### UX pass: known limitations

- The live team page still re-renders on a timer (focus is kept only on elements with ids); the Runs list can show an agent run twice (team record + hook session) and has no default filter; the custom-team wizard still says "org" in two places.
- No screen-reader walk-through (structure, labels, live regions and contrast are tested, not a real AT session); English only.
- The folder picker browses the machine the server runs on, by design (local-first); it lists folder names, never file contents.
- Not measured: the first-run flow on macOS or Windows; the Seatbelt/Windows caveats of ADR-0014 still apply.
