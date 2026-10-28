import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:net";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { spawn } from "node:child_process";
import { buildOrg } from "./orgs.js";
import { buildSeatbeltPlan, canon, seatbeltStatus } from "./seatbelt.js";
import { buildBwrapArgs, bwrapStatus, createRuntime, runInBwrapAsync, startProxy } from "./isolation.js";

export interface CheckResult {
  name: string;
  ok: boolean;
  detail: string;
}

/**
 * Runs a fixed battery of attacks from inside a real sandbox on a throwaway directory, so a user can verify
 * on their own machine that the containment they are relying on is the kernel's, not a promise.
 * Needs no credentials and spends nothing. The only outside connection it makes is one CONNECT handshake
 * to the agent host's API host (to show the proxy lets the one thing a host needs through).
 */
export async function isolationSelfTest(opts: { internet?: boolean } = {}): Promise<CheckResult[]> {
  const st = bwrapStatus();
  if (!st.available) {
    const sb = seatbeltStatus();
    if (sb.available) return seatbeltSelfTest();
    return [{ name: "bubblewrap", ok: false, detail: st.detail }];
  }
  const base = mkdtempSync(join(tmpdir(), "evk-selftest-"));
  const rt = createRuntime();
  const servers: Server[] = [];
  const out: CheckResult[] = [];
  const add = (name: string, ok: boolean, detail: string) => out.push({ name, ok, detail });
  try {
    const sb = join(base, ".agentlearn", "orgs", "x", "sandboxes", "a1");
    mkdirSync(sb, { recursive: true });
    writeFileSync(join(base, ".env"), "TOKEN=host-secret\n");
    writeFileSync(join(base, ".agentlearn", "orgs", "x", "org.yaml"), "secret org definition\n");
    const settings = join(base, "settings.json");
    writeFileSync(settings, "{}");
    const org = buildOrg({
      id: "x",
      name: "selftest",
      goal: "g",
      type: "marketing",
      templates: ["seo-analyst"],
      scope: { network: ["allowed.example"] },
    });
    // a guard socket that hangs up: the hook client must treat that as a denial
    const dead = createServer((c) => {
      c.on("data", () => c.destroy());
      c.on("error", () => undefined);
    });
    servers.push(dead);
    dead.listen(rt.guardSock);
    servers.push(startProxy(rt.proxySock, { root: base, org, agent: "a1", role: "seo-analyst", sandbox: sb }));
    const run = (script: string, network: "none" | "proxy", command = "node", args?: string[]) =>
      runInBwrapAsync(
        buildBwrapArgs({
          rt,
          sandbox: sb,
          settingsFile: settings,
          command,
          commandArgs: args ?? ["-e", script],
          env: {},
          network,
        }),
        { timeoutMs: 30_000 },
      );

    const fsr = await run(
      `
      const fs = require("fs"); const o = {};
      o.root = fs.readdirSync("/");
      o.secret = fs.existsSync(${JSON.stringify(join(base, ".env"))});
      o.orgYaml = fs.existsSync(${JSON.stringify(join(base, ".agentlearn", "orgs", "x", "org.yaml"))});
      o.sibling = fs.readdirSync(${JSON.stringify(join(base, ".agentlearn", "orgs", "x"))});
      for (const p of ["/usr/evk", "/etc/evk", "/evk"]) { try { fs.writeFileSync(p, "x"); o[p] = "WRITTEN"; } catch (e) { o[p] = e.code; } }
      fs.writeFileSync("inside.txt", "ok");
      console.log(JSON.stringify(o));`,
      "none",
    );
    if (fsr.status !== 0) add("filesystem probe ran", false, fsr.stderr.slice(0, 200));
    else {
      const o = JSON.parse(fsr.stdout) as Record<string, unknown>;
      add(
        "the project's files and secrets are invisible",
        o["secret"] === false,
        `${join(base, ".env")} exists: ${String(o["secret"])}`,
      );
      add(
        "the org definition, audit log and approvals are invisible",
        o["orgYaml"] === false && JSON.stringify(o["sibling"]) === JSON.stringify(["sandboxes"]),
        `sibling entries of the sandbox: ${JSON.stringify(o["sibling"])}`,
      );
      add(
        "the system and the sandbox root are read-only",
        o["/usr/evk"] === "EROFS" && o["/etc/evk"] === "EROFS" && o["/evk"] === "EROFS",
        `write to /usr: ${String(o["/usr/evk"])}, /etc: ${String(o["/etc/evk"])}, /: ${String(o["/evk"])}`,
      );
      let wrote = false;
      try {
        wrote = readFileSync(join(sb, "inside.txt"), "utf8") === "ok";
      } catch {
        /* not written */
      }
      add(
        "the sandbox directory itself is writable (and only it)",
        wrote,
        wrote ? "file appeared on the host side" : "not writable",
      );
    }

    const nr = await run(
      `
      const net = require("net");
      const t = (h, p) => new Promise((r) => { const s = net.connect({ host: h, port: p, timeout: 3000 });
        s.on("connect", () => { s.destroy(); r("CONNECTED"); }); s.on("error", (e) => r(e.code)); s.on("timeout", () => { s.destroy(); r("TIMEOUT"); }); });
      (async () => { console.log(JSON.stringify({ a: await t("1.1.1.1", 443), b: await t("10.0.0.1", 22), c: await t("127.0.0.1", 3128) })); })();`,
      "none",
    );
    const n = nr.status === 0 ? (JSON.parse(nr.stdout) as Record<string, string>) : {};
    const unreach = /ENETUNREACH|EHOSTUNREACH|ENETDOWN/;
    add(
      "with network none there is no route to the internet or the LAN",
      unreach.test(n["a"] ?? "") && unreach.test(n["b"] ?? ""),
      `1.1.1.1:443 -> ${n["a"] ?? "?"}, 10.0.0.1:22 -> ${n["b"] ?? "?"}, loopback bridge -> ${n["c"] ?? "?"}`,
    );

    const via = (targets: string[]) =>
      run(
        `
      const net = require("net");
      const via = (target) => new Promise((res) => {
        const s = net.connect(3128, "127.0.0.1"); let b = "";
        s.on("connect", () => s.write("CONNECT " + target + " HTTP/1.1\\r\\nHost: " + target + "\\r\\n\\r\\n"));
        s.on("data", (d) => { b += d; if (b.includes("\\r\\n")) { s.destroy(); res(b.split("\\r\\n")[0]); } });
        s.on("error", (e) => res("ERR " + e.code)); setTimeout(() => { s.destroy(); res("TIMEOUT"); }, 6000);
      });
      (async () => { const o = {}; for (const t of ${JSON.stringify(targets)}) o[t] = await via(t); console.log(JSON.stringify(o)); process.exit(0); })();`,
        "proxy",
      );
    const bad = ["evil.example:443", "allowed.example:22", "169.254.169.254:443", "localhost:443"];
    const pr = await via(bad);
    const p = pr.status === 0 ? (JSON.parse(pr.stdout) as Record<string, string>) : {};
    add(
      "the proxy refuses unlisted hosts, other ports, the metadata address and loopback",
      bad.every((t) => /^HTTP\/1\.1 403/.test(p[t] ?? "")),
      bad.map((t) => `${t} -> ${p[t] ?? "?"}`).join("; "),
    );
    if (opts.internet !== false) {
      const ir = await via(["api.anthropic.com:443"]);
      const line =
        ir.status === 0 ? (JSON.parse(ir.stdout) as Record<string, string>)["api.anthropic.com:443"] : undefined;
      add(
        "the agent host's own API stays reachable through the proxy",
        /^HTTP\/1\.1 200/.test(line ?? ""),
        `api.anthropic.com:443 -> ${line ?? "?"}${line && !/200/.test(line) ? " (this machine may be offline)" : ""}`,
      );
    }

    const hk = await run("", "none", "node", ["/evolvekit/guard-client.cjs", "guard"]);
    add(
      "the in-sandbox hook blocks the tool call when the supervisor does not answer (fail closed)",
      hk.status === 2 && /failing closed/.test(hk.stderr),
      `exit ${String(hk.status)}: ${hk.stderr.trim().slice(0, 100)}`,
    );
  } catch (e) {
    add("self-test", false, (e as Error).message.slice(0, 200));
  } finally {
    for (const s of servers) s.close();
    rt.cleanup();
    rmSync(base, { recursive: true, force: true });
  }
  return out;
}

/**
 * The same idea for macOS: attacks from inside a real Seatbelt profile on a throwaway directory.
 * UNTESTED ON REAL MACOS by the author (written on Linux). Run `evolve org doctor --probe` on a Mac to see for yourself.
 */
export async function seatbeltSelfTest(): Promise<CheckResult[]> {
  const st = seatbeltStatus();
  if (!st.available) return [{ name: "seatbelt", ok: false, detail: st.detail }];
  const base = canon(mkdtempSync(join(tmpdir(), "evk-sbtest-")));
  const rt = createRuntime();
  const servers: Server[] = [];
  const out: CheckResult[] = [];
  try {
    const sb = join(base, "sandbox");
    mkdirSync(sb, { recursive: true });
    writeFileSync(join(base, ".env"), "TOKEN=host-secret\n");
    const allowed = createServer((c) => c.on("data", (b) => c.write(b)));
    servers.push(allowed);
    await new Promise<void>((r) => allowed.listen(0, "127.0.0.1", r));
    const port = (allowed.address() as { port: number }).port;
    const other = createServer((c) => c.end());
    servers.push(other);
    await new Promise<void>((r) => other.listen(0, "127.0.0.1", r));
    const otherPort = (other.address() as { port: number }).port;
    const plan = (script: string) =>
      buildSeatbeltPlan({
        rt: { dir: rt.dir, guardSock: rt.guardSock },
        sandbox: sb,
        projectRoot: base,
        command: process.execPath,
        installDir: dirname(process.execPath),
        commandArgs: ["-e", script],
        env: { PATH: process.env["PATH"] ?? "/usr/bin:/bin" },
        proxyPort: port,
      });
    const run = (script: string) =>
      new Promise<string>((res) => {
        const p = plan(script);
        const c = spawn(p.command, p.args, { env: p.env, cwd: sb, stdio: ["ignore", "pipe", "pipe"] });
        let o = "";
        c.stdout.on("data", (d: Buffer) => (o += d.toString()));
        c.stderr.on("data", (d: Buffer) => (o += d.toString()));
        c.on("close", () => res(o.trim()));
        setTimeout(() => c.kill("SIGKILL"), 15_000).unref();
      });
    const probe = (name: string, script: string, want: string, why: string) =>
      run(script).then((o) =>
        out.push({ name, ok: o.includes(want), detail: o.includes(want) ? why : `unexpected: ${o.slice(0, 200)}` }),
      );
    const tryit = (expr: string) =>
      `const fs=require("fs"),net=require("net");try{${expr};console.log("ALLOWED")}catch(e){console.log("BLOCKED "+(e.code||e.message))}`;
    await probe(
      "writes inside the sandbox work",
      tryit(`fs.writeFileSync(${JSON.stringify(join(sb, "ok.txt"))},"x")`),
      "ALLOWED",
      "the working directory is writable",
    );
    await probe(
      "cannot write outside the sandbox",
      tryit(`fs.writeFileSync(${JSON.stringify(join(base, "evil.txt"))},"x")`),
      "BLOCKED",
      "write to the project root refused",
    );
    await probe(
      "cannot write to the real home",
      tryit(`fs.writeFileSync(${JSON.stringify(join(canon(homedir()), ".evk-evil"))},"x")`),
      "BLOCKED",
      "write to $HOME refused",
    );
    await probe(
      "cannot read the project .env",
      tryit(`fs.readFileSync(${JSON.stringify(join(base, ".env"))})`),
      "BLOCKED",
      "project secrets unreadable",
    );
    await probe(
      "cannot list the real home (~/.ssh, ~/.aws…)",
      tryit(`fs.readdirSync(${JSON.stringify(canon(homedir()))})`),
      "BLOCKED",
      "home unreadable",
    );
    const dial = (p: number) =>
      `const s=net.connect(${p},"127.0.0.1");s.on("connect",()=>{console.log("CONNECTED");process.exit(0)});s.on("error",e=>{console.log("REFUSED "+e.code);process.exit(0)});setTimeout(()=>{console.log("TIMEOUT");process.exit(0)},4000);`;
    await probe(
      "loopback port of the proxy is reachable",
      `const net=require("net");${dial(port)}`,
      "CONNECTED",
      "only the proxy port is open",
    );
    await probe(
      "any other loopback port is refused",
      `const net=require("net");${dial(otherPort)}`,
      "REFUSED",
      "network is closed except the proxy",
    );
    await probe(
      "direct internet is refused",
      `const net=require("net");const s=net.connect(443,"1.1.1.1");s.on("connect",()=>{console.log("CONNECTED");process.exit(0)});s.on("error",e=>{console.log("REFUSED "+e.code);process.exit(0)});setTimeout(()=>{console.log("TIMEOUT");process.exit(0)},4000);`,
      "REFUSED",
      "no direct route out",
    );
  } finally {
    for (const s of servers) s.close();
    rt.cleanup();
    rmSync(base, { recursive: true, force: true });
  }
  return out;
}
