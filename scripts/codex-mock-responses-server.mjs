/* global process, console */
// Minimal OpenAI Responses-API mock used ONLY to make a real Codex CLI fire hooks offline.
import http from "node:http";
import fs from "node:fs";
const log = (o) => fs.appendFileSync("mock.log", JSON.stringify(o) + "\n");
http
  .createServer((req, res) => {
    let b = "";
    req.on("data", (d) => (b += d));
    req.on("end", () => {
      let j = {};
      try {
        j = JSON.parse(b);
      } catch {
        /* non-JSON body: ignore */
      }
      log({
        url: req.url,
        method: req.method,
        tools: (j.tools || []).map((t) => t.name || t.type),
        inputTypes: (j.input || []).map((i) => i.type + ":" + (i.role || "")),
        keys: Object.keys(j),
      });
      if (!req.url.includes("responses")) {
        res.writeHead(200, { "content-type": "application/json" });
        res.end("{}");
        return;
      }
      res.writeHead(200, { "content-type": "text/event-stream" });
      const ev = (type, data) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
      const id = "resp_" + Math.random().toString(36).slice(2);
      const hasOutput = (j.input || []).some((i) => i.type === "function_call_output");
      ev("response.created", { response: { id } });
      if (!hasOutput) {
        const toolNames = (j.tools || []).map((t) => t.name);
        const name = toolNames.includes("shell_command")
          ? "shell_command"
          : toolNames.includes("exec_command")
            ? "exec_command"
            : toolNames.includes("shell")
              ? "shell"
              : toolNames[0];
        const args =
          name === "shell"
            ? { command: ["bash", "-lc", "npm test 2>&1 | tail -3; exit 3"] }
            : name === "exec_command"
              ? { cmd: process.env.PROBE_CMD || "echo hi; exit 3" }
              : { command: "echo hello-probe; exit 3" };
        const item = { type: "function_call", id: "fc_1", call_id: "call_1", name, arguments: JSON.stringify(args) };
        log({ chose: name, args });
        ev("response.output_item.added", { output_index: 0, item });
        ev("response.output_item.done", { output_index: 0, item });
      } else {
        const item = {
          type: "message",
          id: "msg_1",
          role: "assistant",
          content: [{ type: "output_text", text: "probe done" }],
        };
        ev("response.output_item.added", { output_index: 0, item });
        ev("response.output_item.done", { output_index: 0, item });
      }
      ev("response.completed", {
        response: {
          id,
          usage: {
            input_tokens: 1,
            input_tokens_details: null,
            output_tokens: 1,
            output_tokens_details: null,
            total_tokens: 2,
          },
        },
      });
      res.end();
    });
  })
  .listen(18999, "127.0.0.1", () => console.log("mock up"));
