# EvolveKit local dashboard (`evolve ui`)

A single-page dashboard for everything the CLI does: trajectories and their event timelines, lessons with evidence links, skills by lifecycle state, A/B evaluation results with the gate decision, and the audit log. It is **local-only**: it binds `127.0.0.1`, loads nothing from the network (no CDN, no fonts, no telemetry), and redacts secrets in everything it shows.

![overview](evidence/ui/01-overview.png)

## Quickstart (for anyone, any project)

Not published to npm (and not hosted anywhere), so install from a clone:

```bash
git clone https://github.com/sahanaa0420/evolvekit && cd evolvekit
pnpm install && pnpm build                    # Node >= 22.13

# Option A: put `evolve` on your PATH (symlink into the clone; remove with `pnpm rm --global @evolvekit/cli`)
(cd packages/cli && pnpm link --global)
# Option B: no install, call it by path
alias evolve="node $PWD/packages/cli/dist/bin.js"

cd ~/my-project                               # any repo, with or without .agentlearn/
evolve ui                                     # → http://127.0.0.1:8770/  (Ctrl-C to stop)
```

Open the printed URL. What you see depends on where you started it:

| you ran `evolve ui` …                                         | the UI shows                                                                                                                                                                                                   |
| ------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| inside a project that has `.agentlearn/` (any sub-directory)  | that project (the closest parent with `.agentlearn/` is found automatically)                                                                                                                                   |
| inside a folder without `.agentlearn/`                        | a **first-run setup** page for that folder (nothing is changed until you click)                                                                                                                                |
| with `--project DIR` (repeatable, `DIR` or `DIR/.agentlearn`) | those projects in the **project picker** (top-left); combine with the cwd project                                                                                                                              |
| any time                                                      | **+ Add project…** adds another absolute path; the list is remembered in `~/.evolvekit/projects.json` (`EVOLVEKIT_HOME` overrides). **Forget** only removes it from that list; project files are never touched |

Options: `--port N` (default 8770; `--port 0` picks a free one), `--project DIR` (repeatable). There is deliberately no `--host`: it always binds `127.0.0.1`. Running it on a remote machine? Use an SSH tunnel (`ssh -L 8770:127.0.0.1:8770 host`) instead of exposing it.

### First-run onboarding (in the UI)

The dashboard opens on **Start a run** (ADR-0016): **1** choose a folder (browse, paste a path, or create a new git project folder; one click sets it up), **2** pick a starter team (One AI developer, Developer + reviewer, Explorer read-only, Documentation writer), **3** describe the task, choose a spending limit ($0.05 / $0.10 / $0.25) and tick the cost box, **4** watch it run: plain status, spend bar, what it is doing, and an inline Approve/Reject card if it needs you. When it finishes you see what it said, its branch, the real cost, and a button that brings the branch into your project for review (a `git fetch`; nothing is merged).

Navigation: **Learn** (Overview, Sessions, Lessons, Skills, Tests) · **Teams** (Start a run, Teams, Runs, Approvals) · **Project** (Audit log). The bell and the **Approvals** count show agents waiting for you; Approve/Reject needs your typed name and the "I decide this myself" box. The theme button cycles auto / light / dark. Below 900 px wide the menu is a drawer. Keyboard: Tab starts at a skip link; Escape closes dialogs.

Setup details (the same steps, done by hand from the Overview):

1. **Initialise this project** → runs `evolve init` (creates `.agentlearn/`; consider adding it to `.gitignore`).
2. **Attach Claude Code / Codex** (Overview → _Agent hooks_) → runs `evolve attach claude|codex`. Hooks are written to the **project-local** `.claude/settings.local.json` / Codex project config only; your global `~/.claude` is never modified. Codex asks you to trust the new hooks the first time you open it.
3. **Detach (undo)** sits next to every attach and runs `evolve detach …`, which removes exactly the hooks we added (and the config file, if we created it). Verified by a test: init → attach → detach leaves no `.claude/settings.local.json` behind.
4. Use your agent as usual, then come back: **Reflect → Forge → Evaluate → Promote → Install/Export** are buttons on the Overview and Skills pages.

## Views

| view      | shows                                                                                                                                                                                                                                                                                               |
| --------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Overview  | the latest test (verdict line and the per-task staff), skills by stage, counts, the learning loop with action buttons (reflect, forge, install/uninstall, injection on/off, export), hook attach state                                                                                              |
| Sessions  | session list + event timeline (prompts, tool calls/results, failures-only filter, expandable raw event)                                                                                                                                                                                             |
| Lessons   | ruled rows: title, body, trigger, status, trust, confidence, and **evidence links** that jump to the exact event in the timeline                                                                                                                                                                    |
| Skills    | four columns: candidate → validated → reviewed → trusted (rejected/deprecated below), with a legend for the fills; detail page with the latest test, human review, `SKILL.md`, provenance, evaluations                                                                                              |
| Tests     | per-skill list with a compact without/with mark; detail: verdict, lifecycle ladder with the next sign-off, both arms per task mirrored on one staff, the difference and its 95% interval against the promote threshold, guard tasks, per-trial table, and the **gate decision** with the fixed rule |
| Traces    | per-run transparency: what each agent was asked, said, called, was allowed or denied, waited on, changed and cost, live (SSE) and replayable, with filters, search and JSON/HTML export. Guide: [`docs/traces.md`](traces.md), ADR-0013                                                             |
| Audit log | gate and human status changes (`promotions.jsonl`) plus every action run from the UI (`.agentlearn/logs/ui.log`)                                                                                                                                                                                    |

Screenshots (real, headless Chrome against real demo data): [`evidence/ui/`](evidence/ui/).

### Orgs

The **Orgs** view creates and runs policy-enforced agent teams (wizard, permissions grid, live view with approval queue and kill switch). It has its own guide: [`docs/orgs.md`](orgs.md) and ADR-0011. API: `GET /api/p/:id/org-templates|orgs|orgs/:org|orgs/:org/audit`, `POST /api/p/:id/orgs|orgs/:org/settings|orgs/:org/roles|orgs/:org/roles/remove|orgs/:org/actions/:name` (the last one runs the CLI as a job). Orgs v2 adds an isolation selector (wizard/settings), isolation and live spend on agent cards, and a **Task board** card (actions `board-plan`, `board-run`, `board-clear`; plan and run need a cost confirmation). ADR-0014 adds: pending approvals show whether an agent is paused on the call (and how long it will wait), a **Resume run** dialog for ended agents, a **Collect branch** button on clone-sandbox agents (actions `resume-run`, `collect`), an isolation banner (bwrap / Seatbelt / none, with a warning when none), and `required` in the isolation selector. ADR-0015 adds a **Verify · Curate · Evolve** card (critic rounds, curation and retrieval, supervisor metric and plateau, evolution history and learning doc, a _Check for plateau_ action), a **Verify** column in the board table and a note on `team-change` approvals saying exactly what the proposal changes and that it cannot widen permissions. A Playwright browser test covers the wizard, typed-name approval and the VCE flow: `pnpm test:e2e`.

## Actions and their guard rails

Every button runs the same `evolve` CLI (the server spawns it with a fixed argv; there is no shell string), shows live output in the jobs drawer, and is appended to the audit log.

- **Reflect / Forge** take a provider: `mock` (offline, free), `claude` (calls your Claude CLI), `openai` (needs `OPENAI_API_KEY`).
- **Run A/B evaluation** (skill page) makes real agent calls and costs money. The dialog shows the run count and a **rough** dollar estimate (clearly labelled an estimate; the CLI prints the measured cost afterwards) and requires ticking a confirmation. The server refuses (HTTP 428) unless the request echoes the exact estimate it computed. Bundled example suites are selectable; or give a path to your own suite JSON. Measured example: 10 runs from the UI cost **$0.033** (`evidence/ui/eval-via-ui.txt`).
- **Apply gate (promote)** moves a skill to _validated_ only if a recorded evaluation passes the fixed rule. It cannot override it.
- **Review / Trust are human-only.** They exist only inside an explicit form on the skill page: you type your own name and tick a confirmation. The server rejects missing confirmation (428) and empty, one-character, or machine-like names such as `ui`, `auto`, `bot`, `gate`, `claude` (422), and the CLI independently requires the skill to be _validated_ first. No other code path in the page calls review/trust (a test greps for that). The decision is logged as `human:<name>`.
- **Install / Uninstall** (Claude reuse) and **injection on/off** are the same reversible operations as `evolve reuse …`.
- **Export** writes a redacted, audience-filtered bundle to `.agentlearn/exports/`.

## Security model

- Binds `127.0.0.1` only. `Host` must be `127.0.0.1:<port>` or `localhost:<port>` (DNS-rebinding guard).
- All `POST`s need a per-process random token (embedded in the page), a local `Origin` if one is sent, and `Content-Type: application/json`. A web page on another origin cannot read the token, so it cannot trigger actions.
- Strict CSP (`default-src 'none'`, inline script/style only, `connect-src 'self'`), `nosniff`, no CORS headers.
- Redaction at the display layer with the same rules used when recording (API keys, tokens, private keys, credentials in URLs, …), applied to every API response and job output.
- Anyone who can already run commands as you on the machine could run the CLI anyway; the UI does not add privilege, it adds no network exposure.

## How to test it end to end

### A. Zero cost, no agent needed (about 10 s)

```bash
scripts/seed-sample.sh /tmp/evk-sample        # replays fixtures/*.jsonl, mock reflect, forge (offline, free)
cd /tmp/evk-sample && evolve ui               # open http://127.0.0.1:8770/
```

You get 3 trajectories (one with a failure→recovery, a user correction, a repeated failure), 4 lessons with evidence links, 3 candidate skills. Try: click an evidence chip on Lessons; open a skill and note that review/trust refuse until it is _validated_; try **Run A/B evaluation** and cancel at the cost screen (nothing runs without the confirmation tick). This is fixture data, not a real session.

The same loop on the CLI (all of these were run while writing this page):

```bash
mkdir /tmp/evk-sample2 && cd /tmp/evk-sample2
evolve init
for f in pnpm-failure user-correction multi-step; do
  sed "s#/repo/demo#$PWD#g" /path/to/evolvekit/fixtures/$f.jsonl | while IFS= read -r l; do printf '%s' "$l" | evolve hook claude; done
done
evolve status && evolve trajectories
evolve reflect --provider mock && evolve lessons
evolve forge && evolve skills                  # three candidates
evolve attach claude && evolve detach claude   # reversible, project-local
evolve doctor
evolve export --audience self --out sample.agentlearn.json
evolve reuse install                           # skips candidates: "not yet validated by the evaluation gate"
evolve review learned-pm-install --by "Your Name"   # refused: must be "validated" first
```

### B. With your real agent

```bash
cd ~/my-project && evolve ui                   # onboarding: Initialise, Attach Claude Code
claude                                         # work as usual; correct it when it is wrong
# UI: Reflect (provider claude, verify) → Forge → skill page → Run A/B evaluation → Apply gate
```

Equivalent CLI (the evaluation spends real money, about $0.19 per 60 trials with the `haiku` alias; start with `--trials 1` to see the mechanics for a few cents):

```bash
evolve reflect --provider claude --verify && evolve lessons
evolve forge --provider claude && evolve skills
evolve eval <skill> --suite packages/ui/assets/examples/suite-owner.json --trials 6 --runner claude --model haiku
evolve promote <skill>                         # candidate → validated only if the gate passes
evolve reuse install                           # reversible; `evolve reuse uninstall` undoes it
evolve review <skill> --by "Your Name"         # human-only: reviewed, then `evolve trust …`
```

The bundled suites test the demo project family (`acme-ledger`); they are examples of the format (see `docs/protocol-agentlearn.md` and `packages/evaluate/src/suite.ts`). For your own repo write a suite whose tasks are checked by a command.

### C. The automated tests

`pnpm test` includes `packages/ui/src/ui.test.ts`: Host/Origin/token/CSRF checks, no external resources in the page, read API for every view, redaction, project auto-detection from sub-directories, picker add/forget, cost-confirm gating, the typed-name review/trust rules, export path safety, and an init → attach → detach round trip through the real CLI.
