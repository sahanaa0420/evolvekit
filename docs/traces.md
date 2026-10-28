# Run traces: how an agent thinks and works

Open it: `evolve ui` → **Traces** (or the **Trace** badge on an agent in an org, or **Open as trace** on a trajectory). From a terminal: `evolve trace list`, `evolve trace export <org/agent|session-id> [--format json|html] [--out FILE]`.

![live trace](evidence/trace/11-live-while-running.png)

## What a trace shows

| step kind           | where it comes from                                                                            |
| ------------------- | ---------------------------------------------------------------------------------------------- |
| Task                | the prompt the agent was started with                                                          |
| Assistant, Thinking | the assistant text blocks and **only the thinking text the host emitted** (see below)          |
| Tool + Result       | each tool call with redacted input, the redacted output, ok/failed, duration                   |
| Policy              | the guard's decision for that call: effect, matched rule (or approval class), reason, resource |
| Approval            | requested → waiting → approved/rejected, by whom, how long it waited                           |
| Skill, Diff         | `Skill` tool calls; Edit/Write calls as a red/green diff                                       |
| Handoff             | board task assignment, start, finish and branch handoff                                        |
| Metering            | tokens and cost over time (estimated while running, actual at the end)                         |
| Status, Finished    | session init (model, tools, skills, MCP servers), final result and cost                        |

A call, its policy decision, its approval and its result are one card. Cards open by themselves when something is denied, failed or waiting.

**Critic, curation and supervisor steps (ADR-0015).** When enabled, the trace of a board task also shows a 🔍 _Critic_ step per review round (verdict, issues with severity, cost, round number, and whether the author was sent back), a 🧪 _Curation_ step (class, evidence, confidence, whether the run counts for learning, and the similar past successes that were given to the agent) and a 🧭 _Supervisor_ step (plateau seen, proposal, who decided, applied or rejected). They come from `reviews.jsonl`, `curation.jsonl` and `evolution.jsonl` next to the board log.

**Approval waits and resumes.** A call that paused for approval shows the time it waited (`waitedMs`) and how it ended (granted / rejected / timed out); a resumed run starts with a "resumed from <agent>" marker linking to the run it continues (ADR-0014).

## Using it

- **Filter** by kind (chips with counts), by tool, **Problems only** (failures, denials, pending approvals), and free-text **search** (text, tool, rule, reason, file).
- **Replay**: _Replay_ hides everything after the cursor; step with ←/→ or the buttons, play at 0.5–4×, or scrub.
- **Live**: running agents show a LIVE badge and new steps stream in (SSE); _follow_ keeps the newest step in view.
- **Export** JSON or HTML with the current filters. The HTML file is self-contained: open it from disk, offline.

## What is stored, and where

`.agentlearn/orgs/<org>/traces/<agent>.jsonl` (org agents, written live) and `.agentlearn/traces/sessions/<id>.jsonl` (hook-recorded sessions, derived on first view). One redacted JSON object per line. Decisions, approvals and board events are merged in from their own files when you open a trace, so a late approval shows up in an old run. Set `EVOLVEKIT_TRACE=0` to turn tracing off, `EVOLVEKIT_TRACE_THINKING=0` to never store thinking text.

## What it does not show

- **Hidden reasoning.** The host decides what it emits. If a thinking block arrives with no readable text (the case for the real haiku runs in the evidence), the trace says exactly that. Nothing is inferred or reconstructed.
- Single-agent sessions recorded by hooks have no intermediate assistant text, thinking, token metering or policy decisions; the page says so.
- Runs from before traces existed are rebuilt from the run log (labelled as rebuilt from the run log): no thinking text, no per-call policy links.
- Codex runs report tokens, not dollars (the cost shown is an upper bound), and only the item types Codex emits.
- Redaction is pattern-based. A secret in an unrecognised format could survive; the files are local and gitignored.

## API

`GET /api/p/:id/traces` · `…/traces/org/<org>/<agent>[?kinds=a,b&q=&tool=&problems=1]` · `…/traces/session/<id>` · `…/stream` (SSE: `snapshot`, `trace`, `end`) · `…/export?format=json|html` (same filters). GET only; local-only Host check; every response redacted.

Real evidence (a small haiku org agent, real cost): [`evidence/trace/`](evidence/trace/README.md).
