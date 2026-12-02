# Changelog

## 0.3.3 (2026-12-02)

- **Phones:** an ink bottom bar holds Overview, Skills, Tests and Approvals (with its count); More opens the full
  menu. On the test screen the whole per-task staff still shows above the bar.
- **Run trace** (and its standalone HTML export) uses the dashboard's notation: kind labels are words instead of emoji,
  replay controls are drawn icons with accessible names, step markers follow the session timeline, the metering chart
  is ink with colour only on denied, failed and waiting ticks, and the exported file uses the new palette.
- **Teams overview:** the four stat boxes are a ruled tally, like the Overview.

## 0.3.2 (2026-12-02)

- **Redesigned dashboard** (`evolve ui`, `evolve demo`). A quieter, denser look for reading evidence: ink rail,
  hairlines, tracked labels, one drawn icon set instead of emoji, colour only where it means something, light and dark
  both first-class. Lifecycle states are shown as fills with their word (dotted candidate, hatched validated,
  cross-hatched reviewed, solid trusted). A test result now reads as one shape: both arms per task mirrored about a
  centre line at one scale, the difference and its 95% interval on a −1…+1 track with the promote threshold, and the
  candidate → validated → reviewed → trusted ladder with the next sign-off. Navigation puts Learn first and Teams
  second. Routes, element ids and the HTTP API are unchanged.
- `evolve <command> --help` prints the help and runs nothing (`evolve ui --help` used to start the server).
- **Fix: a cloned project recorded nothing.** git does not keep empty folders, so a clone of a repo with
  `.agentlearn/` committed had the manifest but no data folders, and every hook failed silently (it could not write
  its session, nor its own error log). The store now recreates the folders whenever it opens.
- **Fix: a correction pasted with a quote bar, bullet or quotes in front** (`▎ No, …`, `> No, …`, `- Don't …`) was not
  recognised. Those leading marks are now ignored.
- `evolve claude` explains that Claude Code runs on its own and is recorded by the hooks; any other unknown command
  gets a one-line pointer to `evolve --help` instead of the whole help text.

## 0.3.1 (2026-12-02)

- The repository lives at [github.com/sahanaa0420/evolvekit](https://github.com/sahanaa0420/evolvekit); the package's
  links point there. No code changes.

## 0.3.0 (2026-12-02)

- **No dependencies.** The store uses Node's built-in SQLite (`node:sqlite`) instead of better-sqlite3, so
  `npx evolvekit demo`, `pnpm dlx evolvekit demo` and `bunx evolvekit demo` all work with no install scripts, no
  native binary download and no compiler. ([ADR-0018](docs/adr/0018-node-sqlite.md))
- **Requires Node ≥ 22.13** (Node 20 reached end of life in April 2026). CI runs Node 22 and 24.

## 0.2.1 (2026-12-02)

- **Suite check before any paid run.** Every task's check must fail on the untouched files (otherwise doing nothing
  counts as success), and an optional reference `solution` per task must pass with the protected files restored.
  It executes the suite's check commands, so it runs only with consent: `evolve eval --check-suite`, or
  automatically before a paid run (`--yes`), which refuses an invalid suite before starting any session. `--plan`
  alone still executes nothing.
- The npm package now ships `LICENSE` and `THIRD_PARTY_LICENSES.md` (the MIT notices of `zod`, `js-yaml` and
  `ignore`, which are bundled into it).
- The repository moved to [github.com/sahanaa0420/evolvekit](https://github.com/sahanaa0420/evolvekit) (old links
  redirect). pnpm users: `pnpm dlx --allow-build=better-sqlite3 evolvekit demo` (pnpm 10 skips the native SQLite
  build otherwise).

## 0.2.0 (2026-12-02)

The open-source release.

**Evaluation (gate/v3)**

- Exact stratified (CMH) test per task, with the Mantel–Haenszel difference and a 95% Newcombe interval on every
  verdict. Guards are compared as rates, and only a significant regression rejects: v2's false-reject rate on identical
  arms falls from 29–40% to under 2%. The two promotion routes share α. Infra-error caps apply per cell. Unmeasured
  guards fail closed. ([method](docs/method.md), [ADR-0017](docs/adr/0017-gate-v3-and-open-interfaces.md))
- `evolve eval --plan` shows power and cost before anything runs. `evolve eval` refuses to spend without `--yes`.
- Only the latest evaluation of a skill's content can be applied, and scripted evaluations never change status.
- Verifier files can be protected from the agent. Total spend and the host-reported model id are recorded.

**Learning**

- Correct lessons:
  - A failure fixed by an edit is recorded as a fix (with the files), not as a "better command".
  - Corrections name the action they corrected.
  - Ambiguous verifier answers are not counted as verified.
  - Model rephrasing is kept apart from evidence.
- One skill per thing you corrected, with a description that says when to use it. Names follow the Agent Skills rules.
- `reflect` with a model sends only new lessons, defaults to haiku with a per-call cap, and reports failures in one
  line.

**Open interfaces**

- `evolve ingest`: learn from any framework's transcripts (OpenAI Chat Completions, OpenAI Responses, Anthropic
  Messages).
- `evolve mcp`: an MCP server that serves validated skills to any MCP client (2025 handshake and 2026-07-28).
- `evolve reuse install` writes to `.claude/skills` and `.agents/skills`. Demoted skills are removed from both.

**Getting started**

- `evolve demo` (or `npx evolvekit demo`) builds a project with a real promoted skill and opens the dashboard. No
  model, no cost.
- Published as one package, `evolvekit`: a single bundled file plus its demo data and dashboard, with
  `better-sqlite3` as its only dependency. `npx evolvekit demo` downloads two packages, not eighteen.

**Fixes**

- macOS:
  - The test suite now passes on macOS (48 tests failed there, all because of the `/var` → `/private/var` symlink).
  - `org doctor --probe` no longer crashes.
  - Seatbelt isolation passes all 8 probes on a real Mac.
- First run:
  - `inspect last` on an empty project explains what to do.
  - `org collect` reports new commits and uncommitted files.
  - doctor suggests re-attaching when hook paths break.
- Security:
  - `org collect` never runs git inside a sandbox, and reads sandbox files without following links or blocking.
  - Ingested tool results honour `.agentlearnignore`.
  - The demo writes to a private per-user folder.
- Lesson mining:
  - Skills whose names collide no longer overwrite each other, and re-forging leaves validated skills alone.
  - A correction after a dangerous command (force-push, `rm -rf`) is kept: the lesson names the command family, the
    full command stays in the evidence.
  - Corrections are tied to the current turn's action, and only to files inside the project.
  - Descriptions at the 1024-character limit pass lint. Lessons a validated skill covers are not forged again.
  - `ingest` tells same-named files apart and adds only the new turns of a grown transcript.
  - `reflect --verify` never pays twice for a rejected correction; `reflect --json` prints only JSON.
- Tests can never reach a real (paid) agent.

**Project**

- [docs/guide.md](docs/guide.md): what EvolveKit does, a worked example, every command, cross-agent use and an FAQ.
- CI on Linux and macOS. Security policy, contributing guide, code of conduct, issue templates. Private build-machine
  paths removed.

## 0.1.0 (2026-10-29)

First working version: observe, reflect, forge, evaluate (gate/v2), promote and reuse for Claude Code, with Codex
recording. Governed agent teams (orgs), traces and the local dashboard.
