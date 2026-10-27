# ADR-0012: Org isolation (bubblewrap), live metering, Codex host, task board

- Status: accepted (2026-10-27). Extends ADR-0011.

## Context

ADR-0011 left four honest gaps: code a role may run was not contained (container mode was refused: no docker/podman can be installed on the box), budgets were reservations with no mid-run metering, only Claude was a host, and agents had no way to work as a team.

## Decision

1. **Isolation by bubblewrap** (`isolation: auto|bwrap|none`). Real user/pid/ipc/uts/net namespaces, read-only system, private tmpfs, only the agent's sandbox writable, network namespace with loopback only. Egress goes through a bridge → unix socket → host CONNECT proxy (443 only, policy `net:connect`, SSRF guard, audited). The hook runs in the sandbox but asks a host-side guard server; failure to answer denies. `sandbox.mode: container` stays refused. `evolve org doctor --probe` is a falsification test, not a claim. Not enforced: seccomp, cgroups, uid separation, credential visibility to the host agent, nested userns.
2. **Standalone clones under isolation.** A worktree's `.git` points outside the sandbox, so engineering orgs use a clone with origin removed and fetch the branch back. The clone's config and hooks are agent-controlled: host git is never run inside it, and the board's commit helper runs git inside bwrap with no network.
3. **Meter from stream-json**, priced from list rates with a margin, deduped by message id; stop at agent cap or org total; the host's own `--max-budget-usd` remains. Spend kinds `actual | estimated | upper-bound`. Calibration is published (±6%).
4. **Codex host, experimental.** Enforcement via Codex PreToolUse hooks in a per-agent `CODEX_HOME`, with `--dangerously-bypass-hook-trust` (we author the hooks; the home is unreachable). Weaker than Claude: no bwrap, tokens not dollars, `apply_patch` and hosted tools unverified. Only verified against the real binary with a mock model.
5. **Task board is code-owned orchestration.** The lead only proposes a JSON plan; code validates (roles exist, acyclic, ≤8 tasks), schedules in dependency order, hands work on via git branches, quotes predecessor reports as data, and logs every step. Tasks are ordinary agents with their own policy: the board grants no authority. Leftover edits of shell-less roles are committed by the orchestrator in a contained environment.

## Consequences

- Network egress and filesystem scope are now kernel-enforced for Claude agents on hosts with working bwrap/userns; hosts without it fall back to `none`, visibly.
- Metering is an estimate; the guarantee is "never booked as zero, bounded by the cap".
- Collected branches are untrusted code. Review before merging.
