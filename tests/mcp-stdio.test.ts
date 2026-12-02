import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { run, tmp } from "./helpers.js";

const BIN = fileURLToPath(new URL("../packages/cli/dist/bin.js", import.meta.url));

describe("evolve mcp over real stdio", () => {
  it("answers newline-delimited JSON-RPC and writes nothing else to stdout", async () => {
    const t = tmp();
    await run(t.dir, ["init"]);
    const child = spawn(process.execPath, [BIN, "mcp", "--project", t.dir], { stdio: ["pipe", "pipe", "pipe"] });
    let out = "";
    child.stdout.on("data", (d: Buffer) => (out += d.toString("utf8")));
    const send = (m: unknown) => child.stdin.write(JSON.stringify(m) + "\n");
    send({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "t", version: "1" } },
    });
    send({ jsonrpc: "2.0", method: "notifications/initialized" });
    send({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "status", arguments: {} } });
    send({
      jsonrpc: "2.0",
      id: 3,
      method: "tools/call",
      params: {
        name: "recall",
        arguments: { task: "anything" },
        _meta: {
          "io.modelcontextprotocol/protocolVersion": "2026-07-28",
          "io.modelcontextprotocol/clientCapabilities": {},
        },
      },
    });
    child.stdin.end();
    await new Promise((r) => child.on("close", r));
    const lines = out
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l) as { id: number; result: Record<string, unknown> });
    expect(lines.map((l) => l.id)).toEqual([1, 2, 3]);
    expect(lines[0]!.result["protocolVersion"]).toBe("2025-11-25");
    expect(JSON.stringify(lines[1]!.result)).toMatch(/0 sessions/);
    expect(lines[2]!.result["resultType"]).toBe("complete");
    t.cleanup();
  });
});
