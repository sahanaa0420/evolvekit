# ADR-0003: Host adapters via native lifecycle hooks

- Status: accepted (2026-10-27)

## Decision

Each host gets a thin adapter that:

- (a) maps the host's hook payload to a host-neutral `RawObservation`;
- (b) installs/removes its hooks reversibly and project-locally.

The Claude adapter uses `.claude/settings.local.json` hooks that run `evolve hook claude`. Hooks print nothing and always exit 0.

## Why hooks

- They are the sanctioned extension point.
- They are structured, include tool inputs and outputs, and exclude reasoning.
- Codex now exposes the same event names (`PreToolUse`, `PostToolUse`, `UserPromptSubmit`, `Stop`, `SessionStart/End`…), verified in the OpenAI docs, so the adapter shape transfers.

MCP was rejected as the capture surface because it only sees MCP tools.

## Consequences

- About 150 ms per event per process; acceptable for v0.1 (roadmap: daemon).
- Codex requires a hook trust step and has unverified payload fields, so it must be probed before building.
