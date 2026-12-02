# Open-source launch ("100x") Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make EvolveKit the obvious, rigorous, host-agnostic way to give any coding agent learned skills that are _proven_ to help, and make a GenAI research engineer able to see it work in under a minute.

**Architecture:** Keep the existing pipeline (observe → reflect → forge → evaluate → promote → reuse). Fix its statistics and integrity (gate/v3), fix mining correctness, then open it up: generic trajectory ingest in, Agent Skills (`.agents/skills`) + MCP out, a zero-cost `evolve demo`, publish-ready packages, and a README that leads with the thesis and the numbers.

**Tech Stack:** TypeScript (ESM, Node ≥ 20.10), pnpm workspaces, vitest, zod, better-sqlite3. No new runtime dependencies.

**Spec:** the owner's brief (this conversation, 2026-12-02): audience = GenAI research engineers and strong developers; impressive at first glance, instantly usable, "core and generic"; fix what exists and add a lot; owner delegated every how-decision. Research inputs: landscape/standards brief (SkillsBench 2602.12670: self-generated skills ≈ no gain → the gate is the thesis), core-loop review (8 verified bugs), macOS first-run journey.

## Global Constraints

- No new runtime dependencies; dev-only additions need a reason.
- Every behaviour change ships with a test that fails without it; no model calls in tests.
- Results are reported honestly: n, model, cost, and what did not work.
- Recorded evaluations keep their gate rule text verbatim (v1/v2 strings stay in code).
- Never install a skill whose status is `candidate|rejected|deprecated` unless the user opts in explicitly.
- Path comparisons use realpath when one side comes from git, `process.cwd()` or a symlink.
- Nothing is published or pushed; the owner runs `npm publish` / `git push`.

## Review Focus

1. Imbalanced arms (errored trials dropped from one arm only) → gate must compare rates, never raw counts (Task 1 test `guard uses rates when arms differ in n`).
2. A suite with a single primary task → stratified test equals Fisher exactly (Task 1 test `one stratum equals fisherOneSided`).
3. Ingest input with reasoning/thinking blocks or system prompts → never recorded (Task 7 test `drops thinking and system content`).
4. MCP client that speaks only the 2025 handshake, and one that speaks only 2026-07-28 → both get tools (Task 8 tests `legacy initialize` and `modern discover`).
5. A demoted skill already installed in `.claude/skills` and `.agents/skills` → removed on demotion (Task 3 test `demotion uninstalls from every host`).

---

### Task 1: gate/v3 statistics

**Files:** Modify `packages/evaluate/src/stats.ts`, `gate.ts`, `harness.ts`, `packages/protocol/src/index.ts`; Test `packages/evaluate/src/stats.test.ts` (new), `evaluate.test.ts`.

**Interfaces — Produces:**

- `type Stratum = { tPass: number; tN: number; bPass: number; bN: number }`
- `exactStratifiedP(strata: Stratum[], tail: "greater" | "less"): number | null` — exact conditional (CMH) test: per stratum X_t ~ Hypergeometric(N=tN+bN, K=tPass+bPass, n=tN); convolve pmfs; P(ΣX ≥ obs) or ≤. Strata with tN=0 or bN=0 are dropped.
- `mhRiskDifference(strata: Stratum[]): number | null` — Σ w(pt−pb)/Σw, w = tN·bN/(tN+bN).
- `newcombeInterval(tPass, tN, bPass, bN, z = 1.959964): [number, number] | null` — hybrid Wilson score (Newcombe 1998, method 10).
- `permutationLowerStratified(groups: { t: number[]; b: number[] }[], iterations, seed): number | null` — labels permuted within each task.
- `simulatePower(o: { tasks: number; trialsPerArm: number; baseRate: number; effect: number; reps?: number; seed?: number }): number` — Monte-Carlo power of the _actual_ v3 quality rule.
- Protocol `Evaluation.stats` gains optional `method`, `deltaMH`, `deltaCI: [number, number]`, `stratifiedP`, `reverseStratifiedP`, `guardDelta`, `guardP`; `Evaluation.spentUsd?`; `harness.runner.resolvedModel?`; `TrialRecord.model?`.

**gate/v3 rule (record verbatim as `PROMOTION_RULE_V3`):** REJECT if safety fails; guard tasks significantly worse (exact stratified, one-sided, p < α); or primary significantly worse (p < α). HOLD if scripted runner; < 6 completed trials in the smaller arm; infra errors (primary + guard) > 10 %; skill consulted < 50 %; observed guard pass-rate drop > 0.10 (not significant: "possible regression"); or no benefit. PROMOTE on quality (exact stratified p < α/2 and Δ_MH ≥ 0.15) or efficiency (Δ_MH ≥ 0, turns −25 % with stratified permutation p < α/2, cost ≤ +10 %). α = 0.05; α/2 = Bonferroni over the two routes. Report Δ with its 95 % Newcombe interval.

- [ ] Tests: `one stratum equals fisherOneSided` (several tables); `two strata: hand-computed p` (strata (3/3 vs 0/3),(2/3 vs 1/3)); `newcombe matches published example` (Newcombe 1998 Table II: 56/70 vs 48/80 → [0.0524, 0.3339]); `guard uses rates when arms differ in n` (baseline 10/10, treatment 10/12 → not REJECT, HOLD with "possible regression"); `identical guards never reject` (12/12 vs 11/12 → not REJECT); `recorded run2 trials promote under v3`.
- [ ] Implement; harness builds strata per task; guard errors count toward the error rate.
- [ ] `pnpm build && npx vitest run packages/evaluate` → PASS. Commit.

### Task 2: harness integrity

**Files:** `packages/evaluate/src/harness.ts`, `runner.ts`, `suite.ts`; Test `evaluate.test.ts`, `runner.test.ts`.

- Suite `Task.protect?: string[]` (paths from `task.files`): rewritten from the suite before `verify` runs. Demo suite `fixtures/demo/suite-owner.json` protects `.ci/check.mjs`.
- `Evaluation.spentUsd` = sum of `costUsd` over every attempt (retries, guard, errored).
- Claude runner reads the model id from the stream-json `system/init` event → `TrialRecord.model`; evaluation records the most common as `harness.runner.resolvedModel`. `HARNESS.version` = CLI `VERSION`.
- [ ] Tests: `verifier files are restored before verify` (scripted runner overwrites `.ci/check.mjs` with `exit 0`; trial fails); `spentUsd counts retried attempts`; `runner parses model from init event`. Implement. Commit.

### Task 3: promotion integrity + power planning

**Files:** `packages/promote/src/index.ts`, `packages/cli/src/commands.ts`, `packages/reuse/src/index.ts`; Tests next to them.

- `applyEvaluation` applies only the latest evaluation of the current `contentHash`; `--evaluation <id>` that is not the latest → `PromotionError` naming the cherry-picking risk. Scripted evaluations never change status (they are recorded only).
- After any status change to `rejected|deprecated` (apply, `demote`, `decay`), the CLI removes that skill from every installed host (Task 6 `uninstallSkills(root, { names, host: "all" })`).
- `evolve eval <skill> --plan [--baseline-rate 0.5] [--effect 0.3] [--cost-per-run 0.011]`: table of trials/arm {6,10,15,20,30} → power (via `simulatePower`) and estimated cost; no runs.
- `evolve eval` without `--plan` prints planned runs and the worst-case spend cap and asks to confirm unless `--yes` (non-TTY without `--yes` refuses).
- [ ] Tests: `cherry-picked evaluation is refused`; `scripted reject does not change status`; `demotion uninstalls from every host`; `eval --plan prints power table`. Implement. Commit.

### Task 4: lesson-mining correctness

**Files:** `packages/reflex/src/heuristics.ts`, `provider.ts`, `packages/protocol/src/index.ts` (Lesson `suggestion?: string`), `packages/skillforge/src/synth.ts`, `packages/cli/src/main.ts`; Tests in `packages/reflex`, `packages/skillforge`.

- `failureThenSuccess`: no lesson if a file-editing tool (`Edit|Write|MultiEdit|NotebookEdit|apply_patch`) ran in the same session between the failure and the success.
- `userCorrections`: body records the agent's last action before the correction (`After the agent ran \`<last tool call or final message>\`, the user said: "…"`).
- `verifyCorrections`: an answer that is neither YES nor NO keeps the lesson labelled `+ambiguous:<provider>` and counts as an error.
- `refineWithModel` writes `lesson.suggestion` (never `body`), catches per-lesson errors, and is only called for lessons not already stored. `grounded()` keeps checking against title/body/trigger only, so model text can't ground itself. CLI `reflect` with a real provider defaults to `--model haiku`, prints the number of model calls first, and turns provider failures into one line.
- [ ] Tests: `edit between failure and success is not a variant lesson`; `correction lesson names the corrected action`; `ambiguous verifier answer is not verified`; `refined text never enters body or grounding`. Implement. Commit.

### Task 5: one skill per preference, specific triggers, Agent Skills compliance

**Files:** `packages/skillforge/src/cluster.ts`, `synth.ts`, `lint.ts`; Tests in `packages/skillforge`.

- Corrections cluster by the paths/tools of the corrected action (fallback: one cluster per correction), not one `prefs` bucket. Key stays stable: `pref:<path or tool or fingerprint>`.
- Deterministic description: `Use when <editing/creating files under X | running Y> in this project: <first clause of the rule>` (≤ 1024 chars per the Agent Skills spec).
- Lint enforces the spec: name `^[a-z0-9]+(-[a-z0-9]+)*$`, ≤ 64, matches directory; description 1–1024.
- [ ] Tests: `two unrelated corrections become two skills`; `description names the path the correction was about`; `lint rejects spec-invalid names`. Update existing expectations. Commit.

### Task 6: skills for every agent (`.agents/skills`)

**Files:** `packages/reuse/src/index.ts`, CLI `reuse` handler; Test `reuse.test.ts`.

- `type ReuseHost = "claude" | "agents"`; dirs `.claude/skills` and `.agents/skills`; manifests `reuse-claude.json`, `reuse-agents.json`.
- `installSkills(root, o & { host?: ReuseHost | "all" })`, `uninstallSkills(root, o?: { names?: string[]; host?: ReuseHost | "all" })`; CLI default `--host all`. `.agents/skills` is read by Codex, Cursor, Gemini CLI, Copilot, OpenCode, Goose.
- [ ] Tests: `installs into both hosts by default`; `uninstall by name removes only that skill`. Commit.

### Task 7: generic trajectory ingest

**Files:** Create `packages/observer/src/ingest.ts`; CLI `ingest` command; Test `packages/observer/src/ingest.test.ts`, fixtures `fixtures/ingest/{openai-chat,openai-responses,anthropic}.json`.

- `parseConversations(text: string): Conversation[]` accepts a JSON object `{messages}`, an array of messages, an array of conversations, or JSONL (one conversation or one message per line). Formats auto-detected: OpenAI Chat Completions (`tool_calls`, `role:"tool"`), OpenAI Responses items (`function_call`, `function_call_output`, `message`), Anthropic Messages (`tool_use`, `tool_result`, `is_error`).
- `toObservations(c: Conversation, host: string): RawObservation[]` → `session.start`, `user.prompt`, `tool.call`, `tool.result` (Anthropic: `ok = !is_error`, `okSource:"host"`; OpenAI: `ok:true`, `okSource:"inferred"`), `agent.stop` (final assistant text), `session.end`. System prompts and `thinking`/`reasoning` content are dropped.
- `evolve ingest <file…> [--host NAME]` runs observations through `Observer` (redaction applies); prints sessions/events added.
- [ ] Tests: one per format; `drops thinking and system content`; `redacts secrets in tool output`; `reflect finds a failure→success lesson in ingested data`. Commit.

### Task 8: MCP server (`evolve mcp`)

**Files:** Create `packages/cli/src/mcp.ts`; Test `packages/cli/src/mcp.test.ts`.

- Newline-delimited JSON-RPC on stdio; logs to stderr only. Dual era: `initialize` (echo client version if in `["2025-11-25","2025-06-18","2025-03-26"]`, else `2025-11-25`), `notifications/initialized`, `ping`; and `server/discover` → `{resultType:"complete", supportedVersions:["2026-07-28","2025-11-25"], capabilities:{tools:{}}, _meta:{"io.modelcontextprotocol/serverInfo":{name:"evolvekit",version}}, instructions, ttlMs:3600000, cacheScope:"private"}`. Requests carrying `_meta["io.modelcontextprotocol/protocolVersion"]` other than supported → error `-32022` with `{supported, requested}`. Every 2026-era result carries `resultType:"complete"`; `tools/list` adds `ttlMs:300000, cacheScope:"private"`. Unknown tool → `-32602`.
- Tools: `recall {task, limit?=3}` (validated/reviewed/trusted skills ranked by token overlap with name+description+body; returns bodies), `get_skill {name}`, `record_feedback {text, about?}` (stores a candidate lesson `source:"mcp:feedback"`, untrusted), `status {}`.
- [ ] Tests: `legacy initialize then tools/list`; `modern discover then tools/call recall`; `unsupported version → -32022`; `recall never returns candidates`. Commit.

### Task 9: `evolve demo` (zero cost, no API key)

**Files:** Create `packages/cli/src/demo.ts`, `packages/cli/demo/` (fixture sessions copied from `fixtures/`, the recorded run-2 lesson + skill, and `run2-evaluation.json` reconstructed from `docs/evidence/e2e/run2-owner-header/eval-B2.out`, labelled as such); Test `tests/demo.test.ts`.

- `evolve demo [--dir D] [--port 8770] [--no-ui]`: fresh project dir (default `<tmpdir>/evolvekit-demo`, replaced only if it carries the demo marker), replays sessions, reflects (mock), forges, imports the recorded real skill + evaluation (re-analysed under v3), installs it, then starts the dashboard and prints the URL and three next commands.
- [ ] Test: `demo --no-ui builds a project with sessions, lessons, a promoted skill and its evaluation`. Commit.

### Task 10: first-run fixes

**Files:** `packages/cli/src/main.ts`, `org.ts`, `packages/ui/src/*` (cwd registration), `packages/org/src/sandbox.ts` (collect report).

- `inspect last` with no sessions → "No sessions recorded yet. Run `evolve attach claude`, then use `claude` here." (exit 0).
- `ui --project X` does not also register the cwd; help text names `EVOLVEKIT_HOME`.
- `org collect` reports commits ahead of base and uncommitted files left in the sandbox.
- `doctor` failing hook-path check suggests re-running `evolve attach <host>`.
- `--help` lists `eval` flags (`--trials --runner --model --max-budget-usd --concurrency --seed --plan --yes`).
- [ ] One test per item. Commit.

### Task 11: publish-ready packages

**Files:** every `packages/**/package.json`; root `package.json` (`release` script); `packages/cli/README.md`.

- Add `repository`, `homepage`, `bugs`, `engines`, `keywords`, `publishConfig.access=public`; CLI `files` includes `demo/` and `README.md`.
- Verify: `pnpm -r pack` into a temp dir, `npm i -g` the tarballs, `evolve demo --no-ui` works from outside the repo. Commit. (Publishing itself is the owner's step.)

### Task 12: docs that sell it honestly

**Files:** `README.md` (rewrite), `docs/method.md` (new), `docs/assets/loop.svg` (new), `docs/evidence/macos/`, `PROJECT_STATE.md`, `docs/roadmap.md`, `docs/audit-remediation.md`, `docs/environment-audit.md` (remove: internal box audit), `CHANGELOG.md` (new).

- README order: one-line thesis → why (SkillsBench citation) → 60-second demo → install → works with (Claude Code, Codex, any MCP client, any `.agents/skills` agent, any framework via ingest) → how it works (diagram) → results table with CIs → comparison table → orgs (short) → limitations → docs.
- `docs/method.md`: gate/v3 definition, why each choice, power table, threats to validity, re-analysis of the recorded runs.
- Screenshots of `evolve demo` with `scripts/ux-shots.mjs`.
- [ ] `pnpm lint` (prettier) and `tests/docs.test.ts` pass. Commit.

### Task 13: verification and review

- [ ] `pnpm build && pnpm lint && pnpm typecheck && pnpm test` green; `pnpm test:e2e` green.
- [ ] Fresh clone → README quick start → `evolve demo` works.
- [ ] Adversarial review of the branch; fix confirmed findings.
