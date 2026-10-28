import { randomBytes } from "node:crypto";
import { spawn } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { homedir } from "node:os";
import { join } from "node:path";
import type { Org } from "@evolvekit/policy";
import {
  createRuntime,
  installDirOf,
  resolveCommand,
  startGuardServer,
  startProxy,
  type GuardServerOptions,
} from "./isolation.js";
import { OrgError } from "./layout.js";
import { buildSeatbeltPlan, canon } from "./seatbelt.js";

const q = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

export interface SeatbeltLaunch {
  cmd: string;
  args: string[];
  env: NodeJS.ProcessEnv;
  closers: (() => void)[];
  profilePath: string;
}

function runAsync(
  cmd: string,
  args: string[],
  o: { env: NodeJS.ProcessEnv; input?: string; cwd: string; timeoutMs?: number },
): Promise<{ status: number | null; stdout: string; stderr: string }> {
  return new Promise((res) => {
    const c = spawn(cmd, args, { env: o.env, cwd: o.cwd, stdio: ["pipe", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    c.stdout.on("data", (d: Buffer) => (stdout += d.toString("utf8")));
    c.stderr.on("data", (d: Buffer) => (stderr += d.toString("utf8")));
    const t = setTimeout(() => c.kill("SIGKILL"), o.timeoutMs ?? 20_000);
    c.on("error", (e) => {
      clearTimeout(t);
      res({ status: null, stdout, stderr: stderr + e.message });
    });
    c.on("close", (code) => {
      clearTimeout(t);
      res({ status: code, stdout, stderr });
    });
    c.stdin.on("error", () => undefined);
    c.stdin.end(o.input ?? "");
  });
}

/**
 * Starts what a Seatbelt-isolated agent needs (guard socket, TCP allowlist proxy with a per-run password, a copy of the
 * hook settings that points the hooks at the guard client) and pre-flights the profile. UNTESTED on real macOS: see
 * seatbelt.ts. A failed pre-flight throws; the caller marks the agent failed. It never falls back to no isolation.
 */
export async function launchSeatbelt(o: {
  root: string;
  org: Org;
  role: string;
  agent: string;
  sandbox: string;
  command: string;
  args: string[];
  settingsFile: string;
  /** The hook settings with the isolated hook commands filled in. */
  settings: (guard: string, record: string) => Record<string, unknown>;
  record: GuardServerOptions["record"];
  env: NodeJS.ProcessEnv;
}): Promise<SeatbeltLaunch> {
  const closers: (() => void)[] = [];
  try {
    const rt = createRuntime();
    closers.push(() => rt.cleanup());
    const dir = canon(rt.dir);
    const guardSock = join(dir, "guard.sock");
    const client = join(dir, "guard-client.cjs");
    const probeToken = randomBytes(16).toString("hex");
    const guardOpts: GuardServerOptions = {
      env: {
        EVOLVEKIT_ORG: o.org.id,
        EVOLVEKIT_ROLE: o.role,
        EVOLVEKIT_AGENT: o.agent,
        EVOLVEKIT_ROOT: o.root,
        EVOLVEKIT_SANDBOX: o.sandbox,
      },
      probeToken,
      ...(o.record ? { record: o.record } : {}),
    };
    const gs = startGuardServer(guardSock, guardOpts);
    closers.push(() => gs.close());
    const proxyToken = randomBytes(18).toString("hex");
    const px = startProxy(
      { host: "127.0.0.1", port: 0 },
      { root: o.root, org: o.org, agent: o.agent, role: o.role, sandbox: o.sandbox, authToken: proxyToken },
    );
    closers.push(() => px.close());
    await new Promise<void>((r, j) => {
      px.once("listening", () => r());
      px.once("error", j);
    });
    const port = (px.address() as AddressInfo).port;

    // The hook settings the host reads: a copy next to the profile (the agent can read it but not write it).
    const node = process.execPath;
    const settingsFile = join(dir, "settings.json");
    writeFileSync(
      settingsFile,
      JSON.stringify(
        o.settings(`${q(node)} ${q(client)} guard ${q(guardSock)}`, `${q(node)} ${q(client)} record ${q(guardSock)}`),
        null,
        2,
      ) + "\n",
      { mode: 0o444 },
    );

    const realCommand = resolveCommand(o.command);
    const baseEnv: Record<string, string> = Object.fromEntries(
      Object.entries(o.env).filter(([k, v]) => v !== undefined && !k.startsWith("EVOLVEKIT_")),
    ) as Record<string, string>;
    baseEnv["HTTPS_PROXY"] = `http://evk:${proxyToken}@127.0.0.1:${port}`;
    baseEnv["https_proxy"] = baseEnv["HTTPS_PROXY"];
    baseEnv["NO_PROXY"] = "";
    baseEnv["CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC"] = "1";
    const plan = buildSeatbeltPlan({
      rt: { dir, guardSock },
      sandbox: o.sandbox,
      projectRoot: o.root,
      command: realCommand,
      installDir: installDirOf(realCommand),
      commandArgs: o.args.map((a) => (a === o.settingsFile ? settingsFile : a)),
      env: baseEnv,
      proxyPort: port,
    });

    // Pre-flight, under the real profile: (1) the guard answers a secret read with exit 2 through the socket,
    // (2) the profile really blocks reading the home directory and writing outside the sandbox.
    const penv = { ...plan.env, PATH: o.env["PATH"] ?? "/usr/bin:/bin" } as NodeJS.ProcessEnv;
    const guardRun = await runAsync(
      "/usr/bin/sandbox-exec",
      ["-f", plan.profilePath, node, client, "guard", guardSock],
      {
        env: { ...penv, EVK_PROBE: probeToken },
        cwd: o.sandbox,
        input: JSON.stringify({
          hook_event_name: "PreToolUse",
          tool_name: "Read",
          tool_input: { file_path: ".env" },
          cwd: o.sandbox,
        }),
      },
    );
    delete guardOpts.probeToken; // the pre-flight is over: probe mode is gone for the agent's lifetime
    if (guardRun.status !== 2)
      throw new OrgError(
        `seatbelt pre-flight failed: the guard did not answer under the profile (exit ${String(guardRun.status)}) ${guardRun.stderr.slice(0, 200)}. ` +
          `Seatbelt isolation is untested on real macOS; set sandbox.isolation to "none" to run without it.`,
      );
    const script = `const fs=require("fs");const bad=[];
for (const f of [${JSON.stringify(canon(homedir()))}]) { try { fs.readdirSync(f); bad.push("read "+f); } catch {} }
for (const f of [${JSON.stringify(join(canon(o.root), "evk-preflight-write"))}]) { try { fs.writeFileSync(f,"x"); fs.unlinkSync(f); bad.push("write "+f); } catch {} }
try { fs.writeFileSync(${JSON.stringify(join(canon(o.sandbox), ".evk-preflight"))},"x"); fs.unlinkSync(${JSON.stringify(join(canon(o.sandbox), ".evk-preflight"))}); } catch (e) { bad.push("cannot write the sandbox: "+e.message); }
process.stdout.write(bad.length ? "BAD "+bad.join("; ") : "OK");`;
    const probe = await runAsync("/usr/bin/sandbox-exec", ["-f", plan.profilePath, node, "-e", script], {
      env: penv,
      cwd: o.sandbox,
    });
    if (probe.status !== 0 || probe.stdout.trim() !== "OK")
      throw new OrgError(
        `seatbelt pre-flight failed: ${probe.stdout.trim() || probe.stderr.slice(0, 200) || "exit " + String(probe.status)}. ` +
          `Seatbelt isolation is untested on real macOS; set sandbox.isolation to "none" to run without it.`,
      );
    return { cmd: plan.command, args: plan.args, env: plan.env, closers, profilePath: plan.profilePath };
  } catch (e) {
    for (const c of closers.splice(0)) {
      try {
        c();
      } catch {
        /* best effort */
      }
    }
    throw e;
  }
}

// kept for tests that want to read the generated profile back
export const readProfile = (p: string): string => readFileSync(p, "utf8");
