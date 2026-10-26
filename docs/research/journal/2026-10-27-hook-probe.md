# 2026-10-27 · Claude Code hook probe

**Question:** what exactly does Claude Code 2.1.301 send to hooks, and which events fire in `claude -p`?

**Method:** a throwaway repo (`/tmp/hookprobe`) with `.claude/settings.json` registering a stdin-dumping command for 10 events. Ran `claude -p` with a prompt forcing one failing Bash (`ls nonexistent_dir`), one succeeding Bash, and one Read. Third-party plugins were disabled via `--settings`.

**Fired (in order):** SessionStart → UserPromptSubmit → PreToolUse → **PostToolUseFailure** → PreToolUse → PostToolUse → PreToolUse → PostToolUse → Stop → SessionEnd. Did not fire: SubagentStop, Notification, PreCompact (no subagent/compaction occurred).

**Keys observed:**

- common: `session_id`, `cwd`, `hook_event_name`, `transcript_path`; most also have `prompt_id`, `permission_mode`, `effort`
- SessionStart: `source` ("startup"; "resume" seen later in the real run)
- UserPromptSubmit: `prompt`
- PreToolUse: `tool_name`, `tool_input`, `tool_use_id`
- PostToolUse: + `tool_response`, `duration_ms`. Bash response is `{stdout, stderr, interrupted, isImage, noOutputExpected}`; Read response is `{type, file:{filePath, content, numLines, startLine, totalLines}}`
- PostToolUseFailure: `error` ("Exit code 2\nls: …"), `is_interrupt`, `duration_ms`; no `tool_response`
- Stop: `last_assistant_message`, `stop_hook_active`, `background_tasks`, `session_crons`
- SessionEnd: `reason` ("other")

**Findings:**

1. Failed Bash commands get a dedicated `PostToolUseFailure` event. The exit code is only in the error text, so we parse it.
2. `--resume` keeps the same `session_id`, so a resumed conversation is one EvolveKit session with a second `session.start` (reason=resume).
3. `last_assistant_message` is user-visible output, so we keep it. `transcript_path` is a file that may include reasoning, so we drop it.
4. Piped commands (`npm test 2>&1 | tail`) exit 0 even when tests fail, so hooks report success. Seen in the real run; logged as research question Q3.
