# EvolveKit (humus-gent)

**Models are replaceable; learned agent capability should be portable.**

EvolveKit is an open-source, local-first capability layer for coding agents. It observes what an agent _visibly_ does (prompts, tool calls, results, final messages; never chain-of-thought), records it as redacted trajectories, reflects on them to derive evidence-backed lessons, and, on the roadmap, promotes them into portable skills that any host (Claude Code now, Codex next) can reuse. Everything lives in a versioned `.agentlearn/` directory in your project.

```
observe → record → reflect → lessons → skills → evaluate → promote → reuse
└──────── v0.1 ─────────┘
```

## Quick start

```bash
pnpm install && pnpm build
alias evolve="node $PWD/packages/cli/dist/bin.js"
cd ~/some-project
evolve init
evolve attach claude      # reversible; project-local hooks
claude                    # work as usual
evolve inspect last
evolve reflect && evolve lessons
evolve doctor
evolve detach claude
```

Real output from a recorded Claude Code session is in [`docs/evidence/inspect-output.txt`](docs/evidence/inspect-output.txt).

## Layout

| path                       | what                                                                                                                                                                                                                                          |
| -------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `packages/protocol`        | `.agentlearn` schemas (zod), precedence, decay                                                                                                                                                                                                |
| `packages/trajectory`      | event schema, ids, redaction, OTel mapping                                                                                                                                                                                                    |
| `packages/store`           | JSONL (truth) + SQLite index                                                                                                                                                                                                                  |
| `packages/observer`        | record-only pipeline                                                                                                                                                                                                                          |
| `packages/adapters/claude` | Claude Code hooks adapter                                                                                                                                                                                                                     |
| `packages/reflex`          | heuristic lesson mining + model-provider interface                                                                                                                                                                                            |
| `packages/cli`             | `evolve`                                                                                                                                                                                                                                      |
| `fixtures/`                | raw hook payload streams used by tests                                                                                                                                                                                                        |
| `docs/`                    | [architecture](docs/architecture.md), [protocol](docs/protocol-agentlearn.md), [roadmap](docs/roadmap.md), [ADRs](docs/adr), [audit](docs/environment-audit.md), [Claude integration](docs/integrations/claude.md), [research](docs/research) |

## Development

`pnpm build && pnpm lint && pnpm typecheck && pnpm test`. Requires Node ≥ 20.10.

See [`PROJECT_STATE.md`](PROJECT_STATE.md) for current status.

## License

Apache-2.0
