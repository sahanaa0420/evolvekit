# Orgs

An **org** is a named team of agents with a goal, a scope, a budget and **roles whose permissions are enforced in code**. Everything below works from `evolve ui` (Orgs tab) and from the CLI. Design: [ADR-0011](adr/0011-orgs.md).

```bash
evolve org templates                       # role templates (29: 25 from agent-org + 4 marketing roles)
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
   What the shell check covers beyond "is this command allowed":
   - **Flags that write.** Output-file flags (`sort -o`, `tree -o`, `eslint -o`, `curl -o`, `gcc -o`, `find -fprint*`/`-fls`, `tar`/`zip`/`unzip` targets, `git --output`, `dd of=`, test-runner report flags …) are checked as writes. In-place rewriters (`prettier --write`, `eslint --fix`, `ruff format`, `gofmt -w`, `black`, `gzip` without `-c`, …) make every path argument a write. A read-only role is denied both.
   - **Flags that run code or dump the environment.** `jq`/`yq` `env`, `$ENV`, `-f`/`-L`; `awk` `ENVIRON`; `rg --pre`; `sort --compress-program`; `git grep -O`, `git difftool/mergetool/filter-branch/bisect run/rebase --exec/submodule foreach`, `git --ext-diff` are denied.
   - **`find -delete`** is classified as `delete` (approval) and its starting points are checked as writes.
   - **Secrets in git history.** Unless the role is allowed secrets, a git argument such as `HEAD:.env`, `rev:path/.env.local` or a `:(top).env` pathspec that names a secret glob is denied, as are `git cat-file` (content), `git grep` over history/index, `git archive/bundle/fast-export`, and content-producing history commands (`log -p`, `-S`, `-G`, `-L`, `show --text`, …) unless limited to an explicit non-secret `-- <path>`.
   - **Approval fingerprints** hash the whole canonical (recursively key-sorted) input, so approving one action never authorises a different one with the same top-level keys.
     **Compound commands (ADR-0014).** `&&`, `||`, `;`, pipes, `( … )`, `{ …; }`, `if/then/else/fi`, simple `for` loops over a static word list or glob, `while`/`until`, and `cd` inside the sandbox are parsed and **every sub-command is evaluated on its own**: any deny wins, a needs-approval sub-command makes the whole line needs-approval. `cd` only counts when its target stays inside the sandbox (it changes the directory later relative paths resolve against). A `for` loop is checked once per value, so `for f in src/a.ts .env; do cat $f; done` is denied. `$?` (exit status) is accepted; other expansions (`$(…)`, `$HOME`, `${PIPESTATUS[0]}`, `$1`, brace lists) are still refused with a message that says so. The earlier audit attacks (path tricks, write flags, env dumps, git-history secrets…) are re-run inside compound forms in `packages/policy/src/compound.test.ts`.
     **State-destroying git** needs approval for every default role (or is not in `shell.allow` at all, so denied): `git stash` (all but `list`/`show`), `stash clear|drop`, `worktree prune|remove|move|lock|unlock|repair`, `branch -D|-d|-m|-f|…`, `reflog expire|delete`, `gc`, `prune`, `repack`, `clean`, `rm`, `update-ref`, `filter-branch|repo`, `replace`, `notes` (writes), `remote remove|prune`, `remote add|set-url|…` (as `push`). Reason: worktrees share refs, the stash and the object store with your real repository. Read-only `git remote`, `git remote -v`, `git remote get-url X` are plain allows (they do not touch the network).
4. Every decision (allow included) is a line in `.agentlearn/orgs/<id>/audit.jsonl`, with redacted resource text.

## Approvals: wait, resume, or resume-run

By default a call that needs approval **pauses the agent**: the guard hook queues the approval and waits (polling every 400 ms) up to `approvals.waitSeconds` (default **300**, max 900; `0` = the old behaviour: refuse at once and tell the agent it is queued).

- **Approved while waiting** → the held call is released and the agent continues in the same turn (the audit row says `granted … after Ns` and carries `waitedMs`). A grant is one-time and bound to the role and the exact input fingerprint.
- **Rejected** → the agent gets a clear "rejected by NAME" message (with the note). **Timed out** → "no decision within Ns; the call was refused, the approval stays pending".
- **Org killed/stopped while waiting** → the wait ends at once.
- **The agent already ended** (timeout, or `waitSeconds: 0`) → approve with **`--resume`** (`evolve org approve … --resume`, or the "Resume run" button on the agent card). That starts a new agent in the **same sandbox** with the original task, the previous agent's summary and the approved action as context. It is a context-carrying relaunch (new agent record, `resumedFrom` set), not `claude --resume` (agents run with `--no-session-persistence`). The UI approval card, the agent card ("paused on this call right now, N s of its wait left") and the trace (resume marker, waited time) all show it.

Real run, haiku, three agents: [`docs/evidence/approval-resume/`](evidence/approval-resume/) (a push approved after 11 s released the held call; an install timed out at 15 s, was approved with `--resume`, and the resumed agent ran in the same sandbox).

## Files

`.agentlearn/orgs/<id>/`: `org.yaml`, `agents/<agent>.json`, `audit.jsonl`, `approvals/<apr>.json`, `spend.jsonl`, `sessions.jsonl`, `sandboxes/<agent>/`, `runs/<agent>.jsonl` (host stream, redacted), `traces/<agent>.jsonl` (normalised per-run trace, redacted before write; see [`traces.md`](traces.md)), `KILL`/`STOP` flags.

## Sandboxes

| type        | sandbox                                        | notes                        |
| ----------- | ---------------------------------------------- | ---------------------------- |
| engineering | `git worktree` on `evolvekit/org/<id>/<agent>` | read-denied files pruned     |
| testing     | throwaway copy of the repo                     | read-denied files not copied |
| marketing   | empty working dir, **no shell/file tools**     | connectors only              |
| custom      | choose one of the above                        |                              |

Container mode needs `docker`/`podman`, which cannot be installed on this box (no root, no user-namespace-capable runtime package). `sandbox.mode: container` is refused with a pointer to the bubblewrap isolation below. It is not emulated.

## Isolation (bubblewrap, real kernel namespaces)

`isolation: auto|bwrap|none` (org settings, `--isolation`, wizard). `auto` uses bubblewrap when `evolve org doctor` finds it working, else none (and says so on every agent card). Check it yourself: `evolve org doctor --probe` runs an 8-check attack battery against a real sandbox (output of a real run: `docs/evidence/orgs-v2/isolation-probe.txt`, 8/8 PASS).

What is **enforced by the kernel** for a Claude agent started with `bwrap`:

- A private filesystem view: read-only `/usr` and a partial `/etc`, tmpfs `/tmp` and `$HOME`, `--remount-ro /`. The project, `.env`, the org dir (policy, audit, approvals) and the other sandboxes do not exist inside. Only the agent's sandbox dir is writable.
- New user, pid, ipc, uts, cgroup (if allowed) and **network** namespaces, `--cap-drop ALL`, `--die-with-parent`, `--new-session`, `--clearenv` plus an env allowlist.
- No route out: the only network is loopback. A bridge on `127.0.0.1:3128` forwards to a unix socket served by the host: an HTTPS `CONNECT` proxy that allows port 443 only, applies the org's `net:connect` policy, always allows `api.anthropic.com` (the agent host needs it), refuses loopback/link-local/metadata addresses, and audits each attempt as tool `Network`. Real run: agents that tried `npm` against `registry.npmjs.org` were denied by the proxy (`docs/evidence/orgs-v2/board/run2.audit.jsonl`).
- The PreToolUse guard and the recorder run in the sandbox but ask the **host-side** guard server over a unix socket; if it does not answer the hook fails closed.
- Engineering orgs use a standalone `git clone` sandbox (origin removed) under isolation. `collectBranch` fetches the agent's branch back into the project repo as `evolvekit/org/<id>/<agent>`. Treat that branch as untrusted code (its `.git/config` and hooks were agent-controlled; EvolveKit never runs host git inside a clone, see "Board" for the commit helper).

- `guard.sock` is not authenticated (the agent runs as the same OS user as the hook client, so it could read any secret the client has). What the host does with it: `probe` mode (no audit) needs a per-run random token that exists only during the pre-flight; `record` requests are accepted only for known hook events, tool events only for a `tool_use_id` the guard has already audited, the task prompt once, with size and count caps; identity always comes from the host, never the request. A sandboxed agent can therefore still add noise to its own trajectory, but not forge user prompts or tool results for calls it never made.
- The agent's environment is an allowlist. From the harness's own `CLAUDE_*` variables only `CLAUDE_CONFIG_DIR` and the `CLAUDE_CODE_{OAUTH_TOKEN,USE_*,DISABLE_*,API_KEY_HELPER*}` family the host needs are passed. `jq`/`env`-style dumps are denied by policy, but the credential the agent host needs is still in the agent host's process environment (see below).

What is **not** enforced: no seccomp filter, no cgroup memory/CPU limits, no separate uid, the API credential is visible to the agent host process inside, a nested user namespace is possible, `/etc` is a partial view, and a kernel or bubblewrap bug would break all of it. It is process isolation, not a VM.

### macOS: Seatbelt (`sandbox-exec`) — written, unit-tested, **never run on a real Mac**

`isolation: auto` picks bubblewrap on Linux, **Seatbelt on macOS**, and otherwise none **with a loud warning** (on `org start`, in `doctor`, on the agent card: "NO OS ISOLATION"). `required` refuses to start an agent when no backend exists (fail closed); explicit `bwrap`/`seatbelt` fail if that backend is unavailable. `evolve org doctor` reports which backend this machine has and what `auto` would do; `doctor --probe` runs the same kind of attack battery under Seatbelt when bwrap is absent.

The generated SBPL profile (`packages/org/src/seatbelt.ts`): `(allow default)`, then `(deny file-write*)` and re-allow only the agent's sandbox dir, a private HOME/TMPDIR and `/dev` nodes; `(deny file-read*)` on your HOME and the project root, re-allowing the sandbox, the helper dir and the node/EvolveKit install; `(deny network*)` and allow only the loopback proxy port and the guard unix socket. The proxy is the same allowlisting CONNECT proxy as on Linux, but over TCP loopback with a per-run password (`Proxy-Authorization`), because a macOS sandbox cannot bind-mount a unix socket into a private namespace. The fail-closed pre-flight runs the real guard under the profile before the agent starts (a `.env` read must be denied, reading HOME and writing the project root must fail, writing the sandbox must work).

Honest limits: **only the profile text, the plan, backend selection, proxy password and fail-closed behaviour are unit-tested (on Linux)**. Nothing was executed under a real `sandbox-exec`, so SBPL details (rule ordering, `/private` path forms, system-library reads) may need adjusting; run `evolve org doctor --probe` on a Mac before trusting it. `sandbox-exec` is deprecated by Apple. HOME is private, so a login in your real `~/.claude` is not visible to the agent: use `CLAUDE_CODE_OAUTH_TOKEN` or an API key in the environment. Not a VM: no cgroup limits, same uid; the Codex host never gets Seatbelt (`auto` + codex = none).

## Live budget metering

The host reports an exact cost only in its final result. `Meter` (`packages/org/src/meter.ts`) reads the stream-json while the agent runs, dedupes by message id, prices tokens from the published list rates (checked 2026-10-27) with a 1.1 safety margin, and the runner stops the agent when **its own cap** or the **org total** is crossed. The final result always wins when it arrives. Spend rows carry a kind: `actual` (host result), `estimated` (meter, no result), `upper-bound` (nothing known; the cap is booked).

Measured calibration on four real haiku runs, estimate vs the host's final cost: +6%, +3%, -3.2%, -0.4% (so a few percent either way, not exact). A real mid-run stop: `docs/evidence/orgs-v2/metering/meter2.*` (cap $0.0015, stopped at an estimated $0.0015 after 2 messages, status `budget`). The host's own `--max-budget-usd` remains the second, turn-granular limit.

## Codex as the agent host (experimental)

`host: codex` in an org (or `evolve org create --host codex`) runs `codex exec --json` instead of `claude`. Enforcement goes through Codex's own hooks, written into a per-agent `CODEX_HOME/hooks.json` (PreToolUse: the guard first, then the recorder; plus record-only PostToolUse, SessionStart, UserPromptSubmit, Stop). Codex runs with `approval_policy="never"`, `sandbox_mode="workspace-write"`, `network_access=false` and `--dangerously-bypass-hook-trust` (justified because we write the hook sources ourselves into a home the agent cannot reach).

Verified with the **real codex 0.164.0 binary** driven by a mock Responses server (`packages/org/src/codex-host.test.ts`, 4 tests, output in `docs/evidence/orgs-v2/codex-host-test.txt`): a secret read is denied by the hook and audited, a `git push` is queued as a pending approval instead of running, an allowed command runs under Codex's own sandbox, bwrap is refused for codex.

Honest gaps: **no real-model run** (no OpenAI credentials on this box); `apply_patch` enforcement was not exercised (and upstream issue #27833 reports a deny that may not be enforced); hosted tools such as web search bypass hooks; no bwrap layer, so no kernel isolation beyond Codex's own sandbox; no live USD metering (Codex reports tokens, not dollars: tokens are stored on the agent, and the cap is booked as an `upper-bound` if any turn started); no `SessionEnd` hook. Codex's own docs call hooks "a useful guardrail, not a complete enforcement boundary". Treat this host as weaker than the Claude one.

## Task board (lead assigns, roles execute, handoffs logged)

```bash
evolve org board <id> plan "goal…" [--lead orchestrator] [--model haiku]   # the lead proposes tasks (JSON)
evolve org board <id> plan --file plan.json                                 # or bring your own plan
evolve org board <id> run  [--concurrency 2] [--model haiku]                # run in dependency order
evolve org board <id> [log|clear]
```

The lead (default role `orchestrator`, else a lead/manager/architect role, else the first role) answers with JSON `{tasks:[{title, role, instructions, dependsOn}]}`. **Code validates it**: roles must exist, dependencies must point at earlier tasks (so it is acyclic), at most 8 tasks. A task runs when its dependencies are done; a failed or blocked dependency blocks the task. A dependent starts from its first dependency's collected **branch** and its prompt quotes the predecessors' reports as data, not instructions. Each task is an ordinary org agent: its own role policy, cap, sandbox and isolation. **The board grants no extra authority**, and STOP/KILL halt it. Everything goes to `board.jsonl` (plan, created, assigned, ran, committed, handoff, done, failed, blocked, halted).

A role without a shell (e.g. documentation) cannot `git commit`, which would strand its edit. After such a task the orchestrator saves leftover changes as one commit **inside the agent's own bwrap view with no network** (host `git` is never run in an agent-controlled clone; for a non-isolated worktree it runs with hooks and fsmonitor off). It is logged as `committed` by `orchestrator`.

In the UI the **Task board** card shows tasks, status, cost, handoffs and the log; _Plan with lead_ and _Run board_ show a cost cap and need a confirmation.

Real demo (3 haiku agents + a lead on a tiny text library, bwrap isolation on, real costs, all `actual`): `docs/evidence/orgs-v2/board/` and the README next to it.

## Verify · Curate · Evolve (ADR-0015, off by default)

Three optional layers on top of the board, each switched on in `org.yaml` (or `evolve org config`, or the dashboard card). Design, paper mapping and the measured results: [`docs/verify-curate-evolve.md`](verify-curate-evolve.md).

```yaml
verify:
  critic: { enabled: true, rounds: 2, maxUsd: 0.03 } # independent reviewer, no tools, sees the task + diff only
curation: { enabled: true, retrieve: 2 } # classify failures; give similar past successes as context
supervisor: # proposes team changes, a human approves
  enabled: true
  metric: { name: pass_rate, source: task_pass_rate, direction: up, target: 0.9 }
  window: 5
  epsilon: 0.05
```

- `evolve org clean <id> --branches [--include-unmerged] [--dry-run]` removes finished agents' `evolvekit/org/<id>/*` branches (merged ones by default; unmerged work needs `--include-unmerged`; a running agent's or checked-out branch is never touched). The UI shows the same on the team page.
- `evolve org config <id> [key=value …]` shows or sets these; `reviews`, `curation`, `evolution` list what happened; `metric <id> record <n>` adds a point to a `recorded` metric; `supervise <id>` checks for a plateau and queues at most one proposal; `board <id> run --task-budget USD` is one total cap per task (author runs + revisions + critic calls).
- The critic can send a task back (new agent, same branch) up to `rounds` times; a still-rejected task is `failed`. A critic error never blocks a task.
- Failures that are not the agent's fault (`environment`, `harness`, `infeasible`) set the task `blocked`; `flaky` and `judge_noise` are kept out of learning.
- A supervisor proposal is a `team-change` approval. Only a named human approves it, only the CLI/UI applies it, and it can never widen permissions (`assertNoEscalation`).

## What it costs (haiku, measured)

A small task (read a file, change a few lines, run a test) on `haiku` costs about **$0.002–0.005 per agent**: the real runs for ADR-0014 were $0.0027 (7 turns), $0.0032, $0.0018, $0.0027 and $0.0018, $0.012 in total across five agents including two approval round-trips. Budgets are enforced (per agent, per org; the meter stops an agent when it crosses its cap), and the live meter agrees with the host's final cost to within a few percent (+6%, +3%, −3.2%, −0.4% on the calibration runs). Defaults if you set nothing: **$0.25 per agent, $1 per team, 15 turns** (lowered in ADR-0016 from $1 / $5); raise them with `--budget-agent` / `--budget-org` when a task needs more. Bigger models and long tasks cost more; a paused (waiting) agent costs nothing while it waits.

## Limits (read these)

- macOS Seatbelt isolation is **untested on a real Mac** (see above). With no backend, `auto` runs on policy only and says so; use `isolation: required` to refuse instead.
- Without isolation (`isolation: none`, or the Codex host) policy only guards what the host's tools do. If a role may run code (`npm test`, `node file.js`), that code runs with your OS user. With bwrap that code runs inside the namespaces above; see what is not enforced there.
- The hook is the enforcement point. The runner pre-flights it and also passes `--tools` as an independent layer.
- Budgets: see _Live budget metering_. The meter is an estimate (a few percent either way); an agent that is killed, times out or crashes before any usage is seen is booked at its cap as `upper-bound`, never as zero. Org-wide, the runner stops agents when the running total crosses the org budget, but agents started in parallel can overshoot by what they spend between two usage events.
- Org learning is deterministic reflect/forge over the org's own sessions. On the demo run (1 session, 14 events) it produced 0 lessons; do not expect lessons from a single short run.
- Container mode is not implemented (no docker/podman here); bubblewrap is the real mechanism. Nothing pretends otherwise.
- Network: under bwrap it is enforced (no route, allowlisted CONNECT proxy, port 443 only, no TLS inspection, so the proxy sees hostnames, not content). Without it, allowlists are policy checks on web tools and shell network commands.

- Committed secrets: the policy refuses the common ways to print a secret out of git history, but a sandbox clone carries history. A commit that once touched `.env` can still be shown with `git show <sha>` (its diff is not path-filtered), and secrets under an allowed directory are not recognised by name. Keep secrets out of history (rotate if committed), or use `--depth 1` style sandboxes.
- "Human" decisions are a typed name, not authentication. The name check rejects bot-like names, role and agent ids, Latin lookalikes (Cyrillic/Greek, fullwidth, zero-width characters) and refuses to run at all when `EVOLVEKIT_AGENT`/`EVOLVEKIT_ROLE` is set. Anyone who can run `evolve` as your OS user can still type any other name; with `isolation: none` an agent can also write approval files directly.

## In the UI (`evolve ui` → **Orgs**)

- **New org** wizard: goal and type → scope and budgets → role templates (the 29 roles, each with a one-line policy summary) → review. Nothing is started by creating an org.
- **Live** tab: agents (with tool feed and error), approval queue, spend vs. budget, allow/deny feed (refreshes every 2.5 s), what each role has learned. Buttons: Start agent (shows the cap and needs a cost confirmation), Stop (no new agents), Kill all (typed confirmation; stops process groups, denies every call, expires approvals), Resume.
- **Roles & permissions** tab: checkbox matrix per role (tools; approval classes), plus an advanced editor for globs and patterns (read/write/shell/network/secrets). Edits are validated by the same zod schema as `org.yaml`, saved at once and apply to the agent's next tool call. The hard invariants (`.git`, `.claude`, `.agentlearn`, `.mcp.json`) cannot be widened here.
- **Approvals**: a human types their own name (names like `claude`, `agent`, `bot` are refused) and approves once or rejects. A grant is one-time and bound to that role.
- Same security as the rest of the UI: loopback only, Host/Origin checks, per-process token on every POST, CSP, textContent-only rendering, secrets redacted. Process-starting actions run the CLI with an argv array (no shell). UI changes are logged to `.agentlearn/logs/ui.log`.

- **Trace** badge on every agent card (and the **Traces** tab) opens the step-by-step trace of that run: prompt, assistant text, tool calls, the policy decision and rule for each, approvals waited on, diffs, board handoffs and cost over time. Live for running agents. Guide: [`docs/traces.md`](traces.md).

## Evidence

`docs/evidence/orgs-v2/` (isolation probe, metering, Codex host test, Playwright e2e screenshots, board demo): see its README.

`docs/evidence/orgs/`: screenshots of a real browser session (`01`–`14`), the audit and spend files of a real run (`slug-fixers.*`), `git-and-approvals.txt`, and the Playwright drivers that produced them (`*.cjs.txt`). See `docs/evidence/orgs/README.md` for what happened, with costs.
