<div align="center">

# EvolveKit

**Your coding agent should only remember what is shown to help.**

EvolveKit watches what coding agents actually do, turns their mistakes and your corrections into
[Agent Skills](https://agentskills.io), and installs a skill **only after an A/B test on real agent runs shows that it
helps** and breaks nothing else.

[![CI](https://github.com/sahanaa0420/evolvekit/actions/workflows/ci.yml/badge.svg)](https://github.com/sahanaa0420/evolvekit/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/evolvekit)](https://www.npmjs.com/package/evolvekit)
[![License: Apache-2.0](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](LICENSE)
![Node ≥ 22.13](https://img.shields.io/badge/node-%E2%89%A5%2022.13-339933)
![Local-first](https://img.shields.io/badge/data-local--first-6f42c1)

```bash
npx evolvekit demo      # one minute · no API key · no cost
```

<sub>or <code>pnpm dlx evolvekit demo</code> · <code>bunx evolvekit demo</code> · Node ≥ 22.13 · no dependencies</sub>

<img src="docs/assets/loop.svg" alt="Agents → observe → reflect → forge → evaluate (A/B, gate/v3) → reuse; only promoted skills reach your agents" width="100%">

</div>

## Why

Agents that "learn" from their own sessions usually write a memory or a skill and start using it straight away. The
evidence says that is a gamble:

- **SkillsBench** (Li et al., 2026, [arXiv:2602.12670](https://arxiv.org/abs/2602.12670)): curated skills raise the
  average pass rate from 33.9% to 50.5% across 18 model–harness configurations, and its §5.1.1 is titled
  _"Self-generated Skills do not substitute for curated ones."_
- **SkillEvolBench** (Lei et al., 2026, [arXiv:2605.24117](https://arxiv.org/abs/2605.24117)): _"Raw-trajectory reuse
  frequently outperforms distilled skills."_

So EvolveKit treats every learned skill as a **hypothesis**. It runs real agent sessions on the same tasks with and
without the skill, and a pre-registered statistical gate promotes it only if it measurably helps and unrelated guard
tasks do not get worse. Everything else stays a candidate your agents never see.

## See it in a minute

```console
$ npx evolvekit demo
EvolveKit demo ready in /home/you/.evolvekit/demo (no model calls, no cost)
  5 recorded sessions → 8 lessons → 4 candidate skills (not trusted until tested)
  1 skill promoted by a REAL A/B evaluation: learned-project-preferences
    haiku: 0/18 without the skill → 17/18 with it; guards 12/12 vs 12/12
    difference 0.944 (95% CI 0.677 to 0.990), exact stratified p = 8.9e-9
  installed for Claude Code (.claude/skills) and every Agent Skills client (.agents/skills)
EvolveKit UI → http://127.0.0.1:8770/  (local only, 127.0.0.1; Ctrl-C to stop)
```

The demo replays sample sessions through the real pipeline and adds the skill, lesson and 60 trials of a
[recorded real evaluation](docs/evidence/e2e/README.md), re-analysed under the current gate.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/screens/evaluation-dark.png">
  <img src="docs/assets/screens/evaluation-light.png" alt="Dashboard test result: PROMOTE; both arms of every task mirrored on one staff, 0/18 without the skill and 17/18 with it; the 95% interval against the promote threshold; the sign-off ladder">
</picture>

## Use it on your project

```bash
npm i -g evolvekit                  # or from source, see Development
cd your-project && evolve init
evolve attach claude                # project-local hooks, reversible: evolve detach claude
claude                              # work as usual; correct it when it gets your conventions wrong

evolve reflect && evolve forge      # lessons → candidate skills (no model needed; --provider claude to polish)
evolve skills
evolve eval <skill> --suite tasks.json --plan                 # statistical power and cost first; runs nothing
evolve eval <skill> --suite tasks.json --trials 15 --model haiku --yes
evolve promote <skill> && evolve reuse install                 # only if the gate said PROMOTE
evolve ui                           # or browse it all at http://127.0.0.1:8770
```

A suite is a JSON list of small tasks with a shell verifier each ([example](fixtures/demo/suite-owner.json)): primary
tasks where the skill should help, guard tasks where it must not hurt. **The [guide](docs/guide.md) walks through all of
this with a worked example**, every command, cross-agent use, privacy and an FAQ.

### Works with your agents

| Agent / tool                                                        | Learns from it                                                            | Gets promoted skills                                                                   |
| ------------------------------------------------------------------- | ------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| **Claude Code**                                                     | `evolve attach claude` (hooks)                                            | `.claude/skills/` (and optional SessionStart hint)                                     |
| **Codex**                                                           | `evolve attach codex` (hooks)                                             | `.agents/skills/`                                                                      |
| **Cursor, Gemini CLI, GitHub Copilot, OpenCode, Goose**             | MCP `record_feedback`, or `evolve ingest` of OpenAI/Anthropic-format logs | `.agents/skills/` ([Agent Skills](https://agentskills.io) standard)                    |
| **Any framework** (LangGraph, OpenAI Agents SDK, Claude Agent SDK…) | `evolve ingest run.jsonl` (OpenAI Chat, OpenAI Responses, Anthropic)      | via MCP below                                                                          |
| **Any MCP client**                                                  | `record_feedback` tool                                                    | `evolve mcp`: `recall` returns validated skills for the task at hand, never candidates |

One store per project: a mistake Codex makes and a correction you give Claude Code feed the same lessons, and a
promoted skill reaches every agent. Today the A/B evaluation runs on Claude Code only; per-agent evaluation is
[next](docs/roadmap.md).

```bash
claude mcp add evolvekit -- evolve mcp                     # Claude Code
codex mcp add evolvekit -- evolve mcp                      # Codex
```

```jsonc
// .cursor/mcp.json, .mcp.json (VS Code), .gemini/settings.json
{ "mcpServers": { "evolvekit": { "command": "evolve", "args": ["mcp"] } } }
```

The MCP server speaks both the 2025 handshake and the stateless 2026-07-28 protocol.

## How it works

1. **Observe.** Hooks (or `evolve ingest`) record what the agent visibly did: prompts, tool calls, results, final
   messages. Never chain-of-thought. Secrets are redacted before anything is written, `.agentlearnignore` is honoured,
   and everything stays in `.agentlearn/` in your project.
2. **Reflect.** Heuristics mine evidence-linked lessons: a failure followed by a working variant, a failure fixed by
   an edit (and to which files), repeated failures, edit hotspots, and your corrections (with the action they
   corrected). An optional model pass rephrases, but its text never counts as evidence.
3. **Forge.** Lessons become Agent Skills (`SKILL.md`), one per subject, with a description that says when to use it
   ("Use when running `npm install` in this project. The user corrected this before: …"). A safety lint rejects
   dangerous instructions, secrets and prompt-injection phrasing.
4. **Evaluate.** Real agent runs on fresh copies of each task, with and without the skill, in seeded random order.
   Verifier files are restored before checking, so the agent cannot pass by editing the test. Cost is capped and
   confirmed up front.
5. **Promote.** gate/v3 decides PROMOTE / HOLD / REJECT. Only the latest evaluation of a skill's exact content counts.
   `review` and `trust` are human-only, by name.
6. **Reuse.** Promoted skills are installed reversibly for Claude Code and `.agents/skills`, and served over MCP. A
   skill that is later demoted, rejected or decays is uninstalled from every agent.

## The gate, and what real runs showed

gate/v3 compares arms **within each task** (an exact conditional Mantel–Haenszel test, Fisher's exact test when there
is one task), reports the Mantel–Haenszel pass-rate difference with a **95% Newcombe interval**, treats guard tasks as
rates and rejects only a significant regression, splits α across its two promotion routes, and fails closed when
anything was not measured. Its full definition, power analysis and threats to validity are in
[docs/method.md](docs/method.md).

| Recorded run (Claude Code, haiku, 3 held-out tasks × 6 trials/arm)  | without | with  | difference (95% CI)    | verdict                     |
| ------------------------------------------------------------------- | ------- | ----- | ---------------------- | --------------------------- |
| A convention the agent can discover on its own                      | 18/18   | 18/18 | 0.00 (−0.18 to +0.18)  | HOLD: skill never consulted |
| A team preference written nowhere in the repo (confirmatory run B2) | 0/18    | 17/18 | +0.94 (+0.68 to +0.99) | **PROMOTE**, p = 8.9·10⁻⁹   |
| A plausible but harmful preference                                  | 18/18   | 17/18 | −0.06 (−0.26 to +0.13) | HOLD: never promoted        |

Read the [disclosures](docs/evidence/e2e/README.md) before quoting these: the corrections were written by the demo
operator, training and evaluation used one model and one project family, and n is small. The gate is built to say "no"
when a skill adds nothing, and it did. Plan your own evaluations with `evolve eval --plan`: with 3 tasks and a true
improvement from 50% to 80%, 6 trials per arm give 37% power and 15 give 81%.

## Also in the box: governed agent teams

`evolve org …` runs teams of Claude agents under IAM-style, default-deny role policies (29 role templates) enforced in a PreToolUse hook
(shell commands are parsed, not regex-matched), in sandboxes (bubblewrap on Linux; macOS Seatbelt, which passes all 8
isolation probes on a real Mac: [evidence](docs/evidence/macos/doctor-probe.txt)), with budgets, a kill switch,
human approvals, redacted run traces, and org-scoped learning that never leaks between teams. An optional
critic/curation/supervisor loop is included with its honest null result (no measurable accuracy gain at n = 7).
See [docs/orgs.md](docs/orgs.md), [docs/traces.md](docs/traces.md) and
[docs/verify-curate-evolve.md](docs/verify-curate-evolve.md).

## Limitations

- **Evidence is thin by design of the budget**: one model (haiku), one project family, operator-written corrections,
  18 trials per arm. It shows the mechanism, not that learned skills generalise across projects or models.
- **The gate only sees large effects at affordable n.** That is deliberate: a skill that might help a little is held,
  not installed. Use `--plan`.
- Evaluation uses the same model family that produced the lesson, and there is no placebo-skill arm yet.
- Correction detection is a heuristic; its precision on organic prompts has not been measured (`--verify` adds a model
  check).
- Agent isolation is process-level (namespaces / Seatbelt), not a VM. The approval "signature" is a typed name, not
  authentication. Details: [SECURITY.md](SECURITY.md), [docs/orgs.md](docs/orgs.md).

## Docs

**[Guide](docs/guide.md)** · [Method](docs/method.md) · [Architecture](docs/architecture.md) · [`.agentlearn` protocol](docs/protocol-agentlearn.md)
· [Dashboard](docs/ui.md) · [Orgs](docs/orgs.md) · [Traces](docs/traces.md) · [Evidence](docs/evidence/e2e/README.md)
· [Decisions (ADRs)](docs/adr) · [Roadmap](docs/roadmap.md) · [Changelog](CHANGELOG.md) · [Project state](PROJECT_STATE.md)

<details>
<summary>Repository layout</summary>

| path                                                  | what                                                           |
| ----------------------------------------------------- | -------------------------------------------------------------- |
| `packages/protocol`                                   | `.agentlearn` schemas (zod), precedence, decay                 |
| `packages/trajectory`                                 | event schema, ids, redaction, OpenTelemetry mapping            |
| `packages/store`                                      | JSONL (source of truth) + SQLite index                         |
| `packages/observer`                                   | record-only pipeline; generic transcript ingest                |
| `packages/adapters/claude`, `packages/adapters/codex` | host hook adapters                                             |
| `packages/reflex`                                     | lesson mining + optional model pass                            |
| `packages/providers`                                  | Claude CLI / OpenAI-compatible / mock model providers          |
| `packages/skillforge`                                 | lessons → Agent Skills, safety lint                            |
| `packages/evaluate`                                   | A/B harness, gate/v3 statistics                                |
| `packages/promote`                                    | promotion ladder, human-only trust, demotion, audit            |
| `packages/reuse`                                      | reversible install for Claude Code and `.agents/skills`        |
| `packages/portability`                                | export/import of `.agentlearn` bundles (imports are untrusted) |
| `packages/policy`, `packages/org`                     | policy engine; governed agent teams                            |
| `packages/ui`                                         | local dashboard (node:http, no dependencies, 127.0.0.1 only)   |
| `packages/cli`, `packages/evolvekit`                  | `evolve` CLI; the published single-file `evolvekit` package    |

</details>

## Development

```bash
git clone https://github.com/sahanaa0420/evolvekit && cd evolvekit
pnpm install && pnpm build
node packages/cli/dist/bin.js demo     # or: cd packages/cli && pnpm link --global → `evolve`
pnpm lint && pnpm typecheck && pnpm test
```

Node ≥ 22.13, pnpm 10. Tests never call a real model. See [CONTRIBUTING.md](CONTRIBUTING.md); report vulnerabilities
privately
([SECURITY.md](SECURITY.md)).

## License

[Apache-2.0](LICENSE)
