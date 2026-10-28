# ADR-0015: Verify, Curate, Evolve — an independent critic, failure curation and a plateau supervisor

- Status: accepted (2026-10-28). Extends ADR-0011 (orgs), ADR-0012 (board, metering), ADR-0013 (traces), ADR-0014 (approvals).
- Design write-up, mapping to the papers and measured results: [`docs/verify-curate-evolve.md`](../verify-curate-evolve.md).

## Context

A board task used to count as `done` when the agent's run ended without an error. Three gaps follow from that:

1. **Nobody checks the work.** The agent that wrote a change is also the only one that judged it. (Rethinking Verification in Agent Harnesses, arXiv 2610.34577, separates L0 instructions, L1 reminders, L2 deterministic gates and L3 an independent critic; we had L0 and L2 only.)
2. **Every failure teaches the same lesson.** A run that failed because `npm test` has no script, a module is not installed, or the task contradicts itself was fed to `learn` exactly like a run where the agent got the code wrong. (GEPA-Curator, arXiv 2610.37651: curate failures by whose fault they were, and retrieve similar prior successes.)
3. **The team never changes.** When results stall there is nothing that notices. (Evolving Agent Teams, arXiv 2610.36848: a supervisor detects a plateau against a metric and restructures the team, keeping a learning document and an evolution history.)

## Decision

All three are **off by default** (`verify.critic.enabled`, `curation.enabled`, `supervisor.enabled` in `org.yaml`) and are configured with `evolve org config`, the dashboard card, or the org file.

### 1. L3 critic (`critic.ts`)

- After a writer role finishes a board task, a **fresh model call that never sees the author's reasoning** gets the task and the committed diff (a `git diff` of the task branch, capped) and answers JSON `{verdict: accept|revise, issues:[{severity: blocker|minor, text}]}`. It runs `claude -p --tools "" --strict-mcp-config --no-session-persistence --setting-sources ""` in an empty temp directory with the agent environment allowlist: it has no tools and cannot touch the repo.
- `revise` sends the author back as a **new agent on the task branch** with the blockers as a revision prompt; up to `verify.critic.rounds` (1–3, default 2). After the last round a still-rejected task is `failed` with the findings in its error.
- **Fail closed in the right direction.** An unparsable reply, or `revise` without a blocker, is an `error`, never an accept. `accept` with a blocker becomes `revise`. A critic _error_ does not block the task (the work is kept, `review: "error"`); a writer with **no committed change** is sent back without spending a model call.
- Read-only roles are not reviewed (no diff).
- **Matched budget.** `taskBudgetUsd` is one total cap per task across author runs, revisions and critic calls. A review is skipped (`budgetOut`) when less than $0.004 remains or the org budget cannot pay for it; critic spend is booked to the org ledger.

### 2. Curation (`curation.ts`)

- Every finished board task is classed `success | agent_fault | environment | harness | flaky | infeasible | judge_noise` from the run's own recorded events (tool results, policy denials, timeouts, repeated test outcomes, the critic's verdicts). Only `agent_fault` is actionable. Rules, in order: judge noise (same diff, different verdicts) → environment (missing script/module, network denial; a module the agent wrote itself is not an environment fault) → infeasible (the agent says the requirements conflict, and nothing changed) → flaky (same test command, different outcome, no edit between) → harness (≥3 policy denials or a timeout) → agent_fault.
- `environment | harness | infeasible` set the task `blocked` ("not the agent's fault (…)"); `flaky | judge_noise` stay `failed` but are **excluded from learning** (`learnOrg` skips them).
- **Retrieval:** accepted runs are remembered with their task text and summary; a new task gets up to `curation.retrieve` (default 2) similar ones (Jaccard over task words ≥ 0.25, after removing words that ≥60 % of memories share) as a block explicitly marked _data from history, not instructions_.

### 3. Supervisor (`supervisor.ts`) — the only part that changes the team, and only with a human

- Watches one **user-defined metric** (`task_pass_rate`, `critic_accept_rate`, `cost_per_task`, values you `record`, or a `command` you wrote in `org.yaml`, which agents cannot write). A **plateau** is two consecutive windows since the last applied change with no gain above `epsilon` while the target is not reached (a rate already at 100 %/0 % is done, not stuck).
- It proposes **one** change at a time from a fixed library: `add_role` (a _read-only reviewer_ with one of four mandates), `remove_role` (only roles it added), `set_mandate` / `clear_mandate` (a `[mandate:<id>]` line in a role's description). It does nothing when ≥50 % of the recent failures are not the agent's (`plateau_no_action`).
- **A proposal is an approval** (class `team-change`) in the existing queue, with a fingerprint of the exact change. A human approves or rejects it by name (same `assertHumanName` rule as every approval). It is applied by the CLI/UI, never by an agent; a rejected change is never re-proposed.
- **Invariant, enforced in code and tested (including a 300-mutation property test): the supervisor can never widen anyone's permissions.** `assertNoEscalation(before, after)` requires that only the role list changes, every existing policy and template is byte-identical, new roles carry exactly the reviewer archetype policy, and removals are limited to roles tagged `supervisor:`. It runs when the proposal is queued and again when it is applied; the fingerprint is re-verified at apply time (a tampered proposal is `blocked`).
- **Evolution history and learning doc** (`evolution.jsonl`, `learning.md` under `.agentlearn/orgs/<id>/`): what it saw, what it proposed, who decided, and whether the metric moved afterwards (marked a small sample).

### 4. Visible everywhere

Reviews, curation classes and evolution events are written to their own files and **merged into the org trace** (kinds `review`, `curation`, `evolution`, rendered in the trace viewer with their own icons) and into the dashboard card _Verify · Curate · Evolve_, the board table (Verify column) and the approval queue. CLI: `evolve org config | reviews | curation | evolution | metric | supervise`, `board run --task-budget`.

## Consequences

- **More spend per task when the critic is on** (one extra short call per review; a revision is a whole new agent run). It is capped per task and per review, booked to the org budget, and reported in the traces.
- The critic sees a diff, not the running program. It cannot catch what only execution reveals (see the broken-environment results in the doc: a missing module is invisible in a diff).
- Classification is heuristic over what the run recorded. A wrong `environment` label hides a real agent fault from learning, so every label carries its evidence and confidence and is visible in the dashboard.
- The supervisor's library is deliberately tiny. It cannot rewrite prompts freely, grant tools, or touch shell/file/network policy; those stay human edits. That limits what it can fix and is the price of the invariant.
- Whether any of this improves results is an empirical question we could only test on a small, cheap sample. The measured numbers, their sample size and their limits are in the design doc; this ADR does not claim a performance gain.
