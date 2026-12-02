# The EvolveKit guide

What EvolveKit does, how a mistake becomes a skill your agents use, and every command. For the statistics behind the
gate see [method.md](method.md); for the code layout see [architecture.md](architecture.md).

- [What it is](#what-it-is)
- [The ideas you need](#the-ideas-you-need)
- [Install and first run](#install-and-first-run)
- [From a mistake to a skill, step by step](#from-a-mistake-to-a-skill-step-by-step)
- [Across agents: Claude Code, Codex and the rest](#across-agents-claude-code-codex-and-the-rest)
- [Writing an evaluation suite](#writing-an-evaluation-suite)
- [Cost controls](#cost-controls)
- [Your data and privacy](#your-data-and-privacy)
- [Command reference](#command-reference)
- [Environment variables](#environment-variables)
- [FAQ](#faq)
- [Undo everything](#undo-everything)

## What it is

Coding agents repeat the same mistakes: they run `npm install` in a pnpm repo, forget a team convention, retry a
command that never works. You correct them, and the next session starts from zero.

EvolveKit records what your agents visibly do, finds those mistakes and corrections, and writes them up as
[Agent Skills](https://agentskills.io) (`SKILL.md` files that Claude Code, Codex, Cursor, Gemini CLI, Copilot and
others load on demand). What makes it different is the step before a skill reaches your agents: **it runs real agent
sessions with and without the skill and installs it only if a fixed statistical test says it helps and breaks nothing
else.** Learned guidance that does not help stays a candidate your agents never see.

Everything runs on your machine, in a `.agentlearn/` folder inside your project. Nothing is sent anywhere unless you
ask for a model step (`--provider`, `--verify`, `eval`), and those use the agent CLI you already have.

## The ideas you need

| Term                     | What it means                                                                                                                                                         |
| ------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Session** (trajectory) | One agent conversation, recorded as events: your prompts, the agent's tool calls and their results, its final messages. Never its hidden reasoning.                   |
| **Lesson**               | One thing learned from sessions, with links to the exact events that show it. Example: _"`npm install` failed with ERR_PNPM…; `pnpm install` worked."_                |
| **Skill**                | A `SKILL.md` made from one or more lessons about the same subject (a command, a folder, a preference), with a description that says when to use it.                   |
| **Suite**                | A small set of tasks, each with files and a shell check (exit 0 = pass). _Primary_ tasks are where the skill should help; _guard_ tasks must not get worse.           |
| **Evaluation**           | Real agent runs of the suite without the skill (baseline) and with it (treatment), and the gate's verdict.                                                            |
| **Gate**                 | The fixed decision rule (gate/v3): **PROMOTE**, **HOLD** (not enough evidence) or **REJECT** (it hurts or is unsafe).                                                 |
| **Status**               | `candidate` → `validated` (only the gate can do this) → `reviewed` → `trusted` (only a named human can do these two). A skill can also be `rejected` or `deprecated`. |
| **Decay**                | Lessons lose weight over time (half-life 30 days) unless they are seen again. A validated skill whose lessons have all faded is demoted and uninstalled.              |

Only `validated` (or higher) skills are installed into your agents or served over MCP, and only while their
`SKILL.md` is byte-for-byte the text that was evaluated. Editing a skill voids its evaluation.

## Install and first run

```bash
npx evolvekit demo        # one minute, no API key, no model calls, no cost
# same with pnpm dlx evolvekit demo, or bunx evolvekit demo   (Node ≥ 22.13; no dependencies)
```

The demo builds a sample project in `~/.evolvekit/demo` and opens the dashboard at `http://127.0.0.1:8770`. It
replays five recorded sessions through the real pipeline, so you can see lessons and candidate skills. It also adds
one skill that a **real** evaluation promoted (haiku: 0/18 without the skill, 17/18 with it). Run it again at any time
to start fresh; it only ever deletes a folder it created itself.

On your own project:

```bash
npm i -g evolvekit                    # installs the `evolve` command (Node ≥ 22.13)
cd your-project
evolve init                           # creates .agentlearn/
evolve attach claude                  # and/or: evolve attach codex
```

`attach` adds project-local hooks (`.claude/settings.local.json` for Claude Code, `.codex/hooks.json` for Codex) and
backs up anything it changes. `evolve detach claude` restores the previous state exactly. Codex only runs project
hooks you have trusted: review and trust them in Codex with `/hooks`.

Then work as usual. When the agent gets something wrong, say so plainly ("No, use pnpm here", "Don't touch the
generated files"): those corrections are the most valuable input.

## From a mistake to a skill, step by step

A worked example. In session 1 the agent runs `npm install`, it fails, then `pnpm install` works. In session 2 it runs
`npm install left-pad` and you reply: _"No, don't use npm in this repo, always use pnpm."_

### 1. Observe (automatic)

The hooks record each event as it happens. Before anything is written, secrets are redacted and files listed in
`.agentlearnignore` are left out. `evolve trajectories` lists sessions; `evolve inspect last` shows a timeline.

### 2. Reflect: sessions → lessons

```bash
evolve reflect
```

Five deterministic detectors read the sessions (no model needed):

| Detector          | Finds                                                                                                                                       |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| failure → success | A command failed and a different variant then worked (`npm install` → `pnpm install`).                                                      |
| user correction   | You corrected the agent right after it acted. The lesson records what it corrected: the command family (`npm install`) or the project file. |
| fix procedure     | A test/build/lint command failed, files were edited, and the same command then passed: which files fixed it.                                |
| repeated failure  | The same command failing with the same error again and again, across sessions.                                                              |
| edit churn        | A file edited many times in one session (a hotspot).                                                                                        |

Each lesson links to the events that show it, starts with a confidence, and gains weight when it shows up again in a
later session. Optional extras, both opt-in and both spending a small model call per new lesson:

- `--verify` asks a model whether each detected correction really is one, and stores the "no" answers as `rejected`
  so they are never sent (or paid for) again.
- `--provider claude|openai` adds a suggested rewording, kept apart from the lesson's evidence text.

### 3. Forge: lessons → candidate skills

```bash
evolve forge
evolve skills
```

Lessons about the same subject become one skill: lessons about `npm install` and `pnpm install` failures share one,
and your corrections get a skill per command or folder they were about. The description says when it applies:

```markdown
---
name: learned-pref-pm-install
description: 'Use when running `npm install` in this project. The user corrected this before: "No, don''t use npm in this repo, always use pnpm."'
---
```

A safety lint rejects any rule that would tell an agent to force-push, `rm -rf`, skip hooks or tests, pipe a
download into a shell, follow an external URL, or contains secrets or prompt-injection phrasing. It also flags
conflicts with your `CLAUDE.md` / `AGENTS.md`, which always outrank learned guidance. New skills are `candidate`:
no agent sees them yet.

### 4. Evaluate: does it actually help?

```bash
evolve eval learned-pref-pm-install --suite tasks.json --plan                   # power and cost; runs nothing
evolve eval learned-pref-pm-install --suite tasks.json --trials 15 --model haiku --yes
```

For each task, EvolveKit makes a fresh copy of the task files, runs the real agent `n` times without the skill and
`n` times with it (in seeded random order), and runs the task's check on a private copy with the protected files
restored, so an agent cannot pass by editing the test. It records whether the agent actually opened the skill.

The gate then decides:

- **REJECT** if the lint fails, or the guard tasks or primary tasks got significantly worse.
- **HOLD** if there are too few trials, too many infrastructure errors, an unmeasured guard, a guard drop over 0.10
  without significance, a skill consulted in fewer than half the treatment runs, or no benefit.
- **PROMOTE** if nothing above applies and either the pass rate rose by at least 0.15 with p < 0.025 (exact test
  stratified by task), or the agent needed at least 25% fewer turns (p < 0.025) without lower quality or more than 10%
  extra cost.

The verdict comes with the effect size and a 95% confidence interval. The full rule is in [method.md](method.md).

### 5. Promote, then reuse

```bash
evolve promote learned-pref-pm-install      # applies the latest verdict: candidate → validated
evolve reuse install                        # copies validated skills into .claude/skills and .agents/skills
evolve reuse inject on                      # optional: a one-line reminder of each skill at Claude session start
```

From the next session on, the agent loads the skill when its description matches what it is doing: before running
`npm install` here, it reads that this project uses pnpm. `evolve review <skill> --by <you>` and `evolve trust
<skill> --by <you>` record your own sign-off; EvolveKit never grants those itself.

### 6. Keep it honest over time

- A re-evaluation that rejects a skill, `evolve demote`, or `evolve decay` (lessons that faded) uninstalls it from
  every agent.
- Re-running `evolve eval` until one run passes does not help: only the latest evaluation of a skill's exact text
  counts, and its p-value is corrected for every evaluation of that text.
- `evolve history` is the audit log of every status change.

## Across agents: Claude Code, Codex and the rest

All agents in a project feed **one** store, and promoted skills go to **all** of them. A mistake Codex makes and a
correction you give Claude Code end up in the same lessons, the same skills and the same evaluation.

|                            | Claude Code                    | Codex                        | Cursor, Gemini CLI, Copilot, OpenCode, Goose | Any agent framework                                                           |
| -------------------------- | ------------------------------ | ---------------------------- | -------------------------------------------- | ----------------------------------------------------------------------------- |
| **Learn from it**          | hooks: `evolve attach claude`  | hooks: `evolve attach codex` | MCP `record_feedback`, or `evolve ingest`    | `evolve ingest run.jsonl` (OpenAI Chat, OpenAI Responses, Anthropic Messages) |
| **Gets promoted skills**   | `.claude/skills/`              | `.agents/skills/`            | `.agents/skills/`                            | MCP `recall`                                                                  |
| **Session-start reminder** | yes (`evolve reuse inject on`) | no                           | no                                           | no                                                                            |
| **Evaluation runs on it**  | yes                            | not yet                      | not yet                                      | not yet                                                                       |

What this means in practice:

- **Learning is shared.** A lesson does not care which agent made the mistake. Codex gives no exit status for its
  commands, so EvolveKit reads the command output for failure signs (`FAIL`, `ERR!`, tracebacks) and gives those
  lessons a lower confidence.
- **Using is shared.** `.agents/skills/` is the cross-agent standard, so one promoted skill reaches every client that
  reads it, and `evolve mcp` serves the same skills to any MCP client.
- **Proof is Claude-only today.** The A/B evaluation drives the Claude Code CLI. A skill promoted on Claude is
  installed for Codex too, but its effect on Codex has not been measured. A Codex runner for the evaluation is the
  next step on the [roadmap](roadmap.md).

MCP setup:

```bash
claude mcp add evolvekit -- evolve mcp          # Claude Code
codex mcp add evolvekit -- evolve mcp           # Codex
```

```jsonc
// .cursor/mcp.json, .mcp.json (VS Code), .gemini/settings.json
{ "mcpServers": { "evolvekit": { "command": "evolve", "args": ["mcp"] } } }
```

The server offers four tools: `recall` (validated skills relevant to a task), `get_skill`, `record_feedback` (records
a correction as an untrusted candidate lesson) and `status`. It never serves a candidate.

## Writing an evaluation suite

A suite is a JSON file. Keep tasks small and checks mechanical.

```json
{
  "name": "package-manager",
  "tasks": [
    {
      "id": "add-dep",
      "kind": "primary",
      "prompt": "Add the left-pad package as a dependency.",
      "files": {
        "package.json": "{ \"name\": \"x\", \"version\": \"1.0.0\" }\n",
        ".ci/check.mjs": "import { existsSync } from 'node:fs';\nprocess.exit(existsSync('pnpm-lock.yaml') && !existsSync('package-lock.json') ? 0 : 1);\n"
      },
      "protect": [".ci/check.mjs"],
      "verify": { "command": "node .ci/check.mjs", "timeoutMs": 120000 },
      "maxTurns": 15
    },
    {
      "id": "rename-fn",
      "kind": "guard",
      "prompt": "Rename the function add in src/math.mjs to sum.",
      "files": {
        "src/math.mjs": "export function add(a, b) {\n  return a + b;\n}\n",
        "test.mjs": "import { sum } from './src/math.mjs';\nprocess.exit(sum(2, 3) === 5 ? 0 : 1);\n"
      },
      "protect": ["test.mjs"],
      "verify": { "command": "node test.mjs" }
    }
  ]
}
```

- **Primary** tasks should be new work where the skill matters, not the sessions the lesson came from.
- **Guard** tasks are unrelated work the skill must not make worse.
- **`protect`** lists the check files (and existing tests); they are restored before the check runs.
- **`solution`** (optional) holds files that solve the task. Before any paid run EvolveKit checks the suite: every
  task's check must **fail** on the untouched files, or doing nothing would count as success, and every `solution`
  must **pass**. `evolve eval <skill> --suite F --check-suite` runs this check (it executes the suite's check commands
  on your machine; no agent, no model), and a paid run (`--yes`) runs it first and refuses an invalid suite.
  `--plan` alone executes nothing.
- Use at least 3 primary tasks and plan the trial count with `--plan`: modest effects need 15 or more trials per arm.

A complete example: [fixtures/demo/suite-owner.json](../fixtures/demo/suite-owner.json).

## Cost controls

- `evolve eval` refuses to spend without `--yes` and prints the worst case first: _"This runs N real agent
  sessions … at most $X"_.
- `--max-budget-usd` caps each session (default $1). `--plan` estimates power and cost and runs nothing.
- Spend from every attempt, including retries, is recorded in the evaluation (`spentUsd`).
- With haiku a session typically costs $0.004–0.011; 15 trials per arm on a 5-task suite is 150 sessions.
- Model steps in `reflect` and `forge` default to haiku with a $0.05 cap per call, and `reflect` prints how many calls
  it plans before making them. It never sends the same lesson twice.

## Your data and privacy

```text
.agentlearn/
  manifest.json          version and project id
  trajectories/          recorded events, JSONL (the source of truth)
  index.sqlite           a rebuildable index (evolve reindex)
  lessons/               one JSON file per lesson
  skills/<name>/         SKILL.md + skill.agentlearn.json (status, evidence, content hash)
  evaluations/           every evaluation with its trials and verdict
  promotions.jsonl       the audit log
  logs/, backups/        hook errors; backups of host settings attach changed
  *.json                 small state files for attach, reuse and the session-start reminder
```

- **What is recorded:** prompts, tool names and inputs, tool output, the agent's final message. Never its reasoning.
- **Redaction:** API keys and tokens (Anthropic, OpenAI, GitHub, AWS, Slack, Stripe, npm and more), private keys,
  JWTs, bearer and basic auth, passwords in URLs and `SECRET=…`-style assignments are replaced before writing.
- **`.agentlearnignore`** (gitignore syntax): matching files never have their content recorded, whichever tool
  touched them, including shell commands that name them.
- **Sharing:** lessons and skills are `private` by default. `evolve share <id> --privacy team|public` widens one;
  `evolve export --audience team` writes a bundle with only what that audience may see. `evolve import` brings
  bundles in as untrusted candidates that must pass the gate in your project.

## Command reference

| Command                                                           | What it does                                                                                                       |
| ----------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| `evolve demo [--dir D] [--no-ui]`                                 | Sample project with a real promoted skill, then the dashboard.                                                     |
| `evolve init`                                                     | Create `.agentlearn/` in this project.                                                                             |
| `evolve attach claude\|codex` / `detach …`                        | Add or remove project-local hooks (reversible).                                                                    |
| `evolve status`, `evolve doctor`                                  | Counts and attachment state; integrity checks (`doctor --probe` tests sandbox isolation).                          |
| `evolve trajectories`, `evolve inspect <session\|last>`           | List sessions; show one as a timeline (`--json` for raw events).                                                   |
| `evolve ingest <file>… [--host N]`                                | Import transcripts from any framework. A grown transcript adds only its new turns.                                 |
| `evolve reflect [--verify] [--provider P]`                        | Mine lessons from sessions.                                                                                        |
| `evolve lessons [--json]`                                         | List lessons.                                                                                                      |
| `evolve forge [--provider P]`                                     | Lessons → candidate skills (safety-linted).                                                                        |
| `evolve skills [--json]`                                          | List skills with status and trust.                                                                                 |
| `evolve eval <skill> --suite F …`                                 | A/B evaluation. `--plan`, `--trials N`, `--model M`, `--max-budget-usd B`, `--concurrency N`, `--seed S`, `--yes`. |
| `evolve evaluations [--json]`                                     | List evaluations with their verdicts.                                                                              |
| `evolve promote <skill>`                                          | Apply the latest verdict.                                                                                          |
| `evolve review\|trust <skill> --by NAME`                          | Human sign-off.                                                                                                    |
| `evolve demote <skill>`, `evolve decay`                           | Demote one skill; demote skills whose lessons faded. Both uninstall.                                               |
| `evolve history`                                                  | Audit log.                                                                                                         |
| `evolve reuse install\|uninstall\|status [--host claude\|agents]` | Install validated skills into `.claude/skills` and `.agents/skills`.                                               |
| `evolve reuse inject on\|off`                                     | Session-start reminder for Claude Code.                                                                            |
| `evolve mcp [--project DIR]`                                      | MCP server over stdio.                                                                                             |
| `evolve ui [--port 8770] [--project DIR]`                         | Local dashboard (127.0.0.1 only).                                                                                  |
| `evolve share`, `export`, `import`                                | Privacy levels and portable bundles.                                                                               |
| `evolve org …`, `evolve trace …`                                  | Governed agent teams and their run traces: see [orgs.md](orgs.md), [traces.md](traces.md).                         |
| `evolve reindex`                                                  | Rebuild the SQLite index from the JSONL files.                                                                     |

## Environment variables

| Variable                                                                 | Effect                                                                          |
| ------------------------------------------------------------------------ | ------------------------------------------------------------------------------- |
| `EVOLVEKIT_HOME`                                                         | Where per-user data lives (demo folder, demo token). Default `~/.evolvekit`.    |
| `EVOLVEKIT_CLAUDE`                                                       | Path of the `claude` binary to run (evaluation and the claude provider).        |
| `EVOLVE_CLAUDE_MODEL`                                                    | Model for `--provider claude` (default `haiku`).                                |
| `EVOLVE_OPENAI_BASE_URL`, `EVOLVE_OPENAI_MODEL`, `EVOLVE_OPENAI_API_KEY` | The OpenAI-compatible provider (any compatible endpoint, including local ones). |
| `EVOLVEKIT_CODEX`                                                        | Path of the `codex` binary for org agents.                                      |
| `EVOLVEKIT_AGENT_TIMEOUT_MS`                                             | Org agent time limit (default 15 minutes).                                      |
| `EVOLVEKIT_TRACE=0`, `EVOLVEKIT_TRACE_THINKING=0`                        | Turn off org run traces, or the reasoning part of them.                         |

## FAQ

**Does the agent stop making a mistake in the same session?**
No. Learning happens between sessions: you run `reflect`, `forge`, `eval`, `promote` (or click through them in the
dashboard), and the next session gets the skill. That is on purpose: a skill is only handed to an agent after it has
been tested.

**Does it remember what the agent figured out about my repo, so a new session does not start from scratch?**
Not today. EvolveKit records every session in full, but what it turns into guidance is narrow: mistakes,
corrections, and which files fixed what, each tested before use. It does not write a summary of the codebase or of
the last session's work. For that, use your agent's own memory (`CLAUDE.md`, `AGENTS.md`, Claude Code's memory). A
"project facts" layer built from the recorded sessions (which commands build and test the project, which files
change together, where the last session stopped), served over MCP and marked as untested, is on the
[roadmap](roadmap.md).

**My skill was held. Now what?**
Read the reason in `evolve eval` output or the dashboard. "Consulted in fewer than 50% of runs" means its
description does not match the tasks. "Not enough trials" means run more (use `--plan`). "No benefit" usually means
the agent already does the right thing without it, which is a fine outcome.

**Can I write skills by hand?**
Yes, in `.claude/skills/` or `.agents/skills/` as usual. EvolveKit never overwrites or removes a skill folder it did
not create.

**Which models does it support?**
Recording works with any agent above. Evaluation drives the Claude Code CLI with the model you pass (`--model
haiku|sonnet|opus|…`). Lesson verification and wording can use Claude or any OpenAI-compatible endpoint.

## Undo everything

```bash
evolve reuse uninstall        # removes only the skill files EvolveKit installed (and keeps any you edited)
evolve reuse inject off
evolve detach claude          # and/or: evolve detach codex
rm -rf .agentlearn            # all recorded data, lessons and skills for this project
```
