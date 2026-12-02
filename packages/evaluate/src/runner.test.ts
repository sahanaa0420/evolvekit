import { chmodSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ClaudeAgentRunner } from "./runner.js";

/** A stand-in `claude` executable that emits a canned stream-json transcript. No model is involved. */
function fakeClaude(lines: unknown[]): string {
  const dir = mkdtempSync(join(tmpdir(), "fakeclaude-"));
  const file = join(dir, "claude");
  writeFileSync(
    file,
    `#!/usr/bin/env node\n${lines.map((l) => `console.log(${JSON.stringify(JSON.stringify(l))});`).join("\n")}\n`,
  );
  chmodSync(file, 0o755);
  return file;
}
const tool = (name: string, input: unknown) => ({
  type: "assistant",
  message: { content: [{ type: "tool_use", name, input }] },
});
const result = {
  type: "result",
  subtype: "success",
  is_error: false,
  num_turns: 3,
  total_cost_usd: 0.001,
  duration_ms: 10,
};
const ctx = (skillName?: string) => ({
  task: {
    id: "t",
    kind: "primary" as const,
    prompt: "p",
    files: {},
    verify: { command: "true", timeoutMs: 1000 },
    maxTurns: 3,
    protect: [],
  },
  workdir: tmpdir(),
  arm: "treatment" as const,
  ...(skillName ? { skillName } : {}),
});

describe("ClaudeAgentRunner skill attribution", () => {
  it("counts the Skill tool", async () => {
    const r = await new ClaudeAgentRunner({ command: fakeClaude([tool("Skill", { skill: "learned-x" }), result]) }).run(
      ctx("learned-x"),
    );
    expect(r).toMatchObject({ skillInvoked: true, skillTool: true, turns: 3 });
  });
  it("counts a direct read of the installed SKILL.md but marks it as not the Skill tool", async () => {
    const r = await new ClaudeAgentRunner({
      command: fakeClaude([tool("Bash", { command: "cat .claude/skills/learned-x/SKILL.md" }), result]),
    }).run(ctx("learned-x"));
    expect(r).toMatchObject({ skillInvoked: true, skillTool: false, toolNames: ["Bash"] });
  });
  it("does not count unrelated tool calls, and never keeps tool inputs", async () => {
    const r = await new ClaudeAgentRunner({ command: fakeClaude([tool("Bash", { command: "ls" }), result]) }).run(
      ctx("learned-x"),
    );
    expect(r.skillInvoked).toBe(false);
    expect(JSON.stringify(r)).not.toContain('ls"');
  });
});

describe("resolved model", () => {
  it("records the model id the host reports in its init event", async () => {
    const r = new ClaudeAgentRunner({
      command: fakeClaude([{ type: "system", subtype: "init", model: "claude-haiku-5-5-20261001" }, result]),
      model: "haiku",
    });
    const out = await r.run(ctx());
    expect(out.model).toBe("claude-haiku-5-5-20261001");
  });
});
