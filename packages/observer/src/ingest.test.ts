import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseConversations, toObservations } from "./ingest.js";

const fx = (name: string) => readFileSync(new URL(`../../../fixtures/ingest/${name}`, import.meta.url), "utf8");
const types = (name: string) => {
  const [c] = parseConversations(fx(name));
  return toObservations(c!, { host: "agent", source: name, index: 0 });
};

describe("generic trajectory ingest", () => {
  it("OpenAI Chat Completions: shell tool calls become Bash, results are inferred, the final text ends the turn", () => {
    const obs = types("openai-chat.json");
    expect(obs.map((o) => o.type)).toEqual([
      "session.start",
      "user.prompt",
      "tool.call",
      "tool.result",
      "tool.call",
      "tool.result",
      "agent.stop",
      "user.prompt",
      "session.end",
    ]);
    expect(obs[2]!.data).toMatchObject({ toolName: "Bash", toolCallId: "call_1", input: { command: "npm install" } });
    expect(obs[3]!.data).toMatchObject({ toolName: "Bash", ok: true, okSource: "inferred" });
    expect(obs[0]!.hostSessionId).toBe("run-42");
  });
  it("Anthropic Messages: tool_use/tool_result with is_error, editor tools become Edit", () => {
    const obs = types("anthropic.json");
    const results = obs.filter((o) => o.type === "tool.result").map((o) => o.data);
    expect(results.map((r) => r["ok"])).toEqual([false, true, true]);
    expect(results[0]).toMatchObject({ okSource: "host", error: "Error: parseDate is not a function" });
    expect(obs.find((o) => o.type === "tool.call" && o.data["toolName"] === "Edit")!.data["input"]).toEqual({
      file_path: "src/date.ts",
    });
  });
  it("OpenAI Responses items (JSONL)", () => {
    const obs = types("openai-responses.jsonl");
    expect(
      obs.filter((o) => o.type === "tool.call").map((o) => (o.data["input"] as { command: string }).command),
    ).toEqual(["git tag v1.2", "git tag -f v1.2"]);
  });
  it("drops thinking, reasoning and system/developer content", () => {
    for (const f of ["openai-chat.json", "anthropic.json", "openai-responses.jsonl"]) {
      const text = JSON.stringify(types(f));
      expect(text).not.toMatch(/MUST-NOT-BE-RECORDED/);
    }
  });
  it("accepts a list of conversations and one conversation per JSONL line", () => {
    const one = JSON.parse(fx("openai-chat.json"));
    expect(parseConversations(JSON.stringify([one, one]))).toHaveLength(2);
    expect(parseConversations(`${JSON.stringify(one)}\n${JSON.stringify(one)}\n`)).toHaveLength(2);
    expect(() => parseConversations("not json")).toThrow(/JSON/);
  });
});
