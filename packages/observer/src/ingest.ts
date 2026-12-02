import type { RawObservation } from "@evolvekit/trajectory";

/**
 * Generic trajectory ingest: turns a transcript from ANY agent framework into the same observations the
 * Claude Code / Codex hooks produce, so reflect → forge → evaluate work on it unchanged.
 *
 * Accepted (auto-detected, JSON or JSONL):
 *  - OpenAI Chat Completions messages (`tool_calls`, `role: "tool"`)
 *  - OpenAI Responses API items (`function_call`, `function_call_output`, `message`)
 *  - Anthropic Messages (`tool_use`, `tool_result` with `is_error`)
 * as `{messages}` / `{input, output}` objects, a bare message array, an array of conversations, or JSONL with one
 * conversation (or one message) per line.
 *
 * Never recorded: system/developer prompts, thinking/reasoning blocks. Secrets are redacted later by the Observer.
 */

export interface Conversation {
  id?: string;
  messages: unknown[];
}

type Obj = Record<string, unknown>;
const isObj = (x: unknown): x is Obj => typeof x === "object" && x !== null && !Array.isArray(x);
const str = (x: unknown): string | undefined => (typeof x === "string" ? x : undefined);

function asConversation(x: unknown): Conversation | undefined {
  if (Array.isArray(x)) return { messages: x };
  if (!isObj(x)) return undefined;
  const id = str(x["id"]) ?? str(x["conversation_id"]) ?? str(x["session_id"]);
  const withId = (messages: unknown[]): Conversation => ({ ...(id ? { id } : {}), messages });
  if (Array.isArray(x["messages"])) return withId(x["messages"]);
  if (Array.isArray(x["input"]) || Array.isArray(x["output"]))
    return withId([...((x["input"] as unknown[]) ?? []), ...((x["output"] as unknown[]) ?? [])]);
  return undefined;
}

export function parseConversations(text: string): Conversation[] {
  const t = text.trim();
  try {
    const whole = JSON.parse(t) as unknown;
    if (Array.isArray(whole) && whole.length && whole.every((c) => asConversation(c) && !Array.isArray(c)))
      return whole.map((c) => asConversation(c)!);
    const one = asConversation(whole);
    if (one) return [one];
  } catch {
    /* not a single JSON document: JSONL */
  }
  const lines = t.split("\n").filter((l) => l.trim());
  let rows: unknown[];
  try {
    rows = lines.map((l) => JSON.parse(l) as unknown);
  } catch {
    throw new Error("expected JSON or JSONL (OpenAI chat/responses or Anthropic messages)");
  }
  const convs = rows.map((r) => (isObj(r) && !("role" in r) && !("type" in r) ? asConversation(r) : undefined));
  if (rows.length && convs.every(Boolean)) return convs as Conversation[];
  return [{ messages: rows }];
}

/** Text of a string or content-block array, skipping thinking/reasoning blocks. */
function textOf(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .filter(isObj)
    .filter((b) => ["text", "input_text", "output_text"].includes(String(b["type"])))
    .map((b) => str(b["text"]) ?? "")
    .join("\n");
}

const parseArgs = (a: unknown): unknown => {
  if (typeof a !== "string") return a ?? {};
  try {
    return JSON.parse(a) as unknown;
  } catch {
    return { raw: a };
  }
};

const EDITORS = /^(str_replace_editor|str_replace_based_edit_tool|text_editor|edit_file|write_file|create_file)$/;

/** Maps framework-specific tool names onto the shapes the miners understand (Bash, Edit, Read). */
export function normaliseTool(name: string, input: unknown): { toolName: string; input: unknown } {
  const i = isObj(input) ? input : {};
  const path = str(i["path"]) ?? str(i["file_path"]) ?? str(i["filename"]);
  if (EDITORS.test(name) && path)
    return { toolName: i["command"] === "view" ? "Read" : "Edit", input: { file_path: path } };
  const cmd = str(i["command"]) ?? str(i["cmd"]);
  if (cmd !== undefined) return { toolName: "Bash", input: { command: cmd } };
  if (Array.isArray(i["command"]) && i["command"].every((x) => typeof x === "string"))
    return { toolName: "Bash", input: { command: (i["command"] as string[]).join(" ") } };
  return { toolName: name, input };
}

export function toObservations(
  c: Conversation,
  o: { host: string; source: string; index: number; startMs?: number },
): RawObservation[] {
  const hostSessionId = c.id ?? `${o.source}#${o.index}`;
  const t0 = o.startMs ?? Date.now();
  const out: RawObservation[] = [];
  const names = new Map<string, string>();
  /** Each call's input, handed to its result as filterContext so .agentlearnignore applies (as with hooks). */
  const inputs = new Map<string, unknown>();
  const push = (
    type: RawObservation["type"],
    data: Record<string, unknown>,
    hostEvent: string,
    filterContext?: { input?: unknown },
  ) =>
    out.push({
      host: { name: o.host },
      hostSessionId,
      hostEvent: `ingest:${hostEvent}`,
      ts: new Date(t0 + out.length).toISOString(),
      type,
      data,
      ...(filterContext ? { filterContext } : {}),
    });
  const call = (id: string | undefined, name: string, rawInput: unknown) => {
    const raw = parseArgs(rawInput);
    const n = normaliseTool(name, raw);
    if (id) {
      names.set(id, n.toolName);
      inputs.set(id, raw); // the ORIGINAL arguments: normalising must not hide a path from .agentlearnignore
    }
    push("tool.call", { toolName: n.toolName, ...(id ? { toolCallId: id } : {}), input: n.input }, "tool_call", {
      input: raw,
    });
  };
  const result = (id: string | undefined, content: unknown, isError?: boolean) => {
    // Without its call we cannot tell which file this output came from, so it is not recorded.
    const paired = !!id && inputs.has(id);
    const text = paired
      ? typeof content === "string"
        ? content
        : textOf(content)
      : "[omitted: tool result without its call]";
    const known = typeof isError === "boolean";
    const ok = known ? !isError : true;
    push(
      "tool.result",
      {
        toolName: (id && names.get(id)) || "tool",
        ...(id ? { toolCallId: id } : {}),
        ok,
        okSource: known ? "host" : "inferred",
        ...(ok ? { output: text } : { error: text }),
      },
      "tool_result",
      id && inputs.has(id) ? { input: inputs.get(id) } : undefined,
    );
  };

  push("session.start", {}, "start");
  for (const m of c.messages) {
    if (!isObj(m)) continue;
    const type = str(m["type"]);
    if (type === "function_call") {
      call(str(m["call_id"]) ?? str(m["id"]), str(m["name"]) ?? "tool", m["arguments"]);
      continue;
    }
    if (type === "function_call_output") {
      result(str(m["call_id"]), m["output"]);
      continue;
    }
    if (type === "reasoning") continue;
    const role = str(m["role"]);
    if (role === "system" || role === "developer") continue;
    const content = m["content"];
    if (role === "tool") {
      result(str(m["tool_call_id"]), content);
      continue;
    }
    const blocks = Array.isArray(content) ? content.filter(isObj) : [];
    if (role === "user") {
      for (const b of blocks.filter((x) => x["type"] === "tool_result"))
        result(str(b["tool_use_id"]), b["content"], b["is_error"] === true);
      const text = textOf(content).trim();
      if (text) push("user.prompt", { text }, "user");
      continue;
    }
    if (role === "assistant") {
      const calls = [
        ...blocks
          .filter((b) => b["type"] === "tool_use")
          .map((b) => [str(b["id"]), str(b["name"]), b["input"]] as const),
        ...(Array.isArray(m["tool_calls"]) ? m["tool_calls"].filter(isObj) : []).map((tc) => {
          const fn = isObj(tc["function"]) ? tc["function"] : {};
          return [str(tc["id"]), str(fn["name"]), fn["arguments"]] as const;
        }),
      ];
      for (const [id, name, input] of calls) call(id, name ?? "tool", input);
      const text = textOf(content).trim();
      // A reply with no tool call ends the agent's turn (what a host's Stop hook reports).
      if (!calls.length && text) push("agent.stop", { lastMessage: text }, "stop");
    }
  }
  push("session.end", {}, "end");
  return out;
}
