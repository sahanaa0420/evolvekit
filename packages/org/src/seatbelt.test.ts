/**
 * Seatbelt (macOS sandbox-exec) backend. NOTHING HERE RUNS sandbox-exec: this was written on Linux. These tests pin what
 * the generated profile CONTAINS, the escaping, the platform/selection logic with a faked platform, the TCP proxy
 * password, and that a failed pre-flight fails closed and cleans up. Whether the macOS kernel enforces the profile as
 * intended is verified only by `evolve org doctor --probe` on a real Mac (see docs/orgs.md).
 */
import { connect } from "node:net";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { initAgentLearn } from "@evolvekit/store";
import {
  buildSeatbeltPlan,
  buildSeatbeltProfile,
  createOrg,
  createRuntime,
  isolationReport,
  launchSeatbelt,
  resolveIsolation,
  sbString,
  seatbeltStatus,
  startProxy,
  type IsolationReport,
  type SeatbeltProfileInput,
} from "./index.js";

const base: SeatbeltProfileInput = {
  sandbox: "/private/var/evk/sb1",
  privateDirs: ["/private/var/evk/rt/home", "/private/var/evk/rt/tmp"],
  helperDir: "/private/var/evk/rt",
  home: "/Users/sahana",
  projectRoot: "/Users/sahana/proj",
  readAllow: ["/Users/sahana/.local/share/claude", "/opt/homebrew"],
  proxyPort: 43210,
  guardSock: "/private/var/evk/rt/guard.sock",
};

const order = (p: string, a: string, b: string) => {
  const i = p.indexOf(a);
  const j = p.indexOf(b);
  expect(i).toBeGreaterThan(-1);
  expect(j).toBeGreaterThan(-1);
  return i < j;
};

describe("seatbelt profile (text only; untested on real macOS)", () => {
  const p = buildSeatbeltProfile(base);

  it("starts from allow-default, then denies writes and re-allows only the sandbox and private dirs", () => {
    expect(p.startsWith("(version 1)")).toBe(true);
    expect(order(p, "(allow default)", "(deny file-write*)")).toBe(true);
    const allowWrite = p.split("\n").find((l) => l.startsWith("(allow file-write*"))!;
    expect(allowWrite).toContain('(subpath "/private/var/evk/sb1")');
    expect(allowWrite).toContain('(subpath "/private/var/evk/rt/home")');
    expect(allowWrite).toContain('(subpath "/private/var/evk/rt/tmp")');
    expect(allowWrite).not.toContain("/Users/sahana");
    expect(order(p, "(deny file-write*)", "(allow file-write*")).toBe(true);
  });

  it("denies reading the user's home and the project, then re-allows only what the agent needs (later rule wins)", () => {
    const deny = p.split("\n").find((l) => l.startsWith("(deny file-read*"))!;
    expect(deny).toContain('(subpath "/Users/sahana")');
    expect(deny).toContain('(subpath "/Users/sahana/proj")');
    const allow = p.split("\n").find((l) => l.startsWith("(allow file-read*"))!;
    for (const x of [
      "/private/var/evk/sb1",
      "/private/var/evk/rt",
      "/Users/sahana/.local/share/claude",
      "/opt/homebrew",
    ])
      expect(allow).toContain(`(subpath "${x}")`);
    expect(order(p, "(deny file-read*", "(allow file-read*")).toBe(true);
  });

  it("denies all network, then allows one loopback port and one unix socket", () => {
    expect(order(p, "(deny network*)", '(allow network-outbound (remote ip "localhost:43210"))')).toBe(true);
    expect(p).toContain('(remote unix-socket (path-literal "/private/var/evk/rt/guard.sock"))');
    expect(p.match(/allow network/g)).toHaveLength(2);
    expect(p).not.toContain("(allow network*)");
  });

  it("escapes quotes and backslashes and refuses control characters (no profile injection)", () => {
    expect(sbString('/a"b\\c')).toBe('"/a\\"b\\\\c"');
    const evil = buildSeatbeltProfile({ ...base, sandbox: '/x") (allow file-write* (subpath "/' });
    // the injected text stays inside one string literal: no unescaped quote survives
    const line = evil.split("\n").find((l) => l.startsWith("(allow file-write*"))!;
    expect(line).toContain('"/x\\") (allow file-write* (subpath \\"/"');
    expect(() => sbString("/a\n(allow default)")).toThrow(/control characters/);
    expect(() => buildSeatbeltProfile({ ...base, proxyPort: 0 })).toThrow(/port/);
    expect(() => buildSeatbeltProfile({ ...base, proxyPort: 70000 })).toThrow(/port/);
  });
});

describe("seatbelt plan", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "sbplan-"));
  });

  it("wraps the host command in sandbox-exec -f, with a private HOME/TMPDIR and no inherited proxy or evolvekit env", () => {
    mkdirSync(join(dir, "sb"));
    const plan = buildSeatbeltPlan({
      rt: { dir, guardSock: join(dir, "guard.sock") },
      sandbox: join(dir, "sb"),
      projectRoot: join(dir, "proj"),
      command: "/usr/local/bin/claude",
      installDir: "/usr/local/lib/claude",
      commandArgs: ["-p", "--model", "haiku"],
      env: { PATH: "/usr/bin", HTTP_PROXY: "http://corp:1", HOME: "/Users/real", KEEP: "1" },
      proxyPort: 5555,
      home: "/Users/real",
    });
    expect(plan.command).toBe("/usr/bin/sandbox-exec");
    expect(plan.args.slice(0, 2)).toEqual(["-f", plan.profilePath]);
    expect(plan.args.slice(2)).toEqual(["/usr/local/bin/claude", "-p", "--model", "haiku"]);
    expect(plan.env["HOME"]).toMatch(/\/home$/);
    expect(plan.env["HOME"]).not.toContain("/Users/real");
    expect(plan.env["TMPDIR"]).toMatch(/\/tmp$/);
    expect(plan.env["HTTP_PROXY"]).toBeUndefined();
    expect(plan.env["KEEP"]).toBe("1");
    expect(readFileSync(plan.profilePath, "utf8")).toBe(plan.profile);
    expect(plan.profile).toContain('"localhost:5555"');
  });

  it("can build a second plan in the same runtime dir (doctor --probe builds one per check)", () => {
    mkdirSync(join(dir, "sb"));
    const opts = (proxyPort: number) => ({
      rt: { dir, guardSock: join(dir, "guard.sock") },
      sandbox: join(dir, "sb"),
      projectRoot: join(dir, "proj"),
      command: "/usr/local/bin/claude",
      installDir: "/usr/local/lib/claude",
      commandArgs: [],
      env: {},
      proxyPort,
    });
    buildSeatbeltPlan(opts(1));
    const second = buildSeatbeltPlan(opts(2));
    expect(readFileSync(second.profilePath, "utf8")).toContain('"localhost:2"');
  });
});

describe("platform detection and isolation selection", () => {
  const sb = (available: boolean) => ({ available, detail: available ? "ok" : "nope" });
  const bw = (available: boolean) => ({ available, detail: available ? "ok" : "no bwrap" });
  const rep = (b: boolean, s: boolean): IsolationReport => isolationReport(false, sb(s), bw(b));
  let root: string;
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "sbsel-"));
    initAgentLearn(root, "p");
  });
  const org = (isolation: string, host?: "claude" | "codex") =>
    createOrg(root, {
      name: "N" + Math.random().toString(36).slice(2, 6),
      goal: "g",
      type: "engineering",
      sandbox: { mode: "copy", isolation: isolation as "auto" },
      ...(host ? { host } : {}),
    });

  it("seatbeltStatus is unavailable off macOS, when sandbox-exec is missing, and when a trial profile is refused", () => {
    const e = (platform: NodeJS.Platform, exists: boolean, status: number | null) => ({
      platform,
      exists: () => exists,
      probe: () => ({ status, stderr: "sandbox_apply: Operation not permitted\n" }),
    });
    expect(seatbeltStatus(true, e("linux", true, 0))).toMatchObject({ available: false });
    expect(seatbeltStatus(true, e("linux", true, 0)).detail).toMatch(/macOS-only/);
    expect(seatbeltStatus(true, e("darwin", false, 0)).detail).toMatch(/not found/);
    expect(seatbeltStatus(true, e("darwin", true, 71)).detail).toMatch(/cannot apply a profile/);
    expect(seatbeltStatus(true, e("darwin", true, 0)).available).toBe(true);
  });

  it("auto: bwrap first, then seatbelt, then none WITH a loud warning (never silent)", () => {
    expect(resolveIsolation(org("auto"), rep(true, true))).toBe("bwrap");
    expect(resolveIsolation(org("auto"), rep(false, true))).toBe("seatbelt");
    const none = rep(false, false);
    expect(resolveIsolation(org("auto"), none)).toBe("none");
    expect(none.best).toBe("none");
    expect(none.warning).toMatch(/No OS-level isolation/);
    expect(none.warning).toMatch(/NOT confined/);
    expect(rep(false, true).warning).toBeUndefined();
  });

  it("explicit backends and `required` fail closed when they cannot be honoured", () => {
    expect(() => resolveIsolation(org("seatbelt"), rep(true, false))).toThrow(/"seatbelt" but it is unavailable/);
    expect(() => resolveIsolation(org("bwrap"), rep(false, true))).toThrow(/"bwrap" but it is unavailable/);
    expect(() => resolveIsolation(org("required"), rep(false, false))).toThrow(/no OS isolation backend/);
    expect(resolveIsolation(org("required"), rep(false, true))).toBe("seatbelt");
    expect(resolveIsolation(org("required"), rep(true, false))).toBe("bwrap");
    expect(resolveIsolation(org("seatbelt"), rep(false, true))).toBe("seatbelt");
    expect(resolveIsolation(org("none"), rep(false, false))).toBe("none");
  });

  it("the Codex host is never isolated by these backends; non-auto isolation with codex is refused", () => {
    expect(resolveIsolation(org("auto", "codex"), rep(true, true))).toBe("none");
    expect(() => resolveIsolation(org("required", "codex"), rep(true, true))).toThrow(/codex/);
  });
});

describe("TCP allowlist proxy password (macOS uses loopback TCP)", () => {
  let root: string;
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "sbpx-"));
    initAgentLearn(root, "p");
  });
  afterEach(() => undefined);

  const connectVia = (port: number, headers: string) =>
    new Promise<string>((res) => {
      const s = connect(port, "127.0.0.1", () =>
        s.write(`CONNECT evil.test:443 HTTP/1.1\r\nHost: evil.test:443\r\n${headers}\r\n`),
      );
      let buf = "";
      s.on("data", (d) => {
        buf += d.toString();
        if (buf.includes("\r\n\r\n")) {
          s.destroy();
          res(buf.split("\r\n")[0] ?? "");
        }
      });
      s.on("error", (e) => res("ERR " + e.message));
    });

  it("refuses a request without the per-run password before any policy check; with it, policy still denies unlisted hosts", async () => {
    const org = createOrg(root, { name: "P", goal: "g", type: "engineering" });
    const px = startProxy(
      { host: "127.0.0.1", port: 0 },
      { root, org, agent: "a1", role: org.roles[0]!.id, sandbox: root, authToken: "s3cret" },
    );
    await new Promise<void>((r) => px.once("listening", () => r()));
    const port = (px.address() as { port: number }).port;
    try {
      expect(await connectVia(port, "")).toMatch(/407/);
      const wrong = "Proxy-Authorization: Basic " + Buffer.from("evk:nope").toString("base64") + "\r\n";
      expect(await connectVia(port, wrong)).toMatch(/407/);
      const ok = "Proxy-Authorization: Basic " + Buffer.from("evk:s3cret").toString("base64") + "\r\n";
      const r = await connectVia(port, ok);
      expect(r).toMatch(/HTTP\/1.1 (403|4\d\d)/);
      expect(r).not.toMatch(/407/);
    } finally {
      px.close();
    }
  });
});

describe("guard client takes the socket path as an argument (macOS has no /evolvekit mount)", () => {
  it("connects to the path given as argv[3]", () => {
    const rt = createRuntime();
    try {
      const r = (() => {
        try {
          execFileSync(process.execPath, [join(rt.dir, "guard-client.cjs"), "guard", join(rt.dir, "nope.sock")], {
            input: "{}",
            encoding: "utf8",
            stdio: ["pipe", "pipe", "pipe"],
          });
          return { status: 0, stderr: "" };
        } catch (e) {
          const x = e as { status: number; stderr: string };
          return { status: x.status, stderr: x.stderr };
        }
      })();
      // fails closed (exit 2) and names the path it tried, not the hard-coded one
      expect(r.status).toBe(2);
      expect(r.stderr).toContain("nope.sock");
      expect(readFileSync(join(rt.dir, "guard-client.cjs"), "utf8")).toContain("process.argv[3]");
    } finally {
      rt.cleanup();
    }
  });
});

describe("launchSeatbelt fails closed", () => {
  it.skipIf(process.platform === "darwin")(
    "without sandbox-exec the pre-flight fails, the error says so, and nothing is left running",
    async () => {
      const root = mkdtempSync(join(tmpdir(), "sbrun-"));
      initAgentLearn(root, "p");
      const org = createOrg(root, { name: "F", goal: "g", type: "engineering" });
      const sb = join(root, "sb");
      mkdirSync(sb);
      writeFileSync(join(sb, "x"), "");
      await expect(
        launchSeatbelt({
          root,
          org,
          role: org.roles[0]!.id,
          agent: "a1",
          sandbox: sb,
          command: "/bin/sh",
          args: ["-c", "true"],
          settingsFile: join(root, "s.json"),
          settings: () => ({}),
          record: async () => "",
          env: { PATH: process.env["PATH"] },
        }),
      ).rejects.toThrow(/seatbelt pre-flight failed/);
    },
  );
});
