import { spawn, spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readlinkSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer as createNetServer, connect as netConnect, isIP, type Server, type Socket } from "node:net";
import { createServer as createHttpServer } from "node:http";
import { lookup } from "node:dns/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { evaluate, principalFor, type Org } from "@evolvekit/policy";
import { appendAudit } from "./audit.js";
import { guardDecision, type GuardEnv } from "./guard.js";
import { OrgError } from "./layout.js";
import { seatbeltStatus, type SeatbeltStatus } from "./seatbelt.js";

/**
 * Real containment with bubblewrap (Linux user + mount + pid + ipc + uts + net namespaces).
 *
 * Enforced by the kernel, not by prompts or hooks:
 *  - the agent sees only: read-only /usr and a few /etc files, a private tmpfs HOME and /tmp, the host agent's
 *    own install (read-only), and its sandbox directory (read-write). No project root, no `.agentlearn`, no
 *    ~/.ssh, no other orgs, no other sandboxes.
 *  - its network namespace has only loopback. Network leaves through ONE unix socket to an allowlisting HTTP
 *    CONNECT proxy that runs outside, decides with the same policy engine, audits each connection and refuses
 *    private/loopback/link-local addresses. A process that ignores the proxy variables simply has no route.
 *  - hooks do not run outside code: the guard and record hooks are thin clients of a socket served by the
 *    supervisor, so the sandbox needs no write access to the audit log or the approval queue.
 *
 * Not enforced: no seccomp filter, no cgroup (cpu/mem/pid) limits, no per-process uid separation inside the
 * sandbox, and the agent's own API credential must be visible to the host agent process inside (it can only be
 * used against the hosts the proxy allows). See docs/orgs.md.
 */

export interface BwrapStatus {
  available: boolean;
  detail: string;
  version?: string;
}

let cached: BwrapStatus | undefined;

/** Probes the real thing: starts a sandbox with every namespace we use. Cached per process. */
export function bwrapStatus(refresh = false): BwrapStatus {
  if (cached && !refresh) return cached;
  const v = spawnSync("bwrap", ["--version"], { encoding: "utf8", timeout: 4_000 });
  if (v.error || v.status !== 0) return (cached = { available: false, detail: "bubblewrap (bwrap) is not installed" });
  const probe = spawnSync(
    "bwrap",
    [
      "--unshare-user",
      "--unshare-pid",
      "--unshare-ipc",
      "--unshare-uts",
      "--unshare-net",
      "--die-with-parent",
      "--ro-bind",
      "/usr",
      "/usr",
      ...systemLinks(),
      "--proc",
      "/proc",
      "--dev",
      "/dev",
      "true",
    ],
    { encoding: "utf8", timeout: 8_000 },
  );
  const version = v.stdout.trim();
  cached =
    probe.status === 0
      ? { available: true, detail: `${version}; user, mount, pid, ipc, uts and net namespaces work`, version }
      : {
          available: false,
          detail: `${version} is installed but cannot create namespaces (${(probe.stderr || "").trim().split("\n")[0] ?? "unknown error"})`,
          version,
        };
  return cached;
}

/** `/bin`, `/lib`… are symlinks into /usr on merged-usr systems; replicate whichever form the host uses. */
function systemLinks(): string[] {
  const out: string[] = [];
  for (const d of ["/bin", "/sbin", "/lib", "/lib32", "/lib64", "/libx32"]) {
    if (!existsSync(d)) continue;
    if (lstatSync(d).isSymbolicLink()) out.push("--symlink", readlinkSync(d), d);
    else out.push("--ro-bind", d, d);
  }
  return out;
}

export type IsolationKind = "none" | "bwrap" | "seatbelt";

export interface IsolationReport {
  platform: NodeJS.Platform;
  bwrap: BwrapStatus;
  seatbelt: SeatbeltStatus;
  /** The backend `auto`/`required` would pick right now. */
  best: IsolationKind;
  /** Set when no OS backend exists: what that means, said plainly. */
  warning?: string;
}

/** What this machine can do, for `evolve org doctor`, the UI and the start-up warning. */
export function isolationReport(refresh = false, seatbelt?: SeatbeltStatus, bwrap?: BwrapStatus): IsolationReport {
  const bw = bwrap ?? bwrapStatus(refresh);
  const sb = seatbelt ?? seatbeltStatus(refresh);
  const best: IsolationKind = bw.available ? "bwrap" : sb.available ? "seatbelt" : "none";
  return {
    platform: process.platform,
    bwrap: bw,
    seatbelt: sb,
    best,
    ...(best === "none"
      ? {
          warning:
            `No OS-level isolation is available on this machine (${process.platform === "darwin" ? sb.detail : bw.detail}). ` +
            `Agents run as your user: the policy engine still checks every tool call and shell command, but a program an agent is ` +
            `allowed to run (npm test, node x.js) is NOT confined and can read or write anything you can. ` +
            `Use isolation "required" to refuse to start agents in this state.`,
        }
      : {}),
  };
}

/**
 * Picks the isolation backend for an org. Never silently weakens: `auto` falls back to "none" only after the caller has
 * been told (see isolationReport().warning, which `startAgent` stores on the agent record and the CLI/UI print);
 * `required`, `bwrap` and `seatbelt` throw when they cannot be honoured.
 */
export function resolveIsolation(org: Org, report: IsolationReport = isolationReport()): IsolationKind {
  const want = org.sandbox.isolation;
  if (want === "none") return "none";
  if (org.host === "codex") {
    if (want !== "auto")
      throw new OrgError(
        `sandbox.isolation "${want}" is not supported with host "codex": the Codex host was only verified against a mock model, outside the sandbox. Use isolation "none" (Codex's own workspace-write sandbox applies).`,
      );
    return "none";
  }
  if (want === "bwrap") {
    if (!report.bwrap.available)
      throw new OrgError(`sandbox.isolation is "bwrap" but it is unavailable here: ${report.bwrap.detail}`);
    return "bwrap";
  }
  if (want === "seatbelt") {
    if (!report.seatbelt.available)
      throw new OrgError(`sandbox.isolation is "seatbelt" but it is unavailable here: ${report.seatbelt.detail}`);
    return "seatbelt";
  }
  if (report.best === "none" && want === "required")
    throw new OrgError(
      `sandbox.isolation is "required" but this machine has no OS isolation backend. ${report.warning ?? ""} ` +
        `Install bubblewrap (Linux) or run on macOS, or set isolation to "auto" to accept policy-only protection.`,
    );
  return report.best;
}

// ── helper scripts that run inside the sandbox ─────────────────────────────────────────────────────────

/** Relays loopback TCP :3128 to the proxy unix socket. It is a dumb pipe; the decision is made outside. */
const BRIDGE = `"use strict";
const net = require("net");
const { spawn } = require("child_process");
const srv = net.createServer((c) => {
  const u = net.connect("/evolvekit/proxy.sock");
  c.on("error", () => u.destroy()); u.on("error", () => c.destroy());
  c.pipe(u); u.pipe(c);
});
srv.on("error", (e) => { process.stderr.write("EvolveKit bridge: " + e.message + "\\n"); process.exit(125); });
// Listen first, then start the agent, so the first request can never beat the bridge.
srv.listen(3128, "127.0.0.1", () => {
  const child = spawn(process.argv[2], process.argv.slice(3), { stdio: "inherit" });
  for (const s of ["SIGTERM", "SIGINT", "SIGHUP"]) process.on(s, () => child.kill(s));
  child.on("error", (e) => { process.stderr.write("EvolveKit bridge: " + e.message + "\\n"); process.exit(127); });
  child.on("exit", (code, sig) => process.exit(code === null ? (sig ? 128 : 1) : code));
});
`;

/** The hook command. Fails closed: anything but an explicit exit 0 from the supervisor blocks the call. */
const CLIENT = `"use strict";
const net = require("net");
const kind = process.argv[2] === "record" ? "record" : "guard";
const chunks = [];
process.stdin.on("data", (d) => chunks.push(d));
process.stdin.on("end", () => {
  const payload = Buffer.concat(chunks).toString("utf8");
  const s = net.connect(process.argv[3] || "/evolvekit/guard.sock");
  let out = "";
  const fail = (m) => { process.stderr.write("EvolveKit guard unreachable: " + m + "; failing closed\\n"); process.exit(2); };
  s.on("error", (e) => fail(e.message));
  s.setTimeout(960000, () => fail("timeout"));
  s.on("data", (d) => (out += d.toString("utf8")));
  s.on("end", () => {
    let r;
    try { r = JSON.parse(out); } catch { return fail("bad reply"); }
    if (r.stdout) process.stdout.write(String(r.stdout));
    if (r.message) process.stderr.write(String(r.message) + "\\n");
    process.exit(r.exit === 0 ? 0 : 2);
  });
  s.end(JSON.stringify({ kind, payload, probe: process.env.EVK_PROBE || undefined }));
});
`;

// ── supervisor-side servers ────────────────────────────────────────────────────────────────────────────

export const INFRA_HOSTS = ["api.anthropic.com"];

/** The eight 16-bit groups of an IPv6 literal (with `::`, an embedded dotted quad or a zone id), or undefined. */
function ipv6Groups(ip: string): number[] | undefined {
  let l = ip.toLowerCase();
  const zone = l.indexOf("%");
  if (zone >= 0) l = l.slice(0, zone);
  const dotted = /(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(l);
  if (dotted) {
    const q = dotted.slice(1).map(Number) as [number, number, number, number];
    if (q.some((n) => n > 255)) return undefined;
    l = l.slice(0, dotted.index) + ((q[0] << 8) | q[1]).toString(16) + ":" + ((q[2] << 8) | q[3]).toString(16);
  }
  const halves = l.split("::");
  if (halves.length > 2) return undefined;
  const parse = (x: string) => (x === "" ? [] : x.split(":"));
  const head = parse(halves[0] ?? "");
  const tail = halves.length === 2 ? parse(halves[1] ?? "") : [];
  const fill = 8 - head.length - tail.length;
  if (halves.length === 2 ? fill < 1 : fill !== 0) return undefined;
  const all = [...head, ...Array<string>(halves.length === 2 ? fill : 0).fill("0"), ...tail];
  const nums = all.map((g) => (/^[0-9a-f]{1,4}$/.test(g) ? parseInt(g, 16) : NaN));
  return nums.length === 8 && nums.every((n) => !Number.isNaN(n)) ? nums : undefined;
}

const v4Of = (hi: number, lo: number) => `${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`;

/** True for any address a sandboxed agent must not reach through the proxy: loopback, private, link-local, reserved. */
export function isPrivateAddress(ip: string): boolean {
  const v = isIP(ip);
  if (v === 4) {
    const p = ip.split(".").map(Number) as [number, number, number, number];
    return (
      p[0] === 0 ||
      p[0] === 10 ||
      p[0] === 127 ||
      (p[0] === 100 && p[1] >= 64 && p[1] <= 127) ||
      (p[0] === 169 && p[1] === 254) ||
      (p[0] === 172 && p[1] >= 16 && p[1] <= 31) ||
      (p[0] === 192 && p[1] === 168) ||
      (p[0] === 192 && p[1] === 0 && (p[2] === 0 || p[2] === 2)) ||
      (p[0] === 192 && p[1] === 88 && p[2] === 99) ||
      // 198.18.0.0/15 (benchmarking) is deliberately NOT listed: transparent-proxy and fake-IP DNS setups,
      // including the box this runs on, resolve ordinary public names (api.anthropic.com) into it.
      (p[0] === 198 && p[1] === 51 && p[2] === 100) ||
      (p[0] === 203 && p[1] === 0 && p[2] === 113) ||
      p[0] >= 224
    );
  }
  if (v === 6) {
    const g = ipv6Groups(ip);
    if (!g) return true; // cannot parse: refuse
    const [g0, g1, g2, g3, g4, g5, g6, g7] = g as [number, number, number, number, number, number, number, number];
    if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0) {
      // ::, ::1, ::ffff:a.b.c.d (mapped) and ::a.b.c.d (deprecated compatible) carry an IPv4 address in the last 32 bits
      if (g5 === 0xffff) return isPrivateAddress(v4Of(g6, g7));
      if (g5 === 0) return g6 === 0 && g7 <= 1 ? true : isPrivateAddress(v4Of(g6, g7));
    }
    // ::ffff:0:a.b.c.d (SIIT) and 64:ff9b::/96 (NAT64) embed an IPv4 address too
    if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0xffff && g5 === 0)
      return isPrivateAddress(v4Of(g6, g7));
    if (g0 === 0x64 && g1 === 0xff9b)
      return g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0 ? isPrivateAddress(v4Of(g6, g7)) : true;
    if (g0 === 0x2002) return isPrivateAddress(v4Of(g1, g2)); // 6to4
    if (g0 === 0x2001 && g1 === 0) return true; // Teredo hides its IPv4 addresses
    if (g0 === 0x2001 && g1 === 0xdb8) return true; // documentation
    if (g0 === 0x2001 && g1 >= 0x10 && g1 <= 0x2f) return true; // ORCHID and other IETF-protocol ranges
    if (g0 === 0x100 && g1 === 0 && g2 === 0 && g3 === 0) return true; // discard-only
    if ((g0 & 0xffc0) === 0xfe80 || (g0 & 0xffc0) === 0xfec0) return true; // link-local, deprecated site-local
    if ((g0 & 0xfe00) === 0xfc00) return true; // unique local
    if ((g0 & 0xff00) === 0xff00) return true; // multicast
    return false;
  }
  return true;
}

export interface ProxyOptions {
  root: string;
  org: Org;
  agent: string;
  role: string;
  sandbox: string;
  /** TCP listeners (macOS): every request must carry this as the proxy password, so other local processes cannot use it. */
  authToken?: string;
  /** Test hook: resolve names to something else and allow private targets. */
  testResolve?: (host: string) => Promise<{ address: string; port?: number }>;
}

/** HTTP CONNECT proxy on a unix socket. Every connection decision is audited. */
export function startProxy(listenOn: string | { host: string; port: number }, o: ProxyOptions): Server {
  const principal = principalFor(o.org, o.role, o.agent);
  const audit = (effect: "allow" | "deny", host: string, reason: string, rule?: string) => {
    try {
      appendAudit(o.root, {
        ts: new Date().toISOString(),
        org: o.org.id,
        role: o.role,
        agent: o.agent,
        tool: "Network",
        effect,
        reason,
        resource: host,
        ...(rule ? { rule } : {}),
      });
    } catch {
      /* the decision stands even if the audit line could not be written */
    }
  };
  const decide = (host: string): { ok: boolean; reason: string; rule?: string } => {
    if (INFRA_HOSTS.includes(host))
      return { ok: true, reason: `${host} is the agent host's own API`, rule: "infrastructure" };
    const d = evaluate(principal, "net:connect", host, { root: o.sandbox, cwd: o.sandbox });
    return { ok: d.effect === "allow", reason: d.reason, ...(d.rule ? { rule: d.rule } : {}) };
  };
  const http = createHttpServer((_req, res) => {
    // Plain-HTTP forwarding is not offered: only CONNECT tunnels, so the allowlist always sees a host name.
    res.writeHead(405, { "content-type": "text/plain" });
    res.end("EvolveKit proxy: only CONNECT is supported\n");
  });
  http.on("connect", (req, client: Socket, head) => {
    const target = req.url ?? "";
    const m = /^([^:\s/]+|\[[0-9a-fA-F:.]+\]):(\d{1,5})$/.exec(target);
    const refuse = (code: number, why: string) => {
      client.end(`HTTP/1.1 ${code} ${why}\r\nConnection: close\r\n\r\n`);
    };
    if (o.authToken !== undefined) {
      const want = "Basic " + Buffer.from(`evk:${o.authToken}`).toString("base64");
      const got = String(req.headers["proxy-authorization"] ?? "");
      if (got !== want) {
        audit("deny", target, "missing or wrong proxy credentials");
        return refuse(407, "Proxy Authentication Required");
      }
    }
    if (!m) return refuse(400, "Bad Request");
    const host = m[1]!.replace(/^\[|\]$/g, "").toLowerCase();
    const port = Number(m[2]);
    if (port !== 443) {
      audit("deny", host, `port ${port} is not allowed (only 443)`);
      return refuse(403, "Forbidden");
    }
    const d = decide(host);
    if (!d.ok) {
      audit("deny", host, d.reason, d.rule);
      return refuse(403, "Forbidden");
    }
    void (async () => {
      try {
        const addr = isIP(host)
          ? { address: host }
          : o.testResolve
            ? await o.testResolve(host)
            : await lookup(host, { verbatim: true });
        if (!o.testResolve && isPrivateAddress(addr.address)) {
          audit("deny", host, `${host} resolves to a private or loopback address (${addr.address})`, "ssrf-guard");
          return refuse(403, "Forbidden");
        }
        const up = netConnect({ host: addr.address, port: (addr as { port?: number }).port ?? port });
        up.once("connect", () => {
          audit("allow", host, d.reason, d.rule);
          client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
          if (head.length) up.write(head);
          up.pipe(client);
          client.pipe(up);
        });
        up.on("error", () => client.destroy());
        client.on("error", () => up.destroy());
        client.on("close", () => up.destroy());
        up.on("close", () => client.destroy());
      } catch {
        refuse(502, "Bad Gateway");
      }
    })();
  });
  if (typeof listenOn === "string") {
    rmSync(listenOn, { force: true });
    http.listen(listenOn);
  } else http.listen(listenOn.port, listenOn.host);
  return http;
}

export interface GuardServerOptions {
  env: GuardEnv;
  /** Runs the trajectory-recording hook for the host (outside the sandbox, with the sandbox as cwd). */
  record?: (payload: string) => Promise<string>;
  /**
   * A random secret that switches a request into "probe" mode (no audit, no approval queue). Only the supervisor's
   * own pre-flight knows it; clear it once the pre-flight is done. Without it `probe` is ignored, so an agent
   * that can reach the socket cannot ask unaudited what-if questions (audit M2).
   */
  probeToken?: string | undefined;
}

/** What a sandbox may write into its own trajectory through the `record` hook (audit M2). */
const RECORD_EVENTS = new Set([
  "PreToolUse",
  "PostToolUse",
  "PostToolUseFailure",
  "SessionStart",
  "UserPromptSubmit",
  "Stop",
  "SubagentStop",
  "SessionEnd",
  "PreCompact",
  "Notification",
]);
const MAX_RECORD_BYTES = 1_000_000;
const MAX_RECORDS = 5000;

/**
 * Decides whether a `record` request looks like the host's own hook call. Nothing here is authentication (the
 * agent runs as the same user as the hook client, so any secret the client can read, the agent can read), but it
 * removes the cheap forgeries: tool events must refer to a tool call the guard actually saw (and audited), the
 * task prompt can be recorded once, and sizes and counts are capped.
 */
export class RecordGate {
  private seen = new Set<string>();
  private prompts = 0;
  private starts = 0;
  private total = 0;
  /** Called for every guarded call (the guard audits it), so later tool events can be tied to it. */
  noteGuarded(payload: string): void {
    const id = toolUseId(payload);
    if (id) this.seen.add(id);
  }
  async admit(payload: string, waitMs = 3000): Promise<boolean> {
    if (payload.length > MAX_RECORD_BYTES || ++this.total > MAX_RECORDS) return false;
    let p: { hook_event_name?: unknown; tool_use_id?: unknown };
    try {
      p = JSON.parse(payload) as typeof p;
    } catch {
      return false;
    }
    if (typeof p !== "object" || p === null || typeof p.hook_event_name !== "string") return false;
    const ev = p.hook_event_name;
    if (!RECORD_EVENTS.has(ev)) return false;
    if (ev === "UserPromptSubmit") return ++this.prompts <= 1;
    if (ev === "SessionStart") return ++this.starts <= 3;
    if (ev === "PreToolUse" || ev === "PostToolUse" || ev === "PostToolUseFailure") {
      if (typeof p.tool_use_id !== "string" || !p.tool_use_id) return false;
      // hooks of one tool call run in parallel: give the guard's request a moment to arrive
      const until = Date.now() + waitMs;
      while (!this.seen.has(p.tool_use_id)) {
        if (Date.now() > until) return false;
        await new Promise((r) => setTimeout(r, 20));
      }
    }
    return true;
  }
}
function toolUseId(payload: string): string | undefined {
  try {
    const id = (JSON.parse(payload) as { tool_use_id?: unknown }).tool_use_id;
    return typeof id === "string" && id ? id : undefined;
  } catch {
    return undefined;
  }
}

/** The hook endpoint the in-sandbox client talks to. One request per connection. */
export function startGuardServer(socketPath: string, o: GuardServerOptions): Server {
  const gate = new RecordGate();
  const srv = createNetServer({ allowHalfOpen: true }, (c) => {
    const chunks: Buffer[] = [];
    c.on("data", (d: Buffer) => {
      chunks.push(d);
      if (Buffer.concat(chunks).length > 4_000_000) c.destroy();
    });
    c.on("error", () => undefined);
    c.on("end", () => {
      void (async () => {
        let reply: { exit: number; message?: string; stdout?: string };
        try {
          const req = JSON.parse(Buffer.concat(chunks).toString("utf8")) as {
            kind?: string;
            payload?: unknown;
            probe?: unknown;
          };
          if (typeof req.payload !== "string") throw new Error("no payload");
          if (req.kind === "record") {
            const ok = o.record ? await gate.admit(req.payload) : false;
            const stdout = ok && o.record ? await o.record(req.payload) : "";
            reply = { exit: 0, ...(stdout ? { stdout } : {}) };
          } else {
            const isProbe = o.probeToken !== undefined && req.probe === o.probeToken;
            if (!isProbe) gate.noteGuarded(req.payload);
            const env: GuardEnv = { ...o.env, ...(isProbe ? { EVOLVEKIT_GUARD_PROBE: "1" } : {}) };
            const r = await guardDecision(req.payload, env);
            reply = { exit: r.exit, ...(r.message ? { message: r.message } : {}) };
          }
        } catch (e) {
          reply = { exit: 2, message: `EvolveKit guard error: ${(e as Error).message.slice(0, 120)}; failing closed` };
        }
        c.end(JSON.stringify(reply));
      })();
    });
  });
  rmSync(socketPath, { force: true });
  srv.listen(socketPath);
  return srv;
}

// ── the bwrap command line ─────────────────────────────────────────────────────────────────────────────

export interface Runtime {
  /** Private directory outside the sandbox holding the sockets and helper scripts. */
  dir: string;
  guardSock: string;
  proxySock: string;
  cleanup(): void;
}

export function createRuntime(): Runtime {
  const dir = mkdtempSync(join(tmpdir(), "evk-"));
  chmodSync(dir, 0o700);
  writeFileSync(join(dir, "bridge.cjs"), BRIDGE, { mode: 0o444 });
  writeFileSync(join(dir, "guard-client.cjs"), CLIENT, { mode: 0o444 });
  mkdirSync(join(dir, "etc"));
  writeFileSync(join(dir, "etc", "passwd"), "agent:x:1000:1000:agent:/home/agent:/bin/sh\n");
  writeFileSync(join(dir, "etc", "group"), "agent:x:1000:\n");
  return {
    dir,
    guardSock: join(dir, "guard.sock"),
    proxySock: join(dir, "proxy.sock"),
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  };
}

export const IN_GUARD_COMMAND = "node /evolvekit/guard-client.cjs guard";
export const IN_RECORD_COMMAND = "node /evolvekit/guard-client.cjs record";

/** Directory that has to be visible for `command` to run (its package root when it lives in one). */
export function resolveCommand(command: string): string {
  if (command.includes("/")) return realpathSync(command);
  const w = spawnSync("sh", ["-c", `command -v ${JSON.stringify(command)}`], { encoding: "utf8" });
  const p = w.stdout.trim();
  if (!p) throw new OrgError(`cannot find "${command}" to run inside the sandbox`);
  return realpathSync(p);
}

export function installDirOf(command: string): string {
  let real: string;
  if (command.includes("/")) real = realpathSync(command);
  else {
    const w = spawnSync("sh", ["-c", `command -v ${JSON.stringify(command)}`], { encoding: "utf8" });
    const p = w.stdout.trim();
    if (!p) throw new OrgError(`cannot find "${command}" to run inside the sandbox`);
    real = realpathSync(p);
  }
  let d = dirname(real);
  for (let i = 0, cur = d; i < 5; i++, cur = dirname(cur)) {
    if (existsSync(join(cur, "package.json"))) {
      d = cur;
      break;
    }
  }
  return d;
}

export interface BwrapPlan {
  args: string[];
  /** Absolute path the host agent command was resolved to (its directory is bound read-only). */
  installDir: string;
}

export function buildBwrapArgs(o: {
  rt: Runtime;
  sandbox: string;
  settingsFile: string;
  command: string;
  commandArgs: string[];
  env: Record<string, string>;
  /** `proxy` = loopback bridge to the allowlisting proxy; `none` = loopback only. */
  network: "proxy" | "none";
}): BwrapPlan {
  const realCommand = resolveCommand(o.command);
  const installDir = installDirOf(realCommand);
  const nodeDir = dirname(dirname(process.execPath));
  const env: Record<string, string> = {
    ...o.env,
    HOME: "/home/agent",
    PATH: "/usr/local/bin:/usr/bin:/bin",
    TMPDIR: "/tmp",
    LANG: o.env["LANG"] ?? "C.UTF-8",
    EVK_SANDBOX: "bwrap",
  };
  for (const k of ["HTTPS_PROXY", "HTTP_PROXY", "ALL_PROXY", "https_proxy", "http_proxy", "all_proxy"]) delete env[k];
  if (o.network === "proxy") {
    env["HTTPS_PROXY"] = "http://127.0.0.1:3128";
    env["https_proxy"] = "http://127.0.0.1:3128";
    env["NO_PROXY"] = "";
    env["CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC"] = "1";
  }
  const args = [
    "--unshare-user",
    "--unshare-pid",
    "--unshare-ipc",
    "--unshare-uts",
    "--unshare-cgroup-try",
    "--unshare-net",
    "--die-with-parent",
    "--new-session",
    "--cap-drop",
    "ALL",
    "--clearenv",
    "--ro-bind",
    "/usr",
    "/usr",
    ...systemLinks(),
    "--proc",
    "/proc",
    "--dev",
    "/dev",
    "--tmpfs",
    "/tmp",
    "--tmpfs",
    "/home/agent",
    "--dir",
    "/etc",
  ];
  for (const f of ["/etc/ssl", "/etc/ca-certificates", "/etc/alternatives", "/etc/ld.so.cache", "/etc/localtime"])
    if (existsSync(f)) args.push("--ro-bind", f, f);
  args.push(
    "--ro-bind",
    join(o.rt.dir, "etc", "passwd"),
    "/etc/passwd",
    "--ro-bind",
    join(o.rt.dir, "etc", "group"),
    "/etc/group",
  );
  if (!process.execPath.startsWith("/usr/")) args.push("--ro-bind", nodeDir, nodeDir);
  if (!installDir.startsWith("/usr/")) args.push("--ro-bind", installDir, installDir);
  args.push(
    "--tmpfs",
    "/evolvekit",
    "--ro-bind",
    join(o.rt.dir, "bridge.cjs"),
    "/evolvekit/bridge.cjs",
    "--ro-bind",
    join(o.rt.dir, "guard-client.cjs"),
    "/evolvekit/guard-client.cjs",
    "--bind",
    o.rt.guardSock,
    "/evolvekit/guard.sock",
    "--bind",
    o.rt.proxySock,
    "/evolvekit/proxy.sock",
    "--ro-bind",
    o.settingsFile,
    "/evolvekit/settings.json",
    // The directory itself is a read-only tmpfs holding only individually bound files, so the agent can neither
    // add files there nor unlink or replace the guard/proxy sockets (a bind-mounted file cannot be unlinked).
    "--remount-ro",
    "/evolvekit",
    "--bind",
    o.sandbox,
    o.sandbox,
    // The sandbox's own root is an in-memory tmpfs; make it read-only too so nothing can be created next to /usr.
    "--remount-ro",
    "/",
    "--chdir",
    o.sandbox,
  );
  for (const [k, v] of Object.entries(env)) args.push("--setenv", k, v);
  const target = o.command === "node" ? "node" : realCommand;
  if (o.network === "proxy") args.push("--", "node", "/evolvekit/bridge.cjs", target, ...o.commandArgs);
  else args.push("--", target, ...o.commandArgs);
  return { args, installDir };
}

/** Runs a command in the same sandbox, for tests and the pre-flight. */
export function runInBwrap(
  plan: BwrapPlan,
  opts: { input?: string; timeoutMs?: number } = {},
): { status: number | null; stdout: string; stderr: string } {
  const r = spawnSync("bwrap", plan.args, {
    encoding: "utf8",
    input: opts.input ?? "",
    timeout: opts.timeoutMs ?? 20_000,
  });
  return { status: r.status, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
}

/** Async variant: needed whenever the guard/proxy servers live in this same process (spawnSync would block them). */
export function runInBwrapAsync(
  plan: BwrapPlan,
  opts: { input?: string; timeoutMs?: number } = {},
): Promise<{ status: number | null; stdout: string; stderr: string }> {
  return new Promise((res) => {
    const c = spawn("bwrap", plan.args, { stdio: ["pipe", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    c.stdout.on("data", (d: Buffer) => (stdout += d.toString("utf8")));
    c.stderr.on("data", (d: Buffer) => (stderr += d.toString("utf8")));
    const timer = setTimeout(() => c.kill("SIGKILL"), opts.timeoutMs ?? 20_000);
    c.on("error", (e) => {
      clearTimeout(timer);
      res({ status: null, stdout, stderr: stderr + e.message });
    });
    c.on("close", (code) => {
      clearTimeout(timer);
      res({ status: code, stdout, stderr });
    });
    c.stdin.on("error", () => undefined);
    c.stdin.end(opts.input ?? "");
  });
}
