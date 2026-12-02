# Changelog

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
- Publish-ready packages, plus an unscoped `evolvekit` package.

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
- Tests can never reach a real (paid) agent.

**Project**

- CI on Linux and macOS. Security policy, contributing guide, code of conduct, issue templates. Private build-machine
  paths removed.

## 0.1.0 (2026-10-29)

First working version: observe, reflect, forge, evaluate (gate/v2), promote and reuse for Claude Code, with Codex
recording. Governed agent teams (orgs), traces and the local dashboard.
