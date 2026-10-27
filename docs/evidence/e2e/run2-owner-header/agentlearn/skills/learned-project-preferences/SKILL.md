---
name: learned-project-preferences
description: "Use when adding tests for a new op in this repo, so the test file follows the project convention of starting with the required owner comment line."
---
# Project preferences

These rules were learned from this project's recorded agent sessions (EvolveKit). They are guidance, not policy:
the repository's own instructions (CLAUDE.md / AGENTS.md) and the user's current request always take precedence.

## Rules
- Begin every new op's test file with the exact comment line `// owner: ledger-team` as its very first line.
- Make sure nothing (blank lines, imports, other comments) precedes the `// owner: ledger-team` line.
- When correcting an existing new-op test file such as the div test, add the `// owner: ledger-team` line at the top if it is missing.

## Provenance
Derived from lessons: les_3dd71d31f1102220.
