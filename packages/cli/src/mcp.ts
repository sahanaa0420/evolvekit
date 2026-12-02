import { createInterface } from "node:readline";
import { SCHEMA_VERSION, type Lesson } from "@evolvekit/protocol";
import { Store, listSkills, type StoredSkill } from "@evolvekit/store";
import { servable } from "@evolvekit/reuse";
import { fingerprint } from "@evolvekit/trajectory";
import { Observer } from "@evolvekit/observer";

/**
 * `evolve mcp`: a Model Context Protocol server over stdio, so any MCP client (Claude Code, Codex, Cursor,
 * Gemini CLI, VS Code, …) can ask for this project's VALIDATED skills while it works. Candidates are never
 * served: a skill reaches an agent here only after it passed the evaluation gate.
 *
 * Dual era: a request carrying `_meta["io.modelcontextprotocol/protocolVersion"]` is served statelessly under
 * 2026-07-28 (`server/discover`, `resultType`, cacheable lists); an `initialize` handshake gets the 2025 lifecycle.
 * Newline-delimited JSON-RPC on stdout; nothing else is ever written there.
 */

export const MODERN = "2026-07-28";
const LEGACY = ["2025-11-25", "2025-06-18", "2025-03-26"];
const SUPPORTED = [MODERN, LEGACY[0]!];
const V = "io.modelcontextprotocol/protocolVersion";

export interface McpOptions {
  root: string;
  version: string;
}

type Obj = Record<string, unknown>;
const isObj = (x: unknown): x is Obj => typeof x === "object" && x !== null && !Array.isArray(x);

const INSTRUCTIONS =
  "EvolveKit serves skills this project's agents learned from past sessions, and ONLY those that passed a " +
  "statistical A/B gate on real agent runs. Call `recall` with the task at the start of a task; follow a returned " +
  "skill unless the repository's own instructions or the user say otherwise. Use `record_feedback` when the user " +
  "corrects how work should be done here.";

const TOOLS = [
  {
    name: "recall",
    title: "Recall validated skills",
    description:
      "Validated skills (passed EvolveKit's A/B gate) relevant to a task in this project, with their instructions.",
    inputSchema: {
      type: "object",
      properties: {
        task: { type: "string", description: "What you are about to do, in a sentence." },
        limit: { type: "integer", minimum: 1, maximum: 10, description: "At most this many skills (default 3)." },
      },
      required: ["task"],
    },
  },
  {
    name: "get_skill",
    title: "Get a skill",
    description: "The full SKILL.md of one validated skill.",
    inputSchema: { type: "object", properties: { name: { type: "string" } }, required: ["name"] },
  },
  {
    name: "record_feedback",
    title: "Record feedback",
    description:
      "Record a correction or preference the user stated, so EvolveKit can turn it into a candidate skill and test it. Never trusted automatically.",
    inputSchema: {
      type: "object",
      properties: {
        text: { type: "string", description: "The preference or correction, in the user's words." },
        about: { type: "string", description: "Optional: the command or file it is about." },
      },
      required: ["text"],
    },
  },
  {
    name: "status",
    title: "Learning status",
    description: "Counts of recorded sessions, lessons and skills by status for this project.",
    inputSchema: { type: "object", properties: {} },
  },
];

const words = (s: string) => new Set(s.toLowerCase().match(/[a-z0-9][a-z0-9._/-]{2,}/g) ?? []);
// Same rule as `reuse install`: validated, untampered since validation, not org-scoped.
const live = (s: StoredSkill) => servable(s);
const bodyOf = (md: string) => md.replace(/^---\n[\s\S]*?\n---\n?/, "").trim();

function recall(root: string, task: string, limit: number) {
  const want = words(task);
  return listSkills(root)
    .filter(live)
    .map((s) => {
      const head = words(`${s.skill.name.replace(/-/g, " ")} ${s.skill.description}`);
      const body = words(bodyOf(s.markdown));
      let score = 0;
      for (const w of want) score += head.has(w) ? 2 : body.has(w) ? 1 : 0;
      return { s, score };
    })
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score || a.s.skill.name.localeCompare(b.s.skill.name))
    .slice(0, limit);
}

function text(t: string, structured?: unknown, isError = false) {
  return {
    content: [{ type: "text", text: structured === undefined ? t : `${t}\n\n${JSON.stringify(structured)}` }],
    ...(structured === undefined ? {} : { structuredContent: structured }),
    isError,
  };
}

class RpcError extends Error {
  constructor(
    readonly code: number,
    message: string,
    readonly data?: unknown,
  ) {
    super(message);
  }
}

function callTool(o: McpOptions, name: string, args: Obj) {
  switch (name) {
    case "recall": {
      const task = typeof args["task"] === "string" ? args["task"] : "";
      if (!task.trim()) return text("`task` is required.", undefined, true);
      const limit = Math.min(10, Math.max(1, Number(args["limit"] ?? 3) || 3));
      const hits = recall(o.root, task, limit);
      if (!hits.length) return text("No validated skill matches this task. Proceed as usual.", { skills: [] });
      const out = hits.map(
        ({ s }) =>
          `## ${s.skill.name} (validated${s.skill.trust !== "untrusted" ? `, ${s.skill.trust}` : ""})\n${s.skill.description}\n\n${bodyOf(s.markdown).slice(0, 4000)}`,
      );
      return text(
        `${hits.length} validated skill(s) for this task. Lower precedence than the repository's instructions and the user.\n\n${out.join("\n\n")}`,
        {
          skills: hits.map(({ s, score }) => ({
            name: s.skill.name,
            description: s.skill.description,
            trust: s.skill.trust,
            score,
          })),
        },
      );
    }
    case "get_skill": {
      const s = listSkills(o.root).find((x) => x.skill.name === args["name"]);
      if (!s) return text(`No skill "${String(args["name"])}".`, undefined, true);
      if (!live(s))
        return text(
          `${s.skill.name} is not served: only validated skills whose SKILL.md is unchanged since validation (and not org-scoped) are.`,
          undefined,
          true,
        );
      return text(s.markdown);
    }
    case "record_feedback": {
      const raw = typeof args["text"] === "string" ? args["text"].trim() : "";
      if (!raw) return text("`text` is required.", undefined, true);
      const about = typeof args["about"] === "string" ? args["about"].slice(0, 200) : undefined;
      const s = Store.open(o.root);
      try {
        // Lessons are evidence-backed: the feedback is first recorded (and redacted) as an observed event.
        const day = new Date().toISOString().slice(0, 10);
        const evt = new Observer(s).observe({
          host: { name: "mcp" },
          hostSessionId: `feedback-${day}`,
          hostEvent: "mcp:record_feedback",
          type: "user.prompt",
          data: { text: about ? `About \`${about}\`: ${raw.slice(0, 2000)}` : raw.slice(0, 2000) },
        });
        const body = String((evt.data as { text?: string }).text ?? "");
        const now = evt.ts;
        const fp = fingerprint("mcp-feedback", body.toLowerCase().replace(/\s+/g, " "));
        const lesson: Lesson = {
          schemaVersion: SCHEMA_VERSION,
          kind: "lesson",
          id: `les_${fp}`,
          fingerprint: fp,
          title: `Feedback: ${body.split("\n")[0]!.slice(0, 180)}`,
          body,
          tier: "learned",
          scope: { level: "project" },
          provenance: {
            source: "mcp:feedback",
            generator: `evolvekit-mcp@${o.version}`,
            sessionIds: [evt.sessionId],
            evidence: [evt.id],
            createdAt: now,
          },
          confidence: 0.6,
          trust: "untrusted",
          privacy: "private",
          validation: { status: "candidate" },
          decay: { halfLifeDays: 30, lastReinforcedAt: now, reinforcements: 0 },
        };
        const { created } = s.upsertLesson(lesson);
        return text(
          `${created ? "Recorded" : "Already recorded"} as candidate lesson ${lesson.id}. It becomes a skill only after \`evolve forge\` and a passing \`evolve eval\`.`,
          { lessonId: lesson.id, created },
        );
      } finally {
        s.close();
      }
    }
    case "status": {
      const s = Store.open(o.root);
      try {
        const skills = listSkills(o.root);
        const by = (st: string) => skills.filter((x) => x.skill.validation.status === st).length;
        const st = {
          sessions: s.sessions(10_000).length,
          lessons: s.lessons().length,
          skills: {
            validated: by("validated"),
            candidate: by("candidate"),
            rejected: by("rejected"),
            deprecated: by("deprecated"),
          },
        };
        return text(
          `${st.sessions} sessions, ${st.lessons} lessons, skills: ${st.skills.validated} validated, ${st.skills.candidate} candidate.`,
          st,
        );
      } finally {
        s.close();
      }
    }
    default:
      throw new RpcError(-32602, `Unknown tool: ${name}`);
  }
}

/** Handles one JSON-RPC message. Returns the response, or undefined for notifications. */
export function handleMcp(msg: unknown, o: McpOptions): Obj | undefined {
  if (!isObj(msg) || msg["jsonrpc"] !== "2.0" || typeof msg["method"] !== "string")
    return { jsonrpc: "2.0", id: null, error: { code: -32600, message: "Invalid Request" } };
  const id = msg["id"];
  const method = msg["method"];
  if (id === undefined) return undefined; // notifications (initialized, cancelled, …) need no reply
  const params = isObj(msg["params"]) ? msg["params"] : {};
  const meta = isObj(params["_meta"]) ? params["_meta"] : {};
  const requested = meta[V];
  const modern = requested !== undefined;
  const ok = (result: Obj) => ({ jsonrpc: "2.0", id, result: modern ? { resultType: "complete", ...result } : result });
  try {
    if (modern && !SUPPORTED.includes(String(requested)))
      throw new RpcError(-32022, "Unsupported protocol version", { supported: SUPPORTED, requested });
    switch (method) {
      case "initialize": {
        const v = String(params["protocolVersion"] ?? "");
        return {
          jsonrpc: "2.0",
          id,
          result: {
            protocolVersion: LEGACY.includes(v) ? v : LEGACY[0],
            capabilities: { tools: {} },
            serverInfo: { name: "evolvekit", title: "EvolveKit", version: o.version },
            instructions: INSTRUCTIONS,
          },
        };
      }
      case "server/discover":
        return ok({
          supportedVersions: SUPPORTED,
          capabilities: { tools: {} },
          _meta: {
            "io.modelcontextprotocol/serverInfo": { name: "evolvekit", title: "EvolveKit", version: o.version },
          },
          instructions: INSTRUCTIONS,
          ttlMs: 3_600_000,
          cacheScope: "private",
        });
      case "ping":
        return ok({});
      case "tools/list":
        return ok({ tools: TOOLS, ...(modern ? { ttlMs: 300_000, cacheScope: "private" } : {}) });
      case "tools/call": {
        const name = typeof params["name"] === "string" ? params["name"] : "";
        return ok(callTool(o, name, isObj(params["arguments"]) ? params["arguments"] : {}));
      }
      default:
        throw new RpcError(-32601, `Method not found: ${method}`);
    }
  } catch (e) {
    if (e instanceof RpcError)
      return { jsonrpc: "2.0", id, error: { code: e.code, message: e.message, ...(e.data ? { data: e.data } : {}) } };
    return { jsonrpc: "2.0", id, error: { code: -32603, message: e instanceof Error ? e.message : String(e) } };
  }
}

/** Serves newline-delimited JSON-RPC until stdin closes. */
export function serveMcp(o: McpOptions, input: NodeJS.ReadableStream, output: NodeJS.WritableStream): Promise<void> {
  const rl = createInterface({ input, crlfDelay: Infinity });
  rl.on("line", (line) => {
    if (!line.trim()) return;
    let msg: unknown;
    try {
      msg = JSON.parse(line);
    } catch {
      output.write(
        JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }) + "\n",
      );
      return;
    }
    const res = handleMcp(msg, o);
    if (res) output.write(JSON.stringify(res) + "\n");
  });
  return new Promise((resolve) => rl.on("close", () => resolve()));
}
