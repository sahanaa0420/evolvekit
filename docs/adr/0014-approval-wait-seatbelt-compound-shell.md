# ADR-0014: Approval wait/resume, macOS Seatbelt isolation, compound shell commands, state-destroying git

- Status: accepted (2026-10-28). Extends ADR-0011 (orgs), ADR-0012 (isolation, metering, board), ADR-0013 (traces).

## Context

Using orgs for real showed four gaps:

1. **Approving did not resume the agent.** The guard refused the call, the agent was told "queued", usually finished without the action, and the grant only let the _next identical_ attempt through. `approvals.waitSeconds` existed but was opt-in.
2. **No isolation outside Linux.** bubblewrap is Linux-only, so on macOS agents ran as the user, silently. The default engineer role could also run `git stash clear`, which wipes stashes in the real repository (worktrees share refs).
3. **Agents fought the shell rules.** `cd src && npm test`, pipes in sequence, `for` loops were refused wholesale, so agents burned turns rephrasing.
4. Cost expectations were undocumented.

## Decision

1. **Wait is the default.** `approvals.waitSeconds` defaults to 300 (max 900); 0 restores refuse-at-once. The guard polls the approval file every 400 ms: approved → release the call; rejected → "rejected by NAME (+note)"; timeout → "no decision within Ns; refused, still pending"; org killed/stopped → stop waiting. Grants stay one-time and bound to role + fingerprint. If the agent already exited, **resume-run** starts a new agent in the same sandbox with the original task, the previous summary and the decisions as context. It is deliberately not `claude --resume`: agents run with `--no-session-persistence`, so the context is carried by the prompt. UI and traces show the pause, the wait and the resume.
2. **Seatbelt backend.** `resolveIsolation` returns `bwrap | seatbelt | none`. `auto` = bwrap → seatbelt → none **plus a persistent warning** on the agent record, CLI and UI; `required` fails closed; explicit backends fail if absent; the Codex host never gets OS isolation (`auto` → none, explicit → error). The SBPL profile denies writes everywhere except the sandbox and private HOME/TMPDIR, denies reads of the user's HOME and project, denies network except a loopback proxy (password-protected, since the sandbox cannot be given a private unix-socket namespace) and the guard socket. A pre-flight under the real profile must pass or the agent is not started.
3. **Compound commands are parsed, not whitelisted.** The existing shell analysis already produced every simple command; the engine now evaluates each one against the role policy (`evalList`), with `cd` tracked inside the sandbox, `for`/`while`/`if` bodies checked per static value, and the strictest result winning. Nothing about what a simple command may do was relaxed, so every audit bypass fix applies unchanged inside compound forms; `compound.test.ts` re-runs the attacks inside `&&`, pipes, subshells, loops and `bash -c`. `$?` is the only new expansion accepted.
4. **State-destroying git is classified** (`classifyGit`): approval for every default role, or deny when the role has no matching class. Covers stash, worktree prune/remove, branch -D, reflog expire, gc/prune/repack, clean, update-ref, filter-branch, remote changes. Read-only `remote -v` is allowed.
5. **Usability fixes found by dogfooding** (see `docs/usability-review.md`): clone sandboxes have no origin (the prompt says so), no npm phone-home noise, org run data gitignored, a Collect-branch UI action, fail-fast when the host CLI is missing.
6. **Cost is documented, not changed**: haiku small task ≈ $0.002–0.005 per agent, budgets enforced, meter within a few percent (`docs/orgs.md`).

## Consequences

- Agents that need approval now cost wall-clock time while waiting (not money). A 300 s wait can be long; the org setting controls it.
- Seatbelt is **unverified on a real Mac**. Profile generation is unit-tested on Linux; the first macOS user should run `evolve org doctor --probe`. `sandbox-exec` is deprecated by Apple. HOME is private, so auth needs an env token/API key.
- The shell engine is larger and more permissive in form, not in substance. The risk is a parser/evaluator disagreement with the real shell; the answer is the same as before: unknown syntax is refused, and the OS isolation (where present) is the second layer.
- Resume-run is an approximation of continuing the same conversation: the new agent knows what the old summary said, not everything it saw.
