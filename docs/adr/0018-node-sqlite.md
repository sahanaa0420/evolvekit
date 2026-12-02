# ADR-0018: Node's built-in `node:sqlite` replaces better-sqlite3

- Status: accepted (2026-12-02)
- Supersedes the library choice of ADR-0005. JSONL stays the source of truth and SQLite the derived index.

## Context

`evolvekit` is published as one bundled file. better-sqlite3 was its only runtime dependency, and a native one: npm
fetches a prebuilt binary per platform in an install script, or compiles it with a C++ toolchain when no prebuilt
matches. pnpm 10 skips dependency install scripts by default, so `pnpm dlx evolvekit demo` failed with "Could not
locate the bindings file" unless the user added `--allow-build=better-sqlite3`. The binary download was also most of
the first-run time of `npx evolvekit demo`.

ADR-0005 kept better-sqlite3 because the Node floor was 20, which has no `node:sqlite`, and said to revisit at a 22 LTS
floor. Node 20 reached end of life in April 2026.

## Decision

- The store opens its index with `node:sqlite` (`DatabaseSync`). The package has no runtime dependencies.
- Node floor: **22.13** (the first 22 LTS release where `node:sqlite` needs no flag). CI runs Node 22 and 24.
- `busy_timeout` is set before switching to WAL (better-sqlite3 defaulted to a 5 s wait; `node:sqlite` waits 0), and
  transactions are explicit `BEGIN IMMEDIATE` / `COMMIT` / `ROLLBACK`.
- Node 22 prints an "experimental feature" warning when `node:sqlite` loads. Hooks must write nothing to stderr, so
  the store loads the module on first use with that one warning filtered out. A test runs a hook as a real process
  and requires empty stdout and stderr; CI runs it on Node 22.

## Consequences

- `npx`, `pnpm dlx` and `bunx` all work with no extra flags, no install scripts and no compiler.
- Users on Node 20 must upgrade. `evolve doctor` reports the Node version check.
- `node:sqlite` is still marked experimental in Node 22. The store uses only `prepare`/`get`/`all`/`run`/`exec`,
  the stable core of the API; a breaking change there would show up in CI on both Node versions.
