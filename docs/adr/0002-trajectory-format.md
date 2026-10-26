# ADR-0002: Trajectory format: typed events, append-only JSONL, externally visible only

- Status: accepted (2026-10-27)

## Decision

- A trajectory is a sequence of typed events (`session.*`, `user.prompt`, `tool.call`, `tool.result`, `agent.stop`, …).
- Each event has a common envelope (id, sessionId, seq, ts, host, source, redactions) and per-type `data` validated by zod.
- They are stored as one JSONL file per session.
- **Chain-of-thought is out of scope by construction:**
  - no schema field;
  - zod strips unknown keys;
  - adapters never read host transcripts.

## Alternatives considered

- **OpenTelemetry spans as the native format:** GenAI semconv is `development` stability (verified), and span trees are awkward for appendable per-process hook writes. Kept as an export mapping instead.
- **Host transcript files:** they contain reasoning, have unstable formats, and are host-specific. Rejected.

## Consequences

- Easy to diff, grep and replay.
- Concurrent writers need a seq authority, which is the SQLite transaction (ADR-0005).
