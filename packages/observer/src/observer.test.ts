import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { Store, initAgentLearn } from "@evolvekit/store";
import { Observer } from "./index.js";
import { tmp } from "../../../tests/helpers.js";

describe("observer", () => {
  it("redacts, omits ignored paths, and assigns ids", () => {
    const t = tmp();
    initAgentLearn(t.dir);
    writeFileSync(join(t.dir, ".agentlearnignore"), "private/\n");
    const s = Store.open(t.dir);
    const o = new Observer(s);
    const host = { name: "claude-code" };
    const call = o.observe({
      host,
      hostSessionId: "h",
      hostEvent: "PreToolUse",
      type: "tool.call",
      data: { toolName: "Read", toolCallId: "1", input: { file_path: join(t.dir, "private/notes.md") } },
    });
    const res = o.observe({
      host,
      hostSessionId: "h",
      hostEvent: "PostToolUse",
      type: "tool.result",
      data: {
        toolName: "Read",
        toolCallId: "1",
        ok: true,
        output: { file: { filePath: join(t.dir, "private/notes.md"), content: "top secret" } },
      },
    });
    const p = o.observe({
      host,
      hostSessionId: "h",
      hostEvent: "UserPromptSubmit",
      type: "user.prompt",
      data: { text: "use sk-ant-api03-AAAAAAAAAAAAAAAAAAAAAAAAAAAA" },
    });
    expect(call.id).toMatch(/^evt_/);
    expect([call.seq, res.seq, p.seq]).toEqual([0, 1, 2]);
    expect(JSON.stringify(res)).not.toContain("top secret");
    expect(res.redactions).toContainEqual({ rule: "agentlearnignore", count: 1 });
    expect((p.data as { text: string }).text).toBe("use [REDACTED:anthropic-key]");
    s.close();
    t.cleanup();
  });
});

describe("observer privacy (review findings)", () => {
  it("omits output of shell commands that read sensitive files, using the call input as context", () => {
    const t = tmp();
    initAgentLearn(t.dir);
    const s = Store.open(t.dir);
    const o = new Observer(s);
    const host = { name: "claude-code" };
    const res = o.observe({
      host,
      hostSessionId: "h",
      hostEvent: "PostToolUse",
      type: "tool.result",
      data: { toolName: "Bash", toolCallId: "1", ok: true, output: { stdout: "DB_PASS=letmein-now" } },
      filterContext: { input: { command: "cat .env" } },
    });
    expect(JSON.stringify(res)).not.toContain("letmein");
    expect(JSON.stringify(res)).not.toContain("filterContext");
    s.close();
    t.cleanup();
  });
});
