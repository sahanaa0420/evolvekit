# EvolveKit (humus-gent)

**Models are replaceable; learned agent capability should be portable.**

EvolveKit is an open-source, local-first capability layer for coding agents. It observes what an agent _visibly_ does (prompts, tool calls, results, final messages; never chain-of-thought), records it as redacted trajectories, reflects on them to derive evidence-backed lessons, and promotes them into portable skills (only after an evaluation gate; trust stays human-only) that Claude Code can reuse today. Codex is recorded (live-verified), not yet reused. Everything lives in a versioned `.agentlearn/` directory in your project.

```
observe → record → reflect → lessons → skills → evaluate → promote → reuse
└────────────── all built (v0.1) ──────────────┘
```

## Quick start

```bash
pnpm install && pnpm build
export EVOLVEKIT_SRC="$PWD"          # fixtures below live in this checkout, not in your project
alias evolve="node $EVOLVEKIT_SRC/packages/cli/dist/bin.js"
cd ~/some-project
evolve init
evolve attach claude      # reversible; project-local hooks
claude                    # work as usual
evolve inspect last
evolve reflect --provider claude --verify && evolve lessons   # model use is opt-in
evolve forge --provider claude && evolve skills
evolve eval <skill> --suite "$EVOLVEKIT_SRC/fixtures/demo/suite-owner.json" --trials 6 --runner claude --model haiku
evolve promote <skill>          # candidate → validated only if the gate passes
evolve reuse install            # reversible; `evolve reuse uninstall` undoes it
evolve review <skill> --by YOU  # human-only steps: review, then trust
evolve export --audience self --out my.agentlearn.json   # import elsewhere = untrusted candidates
evolve doctor
evolve detach claude
```

## Prefer a UI? `evolve ui`

```bash
cd ~/some-project && evolve ui     # http://127.0.0.1:8770, local-only; first-run setup, project picker
```

A local dashboard (no CDN, binds 127.0.0.1, secrets redacted) for trajectories, lessons with evidence, skills by lifecycle, A/B results and the audit log, with buttons for init/attach/detach, reflect, forge, evaluate (cost confirmation), install/export. Review and trust stay human-only: a typed-name form. **New to it? Start here:** the dashboard opens on a guided first run (pick a folder → pick a small team → give it a task → watch it run, with a spending limit you confirm first and approvals that need your typed name), with plain-language copy, an approvals inbox and bell, light/dark and a phone-sized layout ([ADR-0016](docs/adr/0016-ux-pass.md), [`docs/ux-review.md`](docs/ux-review.md)). Quickstart for your own project, a zero-cost sample, and the security model: [`docs/ui.md`](docs/ui.md).

### Orgs: policy-enforced agent teams

```bash
cd ~/some-git-project && evolve init
evolve org doctor                                   # which isolation backend this machine has (bwrap / Seatbelt / none)
evolve org create "Calc team" --type engineering --goal "keep calc.js correct" --budget-org 0.50 --budget-agent 0.10
evolve org start calc-team --role backend-engineer --task "add a divide() with a test" --wait   # a real Claude run; haiku ≈ $0.002–0.005
evolve org approvals calc-team                      # risky calls wait here (default 5 min); approve = the agent continues
evolve org approve calc-team <id> --by "Your Name"  # or click it in `evolve ui` → Orgs
evolve org collect calc-team --agent backend-engineer-1   # the agent's commits as a branch in your repo
evolve trace list                                   # what each agent thought, called, and was allowed to do (UI: Traces)
```

`evolve org create|start|kill|…` and the UI's **Orgs** tab run Claude agents under IAM-style role policies (default deny, shell parsed not regex-matched, enforced in a PreToolUse hook, every decision audited, risky actions queued for a typed-name human approval), in per-type sandboxes, with budgets, a kill switch and org-scoped learning that never leaks across orgs. Design and honest limits: [`docs/orgs.md`](docs/orgs.md), [ADR-0011](docs/adr/0011-orgs.md); real run and screenshots: [`docs/evidence/orgs/`](docs/evidence/orgs/README.md).

Orgs v2 adds **bubblewrap isolation** (private fs, no-route network + allowlisted proxy, `evolve org doctor --probe`), **live budget metering** that stops agents mid-run, an **experimental Codex host**, and a **task board** where a lead plans and roles hand work on via branches ([ADR-0012](docs/adr/0012-org-isolation-metering-board.md), evidence in [`docs/evidence/orgs-v2/`](docs/evidence/orgs-v2/README.md)).

**Verify · Curate · Evolve** (optional, off by default; [ADR-0015](docs/adr/0015-verify-curate-evolve.md), [`docs/verify-curate-evolve.md`](docs/verify-curate-evolve.md)): an independent no-tools critic reviews each change, failed runs are classified by whose fault they were before anything learns from them, and a supervisor can propose (never apply) a team change that a human approves and that can never widen permissions. A matched-budget haiku experiment (n = 7 sequences per arm, ≈ $1.9) found **no measurable accuracy gain**; the critic costs about +40 % per sequence. Honest numbers and limits are in the doc.

## What the real runs showed (honest summary)

Four real evaluations on a fixture project (haiku, 6 trials/arm, ≈ $0.19 each): one **promote** (a learned preference that cannot be discovered from the repo: 0/18 → 17/18), three **holds** (a convention the agent discovers itself: 18/18 → 18/18; a harmful skill: no promotion; and an exploratory run under the stricter gate/v1). The correction text was written by the demo operator, not an organic user. Full account, disclosures and raw artifacts: [`docs/evidence/e2e/README.md`](docs/evidence/e2e/README.md).

Real output from a recorded Claude Code session is in [`docs/evidence/inspect-output.txt`](docs/evidence/inspect-output.txt).

## Layout

| path                       | what                                                                                                                                                                                                                                                                                           |
| -------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `packages/protocol`        | `.agentlearn` schemas (zod), precedence, decay                                                                                                                                                                                                                                                 |
| `packages/trajectory`      | event schema, ids, redaction, OTel mapping                                                                                                                                                                                                                                                     |
| `packages/store`           | JSONL (truth) + SQLite index                                                                                                                                                                                                                                                                   |
| `packages/observer`        | record-only pipeline                                                                                                                                                                                                                                                                           |
| `packages/adapters/claude` | Claude Code hooks adapter                                                                                                                                                                                                                                                                      |
| `packages/reflex`          | heuristic lesson mining + model-provider interface                                                                                                                                                                                                                                             |
| `packages/adapters/codex`  | Codex hooks adapter (record-only)                                                                                                                                                                                                                                                              |
| `packages/providers`       | Claude CLI / OpenAI-compatible / mock model providers                                                                                                                                                                                                                                          |
| `packages/skillforge`      | lessons → candidate skills + safety lint                                                                                                                                                                                                                                                       |
| `packages/evaluate`        | A/B harness, stats, promotion gate                                                                                                                                                                                                                                                             |
| `packages/promote`         | gated promotion, human-only trust, demotion, audit                                                                                                                                                                                                                                             |
| `packages/reuse`           | reversible Claude skill install + SessionStart injection                                                                                                                                                                                                                                       |
| `packages/portability`     | export/import of `.agentlearn` bundles                                                                                                                                                                                                                                                         |
| `packages/policy`          | role/permission schema, glob + path + shell parser, `evaluate(principal, action, resource)`, 29 role templates (25 engineering + 4 marketing)                                                                                                                                                  |
| `packages/org`             | org store, guard hook, sandboxes, runner, budgets/kill switch, approvals, org-scoped learning                                                                                                                                                                                                  |
| `packages/ui`              | `evolve ui` local dashboard (node:http, no deps, 127.0.0.1)                                                                                                                                                                                                                                    |
| `packages/cli`             | `evolve`                                                                                                                                                                                                                                                                                       |
| `fixtures/`                | raw hook payload streams used by tests                                                                                                                                                                                                                                                         |
| `docs/`                    | [architecture](docs/architecture.md), [protocol](docs/protocol-agentlearn.md), [roadmap](docs/roadmap.md), [ADRs](docs/adr), [audit](docs/environment-audit.md), [Claude integration](docs/integrations/claude.md), [Codex integration](docs/integrations/codex.md), [research](docs/research) |

## Development

`pnpm build && pnpm lint && pnpm typecheck && pnpm test`. Requires Node ≥ 20.10.

See [`PROJECT_STATE.md`](PROJECT_STATE.md) for current status.

## License

Apache-2.0
