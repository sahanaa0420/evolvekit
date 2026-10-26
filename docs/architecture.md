# Architecture

> Models are replaceable; learned agent capability should be portable.

EvolveKit is a local-first capability layer that sits _beside_ an agent host (Claude Code first, Codex next), watches what the agent visibly does, and turns that experience into reusable, evidence-backed guidance stored in a host-neutral `.agentlearn/` directory.

## Loop

```
 observe ─► record ─► reflect ─► lessons ─► skills ─► evaluate ─► promote ─► reuse
 (hooks)   (JSONL+    (Reflex)   (cand.)   (SKILL.md)  (replay/    (status,    (host
           SQLite)                                      A/B)       trust)      adapter)
 └──────────── built in v0.1 ─────────────┘ └──────────────── roadmap ────────────────┘
```

## Packages (pnpm workspace, TypeScript strict, ESM)

| package                     | responsibility                                                                                                                  | depends on                           |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------ |
| `@evolvekit/protocol`       | zod schemas + constants for `.agentlearn/` (Manifest, Lesson, Scope, Provenance, Trust, Privacy, Validation, Decay, precedence) | zod                                  |
| `@evolvekit/trajectory`     | event envelope + per-type payload schemas, ids, redaction, OTel mapping                                                         | protocol, ignore                     |
| `@evolvekit/store`          | append-only JSONL (truth) + SQLite index (derived), lessons as JSON files                                                       | protocol, trajectory, better-sqlite3 |
| `@evolvekit/observer`       | normalize → ignore-filter → redact → id/seq → validate → persist. **Record-only.**                                              | store, trajectory                    |
| `@evolvekit/adapter-claude` | hook payload → observation mapping; reversible attach/detach of project-local hooks                                             | trajectory, protocol                 |
| `@evolvekit/reflex`         | deterministic heuristics → candidate lessons; `ModelProvider` interface + mock                                                  | protocol, trajectory                 |
| `@evolvekit/cli`            | `evolve` binary                                                                                                                 | all                                  |

Dependency rule: host adapters depend on core; core never imports an adapter. Reflex never touches the host.

## Data flow for one Claude Code tool call

1. Claude fires `PostToolUseFailure`. Settings run `node …/cli/dist/bin.js hook claude # evolvekit-managed` with the payload on stdin.
2. The CLI finds the project via `payload.cwd` → nearest `.agentlearn/manifest.json`. If none is found, it exits 0 and does nothing.
3. `mapClaudeHook` → `RawObservation{type:"tool.result", data:{ok:false, error, exitCode}}`. `transcript_path` is dropped.
4. `Observer`:
   - paths matched by `.agentlearnignore` or the built-ins (`.env`, `*.pem`, keys) → their content is replaced;
   - secret rules → `[REDACTED:rule]`;
   - fields over 8 kB → truncated;
   - every one of these is counted in `redactions[]`.
5. `Store.append`:
   - `BEGIN IMMEDIATE`;
   - next `seq` for the session;
   - zod-validate;
   - append the JSONL line;
   - index row;
   - commit.

   This is safe across concurrent hook processes; tested with 3 handles × 30 appends.

6. The hook always exits 0 and prints nothing (stdout from some hooks is injected into model context).

Measured cost: ≈150 ms per hook process on the box (Node start + SQLite open).

## Invariants

- **Never record chain-of-thought.** No schema field exists for it, unknown fields are stripped by zod, and the transcript file is never opened.
- **Observer never influences the host** (no blocking decisions, no stdout).
- **JSONL is the source of truth.** The SQLite index can always be rebuilt (`evolve reindex`), and `doctor` detects drift.
- **Every lesson cites evidence** (`provenance.evidence` ≥ 1 event id), and those ids resolve to recorded events (tested).
- **Raw data is private by default.** `.agentlearn/.gitignore` excludes trajectories/index/logs/backups. Lessons and skills are the shareable artifacts.
- **Attach is reversible.** It only touches `.claude/settings.local.json`, backs up any prior file, identifies its hooks by a marker, and detach restores byte-for-byte (tested).

## Not in v0.1

Skill synthesis, evaluation/replay, promotion, injection back into the host (reuse), Codex adapter, model-backed reflection, OTel export, MCP server. See `roadmap.md`.
