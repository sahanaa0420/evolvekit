import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildOrg } from "./orgs.js";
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
  if (!st.available) return [{ name: "bubblewrap", ok: false, detail: st.detail }];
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
