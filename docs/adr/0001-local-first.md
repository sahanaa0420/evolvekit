# ADR-0001: Local-first

- Status: accepted (2026-10-27)

## Context

Trajectories contain prompts, file contents and command output from private repos. Learned capability should outlive any single model or vendor.

## Decision

- All capture, storage and reflection run on the developer's machine, in the project's `.agentlearn/`.
- No network calls in the core.
- Model providers are optional, pluggable, and receive only redacted data.
- Raw trajectories are git-ignored by default. Lessons and skills are the artifacts users may choose to share.

## Consequences

- Works offline and in CI, and needs no account.
- Sharing across machines is explicit (commit lessons, or a future sync).
- No central learning across users. That's acceptable; it is a privacy feature.
