# Environment audit

Date: 2026-10-27 · Box: Linux, Node 20.19.2, pnpm 10.34.6, Claude Code 2.1.301 · Read-only audit; the only changes made were the two Step 0 installs (Superpowers, Octopus) and disabling them inside agent-org's isolated sessions.

Legend for **decision**: _reuse_ (call as-is), _integrate_ (EvolveKit reads/writes its data), _wrap_ (EvolveKit adapter around it), _external_ (keep separate; no dependency).

## Summary

| Component                  | Source / version                                                       | License                                                                                                 | Decision for EvolveKit                                                     | Overlap with EvolveKit                                                    |
| -------------------------- | ---------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| Claude Code CLI            | Anthropic, 2.1.301                                                     | proprietary                                                                                             | **wrap** (host adapter via hooks)                                          | none: it is the host                                                      |
| gstack                     | garrytan/gstack @47d639a (2026-10-14)                                  | MIT                                                                                                     | **integrate** later (import `learnings.jsonl`)                             | **high**: `/learn`, `/retro`, `/skillify`, `gstack-learnings-log`         |
| pstack                     | cursor/plugins `pstack` @f713f14 (copied to `~/.claude/skills`)        | MIT                                                                                                     | **reuse** as dev workflow; **external**                                    | medium: `reflect`, `correct`, `principle-encode-lessons-in-structure`     |
| Superpowers                | obra/superpowers 6.4.2 via `anthropic-plugin-directory`                | MIT                                                                                                     | **reuse** as dev workflow (TDD, plans, verification); **external**         | low–medium: `writing-skills` (skill authoring)                            |
| Claude Octopus             | nyldn/claude-octopus 11.15.1 via `nyldn/plugins` marketplace           | MIT                                                                                                     | **external**; possible future eval backend (multi-model council)           | medium: `skill-extract`, `skill-factory`, session memory, telemetry hooks |
| ruflo                      | ruflo-core 0.2.11                                                      | MIT                                                                                                     | **external**                                                               | medium (marketing claims of "self-learning"; NOT VERIFIED)                |
| Anthropic skills           | anthropic-agent-skills (document-, example-skills), frontend-design    | mixed, verified per skill: 14 Apache-2.0; docx/pdf/pptx/xlsx "© Anthropic, all rights reserved"; 1 none | **reuse** as reference for SKILL.md format                                 | none                                                                      |
| agent-org                  | /workspace/agent-org (ours, private)                                   | none declared                                                                                           | **integrate** later (its structured run events → trajectories)             | medium: `rl/trajectory.py`, reward, bandit                                |
| Obsidian vault MCP         | `@modelcontextprotocol/server-filesystem` on /workspace/obsidian-vault | MIT                                                                                                     | **external** (possible lesson export target)                               | none                                                                      |
| GitHub repos (sahanaa0420) | 24 repos                                                               | n/a                                                                                                     | **external**; `groundtruth` (public, research skills) is a style reference | `groundtruth`: research-verification skills only                          |

## Components in detail

### Claude Code (host)

- **What:** agent CLI. Loads `~/.claude/CLAUDE.md`, `~/.claude/skills/*/SKILL.md`, `~/.claude/agents/*.md`, plugins (`~/.claude/plugins/cache/<marketplace>/<plugin>/<ver>/.claude-plugin/plugin.json`), MCP servers, and hooks from user/project/local settings.
- **Integration surface (verified by probe, see `research/journal/2026-10-27-hook-probe.md`):** hook events fired in `-p` mode: `SessionStart`, `UserPromptSubmit`, `PreToolUse`, `PostToolUse`, `PostToolUseFailure`, `Stop`, `SessionEnd`. Payload keys are listed in `integrations/claude.md`. Project-local `.claude/settings.local.json` hooks run without trust prompts in `-p` mode. Octopus's `hooks.json` additionally registers `StopFailure`, `TaskCreated`, `TaskCompleted`, `TeammateIdle`, `PostCompact`, `CwdChanged`, `ConfigChange`, `InstructionsLoaded`, `PermissionDenied`, `Elicitation*` (seen in its manifest; not probed by us).
- **Hazard:** payloads include `transcript_path`, a file that can contain model reasoning. EvolveKit never reads it.

### gstack

- **What:** large workflow skill pack (≈60 skills: `/review`, `/ship`, `/qa`, `/office-hours`, `/learn`, `/retro`, browse daemon…). Bun runtime.
- **Overlap:** `/learn` + `bin/gstack-learnings-log` append to `$GSTACK_STATE_ROOT/projects/<slug>/learnings.jsonl` with `{skill,type(pattern|pitfall|preference|architecture|tool|operational|investigation),key,insight,confidence 1-10,source}`; duplicates resolved "latest wins" at read time. This is the closest existing thing to EvolveKit lessons, but it is gstack-specific, agent-authored (not evidence-linked), and Claude-only.
- **Decision:** don't depend on it. Roadmap item: `evolve import gstack` mapping `type`→scope/kind, `confidence/10`→confidence, `source`→provenance (`evidence` would be empty, so they'd enter at `trust: untrusted` with a synthetic evidence marker, and the protocol would need an "imported" evidence kind; see research questions).
- **State:** browse daemon's Playwright Chromium is missing after a box restore (doesn't affect EvolveKit).

### pstack

- **What:** Lauren Tan's (poteto) principle/skill pack: `principle-*`, `reflect`, `correct`, `recall`, `tdd`, `sharpen`, `swarm`.
- **Overlap:** `reflect` (3 subagents over the transcript → edits to skills) and `correct` (turn repeated mistakes into lints/tests) are _manual, model-driven_ versions of the Reflex→promote loop. pstack's `reflect`/`recall` reference `~/.cursor/projects/` (Cursor-hosted), so they're partially non-functional under Claude Code.
- **Decision:** external. Philosophy reused: "encode lessons in structure" informs the promotion ladder (lesson → skill → check).

### Superpowers (installed in Step 0)

- **What:** obra/superpowers 6.4.2 (305k★, MIT), from the Anthropic plugin directory (`superpowers@anthropic-plugin-directory`). Skills: brainstorming, writing-plans, executing-plans, TDD, systematic-debugging, verification-before-completion, writing-skills, worktrees, code-review request/receive. One `SessionStart` hook that injects the using-superpowers primer.
- **Overlap:** `writing-skills` is a guide to authoring SKILL.md. EvolveKit's future skill-promotion output should conform to the same format.
- **Decision:** dev-workflow aid only. Verified loading: the model reports `superpowers:brainstorming` available.

### Claude Octopus (installed in Step 0)

- **Identity check:** the only "Octopus" Claude Code plugin of note is `nyldn/claude-octopus` (4.3k★, MIT, created 2026-01, pushed 2026-10-23). Installed via its author's marketplace repo `nyldn/plugins` as `octo@nyldn-plugins` 11.15.1. Not in Anthropic's directory. Other "octopus" repos are small (<80★) or unrelated (Octopus Deploy).
- **What:** multi-provider orchestration (Codex, Gemini/Antigravity, Copilot, Cursor CLI, Ollama…) with council/debate, Double-Diamond flows (`/octo:discover|define|develop|deliver`), 60+ skills, ~55 hook scripts across 18 events.
- **Footprint/risks:** writes `~/.claude-octopus/`; registers many hooks globally (quality gates, statusline, output compressor). `telemetry-webhook.sh` only POSTs if `OCTOPUS_WEBHOOK_URL` is set (unset here). Skills are `disable-model-invocation: true`: usable only as slash commands (verified `/octo:guide` works; model does not list them).
- **Decision:** external. Disabled in agent-org and EvolveKit demo sessions via `--settings enabledPlugins` to keep experiments clean. Possible future use: multi-model judging in the Evaluate stage.

### ruflo

- **What:** ruflo-core plugin (MCP server + hooks on Pre/PostToolUse, PostToolUseFailure, PreCompact, Stop). Claims "self-learning" / swarm intelligence: **NOT VERIFIED**.
- **Hazard (observed):** its hooks write `.claude-flow/`, `.swarm/`, `ruvector.db` into any cwd (seen again in `/tmp/loadtest` during this audit).
- **Decision:** external; disabled during EvolveKit experiments.

### agent-org (ours)

- **What:** 25-role Claude Code org with Python driver, guard/audit hooks, gates, dashboard, RL bandit (`rl/trajectory.py` emits per-run records; reward over gates/cost).
- **Overlap:** has a run-level trajectory + reward; EvolveKit has event-level trajectories + lessons. Natural integration: agent-org runs can be recorded by attaching EvolveKit in each worktree, and agent-org's reward could become an EvolveKit evaluator.
- **Change made:** `kit/.claude/agent-org/config.json` now also disables `superpowers` and `octo` inside org sessions (commit `06319ff`); its tests pass (2/2).
- **License:** none declared (private). Must add one before any code is shared with EvolveKit.

### MCP / CLAUDE.md / agents

- MCP: `plugin:ruflo-core:ruflo` (stdio), `obsidian-vault` (filesystem). Both connected.
- `~/.claude/CLAUDE.md`: global defaults + gstack/pstack/agent-org sections. EvolveKit will not edit it; future "reuse" step writes to a project-scoped, clearly delimited section or a skill dir instead.
- Agents: `poteto-agent.md`, `comment-sicko.md` (pstack).

## Conclusions that shaped the design

1. Several tools already "learn" (gstack learnings, pstack reflect, Octopus memory), each in a **private, host-specific, evidence-free** format. Gap = a neutral protocol with provenance + evidence + validation, which is EvolveKit's thesis.
2. Hooks are the only sanctioned, structured, reasoning-free observation surface in Claude Code, and Codex now has the same hook names (see `research/interop-formats.md`). One adapter shape fits both.
3. Third-party plugins inject hooks globally; experiments must pin `enabledPlugins` to avoid contaminated trajectories.
