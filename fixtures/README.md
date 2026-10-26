# Fixtures

Raw Claude Code hook payload streams (one JSON object per line, exactly what the
host writes to the hook's stdin). Field names match payloads captured from
Claude Code 2.1.301 (see `docs/research/journal/2026-10-27-hook-probe.md`).

| file                    | scenario                                                                                      | expected lessons                             |
| ----------------------- | --------------------------------------------------------------------------------------------- | -------------------------------------------- |
| `pnpm-failure.jsonl`    | `npm install` fails on `workspace:` protocol, `pnpm install` succeeds                         | failure-success                              |
| `test-regression.jsonl` | rename breaks tests, `pnpm test` fails then passes after fixing callers                       | failure-success                              |
| `user-correction.jsonl` | user says "don't use npm, always use pnpm"                                                    | user-correction                              |
| `multi-step.jsonl`      | release procedure with a secret in the prompt, a `.env` read and a repeated `git tag` failure | repeated-failure, failure-success; redaction |
