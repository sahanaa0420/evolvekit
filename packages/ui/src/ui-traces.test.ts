/* eslint-disable @typescript-eslint/no-explicit-any -- test code reads loosely-typed JSON responses */
import { request } from "node:http";
import { appendFileSync, mkdtempSync, readFileSync, realpathSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { SCHEMA_VERSION } from "@evolvekit/protocol";
import { Store, initAgentLearn } from "@evolvekit/store";
import {
  appendAudit,
  appendTraceFile,
  createOrg,
  orgTraceFile,
  requestApproval,
  saveAgent,
  sessionTraceFile,
  updateAgent,
  type AgentRecord,
  type TraceEvent,
} from "@evolvekit/org";
import { startUi, type RunningUi } from "./index.js";

const REAL_CLI = fileURLToPath(new URL("../../cli/dist/bin.js", import.meta.url));
const tmp = (p: string) => realpathSync(mkdtempSync(join(tmpdir(), p)));
// obviously fake: assembled so no scanner sees a literal key
const FAKE_SECRET = "gh" + "p_" + "a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8";

let ui: RunningUi;
let root: string;
let pid: string;
let base: string;

const ev = (ts: string, o: Partial<TraceEvent> & Pick<TraceEvent, "kind" | "title">): TraceEvent => ({
  v: 1,
  ts,
  agent: "backend-engineer-1",
  role: "backend-engineer",
  ...o,
});
const agent = (status: AgentRecord["status"]): AgentRecord => ({
  id: "backend-engineer-1",
  org: "acme",
  role: "backend-engineer",
  task: "add wordCount",
  status,
  model: "haiku",
  startedAt: "2026-10-28T10:00:00.000Z",
  sandbox: { mode: "clone", dir: root },
  reservedUsd: 0.2,
});

beforeEach(async () => {
  root = tmp("ui-trace-");
  initAgentLearn(root, "p");
  createOrg(root, {
    name: "Acme",
    goal: "ship",
    type: "engineering",
    templates: ["backend-engineer"],
    budget: { orgUsd: 1, agentUsd: 0.2 },
  });
  saveAgent(root, agent("done"));
  appendTraceFile(orgTraceFile(root, "acme", "backend-engineer-1"), [
    ev("2026-10-28T10:00:00.000Z", { kind: "prompt", title: "add wordCount", text: "add wordCount" }),
    ev("2026-10-28T10:00:01.000Z", { kind: "text", title: "Reading the file", text: `Reading. token ${FAKE_SECRET}` }),
    ev("2026-10-28T10:00:02.000Z", {
      kind: "tool_call",
      title: "Read src/a.js",
      tool: "Read",
      callId: "t1",
      input: { file_path: "src/a.js" },
    }),
    ev("2026-10-28T10:00:03.000Z", {
      kind: "tool_result",
      title: "Read ok",
      tool: "Read",
      callId: "t1",
      ok: true,
      text: "x </script><img src=x onerror=alert(1)>",
    }),
    ev("2026-10-28T10:00:04.000Z", {
      kind: "usage",
      title: "m",
      usage: { usd: 0.002, kind: "estimated", inputTokens: 100, outputTokens: 20 },
    }),
    ev("2026-10-28T10:00:05.000Z", {
      kind: "result",
      title: "Finished · success · $0.0030 actual",
      ok: true,
      usage: { usd: 0.003, kind: "actual" },
    }),
  ]);
  appendAudit(root, {
    ts: "2026-10-28T10:00:02.100Z",
    org: "acme",
    role: "backend-engineer",
    agent: "backend-engineer-1",
    tool: "Read",
    effect: "allow",
    reason: "reads are allowed in the sandbox",
    resource: "src/a.js",
    callId: "t1",
  });
  appendAudit(root, {
    ts: "2026-10-28T10:00:03.500Z",
    org: "acme",
    role: "backend-engineer",
    agent: "backend-engineer-1",
    tool: "Read",
    effect: "deny",
    reason: "secret file",
    rule: "files.read.deny",
    resource: ".env",
  });
  requestApproval(root, {
    org: "acme",
    role: "backend-engineer",
    agent: "backend-engineer-1",
    tool: "Bash",
    resource: "git push",
    approvalClass: "push",
    reason: "push needs approval",
    fingerprint: "fp1",
  });
  const store = Store.open(root);
  const e = (seq: number, type: string, data: Record<string, unknown>) =>
    ({
      id: `evt_s${seq}`,
      schemaVersion: SCHEMA_VERSION,
      sessionId: "ses_abc1",
      seq,
      ts: `2026-10-28T11:00:0${seq}.000Z`,
      host: { name: "claude-code" },
      source: { hostSessionId: "h1", hostEvent: "x" },
      type,
      data,
      redactions: [],
    }) as never;
  store.append(e(0, "user.prompt", { text: "fix the bug" }), "h1");
  store.append(
    e(1, "tool.call", {
      toolName: "Edit",
      toolCallId: "c1",
      input: { file_path: "a.ts", old_string: "1", new_string: "2" },
    }),
    "h1",
  );
  store.append(e(2, "tool.result", { toolName: "Edit", toolCallId: "c1", ok: true }), "h1");
  store.close();
  ui = await startUi({
    cliPath: REAL_CLI,
    port: 0,
    projects: [root],
    registryFile: join(tmp("evk-home-"), "projects.json"),
  });
  base = `http://127.0.0.1:${ui.port}`;
  pid = ui.projects.list()[0]!.id;
});
afterEach(async () => {
  await ui.close();
});

const get = (p: string, headers?: Record<string, string>) => fetch(base + p, headers ? { headers } : {});
const j = async (r: Response) => (await r.json()) as any;
const api = (p: string) => `/api/p/${pid}/${p}`;

describe("traces API", () => {
  it("lists org agent runs and hook-recorded sessions", async () => {
    const r = await j(await get(api("traces")));
    const kinds = r.runs.map((x: any) => `${x.kind}:${x.ref}`);
    expect(kinds).toContain("org:acme/backend-engineer-1");
    expect(kinds).toContain("session:ses_abc1");
    expect(r.runs.find((x: any) => x.kind === "org")).toMatchObject({ persisted: true, live: false, status: "done" });
  });

  it("returns the merged timeline with decisions, approvals and a summary, redacted", async () => {
    const res = await get(api("traces/org/acme/backend-engineer-1"));
    expect(res.status).toBe(200);
    const raw = await res.text();
    expect(raw).not.toContain(FAKE_SECRET);
    const t = JSON.parse(raw);
    const kinds = new Set(t.events.map((e: any) => e.kind));
    for (const k of ["prompt", "text", "tool_call", "tool_result", "decision", "approval", "usage", "result"])
      expect(kinds).toContain(k);
    expect(t.summary.decisions).toMatchObject({ allow: 1, deny: 1 });
    expect(t.summary.approvals.pending).toBe(1);
    expect(t.summary.finalUsd).toBe(0.003);
    const deny = t.events.find((e: any) => e.effect === "deny");
    expect(deny).toMatchObject({ rule: "files.read.deny", reason: "secret file" });
    expect(t.events.map((e: any) => e.seq)).toEqual(t.events.map((_: any, i: number) => i));
  });

  it("filters server-side by kind, text and problems", async () => {
    const only = await j(await get(api("traces/org/acme/backend-engineer-1?kinds=decision")));
    expect(only.events.every((e: any) => e.kind === "decision")).toBe(true);
    expect(only.events).toHaveLength(2);
    const q = await j(await get(api("traces/org/acme/backend-engineer-1?q=SECRET%20FILE")));
    expect(q.events).toHaveLength(1);
    const p = await j(await get(api("traces/org/acme/backend-engineer-1?problems=1")));
    expect(p.events.map((e: any) => e.effect ?? e.status)).toEqual(expect.arrayContaining(["deny", "pending"]));
  });

  it("builds and persists a session trace, and says what hooks do not record", async () => {
    const t = await j(await get(api("traces/session/ses_abc1")));
    expect(t.events.map((e: any) => e.kind)).toEqual(["prompt", "tool_call", "diff", "tool_result"]);
    expect(t.notes.join(" ")).toMatch(/not recorded/);
    expect(existsSync(sessionTraceFile(root, "ses_abc1"))).toBe(true);
    expect(readFileSync(sessionTraceFile(root, "ses_abc1"), "utf8").trim().split("\n")).toHaveLength(4);
  });

  it("labels a session that is an org agent's own hook record and never lists it as live", async () => {
    appendFileSync(
      join(root, ".agentlearn", "orgs", "acme", "sessions.jsonl"),
      JSON.stringify({
        ts: "2026-10-28T11:00:00.000Z",
        hostSessionId: "h1",
        agent: "backend-engineer-1",
        role: "backend-engineer",
      }) + "\n",
    );
    const r = await j(await get(api("traces")));
    const s = r.runs.find((x: any) => x.kind === "session");
    expect(s.title).toMatch(/hook record of acme · backend-engineer-1/);
    expect(s.live).toBe(false);
    const t = await j(await get(api("traces/session/ses_abc1")));
    expect(t.notes[0]).toMatch(/hook record of org agent acme · backend-engineer-1/);
  });

  it("rejects unknown runs and bad references", async () => {
    expect((await get(api("traces/org/acme/nope-1"))).status).toBe(404);
    expect((await get(api("traces/org/..%2F..%2Fx/nope"))).status).toBe(404);
    expect((await get(api("traces/session/ses_zzzz"))).status).toBe(404);
    expect((await get(api("traces/bogus/x"))).status).toBe(404);
  });

  it("exports JSON (download) and a self-contained, injection-safe HTML file", async () => {
    const jr = await get(api("traces/org/acme/backend-engineer-1/export?format=json"));
    expect(jr.headers.get("content-disposition")).toMatch(
      /attachment; filename="evolvekit-trace-acme_backend-engineer-1\.json"/,
    );
    const doc = (await jr.json()) as { events: unknown[] };
    expect(doc).toMatchObject({ format: "evolvekit-trace", version: 1 });
    expect(doc.events.length).toBeGreaterThan(6);

    const hr = await get(api("traces/org/acme/backend-engineer-1/export?format=html"));
    expect(hr.headers.get("content-disposition")).toMatch(/\.html"/);
    const html = await hr.text();
    expect(html).not.toContain(FAKE_SECRET);
    expect(html).not.toMatch(/<script[^>]+src=/i); // nothing external
    expect(html.replace("http://www.w3.org/2000/svg", "")).not.toMatch(/https?:\/\//); // no network references (bar the SVG namespace id)
    // the hostile tool output cannot close the data script element or inject markup
    const dataBlock = html.split('id="trace-data">')[1]!.split("</script>")[0]!;
    expect(dataBlock).toContain("\\u003c/script>");
    expect(html.match(/<script/g)!.length).toBe(3);
    expect(html).toContain("EvkTrace.mount");
    // export honours filters
    const fr = await j(await get(api("traces/org/acme/backend-engineer-1/export?format=json&kinds=decision")));
    expect(fr.events.every((e: any) => e.kind === "decision")).toBe(true);
    expect((await get(api("traces/org/acme/backend-engineer-1/export?format=pdf"))).status).toBe(400);
  });

  it("serves the dashboard with the trace viewer inlined and the Traces view", async () => {
    const page = await (await get("/")).text();
    expect(page).toContain("EvkTrace");
    expect(page).not.toContain("__EVOLVEKIT_TRACE_VIEW__");
    expect(page).toContain('["traces","Traces"]');
    // every inline script must at least parse (a syntax error here would blank the whole dashboard)
    for (const m of page.matchAll(/<script>([\s\S]*?)<\/script>/g)) expect(() => new Function(m[1]!)).not.toThrow();
  });
});

describe("live streaming (SSE)", () => {
  /** Reads SSE frames until `stop` returns true. */
  async function frames(
    res: Response,
    stop: (f: { event: string; data: any }[]) => boolean,
  ): Promise<{ event: string; data: any }[]> {
    const out: { event: string; data: any }[] = [];
    const reader = res.body!.getReader();
    const dec = new TextDecoder();
    let buf = "";
    const deadline = Date.now() + 8000;
    while (Date.now() < deadline) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let i;
      while ((i = buf.indexOf("\n\n")) >= 0) {
        const chunk = buf.slice(0, i);
        buf = buf.slice(i + 2);
        const ev = /^event: (.+)$/m.exec(chunk)?.[1];
        const data = /^data: (.+)$/m.exec(chunk)?.[1];
        if (ev && data) out.push({ event: ev, data: JSON.parse(data) });
      }
      if (stop(out)) break;
    }
    await reader.cancel().catch(() => undefined);
    return out;
  }

  it("a finished run sends one snapshot then ends", async () => {
    const res = await get(api("traces/org/acme/backend-engineer-1/stream"));
    expect(res.headers.get("content-type")).toMatch(/text\/event-stream/);
    expect(res.headers.get("content-security-policy")).toContain("default-src 'none'");
    const f = await frames(res, (x) => x.some((y) => y.event === "end"));
    expect(f.map((x) => x.event)).toEqual(["snapshot", "end"]);
    expect(f[0]!.data.events.length).toBeGreaterThan(6);
  });

  it("a running agent streams new events as they are written, then ends when it finishes", async () => {
    updateAgent(root, "acme", "backend-engineer-1", { status: "running" });
    const res = await get(api("traces/org/acme/backend-engineer-1/stream"));
    const pending = frames(res, (x) => x.some((y) => y.event === "end"));
    await new Promise((r) => setTimeout(r, 700));
    appendTraceFile(orgTraceFile(root, "acme", "backend-engineer-1"), [
      ev("2026-10-28T10:00:06.000Z", { kind: "text", title: "LIVE-ONE", text: `late ${FAKE_SECRET}` }),
    ]);
    await new Promise((r) => setTimeout(r, 900));
    updateAgent(root, "acme", "backend-engineer-1", { status: "done", endedAt: "2026-10-28T10:00:07.000Z" });
    const f = await pending;
    expect(f[0]!.event).toBe("snapshot");
    expect(f[0]!.data.live).toBe(true);
    const live = f.filter((x) => x.event === "trace").flatMap((x) => x.data.events);
    expect(live.map((e: any) => e.title)).toContain("LIVE-ONE");
    expect(JSON.stringify(f)).not.toContain(FAKE_SECRET);
    // nothing is sent twice
    const ids = [...f[0]!.data.events, ...live].map((e: any) => e.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(f.at(-1)!.event).toBe("end");
  });

  it("keeps the host check, 404s unknown runs, and does not hang server close", async () => {
    const evil = await new Promise<number>((resolve, reject) => {
      const rq = request(
        {
          host: "127.0.0.1",
          port: ui.port,
          path: api("traces/org/acme/backend-engineer-1/stream"),
          headers: { host: "evil.example" },
        },
        (r) => {
          r.resume();
          resolve(r.statusCode ?? 0);
        },
      );
      rq.on("error", reject);
      rq.end();
    });
    expect(evil).toBe(403);
    expect((await get(api("traces/org/acme/ghost-9/stream"))).status).toBe(404);
    updateAgent(root, "acme", "backend-engineer-1", { status: "running" });
    const res = await get(api("traces/org/acme/backend-engineer-1/stream"));
    const reader = res.body!.getReader();
    await reader.read(); // the snapshot; the stream is now open
    await ui.close(); // must end the open stream rather than wait for it
    const end = await Promise.race([
      (async () => {
        for (;;) if ((await reader.read()).done) return "closed";
      })(),
      new Promise((r) => setTimeout(() => r("hung"), 3000)),
    ]);
    expect(end).toBe("closed");
    ui = await startUi({
      cliPath: REAL_CLI,
      port: 0,
      projects: [root],
      registryFile: join(tmp("evk-home-"), "projects.json"),
    }); // for afterEach
  });
});
