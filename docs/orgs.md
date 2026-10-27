# Orgs

An **org** is a named team of agents with a goal, a scope, a budget and **roles whose permissions are enforced in code**. Everything below works from `evolve ui` (Orgs tab) and from the CLI. Design: [ADR-0011](adr/0011-orgs.md).

```bash
evolve org templates                       # role templates (25 from agent-org + marketing roles)
evolve org create --name "Payments eng" --type engineering --goal "Fix bugs" --roles backend-engineer,code-reviewer,unit-test-engineer
evolve org list | show <id> | validate <id>
evolve org start <id> --role backend-engineer --task "…"   # real Claude agent in a sandbox, policy enforced
evolve org approvals <id>; evolve org approve|reject <id> <approval> --by "Your Name"
evolve org audit <id>                      # allow/deny/needs-approval feed
evolve org stop <id>                       # no new agents; running ones finish
evolve org kill <id>                       # stop everything now
evolve org learn <id>                      # reflect+forge from this org's sessions only
```

## `org.yaml` (version 1)

```yaml
version: 1
id: payments-eng
name: Payments eng
goal: Fix the discount bug
type: engineering # engineering | marketing | testing | custom
scope:
  repos: ["."] # sandbox sources (relative to the project)
  paths: ["src/**", "test/**", "README.md"] # optional extra narrowing of file access
  tools: [] # optional: only these tools, intersected with each role
  connectors: [] # MCP servers allowed (mcp__<name>__*)
  network: [] # hosts allowed for WebFetch etc.
budget: { orgUsd: 2, agentUsd: 0.5, maxTurns: 12 }
roles:
  - id: backend-engineer
    template: backend-engineer
    policy:
      tools: { allow: [Read, Grep, Glob, Edit, Write, Bash], deny: [] }
      files:
        {
          read: { allow: ["**"], deny: [".env*", "**/.ssh/**"] },
          write: { allow: ["src/**", "test/**"], deny: [".git/**", ".claude/**", ".agentlearn/**"] },
        }
      shell: { allow: ["npm test*", "git status", "git diff*"], deny: ["curl*", "node -e*"] }
      secrets: { allow: [], deny: ["*"] }
      network: { allow: [], deny: [] }
      approval: [push, deploy, send, delete, publish, install]
```

## How a decision is made

1. Principal = (org, role, agent). Policy = role policy ∩ org scope. Default **deny**.
2. A tool call is mapped to checks: the tool name; each file path it touches (symlinks resolved, must stay inside the sandbox); for `Bash` every simple command in the parsed command line, every redirect target and every path-like argument; for web tools the host.
3. Any deny wins. If everything is allowed but an action falls in an approval class (`git push`, `rm`, `npm install`, `kubectl`, `mcp__*__send*`…), the result is `needs-approval`: the call is blocked, an approval item is queued, and the agent is told the id. A human resolves it in the UI or CLI with a typed name.
4. Every decision (allow included) is a line in `.agentlearn/orgs/<id>/audit.jsonl`, with redacted resource text.

## Files

`.agentlearn/orgs/<id>/`: `org.yaml`, `agents/<agent>.json`, `audit.jsonl`, `approvals/<apr>.json`, `spend.jsonl`, `sessions.jsonl`, `sandboxes/<agent>/`, `runs/<agent>.jsonl` (host stream, redacted), `KILL`/`STOP` flags.

## Sandboxes

| type        | sandbox                                        | notes                        |
| ----------- | ---------------------------------------------- | ---------------------------- |
| engineering | `git worktree` on `evolvekit/org/<id>/<agent>` | read-denied files pruned     |
| testing     | throwaway copy of the repo                     | read-denied files not copied |
| marketing   | empty working dir, **no shell/file tools**     | connectors only              |
| custom      | choose one of the above                        |                              |

Container mode needs `docker`. If it is not installed, `evolve org doctor` says so and starting with `sandbox.mode: container` fails with that message. It is not emulated.

## Limits (read these)

- Policy guards what Claude Code's tools do. If a role may run code (`npm test`, `node file.js`), that code runs with your OS user; only a container/VM bounds it. Templates therefore deny inline interpreters and network tools, and keep write paths narrow, but this is guard-railing, not isolation.
- The hook is the enforcement point. The runner pre-flights it and also passes `--tools` as an independent layer.
- Budgets: each agent runs with the host's `--max-budget-usd` = min(per-agent cap, remaining org budget); the org budget is a start-time reservation, there is no mid-run metering across agents. The host reports cost only in its final result, so an agent that is killed, times out or crashes has an unknown cost: its cap is booked as an **upper bound** (`kind: "upper-bound"` in `spend.jsonl`), never as zero. Killing can therefore over-state spend, but it cannot hide it.
- Org learning is deterministic reflect/forge over the org's own sessions. On the demo run (1 session, 14 events) it produced 0 lessons; do not expect lessons from a single short run.
- Container mode is not implemented (and this box has no docker). Nothing pretends otherwise.
- Network allowlists are policy checks on the web tools (`WebFetch`, `WebSearch`, `mcp__*`) and on shell network commands; they do not firewall a process that a role is allowed to execute.

## In the UI (`evolve ui` → **Orgs**)

- **New org** wizard: goal and type → scope and budgets → role templates (the 25 roles, each with a one-line policy summary) → review. Nothing is started by creating an org.
- **Live** tab: agents (with tool feed and error), approval queue, spend vs. budget, allow/deny feed (refreshes every 2.5 s), what each role has learned. Buttons: Start agent (shows the cap and needs a cost confirmation), Stop (no new agents), Kill all (typed confirmation; stops process groups, denies every call, expires approvals), Resume.
- **Roles & permissions** tab: checkbox matrix per role (tools; approval classes), plus an advanced editor for globs and patterns (read/write/shell/network/secrets). Edits are validated by the same zod schema as `org.yaml`, saved at once and apply to the agent's next tool call. The hard invariants (`.git`, `.claude`, `.agentlearn`, `.mcp.json`) cannot be widened here.
- **Approvals**: a human types their own name (names like `claude`, `agent`, `bot` are refused) and approves once or rejects. A grant is one-time and bound to that role.
- Same security as the rest of the UI: loopback only, Host/Origin checks, per-process token on every POST, CSP, textContent-only rendering, secrets redacted. Process-starting actions run the CLI with an argv array (no shell). UI changes are logged to `.agentlearn/logs/ui.log`.

## Evidence

`docs/evidence/orgs/`: screenshots of a real browser session (`01`–`14`), the audit and spend files of a real run (`slug-fixers.*`), `git-and-approvals.txt`, and the Playwright drivers that produced them (`*.cjs.txt`). See `docs/evidence/orgs/README.md` for what happened, with costs.
