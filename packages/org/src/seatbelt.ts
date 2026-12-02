import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { OrgError } from "./layout.js";

/**
 * macOS isolation with Seatbelt (`sandbox-exec`), ADR-0014.
 *
 * !! UNTESTED ON REAL macOS !! This was written on Linux. The profile text and the command line are unit-tested for
 * what they CONTAIN (and for escaping), and the platform logic is tested with a faked platform, but no
 * `sandbox-exec` ever ran it. `evolve org doctor --probe` runs an attack battery on a Mac so you can see it hold (or
 * not) on your machine, and every agent start runs a pre-flight under the profile first: if it fails, the start fails
 * (it never silently falls back to no isolation).
 *
 * What the profile says, in plain words:
 *  - base: allow everything, then take away. (A `deny default` profile needs a long, OS-version-specific list of
 *    mach-lookup/sysctl allowances for Node to start; without a Mac to test on, a profile that cannot start the host
 *    would be worse than none.)
 *  - writes: nothing is writable except the agent's sandbox directory, a private HOME and TMPDIR, and /dev/null-style
 *    devices.
 *  - reads: the user's home directory and the project root are unreadable (this covers ~/.ssh, ~/.aws, ~/.config,
 *    the real repo, `.env` files and every other org's data), with only the sandbox, the helper directory and the
 *    host agent's own install re-allowed.
 *  - network: denied, except one loopback port (the allowlisting proxy, which wants a per-run password) and one unix
 *    socket (the guard).
 *
 * Differences from the Linux/bwrap backend, stated plainly: no private /usr or process list (the process can still
 * read system files and see other processes); no pid or uid separation; the "last matching rule wins" ordering of
 * Seatbelt rules is relied on (this is how Apple's own profiles and Anthropic's sandbox-runtime use it).
 */

export interface SeatbeltStatus {
  available: boolean;
  detail: string;
}

export const SANDBOX_EXEC = "/usr/bin/sandbox-exec";

export interface SeatbeltEnvironment {
  platform: NodeJS.Platform;
  exists: (p: string) => boolean;
  /** Runs `sandbox-exec -p <profile> /usr/bin/true`; returns the exit status and stderr. */
  probe: () => { status: number | null; stderr: string };
}

const realEnv = (): SeatbeltEnvironment => ({
  platform: process.platform,
  exists: existsSync,
  probe: () => {
    const r = spawnSync(SANDBOX_EXEC, ["-p", "(version 1)(allow default)", "/usr/bin/true"], {
      encoding: "utf8",
      timeout: 8_000,
    });
    return { status: r.status, stderr: r.stderr ?? "" };
  },
});

let cached: SeatbeltStatus | undefined;

/** Is `sandbox-exec` usable here? Only ever true on macOS. */
export function seatbeltStatus(refresh = false, env?: SeatbeltEnvironment): SeatbeltStatus {
  if (!env && cached && !refresh) return cached;
  const e = env ?? realEnv();
  let st: SeatbeltStatus;
  if (e.platform !== "darwin") st = { available: false, detail: `Seatbelt is macOS-only (this is ${e.platform})` };
  else if (!e.exists(SANDBOX_EXEC)) st = { available: false, detail: `${SANDBOX_EXEC} was not found` };
  else {
    const p = e.probe();
    st =
      p.status === 0
        ? { available: true, detail: "sandbox-exec runs (profile untested against this agent host)" }
        : {
            available: false,
            detail: `sandbox-exec cannot apply a profile (${p.stderr.trim().split("\n")[0] ?? "?"})`,
          };
  }
  if (!env) cached = st;
  return st;
}

/** A path as an SBPL string literal. Anything that could end the string or the form is escaped or refused. */
export function sbString(p: string): string {
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(p))
    throw new OrgError("a path with control characters cannot go into a sandbox profile");
  return `"${p.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}
const sub = (p: string) => `(subpath ${sbString(p)})`;
const lit = (p: string) => `(literal ${sbString(p)})`;

export interface SeatbeltProfileInput {
  /** The agent's working directory (a standalone clone): the only project path it may read or write. */
  sandbox: string;
  /** Private HOME and TMPDIR for this run (writable). */
  privateDirs: string[];
  /** Read-only helper directory (guard client, proxy-free scripts). */
  helperDir: string;
  /** The real user's home directory: unreadable. */
  home: string;
  /** The project root (holds the real repo, `.env`, `.agentlearn`): unreadable. */
  projectRoot: string;
  /** Install directories of the host agent and node, re-allowed for reading when they live under a denied tree. */
  readAllow: string[];
  /** The only TCP port the agent may connect to (loopback proxy). */
  proxyPort: number;
  /** The only unix socket it may connect to (the guard). */
  guardSock: string;
}

/** Real paths: Seatbelt matches the resolved path (`/var` is `/private/var` on macOS), so every path is canonicalised. */
export const canon = (p: string): string => {
  try {
    return realpathSync(p);
  } catch {
    return p;
  }
};

export function buildSeatbeltProfile(i: SeatbeltProfileInput): string {
  if (!Number.isInteger(i.proxyPort) || i.proxyPort < 1 || i.proxyPort > 65535)
    throw new OrgError("invalid proxy port for the sandbox profile");
  const L: string[] = [];
  const w = (s: string) => L.push(s);
  w("(version 1)");
  w(";; EvolveKit agent sandbox (generated; see docs/orgs.md). Later rules override earlier ones.");
  w("(allow default)");
  w("");
  w(";; WRITES: only the sandbox, this run's private HOME/TMPDIR and the null/tty devices.");
  w("(deny file-write*)");
  w(
    `(allow file-write* ${[i.sandbox, ...i.privateDirs].map(sub).join(" ")} ${["/dev/null", "/dev/zero", "/dev/tty", "/dev/dtracehelper"].map(lit).join(" ")} (regex #"^/dev/ttys[0-9]+$"))`,
  );
  w("");
  w(";; READS: the user's home and the whole project are off limits; only what the agent needs is let back in.");
  w(`(deny file-read* ${sub(i.home)} ${sub(i.projectRoot)})`);
  w(`(allow file-read* ${[i.sandbox, i.helperDir, ...i.privateDirs, ...i.readAllow].map(sub).join(" ")})`);
  w("");
  w(";; NETWORK: nothing, except the allowlisting proxy on loopback and the guard socket.");
  w("(deny network*)");
  w(`(allow network-outbound (remote ip "localhost:${i.proxyPort}"))`);
  w(`(allow network-outbound (remote unix-socket (path-literal ${sbString(i.guardSock)})))`);
  w("");
  return L.join("\n");
}

export interface SeatbeltPlan {
  /** The executable to spawn (sandbox-exec) and its argument list. */
  command: string;
  args: string[];
  profile: string;
  profilePath: string;
  env: Record<string, string>;
  installDir: string;
}

/** Files and directories a run needs next to the profile. Lives outside the sandbox; the agent can read, not write, it. */
export interface SeatbeltRuntime {
  dir: string;
  guardSock: string;
}

export function buildSeatbeltPlan(o: {
  rt: SeatbeltRuntime;
  sandbox: string;
  projectRoot: string;
  command: string;
  installDir: string;
  commandArgs: string[];
  env: Record<string, string>;
  proxyPort: number;
  /** Test hooks. */
  home?: string;
  nodeDir?: string;
}): SeatbeltPlan {
  const rt = canon(o.rt.dir);
  const privHome = join(rt, "home");
  const privTmp = join(rt, "tmp");
  mkdirSync(privHome, { recursive: true, mode: 0o700 });
  mkdirSync(privTmp, { recursive: true, mode: 0o700 });
  const nodeDir = canon(o.nodeDir ?? dirname(dirname(process.execPath)));
  const profile = buildSeatbeltProfile({
    sandbox: canon(o.sandbox),
    privateDirs: [privHome, privTmp],
    helperDir: rt,
    home: canon(o.home ?? homedir()),
    projectRoot: canon(o.projectRoot),
    readAllow: [canon(o.installDir), nodeDir],
    proxyPort: o.proxyPort,
    guardSock: join(rt, "guard.sock"),
  });
  const profilePath = join(rt, "profile.sb");
  rmSync(profilePath, { force: true }); // read-only once written; a reused runtime dir writes a fresh one
  writeFileSync(profilePath, profile, { mode: 0o444 });
  const env: Record<string, string> = { ...o.env, HOME: privHome, TMPDIR: privTmp, EVK_SANDBOX: "seatbelt" };
  for (const k of ["HTTPS_PROXY", "HTTP_PROXY", "ALL_PROXY", "https_proxy", "http_proxy", "all_proxy"]) delete env[k];
  return {
    command: SANDBOX_EXEC,
    args: ["-f", profilePath, o.command, ...o.commandArgs],
    profile,
    profilePath,
    env,
    installDir: o.installDir,
  };
}

export const requireExists = (p: string): string => {
  if (!existsSync(p)) throw new OrgError(`${p} does not exist`);
  return p;
};
