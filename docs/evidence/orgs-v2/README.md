# Orgs v2: evidence (2026-10-27, Asia/Calcutta)

Everything here was produced on this box. Model spend is real and listed; nothing is simulated except where a "mock" is named.

| what | files | result |
| --- | --- | --- |
| **Isolation self-test** (bubblewrap, 8-check attack battery) | `isolation-probe.txt` | 8/8 PASS: project files and `.env` invisible; org dir/audit/approvals invisible; `/usr`, `/etc`, `/` read-only (EROFS); only the sandbox dir writable; no route to 1.1.1.1 or 10.0.0.1 (ENETUNREACH); proxy refuses unlisted host, port 22, 169.254.169.254, localhost (403); api.anthropic.com reachable via proxy; hook fails closed (exit 2) when the supervisor is silent. |
| **Live metering** | `metering/` | Real mid-run stop: cap $0.0015, stopped at estimated $0.0015 after 2 messages, status `budget`, booked `estimated`. Calibration on four real haiku runs vs the host's final cost: +6%, +3%, -3.2%, -0.4% (an estimate, not exact). `meter.spend.jsonl`: one `actual` row. |
| **Browser e2e** (Playwright, real Chromium, real UI server, throwaway data) | `e2e/01…08-*.png`, `tests/e2e/orgs-ui.e2e.ts` | 3 tests pass: wizard creates an org; a pending push is approved by typing a human name (`06` shows a machine-like name, "claude", refused; `07` approved); audit feed. Not the `slug-fixers` approval, which stays pending for the owner. It found and fixed a real UI race (hashchange on first load). |
| **Codex host** (real codex 0.164.0, **mock model**) | `codex-host-test.txt` | 4 tests pass: secret read denied via PreToolUse hook; push queued for approval; allowed command runs and tokens are recorded; bwrap refused. No real-model run (no OpenAI credentials here). |
| **Task board, real demo** | `board/` | See below. |

## Task board demo

Demo repo: a tiny JS text library. Org `textteam`: roles orchestrator, backend-engineer, unit-test-engineer, documentation-engineer; budget $0.60 org / $0.15 agent; isolation auto (bwrap, network via proxy); all agents `haiku`.

**Run 2 (`run2.txt`, `run2.board.jsonl`, `run2.spend.jsonl`, `run2.audit.jsonl`, screenshot `../board-01-org-with-task-board.png`)**: the lead planned 3 tasks; t1 (backend) implemented `wordCount`; t2 (tests) and t3 (docs) both started from t1's branch and received its report; t2 wrote tests (`node --test`: 7/7 pass on its branch); t3's README edit was committed by the orchestrator inside bwrap because the documentation role has no shell (`committed` event, commit author "EvolveKit orchestrator"). Cost, all `actual`: lead $0.0009, t1 $0.0025, t2 $0.0029, t3 $0.0020 = **$0.0083** (org shows $0.0082 spent after rounding in the CLI line). The audit has 29 decisions, 2 of them real denies: two agents tried `npm` against registry.npmjs.org and the proxy refused it (scope allows no network).

**Run 1 (`run1.txt`, `run1.*`)**: same plan, before the commit helper existed. t3's edit was left uncommitted in its sandbox, so nothing was handed on (a real defect found by the demo and fixed). Cost: lead $0.0023, t1 $0.0027, t2 $0.0029, t3 $0.0033 = $0.0111.

Total real board-demo spend: about **$0.019**. Phase total including the earlier metering/isolation runs is a few cents; one earlier row (iso agent 3, $0.20 `upper-bound` from a pre-fix exit-127 bug) is a bogus cap booking, not real spend.

## Limits shown by this evidence

- Planning quality was not evaluated: the lead produced a sensible 3-task plan for a tiny goal; that says nothing about hard goals.
- The handoff is a git branch plus a text report. No merging of parallel branches is done (t2 and t3 branch from t1 independently).
- Isolation is process-level (see `docs/orgs.md`: no seccomp, cgroups, or uid separation).
