# Claude Code integration

Verified against Claude Code **2.1.301**.

## Use

```bash
npm i -g evolvekit                                                # or prefix each command with `npx evolvekit`
cd your-project
evolve init                                                       # creates .agentlearn/
evolve attach claude                                              # adds hooks to .claude/settings.local.json
claude                                                            # work normally
evolve trajectories && evolve inspect last && evolve reflect && evolve lessons
evolve detach claude                                              # removes exactly what attach added
```

From a source checkout instead: `pnpm install && pnpm build`, then `alias evolve="node /path/to/evolvekit/packages/cli/dist/bin.js"`.

## What attach does

- It writes only `.claude/settings.local.json`, the project-local, personal settings layer that Claude Code conventionally leaves uncommitted.
- An existing file is backed up once to `.agentlearn/backups/`.
- It adds one hook group per event, each running `'<node>' '<path to the evolve CLI>' hook claude # evolvekit-managed` with a 10 s timeout. The marker comment identifies our entries; user hooks and settings are preserved.
- It is idempotent.
- Detach removes only marked entries. If attach created the file (and directory), detach deletes them when they are empty.

## Event mapping

| Claude hook              | payload keys used                  | EvolveKit event                                                   |
| ------------------------ | ---------------------------------- | ----------------------------------------------------------------- |
| SessionStart             | source, model?                     | session.start {reason}                                            |
| SessionEnd               | reason                             | session.end                                                       |
| UserPromptSubmit         | prompt, prompt_id                  | user.prompt {text}                                                |
| PreToolUse (`*`)         | tool_name, tool_input, tool_use_id | tool.call                                                         |
| PostToolUse (`*`)        | tool_response, duration_ms         | tool.result {ok:true unless interrupted/is_error}                 |
| PostToolUseFailure (`*`) | error, is_interrupt, duration_ms   | tool.result {ok:false, error, exitCode parsed from "Exit code N"} |
| Stop / SubagentStop      | last_assistant_message             | agent.stop / subagent.stop                                        |
| PreCompact               | trigger                            | context.compact                                                   |
| other                    | n/a                                | host.notice {raw: event name}                                     |

**Never used:** `transcript_path`, because the transcript may contain model reasoning. Also unused: `permission_mode`, `effort`.

## Guarantees

- The hook never writes to stdout or stderr and always exits 0 (Claude injects SessionStart/UserPromptSubmit stdout into context). Errors go to `.agentlearn/logs/hook-errors.log`.
- No `.agentlearn/` above cwd → the hook is a no-op.

## Tips

- Other plugins' hooks (ruflo, Octopus) run alongside and may write files into the project. For clean experiments, pass `--settings '{"enabledPlugins":{"ruflo-core@ruflo":false,...}}'`.
- In `-p` mode, project `permissions.allow` is ignored in untrusted workspaces, so pass `--allowedTools`. Project hooks still run.

## Evidence

`docs/evidence/`: real JSONL, `evolve inspect` output and the derived lesson from `scripts/demo-real-trajectory.sh`.
