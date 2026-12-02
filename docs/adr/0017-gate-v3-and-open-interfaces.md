# ADR-0017: gate/v3, and open interfaces (Agent Skills, MCP, generic ingest)

- Status: accepted (2026-12-02)
- Supersedes the decision rule of ADR-0007 for new evaluations (v1/v2 records keep their rule text).

## Context

A skeptical review of the core loop before open-sourcing found that gate/v2:

- pooled trials across tasks for one Fisher test (trials are only exchangeable within a task);
- compared guard pass **counts** between arms with different numbers of completed trials;
- rejected on any one-trial guard drop. With identical arms that is a false REJECT 29–40% of the time on the demo
  suite's guards (exact computation in [method.md](../method.md)), and it gets worse with more trials;
- could be applied to any recorded evaluation, so an operator could re-run until one evaluation passed.

The same review, plus a first-time install, found that learning only worked for Claude Code and Codex: skills were
installed only into `.claude/skills`, and agents built on other frameworks could not feed the pipeline at all.

## Decision

1. **gate/v3** (`PROMOTION_RULE_V3`):
   - an exact conditional stratified (CMH) test per task;
   - the Mantel–Haenszel difference with a Newcombe 95% interval;
   - guards compared as rates, where only a significant drop rejects and a drop of more than 0.10 holds;
   - α split across the quality and efficiency routes;
   - turns compared by a within-task permutation;
   - fail closed: per-cell infra-error caps, and a guard task not measured in both arms means HOLD.
2. **Integrity:**
   - only the latest evaluation of a skill's current content can be applied, Bonferroni-corrected for every evaluation of that content;
   - scripted evaluations never change status;
   - the verifier runs on a private copy, with the files listed in `protect` restored;
   - spend counts every attempt;
   - the host-reported model id is recorded;
   - a demoted skill is uninstalled from every host.
3. **Out:** reuse installs to `.claude/skills` **and** `.agents/skills` (the Agent Skills convention read by Codex,
   Cursor, Gemini CLI, GitHub Copilot, OpenCode and Goose). `evolve mcp` serves **validated** skills to any MCP client,
   speaking both the 2025 handshake and the stateless 2026-07-28 protocol.
4. **In:** `evolve ingest` maps OpenAI Chat Completions, OpenAI Responses and Anthropic Messages transcripts onto the
   same observations the hooks produce. System prompts and reasoning are dropped, redaction applies, and
   `.agentlearnignore` is honoured.

## Consequences

- Fewer false rejects and an honest interval on every verdict. Power stays modest at small n (`evolve eval --plan`
  shows it before money is spent).
- The recorded promote (run B2) still promotes under v3, and the recorded holds still hold.
- Any agent can consume promoted skills, and any framework's transcripts can produce candidates. Candidates still
  pass the same gate before any agent sees them.
