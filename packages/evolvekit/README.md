# EvolveKit

**Your coding agent should only remember what is shown to help.**

EvolveKit learns from what your coding agents do (Claude Code, Codex, or any framework's transcripts), turns
repeated mistakes and your corrections into [Agent Skills](https://agentskills.io), and promotes a skill only after
an A/B test on real agent runs shows it helps (gate/v3: exact stratified test, 95% interval, guard tasks).

```bash
npx evolvekit demo              # see it work in a minute: no API key, no cost
# pnpm: pnpm dlx --allow-build=better-sqlite3 evolvekit demo   ·   bun: bunx evolvekit demo
npm i -g evolvekit              # then, in your project:
evolve init && evolve attach claude
```

Promoted skills are installed for Claude Code (`.claude/skills`) and every Agent Skills client (`.agents/skills`:
Codex, Cursor, Gemini CLI, GitHub Copilot, OpenCode, Goose), and served to any MCP client by `evolve mcp`.

Docs, method and results: https://github.com/sahanaa0420/evolvekit#readme · License: Apache-2.0
