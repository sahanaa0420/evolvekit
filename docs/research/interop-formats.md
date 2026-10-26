# Interop formats: verified facts (2026-10-27)

Every claim below was checked against a primary source or the installed software today. "NOT VERIFIED" marks anything we have not confirmed.

## Claude Code: SKILL.md, plugins, hooks

- **Source:** installed CLI 2.1.301 + plugin manifests on disk + live probe.
- **Skill:** a directory with `SKILL.md`, YAML frontmatter `name`, `description`; optional `disable-model-invocation: true` hides it from the model, so it can only be invoked as a slash command (observed: Octopus skills are invisible to the model, but `/octo:guide` runs). Discovered from `~/.claude/skills/`, `<project>/.claude/skills/`, and plugins. Symlinked skill dirs were _not_ discovered in an earlier session; copy real dirs.
- **Plugin:** `.claude-plugin/plugin.json` with `name`, and arrays `skills`, `commands`, etc. (Octopus manifest lists 63 skills and 54 commands); optional `hooks/hooks.json`; installed into `~/.claude/plugins/cache/<marketplace>/<plugin>/<version>/`. Marketplaces are git repos (`claude plugin marketplace add <url>`).
- **Hooks:** configured in settings (`hooks.<Event>[] = {matcher?, hooks:[{type:"command", command, timeout}]}`), with layers user / project / project-local (`.claude/settings.local.json`). Payload arrives as JSON on stdin; for `SessionStart` and `UserPromptSubmit`, hook **stdout is added to the model context**, which is why the EvolveKit hook must print nothing. Full key list in `../integrations/claude.md`.

## Codex: AGENTS.md, skills, hooks

- **Source:** OpenAI docs at learn.chatgpt.com/docs (`agent-configuration/agents-md`, `build-skills`, `hooks`), fetched 2026-10-27.
- **AGENTS.md:** global `~/.codex/AGENTS.md` (or `AGENTS.override.md`), then one file per directory from the git root down to cwd; concatenated root→leaf (closer overrides); default cap 32 KiB (`project_doc_max_bytes`).
- **Skills:** the same shape as Claude: a dir with `SKILL.md` (`name`, `description` required) + optional `scripts/`, `references/`, `assets/`, `agents/openai.yaml`. Discovered in `~/.agents/skills` and repo `.agents/skills`. Progressive disclosure; the initial list is capped at ~2% of context / 8,000 chars by default.
- **Hooks:** `hooks.json` or `[hooks]` in `config.toml` at `~/.codex/` or `<repo>/.codex/`. Events: `PreToolUse`, `PermissionRequest`, `PostToolUse`, `PreCompact`, `PostCompact`, `UserPromptSubmit`, `SubagentStop`, `Stop`, `Interrupt`, `SessionStart`, `SubagentStart`, `SessionEnd`. **Differences from Claude:** non-managed hooks need explicit trust (`/hooks`), recorded by hash; project hooks only load in trusted projects; matching hooks run concurrently. Payload field names: **NOT VERIFIED** (Codex isn't installed on the box). The adapter must be built against a live probe, as was done for Claude.
- **Implication:** one `SKILL.md` can serve both hosts. EvolveKit's promoted skills should emit plain SKILL.md (name + description + body) and avoid host-only frontmatter.

## MCP

- **Source:** modelcontextprotocol/modelcontextprotocol releases; `modelcontextprotocol.io/specification/latest` redirects to `2026-07-28`, the current spec (the previous one was `2025-11-25`).
- **Relevance:** a future `evolve mcp` server could expose `lessons.search` / `skills.get` as tools/resources to any MCP host. That isn't needed for the observer, because hooks are the right capture surface (MCP sees only MCP tool calls, not host-native tools).

## OpenTelemetry GenAI semantic conventions

- **Source:** the GenAI conventions moved out of `open-telemetry/semantic-conventions` into **`open-telemetry/semantic-conventions-genai`** (cloned 2026-10-27; the old opentelemetry.io page says "moved").
- **Status:** all GenAI attributes are `stability: development` (counted 170 entries, all development).
- **Used by us:** `gen_ai.operation.name` (`invoke_agent`, `execute_tool`, `create_agent` exist), `gen_ai.conversation.id`, `gen_ai.tool.name`, `gen_ai.tool.call.id`, `gen_ai.tool.type`, `gen_ai.agent.id/name`, `gen_ai.provider.name`.
- **Decision:** don't make OTel the storage format (unstable, span-oriented, and it carries content-capture concerns). Provide a lossless mapping (`toOtelAttributes`) so trajectories can be exported as spans later.
