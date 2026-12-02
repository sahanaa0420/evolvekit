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
| `@evolvekit/adapter-codex`  | Codex hook mapping (real-payload verified) + reversible project-local attach                                                    | trajectory, protocol                 |
| `@evolvekit/providers`      | `ModelProvider`s: Claude CLI, OpenAI-compatible, mock, redacting wrapper (opt-in, redacted inputs only)                         | protocol, trajectory                 |
| `@evolvekit/skillforge`     | lessons → clustered candidate skills; safety lint (secrets, dangerous commands, policy conflicts); grounded model polish        | store, providers, protocol           |
| `@evolvekit/evaluate`       | A/B harness, mechanical verifiers, real Claude runner, Fisher/permutation stats, pre-registered gate                            | store, protocol                      |
| `@evolvekit/promote`        | evaluation-gated `candidate → validated`; human-only review/trust; decay/conflict demotion; audit log                           | store, evaluate                      |
| `@evolvekit/reuse`          | reversible install of validated skills into `.claude/skills/`; opt-in SessionStart injection                                    | store                                |
| `@evolvekit/portability`    | audience-filtered export; untrusted-by-default import                                                                           | store, skillforge                    |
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

- **Nothing learned is trusted automatically.** The gate can only produce `validated`; `reviewed`/`trusted` need a named human. Imported artifacts are always `candidate`/`untrusted`.
- **Reuse is reversible and project-local** (manifest with sha256; never overwrites unmanaged files; no `~/.claude` writes).
- **The gate rule is fixed in code and recorded verbatim** in every evaluation; a rule change is a new version (`gate/v2`, ADR-0007; `gate/v3`, ADR-0017), never a silent edit. Only the latest evaluation of a skill's content can be applied.

## Loop as built

`observe (hooks, or evolve ingest for any framework) → record → reflect (heuristics, semantic failures, optional verified model pass) → forge (one skill per subject, lint, grounded polish) → evaluate (A/B, real runner, gate/v3) → promote → reuse (.claude/skills, .agents/skills, inject, MCP) → export/import`.

## Not built

OTel export, `evolve import gstack`, a placebo-skill evaluation arm, retention/pruning, hook latency work. See `roadmap.md`.
