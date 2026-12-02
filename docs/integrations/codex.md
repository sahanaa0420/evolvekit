# Codex integration

Verified against **codex-cli 0.164.0**, using a live probe (real Codex binary, offline mock Responses server, isolated `CODEX_HOME`). Fixture: `fixtures/codex/real-probe-codex-0.164.0.jsonl`; mock server: `scripts/codex-mock-responses-server.mjs`; live end-to-end capture through `evolve attach codex`: `docs/evidence/e2e/codex-live/`.

## Use

```bash
evolve init
evolve attach codex      # writes .codex/hooks.json (project-local, reversible)
# Codex only runs project hooks you have trusted: review and trust them in Codex (/hooks).
codex ...
evolve inspect last
evolve detach codex      # removes exactly what attach added
```

## What is verified (real payloads)

- Hooks configured in a project `.codex/hooks.json` fire: `SessionStart`, `UserPromptSubmit`, `PreToolUse`, `PostToolUse`, `Stop`.
- **Project hooks require trust.** Without trusting them (via `/hooks`, or `--dangerously-bypass-hook-trust` which is only for sandboxes/probes) Codex does not run them. `evolve attach codex` prints this; it never edits Codex's trust state.
- The `Bash` `PostToolUse` payload gives `tool_response` as a **plain string** with **no exit code**. There is no `PostToolUseFailure`.
- No `SessionEnd` event was observed for `codex exec`; the session stays open in `evolve trajectories` (marked `(open)`).

## Consequences (honest limitations)

- The adapter maps every Codex tool result to `ok: true, okSource: "inferred"`. Reflex's semantic detector (`# fail N`, `FAIL`, `ERR!`, tracebacks …) can still flag failures from the output text, at a 0.6 confidence discount and with a `+semantic` source suffix. A failing command with quiet output is invisible on Codex (the live capture's `echo hi; exit 3` is recorded as `ok`).
- Skills: `evolve reuse install` writes validated skills to `.agents/skills/`, which Codex reads (ADR-0017). `evolve mcp` serves them too (`codex mcp add evolvekit -- evolve mcp`).
- Evaluation still drives Claude Code only: a skill promoted there is installed for Codex without being measured on Codex.
- The SessionStart reminder (`evolve reuse inject on`) is wired for Claude Code only.
- Chain-of-thought is never recorded (same invariant as Claude).
