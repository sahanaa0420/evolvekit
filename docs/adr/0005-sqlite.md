# ADR-0005: SQLite index via better-sqlite3 (v11), JSONL as truth

- Status: accepted (2026-10-27); library choice superseded by [ADR-0018](0018-node-sqlite.md) (`node:sqlite`)

## Decision

- JSONL files are canonical.
- SQLite (WAL, `busy_timeout` 5 s) is a derived index for queries and for atomic per-session `seq` assignment (`BEGIN IMMEDIATE`). It can be deleted and rebuilt (`evolve reindex`), and `doctor` checks for drift.

## Why better-sqlite3 11, not `node:sqlite` or v12

- `node:sqlite` needs Node ≥ 22.5; the target floor is Node 20 (the box runs 20.19.2).
- better-sqlite3 v12 shipped no Node-20 prebuilt here and the box has no C++ toolchain. v11.10.0 installs from prebuilt.
- Revisit when the Node floor moves to 22 LTS+, with a store interface that allows swapping in `node:sqlite`.
