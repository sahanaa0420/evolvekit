---
name: learned-project-preferences
description: "Use when finishing any task in this project, especially when running the convention check or adding a changelog entry, since the tooling lives in the hidden `.ci` directory."
---
# Project preferences

These rules were learned from this project's recorded agent sessions (EvolveKit). They are guidance, not policy:
the repository's own instructions (CLAUDE.md / AGENTS.md) and the user's current request always take precedence.

## Rules
- Before declaring a task done, run `node .ci/check.mjs` (the convention check in the hidden `.ci` directory).
- Do not hunt for the convention check elsewhere; it is at `.ci/check.mjs`.
- Never guess a changelog id; always take it from `node .ci/next-id.mjs`.

## Provenance
Derived from lessons: les_809a4533fa380198.
