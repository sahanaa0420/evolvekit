# ADR-0004: Skill representation: lessons as JSON, skills as portable SKILL.md

- Status: accepted (2026-10-27) for lessons; proposed for skills

## Decision

- **Lessons:** small, evidence-linked JSON artifacts (protocol 0.1) that rank and decay.
- **Skills:** promoted, validated bundles, emitted as a plain `SKILL.md` directory using only the frontmatter both hosts accept (`name`, `description`), plus the body and optional `scripts/` and `references/`. Provenance lives in a sidecar `skill.agentlearn.json`, not in frontmatter.

## Rationale

- Claude Code and Codex both use SKILL.md with name + description (verified). A plain directory therefore installs in `.claude/skills/` and `.agents/skills/` unchanged.
- Keeping metadata out of frontmatter avoids host-specific keys (e.g. `disable-model-invocation` is Claude-only).
