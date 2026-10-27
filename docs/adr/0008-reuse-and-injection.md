# ADR-0008: Reversible reuse; opt-in, capped injection

- Status: accepted (2026-10-27)

## Decision

- `evolve reuse install` copies only **validated** skills to `<project>/.claude/skills/<name>/SKILL.md` and records sha256 per entry in `.agentlearn/reuse-claude.json`. It never overwrites an unmanaged or user-edited skill; `uninstall` removes only what it installed and tidies `.claude/` if it created it. Nothing outside the project (no `~/.claude`) is touched.
- `evolve reuse inject on` adds an opt-in SessionStart injection (`hookSpecificOutput.additionalContext`, capped at 1500 chars). It injects only a **pointer** (skill name, description, path) for installed + validated skills, never the full rules, to keep context cost small and let the host load the skill on demand.
- Live check on Claude Code 2.1.301: with injection on, the agent (no Skill tool, no search) read the skill file and answered correctly; with it off the control answered UNKNOWN (`docs/evidence/e2e/reuse-live/`).

## Consequences

Injection helps only when the skill is installed. Codex reuse is not implemented.
