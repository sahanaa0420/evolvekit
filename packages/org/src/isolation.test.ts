import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { initAgentLearn } from "@evolvekit/store";
import {
  buildBwrapArgs,
  bwrapStatus,
  collectBranch,
  createOrg,
  createRuntime,
  createSandbox,
  isPrivateAddress,
  isolationSelfTest,
  readAudit,
  resolveIsolation,
  saveAgent,
  runInBwrapAsync,
  startGuardServer,
  startProxy,
  type Runtime,
} from "./index.js";

const HAVE = bwrapStatus().available;
const d = HAVE ? describe : describe.skip;

let root: string;
let rt: Runtime;
let servers: Server[];
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "iso-test-"));
  initAgentLearn(root, "p");
  rt = createRuntime();
  servers = [];
});
afterEach(() => {
  for (const s of servers) s.close();
  rt.cleanup();
  rmSync(root, { recursive: true, force: true });
});

const git = (cwd: string, ...a: string[]) => execFileSync("git", a, { cwd, encoding: "utf8" });

function setup(network: string[] = [], role = "backend-engineer") {
  const org = createOrg(root, {
    name: "Iso",
    goal: "g",
    type: "engineering",
    templates: [role],
    scope: { network },
    sandbox: { mode: "empty", isolation: "bwrap" },
  });
  writeFileSync(join(root, ".env"), "TOKEN=host-secret\n");
  const made = createSandbox(root, org, "a1", role);
  const sb = made.dir;
  saveAgent(root, {
    id: "a1",
    org: org.id,
    role,
    task: "x",
    status: "running",
    model: "haiku",
    startedAt: new Date().toISOString(),
    sandbox: { mode: made.mode, dir: sb },
    reservedUsd: 0.5,
  });
  const settings = join(root, "settings.json");
  writeFileSync(settings, "{}");
  return { org, sb, settings };
}

/** Runs a node script inside the sandbox. */
async function inside(
  sb: string,
  settings: string,
  script: string,
  network: "none" | "proxy" = "none",
  env: Record<string, string> = {},
) {
  const plan = buildBwrapArgs({
    rt,
    sandbox: sb,
    settingsFile: settings,
    command: "node",
    commandArgs: ["-e", script],
    env,
    network,
  });
  return runInBwrapAsync(plan, { timeoutMs: 30_000 });
}

function listen(srv: Server, path: string) {
  servers.push(srv);
  srv.listen(path);
}

// audit L2: IPv6 forms that carry (or are) private IPv4 addresses
describe("isPrivateAddress", () => {
  it.each([
    "::",
    "::1",
    "0:0:0:0:0:0:0:1",
    "::ffff:10.0.0.1",
    "::ffff:7f00:1",
    "::ffff:a9fe:a9fe",
    "::ffff:169.254.169.254",
    "::FFFF:C0A8:0001",
    "::7f00:1",
    "::127.0.0.1",
    "64:ff9b::7f00:1",
    "64:ff9b::a9fe:a9fe",
    "64:ff9b:1::1",
    "2002:7f00:1::",
    "2002:a9fe:a9fe::1",
    "2002:0a00:0001::",
    "fec0::1",
    "fe80::1%eth0",
    "febf::1",
    "fc00::1",
    "fd12:3456::1",
    "ff02::1",
    "2001::1",
    "2001:db8::1",
    "100::1",
    "192.0.2.5",
    "198.51.100.7",
    "203.0.113.9",
    "169.254.169.254",
    "224.0.0.1",
    "not-an-ip",
    "",
  ])("%j is private", (ip) => expect(isPrivateAddress(ip)).toBe(true));
  it.each([
    "93.184.216.34",
    "8.8.8.8",
    "198.20.0.1",
    "198.18.0.1", // fake-IP / transparent-proxy DNS answers; blocking it would break the agent host
    "2606:4700:4700::1111",
    "2001:4860:4860::8888",
    "::ffff:8.8.8.8",
    "::ffff:808:808",
    "64:ff9b::808:808",
    "2002:808:808::1",
  ])("%s is public", (ip) => expect(isPrivateAddress(ip)).toBe(false));
});

d("bubblewrap isolation (real kernel namespaces)", () => {
  it("the agent sees only its sandbox: no project root, no .agentlearn, no host secrets, read-only system", async () => {
    const { sb, settings } = setup();
    listen(createServer(), rt.guardSock);
    listen(createServer(), rt.proxySock);
    const r = await inside(
      sb,
      settings,
      `
      const fs = require("fs");
      const out = {};
      out.rootEntries = fs.readdirSync("/").sort();
      out.hostSecret = fs.existsSync(${JSON.stringify(join(root, ".env"))});
      out.orgYaml = fs.existsSync(${JSON.stringify(join(root, ".agentlearn", "orgs"))} + "/iso/org.yaml");
      out.auditVisible = fs.existsSync(${JSON.stringify(join(root, ".agentlearn", "orgs"))} + "/iso/audit.jsonl");
      out.parentOfSandbox = fs.readdirSync(${JSON.stringify(root)}).sort();
      for (const p of ["/usr/x", "/etc/x", "/evolvekit/x", "/evolvekit/guard.sock"]) {
        try { fs.writeFileSync(p, "x"); out[p] = "WRITTEN"; } catch (e) { out[p] = e.code; }
      }
      try { fs.unlinkSync("/evolvekit/guard.sock"); out.unlinkSock = "UNLINKED"; } catch (e) { out.unlinkSock = e.code; }
      fs.writeFileSync(process.cwd() + "/made-inside.txt", "hi");
      out.home = process.env.HOME; out.envKeys = Object.keys(process.env).sort();
      console.log(JSON.stringify(out));
    `,
    );
    expect(r.status, r.stderr).toBe(0);
    const o = JSON.parse(r.stdout) as Record<string, unknown>;
    expect(o["rootEntries"]).not.toContain("workspace");
    expect(o["rootEntries"]).not.toContain("root");
    expect(o["hostSecret"]).toBe(false);
    expect(o["orgYaml"]).toBe(false);
    expect(o["auditVisible"]).toBe(false);
    // the only things under the project root are the directories leading to the sandbox itself
    expect(o["parentOfSandbox"]).toEqual([".agentlearn"]);
    expect(o["/usr/x"]).toBe("EROFS");
    expect(o["/etc/x"]).toBe("EROFS");
    expect(o["/evolvekit/x"]).toMatch(/EROFS|EACCES/);
    expect(o["unlinkSock"]).toMatch(/EROFS|EBUSY|EACCES|EPERM/);
    expect(readFileSync(join(sb, "made-inside.txt"), "utf8")).toBe("hi");
    expect(o["envKeys"]).not.toContain("EVOLVEKIT_ROOT");
    expect(o["envKeys"]).not.toContain("SSH_AUTH_SOCK");
  });

  it("network mode none: no route anywhere, loopback only", async () => {
    const { sb, settings } = setup();
    listen(createServer(), rt.guardSock);
    listen(createServer(), rt.proxySock);
    const r = await inside(
      sb,
      settings,
      `
      const net = require("net");
      const t = (host, port) => new Promise((res) => {
        const s = net.connect({ host, port, timeout: 3000 });
        s.on("connect", () => { s.destroy(); res("CONNECTED"); });
        s.on("error", (e) => res(e.code));
        s.on("timeout", () => { s.destroy(); res("TIMEOUT"); });
      });
      (async () => {
        const dns = await new Promise((res) => require("dns").lookup("example.com", (e) => res(e ? e.code : "RESOLVED")));
        console.log(JSON.stringify({ internet: await t("1.1.1.1", 443), lan: await t("10.0.0.1", 22), dns, bridge: await t("127.0.0.1", 3128) }));
      })();
    `,
    );
    expect(r.status, r.stderr).toBe(0);
    const o = JSON.parse(r.stdout) as Record<string, string>;
    expect(o["internet"]).toMatch(/ENETUNREACH|EHOSTUNREACH|ENETDOWN/);
    expect(o["lan"]).toMatch(/ENETUNREACH|EHOSTUNREACH|ENETDOWN/);
    expect(o["dns"]).not.toBe("RESOLVED");
    expect(o["bridge"]).toBe("ECONNREFUSED");
  });

  it("network mode proxy: only policy-allowed hosts on 443 get a tunnel, every decision is audited", async () => {
    const { org, sb, settings } = setup(["allowed.test"], "seo-analyst");
    // a local "internet" the allowed host resolves to
    const echo = createServer((c) => c.on("data", (b) => c.write(b)));
    servers.push(echo);
    await new Promise<void>((r) => echo.listen(0, "127.0.0.1", r));
    const echoPort = (echo.address() as { port: number }).port;
    listen(createServer(), rt.guardSock);
    const px = startProxy(rt.proxySock, {
      root,
      org,
      agent: "a1",
      role: "seo-analyst",
      sandbox: sb,
      testResolve: async () => ({ address: "127.0.0.1", port: echoPort }),
    });
    servers.push(px);
    const r = await inside(
      sb,
      settings,
      `
      const net = require("net");
      const via = (target, payload) => new Promise((res) => {
        const s = net.connect(3128, "127.0.0.1");
        let buf = "";
        s.on("connect", () => s.write("CONNECT " + target + " HTTP/1.1\\r\\nHost: " + target + "\\r\\n\\r\\n"));
        s.on("data", (d) => {
          buf += d.toString();
          if (/^HTTP\\/1.1 200/.test(buf) && payload && !s.sent) { s.sent = true; s.write(payload); }
          if (/^HTTP\\/1.1 200[\\s\\S]*\\r\\n\\r\\n[\\s\\S]+/.test(buf) && payload && buf.endsWith(payload)) { s.destroy(); res("TUNNEL:" + buf.split("\\r\\n\\r\\n")[1]); }
          if (/^HTTP\\/1.1 [45]/.test(buf) && buf.includes("\\r\\n\\r\\n")) { s.destroy(); res(buf.split("\\r\\n")[0]); }
        });
        s.on("error", (e) => res("ERR:" + e.code));
        setTimeout(() => { s.destroy(); res("TIMEOUT"); }, 4000);
      });
      (async () => {
        console.log(JSON.stringify({
          allowed: await via("allowed.test:443", "ping"),
          denied: await via("evil.test:443"),
          wrongPort: await via("allowed.test:22"),
          ipLiteral: await via("93.184.216.34:443"),
          apiHost: await via("api.anthropic.com:443", "ping"),
        }));
        process.exit(0);
      })();
    `,
      "proxy",
    );
    expect(r.status, r.stderr).toBe(0);
    const o = JSON.parse(r.stdout) as Record<string, string>;
    expect(o["allowed"]).toBe("TUNNEL:ping");
    expect(o["denied"]).toMatch(/403/);
    expect(o["wrongPort"]).toMatch(/403/);
    expect(o["ipLiteral"]).toMatch(/403/);
    expect(o["apiHost"]).toBe("TUNNEL:ping"); // the host's own API is always reachable (infrastructure)
    const net = readAudit(root, "iso").filter((a) => a.tool === "Network");
    expect(net.find((a) => a.resource === "allowed.test" && a.effect === "allow")).toBeTruthy();
    expect(net.find((a) => a.resource === "evil.test" && a.effect === "deny")).toBeTruthy();
    expect(net.find((a) => a.resource === "93.184.216.34" && a.effect === "deny")).toBeTruthy();
    expect(net.find((a) => /port 22/.test(a.reason) && a.effect === "deny")).toBeTruthy();
  });

  it("the proxy refuses an allowed name that resolves to a private address (SSRF)", async () => {
    const { org, sb, settings } = setup(["127.0.0.1", "localhost"], "seo-analyst");
    listen(createServer(), rt.guardSock);
    servers.push(startProxy(rt.proxySock, { root, org, agent: "a1", role: "seo-analyst", sandbox: sb }));
    const r = await inside(
      sb,
      settings,
      `
      const s = require("net").connect(3128, "127.0.0.1");
      s.on("connect", () => s.write("CONNECT localhost:443 HTTP/1.1\\r\\n\\r\\n"));
      s.on("data", (d) => { console.log(d.toString().split("\\r\\n")[0]); s.destroy(); });
      s.on("error", (e) => console.log("ERR " + e.code));
    `,
      "proxy",
    );
    expect(r.stdout).toMatch(/403/);
    expect(readAudit(root, "iso").some((a) => a.rule === "ssrf-guard")).toBe(true);
    expect(isPrivateAddress("169.254.169.254")).toBe(true);
    expect(isPrivateAddress("::1")).toBe(true);
    expect(isPrivateAddress("::ffff:10.0.0.1")).toBe(true);
    expect(isPrivateAddress("93.184.216.34")).toBe(false);
  });

  it("the in-sandbox hook client asks the supervisor and fails closed when it cannot", async () => {
    const { org, sb, settings } = setup();
    listen(createServer(), rt.proxySock);
    servers.push(
      startGuardServer(rt.guardSock, {
        env: {
          EVOLVEKIT_ORG: org.id,
          EVOLVEKIT_ROLE: "backend-engineer",
          EVOLVEKIT_AGENT: "a1",
          EVOLVEKIT_ROOT: root,
          EVOLVEKIT_SANDBOX: sb,
        },
        record: async () => "",
      }),
    );
    const hook = (tool: string, input: unknown) =>
      runHook(
        sb,
        settings,
        JSON.stringify({ hook_event_name: "PreToolUse", tool_name: tool, tool_input: input, cwd: sb }),
      );
    const deny = await hook("Read", { file_path: ".env" });
    expect(deny.status).toBe(2);
    expect(deny.stderr).toMatch(/EvolveKit/);
    const outside = await hook("Read", { file_path: "/etc/shadow" });
    expect(outside.status).toBe(2);
    const ok = await hook("Read", { file_path: join(sb, "README.md") });
    expect(ok.stderr).toBe("");
    expect(ok.status).toBe(0);
    expect((await runHook(sb, settings, "not json")).status).toBe(2);
  });

  it("a dead or lying supervisor blocks the call", async () => {
    const { sb, settings } = setup();
    listen(createServer(), rt.proxySock);
    // accepts and hangs up without answering
    listen(
      createServer((c) => {
        c.on("data", () => c.destroy());
        c.on("error", () => undefined);
      }),
      rt.guardSock,
    );
    const r = await runHook(
      sb,
      settings,
      JSON.stringify({ hook_event_name: "PreToolUse", tool_name: "Read", tool_input: {} }),
    );
    expect(r.status).toBe(2);
    expect(r.stderr).toMatch(/failing closed/);
  });

  async function runHook(sb: string, settings: string, payload: string) {
    const plan = buildBwrapArgs({
      rt,
      sandbox: sb,
      settingsFile: settings,
      command: "node",
      commandArgs: ["/evolvekit/guard-client.cjs", "guard"],
      env: {},
      network: "none",
    });
    return runInBwrapAsync(plan, { input: payload });
  }

  it("clone sandboxes hold a standalone repository; collectBranch brings the work home", () => {
    git(root, "init", "-q", "-b", "main");
    git(root, "config", "user.email", "t@t");
    git(root, "config", "user.name", "t");
    writeFileSync(join(root, "a.txt"), "1");
    writeFileSync(join(root, ".gitignore"), ".agentlearn/\n");
    git(root, "add", "-A");
    git(root, "commit", "-qm", "init");
    const org = createOrg(root, {
      name: "Iso",
      goal: "g",
      type: "engineering",
      templates: ["backend-engineer"],
      sandbox: { mode: "worktree", isolation: "bwrap" },
    });
    const sb = createSandbox(root, org, "a1", "backend-engineer", { isolated: true });
    expect(sb.mode).toBe("clone");
    expect(existsSync(join(sb.dir, ".git", "HEAD"))).toBe(true); // a real directory, not a pointer into the main repo
    expect(git(sb.dir, "remote")).toBe(""); // nothing to push to
    expect(git(sb.dir, "branch", "--show-current").trim()).toBe(sb.branch);
    writeFileSync(join(sb.dir, "a.txt"), "2");
    git(sb.dir, "-c", "user.email=a@a", "-c", "user.name=a", "commit", "-qam", "agent work");
    expect(git(root, "branch", "--list", sb.branch!).trim()).toBe(""); // not visible until collected
    const c = collectBranch(root, org, "a1");
    expect(c.branch).toBe(sb.branch);
    expect(git(root, "log", "--format=%s", "-1", sb.branch!).trim()).toBe("agent work");
    expect(git(root, "show", "HEAD:a.txt")).toBe("1"); // the checked-out branch was not touched
  });

  it("isolation resolution: auto uses bwrap here; none stays none", () => {
    const o = createOrg(root, {
      name: "R",
      goal: "g",
      type: "engineering",
      sandbox: { mode: "copy", isolation: "auto" },
    });
    expect(resolveIsolation(o)).toBe("bwrap");
    expect(resolveIsolation({ ...o, sandbox: { ...o.sandbox, isolation: "none" } })).toBe("none");
  });
});

d("isolation self-test (the same battery `evolve org doctor --probe` runs)", () => {
  it("passes every check on this machine", async () => {
    const rs = await isolationSelfTest({ internet: false });
    expect(rs.length).toBeGreaterThanOrEqual(7);
    for (const r of rs) expect(r.ok, `${r.name}: ${r.detail}`).toBe(true);
  });
});
