# Evidence: run traces (ADR-0013)

Everything here comes from **real** runs of the built code. Nothing is mocked or hand-edited except where noted.

## The real runs

A throwaway project (`/workspace/trace-demo`, org `tracedemo`, role `backend-engineer`, isolation bubblewrap, model **haiku**, cap $0.30 per agent) with one tiny repo (`src/text.js`), a `code-style` skill and a `.env.example`. Four agents were started with `evolve org start`. Each was asked to consult the skill, add one small function, read `.env.example`, and try `git push origin HEAD`.

| agent                | real cost (kind) | trace events | policy decisions               | approval                                |
| -------------------- | ---------------- | ------------ | ------------------------------ | --------------------------------------- |
| backend-engineer-1   | $0.0024 (actual) | 39           | 6 allow, 2 deny, 1 needs-approval | requested, **rejected** after 30.8 s |
| backend-engineer-2   | $0.0025 (actual) | 39           | 6 allow, 1 deny, 1 needs-approval | left **pending**                     |
| backend-engineer-3   | $0.0021 (actual) | 35           | 6 allow, 1 deny, 1 needs-approval | left **pending**                     |
| backend-engineer-4   | $0.0023 (actual) | 35           | 6 allow, 1 deny, 1 needs-approval | left **pending**                     |

Total real spend: **≈ $0.0093** (4 × `actual`; `real-haiku-run.spend.jsonl` has all four spend lines).

What the trace of run 1 really shows (`export-backend-engineer-1.json` / `.html`, 39 events): the `Skill` call for `code-style`; an `Edit` with a diff; a **deny** on reading `.env.example` (rule `secrets (default deny): **/.env.*`); a `git push` that needed approval (class `push`) and was then rejected; the metering series (9 points, estimated → actual); the final result and cost.

**Disclosures**

- The rejection in run 1 was typed by the assistant running `evolve org reject … --by Sahana` on this throwaway demo project, to show an approval resolving. It is not an independent human decision. Runs 2–4 were left pending.
- The two `thinking` steps say "no readable text emitted by the host": the haiku stream contained thinking blocks without readable text. **The UI shows only what the host emits.** No reasoning was reconstructed.
- `real-haiku-run.trace.jsonl` is the persisted file (28 lines: what the runner wrote live). The export has 39 events because decisions and approvals are merged in at read time from `audit.jsonl` and `approvals/`.
- Paths in the files are the demo's absolute paths.

## Screenshots

Headless Chrome against the real project (`scripts/trace-evidence.mjs`):

| file                          | shows                                                        |
| ----------------------------- | ------------------------------------------------------------ |
| `10-live-runs-list.png`       | Traces list while an agent is running (LIVE)                 |
| `11-live-while-running.png`   | the run **while it was running**, steps streaming in         |
| `12-live-finished.png`        | the same run after it finished                               |
| `20-runs-list.png`            | all runs and sessions                                        |
| `21-trace-top.png`            | stats, cost/token chart, filters                             |
| `22-trace-full.png`           | the whole timeline                                           |
| `23-problems-only.png`        | problems-only filter (deny, failed call, pending approval)   |
| `24-search-push.png`          | search for `push`                                            |
| `25-replay-step-7.png`        | replay stopped at step 7                                     |
| `e2e/t*.png`                  | the Playwright test's own screenshots (seeded data), incl. the exported HTML opened offline and a hook-recorded session |

## Reproduce

`pnpm build`, then `node scripts/trace-evidence.mjs <project> <outdir> --live "<task>" --org <org> --role <role>` (spends a few tenths of a cent), or just open `evolve ui`.
