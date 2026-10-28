# ADR-0013: Per-run traces (transparency into how an agent works)

- Status: accepted (2026-10-28). Extends ADR-0010 (UI) and ADR-0012 (metering, board).

## Context

An org agent produced a run log, an audit line per policy decision, an approval file, a spend line and board events, but a person could not see _how the agent worked_ without joining five files by hand, and single-agent (hook-recorded) sessions had only a flat event timeline. The request: show all of it, live and afterwards, "properly".

"All of it" has a hard edge. We can show what the host emits and what our own code decides. We must not try to extract reasoning the host does not emit.

## Decision

1. **One event model, `TraceEvent` (v1)**, with kinds `prompt, text, thinking, tool_call, tool_result, decision, approval, skill, diff, handoff, usage, status, result`. Calls, results, decisions, approvals, skills and diffs are joined by `callId` (the host's tool_use id; the guard records it on its audit rows).
2. **Persisted as JSONL under `.agentlearn`**: `orgs/<org>/traces/<agent>.jsonl` (written live by the runner as the stream arrives) and `traces/sessions/<id>.jsonl` (derived from the trajectory when first viewed). **Redaction happens before the write** (the same `Redactor` as everywhere, text capped at 8000 chars, tool input at 4000, a line at 40 KB). Nothing unredacted is ever on disk or on the wire; every API response and export is redacted again as defence in depth.
3. **The trace is a view, not a second source of truth.** Policy decisions (`audit.jsonl`), approvals (`approvals/*.json`), board events (`board.jsonl`) and spend are merged in at read time from their own files, so a human approving something a minute later appears in the trace of a run that is already over. Runs recorded before this ADR are rebuilt from `runs/<agent>.jsonl` and labelled as such.
4. **Thinking: only what the host emitted.** A `thinking` event carries text only if the stream contained readable thinking text; otherwise it says "no readable text emitted by the host" (this is what the real haiku runs do). Redacted-thinking blocks are shown as such. The reasoning-key drop in the redactor stays; trace thinking is stored under `text` so it is kept when it exists and still scrubbed for secrets. `EVOLVEKIT_TRACE_THINKING=0` stops even emitted thinking text from being stored; `EVOLVEKIT_TRACE=0` turns tracing off.
5. **Live = Server-Sent Events** (`GET …/traces/org/<org>/<agent>/stream`): a snapshot, then only new events (the file's signature is polled every 400 ms), `end` when the agent finishes, a ping every 15 s; closing the server ends open streams. Same local-only Host check and security headers as every route.
6. **Viewer = one dependency-free script** (`packages/ui/assets/trace-view.js`) used by the dashboard and inlined into **exported HTML**, so an exported file renders offline with its own CSP (`default-src 'none'`), no network, and untrusted text only ever enters via `textContent`. Replay is client-side stepping over the loaded events (play/pause, speed, scrub, ←/→).
7. **Export**: JSON (`evolvekit-trace`, version 1) and HTML, honouring the active filters, from the UI and `evolve trace export`.

## Consequences

- Cost is shown with its kind (`estimated` while running, `actual` once the host reports `total_cost_usd`; Codex shows tokens, not dollars).
- Single-agent sessions are thinner: hooks record prompts, tool calls/results and the final message, not intermediate text, thinking, tokens or policy decisions. The UI says so on the page.
- An org agent's own hook session also appears in the session list; it is labelled as such and never shown as live.
- A trace is evidence of what was emitted and decided, not proof of why. It does not make the model's reasoning visible, and the UI does not claim to.
- Trace files can contain whatever the agent printed, after redaction. They live under `.agentlearn` (gitignored) and follow the same retention as the other run files.
