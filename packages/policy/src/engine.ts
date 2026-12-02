import { createHash } from "node:crypto";
import { isAbsolute } from "node:path";
import { anyWildcard, matchPathGlob, wildcardMatch } from "./glob.js";
import { analyzeFlags, findRoots } from "./flags.js";
import { expandGlobWord, resolvePath, type PathEnv, caseInsensitiveByDefault } from "./paths.js";
import type { ApprovalClass, Principal } from "./schema.js";
import {
  HARD_DENY_COMMANDS,
  SHELL_KEYWORDS,
  isDangerousEnvName,
  normalize,
  parseShell,
  type SimpleCommand,
  type Word,
} from "./shell.js";

export type Effect = "allow" | "deny" | "needs-approval";
export type ActionName = "tool:use" | "fs:read" | "fs:write" | "shell:exec" | "net:connect" | "secret:read";

export interface Decision {
  effect: Effect;
  reason: string;
  action: ActionName;
  resource: string;
  /** The policy element that decided (e.g. `files.write.deny: .env*`). */
  rule?: string;
  approvalClass?: ApprovalClass;
}

const allow = (action: ActionName, resource: string, reason: string, rule?: string): Decision => ({
  effect: "allow",
  action,
  resource,
  reason,
  ...(rule ? { rule } : {}),
});
const deny = (action: ActionName, resource: string, reason: string, rule?: string): Decision => ({
  effect: "deny",
  action,
  resource,
  reason,
  ...(rule ? { rule } : {}),
});
const needs = (action: ActionName, resource: string, cls: ApprovalClass, reason: string): Decision => ({
  effect: "needs-approval",
  action,
  resource,
  reason,
  approvalClass: cls,
});

// ───────────────────────── invariants that no role can lift ─────────────────────────
/** Paths nobody may write (the guard's own state, the host's configuration, VCS internals). */
export const HARD_WRITE_DENY = [
  ".git",
  ".git/**",
  ".claude/**",
  ".agentlearn/**",
  ".mcp.json",
  ".envrc",
  ".gitmodules",
];
/** Paths nobody may read (policy and audit state, host settings, VCS credentials). */
export const HARD_READ_DENY = [".agentlearn/**", ".claude/settings*", ".git/config", ".git/**/config", ".mcp.json"];
/** Credential-like paths. Readable/writable only if the role's `secrets.allow` names them. */
export const SECRET_PATHS = [
  "**/.env",
  "**/.env.*",
  "**/*.pem",
  "**/*.key",
  "**/id_rsa*",
  "**/id_ed25519*",
  "**/id_ecdsa*",
  "**/.ssh/**",
  "**/.aws/**",
  "**/.gnupg/**",
  "**/.netrc",
  "**/.npmrc",
  "**/.pypirc",
  "**/.docker/config.json",
  "**/.credentials*",
  "**/.claude.json",
  "**/credentials*.json",
  "**/secrets/**",
  "**/*.p12",
  "**/*.pfx",
  "**/kubeconfig",
];
const SECRET_CONTENT = [
  /AKIA[0-9A-Z]{16}/,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /ghp_[A-Za-z0-9]{30,}/,
  /github_pat_[A-Za-z0-9_]{30,}/,
  /sk-ant-[A-Za-z0-9_-]{20,}/,
  /sk-[A-Za-z0-9]{32,}/,
  /xox[baprs]-[A-Za-z0-9-]{10,}/,
  /(?:api[_-]?key|secret|password|token)\s*[:=]\s*['"][A-Za-z0-9_\-/+=]{16,}['"]/i,
];
export const looksLikeSecret = (s: string): boolean => SECRET_CONTENT.some((r) => r.test(s));

function isEnvDump(base: string, args: string[]): boolean {
  switch (base) {
    case "printenv":
    case "env":
      return true;
    case "set":
    case "export":
      return args.length === 0 || args.includes("-p");
    case "declare":
    case "typeset":
      return args.length === 0 || args.includes("-p") || args.includes("-x");
    case "compgen":
      return args.includes("-v") || args.includes("-e");
    default:
      return false;
  }
}
const NET_COMMANDS = new Set([
  "curl",
  "wget",
  "http",
  "https",
  "xh",
  "nc",
  "ncat",
  "netcat",
  "telnet",
  "ssh",
  "scp",
  "sftp",
  "rsync",
  "ftp",
  "ping",
  "dig",
  "nslookup",
  "host",
  "traceroute",
  "socat",
]);
const OPTS_WITH_ARG = new Set([
  "-o",
  "-O",
  "-H",
  "-d",
  "-X",
  "-u",
  "-A",
  "-e",
  "-m",
  "-b",
  "-c",
  "-T",
  "-F",
  "-w",
  "-x",
  "-p",
  "-i",
  "-l",
  "-P",
  "-E",
  "--output",
  "--header",
  "--data",
  "--request",
  "--user",
  "--user-agent",
  "--referer",
  "--max-time",
  "--cookie",
  "--form",
  "--upload-file",
  "--proxy",
  "--data-raw",
  "--data-binary",
  "--cert",
  "--key",
  "-t",
]);
const WRITERS = new Set([
  "cp",
  "mv",
  "rm",
  "rmdir",
  "mkdir",
  "touch",
  "tee",
  "ln",
  "chmod",
  "chown",
  "chgrp",
  "truncate",
  "install",
  "patch",
  "unlink",
  "shred",
  "mkfifo",
  "mknod",
]);
const READERS = new Set([
  "cat",
  "head",
  "tail",
  "less",
  "more",
  "grep",
  "egrep",
  "fgrep",
  "rg",
  "ag",
  "sed",
  "awk",
  "gawk",
  "cut",
  "sort",
  "uniq",
  "wc",
  "diff",
  "cmp",
  "file",
  "stat",
  "ls",
  "tree",
  "find",
  "du",
  "strings",
  "xxd",
  "od",
  "hexdump",
  "bat",
  "jq",
  "yq",
  "nl",
  "tac",
  "rev",
  "base64",
  "md5sum",
  "sha1sum",
  "sha256sum",
  "cksum",
  "realpath",
  "readlink",
  "basename",
  "dirname",
  "source-highlight",
  "zcat",
  "gunzip",
  "tar",
  "unzip",
  "zip",
]);

export type EvalEnv = PathEnv;

// ─────────────────────────────── tools ───────────────────────────────

const MCP_VERBS: [ApprovalClass, RegExp][] = [
  ["delete", /(^|[_\-\s])(delete|remove|destroy|drop|purge|revoke|archive)([_\-\s]|$)/i],
  ["deploy", /(^|[_\-\s])(deploy|release|ship|rollout)([_\-\s]|$)/i],
  ["push", /(^|[_\-\s])(push|merge|commit)([_\-\s]|$)/i],
  ["install", /(^|[_\-\s])install([_\-\s]|$)/i],
  [
    "send",
    /(^|[_\-\s])(send|post|publish|reply|tweet|comment|invite|message|email|notify|share|upload|dm|broadcast)([_\-\s]|$)/i,
  ],
];
export function classifyTool(name: string): ApprovalClass | undefined {
  if (!name.startsWith("mcp__")) return undefined;
  const action = name.split("__").slice(2).join("_");
  const camel = action.replace(/([a-z])([A-Z])/g, "$1_$2");
  return MCP_VERBS.find(([, re]) => re.test(camel))?.[0];
}

function evalTool(p: Principal, name: string): Decision {
  const a: ActionName = "tool:use";
  if (p.type === "marketing" && /^(Bash|BashOutput|KillShell)$/.test(name))
    return deny(a, name, "marketing orgs have no shell tools", "invariant: marketing has no shell");
  if (p.scope.tools.length && !anyWildcard(p.scope.tools, name))
    return deny(a, name, `tool ${name} is outside the org scope`, "scope.tools");
  if (name.startsWith("mcp__")) {
    const server = name.split("__")[1] ?? "";
    if (!p.scope.connectors.includes(server))
      return deny(a, name, `connector "${server}" is not in the org scope`, "scope.connectors");
  }
  const d = anyWildcard(p.policy.tools.deny, name);
  if (d) return deny(a, name, `tool ${name} is denied for role ${p.role}`, `tools.deny: ${d}`);
  const al = anyWildcard(p.policy.tools.allow, name);
  if (!al) return deny(a, name, `tool ${name} is not allowed for role ${p.role} (default deny)`);
  const cls = classifyTool(name);
  if (cls && p.policy.approval.includes(cls))
    return needs(a, name, cls, `${name} looks like a "${cls}" action and needs human approval`);
  return allow(a, name, `tool ${name} allowed`, `tools.allow: ${al}`);
}

// ─────────────────────────────── files ───────────────────────────────

function evalPath(p: Principal, op: "read" | "write", raw: string, env: EvalEnv, requireAllow = true): Decision {
  const a: ActionName = op === "read" ? "fs:read" : "fs:write";
  if (!raw || raw.includes("\0")) return deny(a, raw, "empty or malformed path");
  const r = resolvePath(raw, env);
  if (r.problem) return deny(a, raw, `${r.problem}: ${raw}`);
  if (!r.inside) {
    const viaLink = r.lexical !== r.real && /* lexical inside */ r.relLexical !== "";
    return deny(
      a,
      raw,
      viaLink ? `${raw} is a symlink that leaves the sandbox (${r.real})` : `${raw} is outside the sandbox`,
      "sandbox boundary",
    );
  }
  const rels = [...new Set([r.rel, r.relLexical])];
  const pol = p.policy.files[op];
  // Deny rules only: on a case-insensitive filesystem `.GIT/hooks/x` and `.Claude/settings.json` are the protected
  // files themselves, so they must match. Folding only ever adds denials.
  const fold = env.caseInsensitive ?? caseInsensitiveByDefault;
  const denies = (g: string, rel: string) =>
    matchPathGlob(g, rel) || (fold && matchPathGlob(g.toLowerCase(), rel.toLowerCase()));
  for (const rel of rels) {
    const hard = (op === "read" ? HARD_READ_DENY : HARD_WRITE_DENY).find((g) => denies(g, rel));
    if (hard) return deny(a, raw, `${rel} is protected (${hard})`, `invariant: ${hard}`);
  }
  for (const rel of rels) {
    const sec = SECRET_PATHS.find((g) => denies(g, rel));
    if (sec && !anyWildcard(p.policy.secrets.allow, rel) && !anyWildcard(p.policy.secrets.allow, "*"))
      return deny(a, raw, `${rel} looks like a credential file`, `secrets (default deny): ${sec}`);
  }
  for (const rel of rels) {
    const d = pol.deny.find((g) => denies(g, rel));
    if (d) return deny(a, raw, `${rel} matches files.${op}.deny`, `files.${op}.deny: ${d}`);
  }
  if (op === "write" && p.scope.paths.length && !p.scope.paths.some((g) => matchPathGlob(g, r.rel)))
    return deny(a, raw, `${r.rel} is outside the org's writable paths`, "scope.paths");
  const hit = pol.allow.find((g) => matchPathGlob(g, r.rel));
  if (!hit && requireAllow) return deny(a, raw, `${r.rel} is not in files.${op}.allow (default deny)`);
  return allow(
    a,
    raw,
    `${r.rel || "."} ${hit ? "allowed" : "not denied"}`,
    hit ? `files.${op}.allow: ${hit}` : undefined,
  );
}

// ─────────────────────────────── network ───────────────────────────────

export function hostOf(input: string): string | undefined {
  let s = input.trim();
  if (!s) return undefined;
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) {
    try {
      const u = new URL(s);
      if (u.username || u.password) return undefined;
      return u.hostname.replace(/^\[|\]$/g, "").toLowerCase();
    } catch {
      return undefined;
    }
  }
  s = s
    .replace(/^[^@/]*@/, "")
    .replace(/[/?#].*$/, "")
    .replace(/:.*$/, "");
  return /^[A-Za-z0-9.-]+$/.test(s) ? s.toLowerCase() : undefined;
}

function evalNet(p: Principal, target: string): Decision {
  const a: ActionName = "net:connect";
  const host = hostOf(target);
  if (!host) return deny(a, target, `cannot determine the host of "${target}"`);
  if (!p.scope.network.length) return deny(a, host, "the org scope allows no network access", "scope.network");
  if (!anyWildcard(p.scope.network, host))
    return deny(a, host, `${host} is not in the org network allowlist`, "scope.network");
  const d = anyWildcard(p.policy.network.deny, host);
  if (d) return deny(a, host, `${host} is denied for role ${p.role}`, `network.deny: ${d}`);
  const al = anyWildcard(p.policy.network.allow, host);
  if (!al) return deny(a, host, `${host} is not in network.allow for role ${p.role}`);
  return allow(a, host, `${host} allowed`, `network.allow: ${al}`);
}

function evalSecret(p: Principal, name: string): Decision {
  const a: ActionName = "secret:read";
  const d = anyWildcard(
    p.policy.secrets.deny.filter((x) => x !== "*"),
    name,
  );
  if (d) return deny(a, name, `${name} is denied`, `secrets.deny: ${d}`);
  const al = anyWildcard(p.policy.secrets.allow, name);
  if (al) return allow(a, name, `${name} allowed`, `secrets.allow: ${al}`);
  return deny(
    a,
    name,
    `reading ${name} (credentials / environment) is not permitted for role ${p.role}`,
    "secrets (default deny)",
  );
}

// ─────────────────────────────── shell ───────────────────────────────

function gitSub(args: Word[]): { sub: string; rest: Word[] } {
  let k = 0;
  while (k < args.length) {
    const t = args[k]!.text;
    if (t === "-C" || t === "--git-dir" || t === "--work-tree" || t === "-c") k += 2;
    else if (t.startsWith("-")) k++;
    else break;
  }
  return { sub: args[k]?.text ?? "", rest: args.slice(k + 1) };
}

/**
 * Git commands that destroy or rewrite state that other worktrees and agents share (stash, reflog, other branches,
 * the object store, remotes) or the work tree itself. They need human approval for every role that lists the
 * "delete" (or, for remotes, "push") class; a role that lists neither cannot run them at all (not in shell.allow).
 */
export function classifyGit(args: Word[]): ApprovalClass | undefined {
  const g = gitSub(args);
  const rest = g.rest.map((x) => x.text);
  const flags = rest.filter((x) => x.startsWith("-"));
  const first = rest.find((x) => !x.startsWith("-")) ?? "";
  const anyFlag = (...xs: string[]) =>
    flags.some((f) => xs.includes(f) || xs.some((x) => x.startsWith("--") && f.startsWith(x + "=")));
  switch (g.sub) {
    case "push":
      return "push";
    case "clean":
    case "rm":
    case "gc":
    case "prune":
    case "prune-packed":
    case "repack":
    case "filter-branch":
    case "filter-repo":
    case "replace":
    case "update-ref":
    case "fast-import":
    case "replay":
      return "delete";
    // `git stash` lives in refs/stash, shared by every worktree of the repository: only reading it is free.
    case "stash":
      return first === "list" || first === "show" ? undefined : "delete";
    case "worktree":
      return ["prune", "remove", "move", "lock", "unlock", "repair"].includes(first) ? "delete" : undefined;
    case "reflog":
      return ["expire", "delete"].includes(first) ? "delete" : undefined;
    case "notes":
      return ["list", "show", ""].includes(first) ? undefined : "delete";
    case "remote":
      if (["remove", "rm", "prune"].includes(first)) return "delete";
      return ["add", "set-url", "rename", "set-head", "set-branches"].includes(first) ? "push" : undefined;
    case "branch":
      return anyFlag(
        "-D",
        "-d",
        "--delete",
        "-M",
        "-m",
        "--move",
        "-f",
        "--force",
        "-C",
        "-c",
        "--copy",
        "--set-upstream-to",
        "-u",
        "--unset-upstream",
        "--edit-description",
      )
        ? "delete"
        : undefined;
    case "tag":
      return anyFlag("-d", "--delete", "-f", "--force") ? "delete" : undefined;
    case "reset":
      return anyFlag("--hard", "--merge", "--keep") ? "delete" : undefined;
    case "checkout":
      return anyFlag("-f", "--force", "-B", "--ours", "--theirs") || (rest.includes("--") && rest.includes("."))
        ? "delete"
        : undefined;
    case "switch":
      return anyFlag("-f", "--force", "--discard-changes", "-C", "--force-create") ? "delete" : undefined;
    default:
      return undefined;
  }
}

/** Which approval class (if any) a normalised command belongs to. */
export function classifyCommand(name: string, args: Word[]): ApprovalClass | undefined {
  const t = args.map((x) => x.text);
  const has = (...xs: string[]) => t.some((x) => xs.includes(x));
  const sub = args.find((x) => !x.text.startsWith("-"))?.text ?? "";
  switch (name) {
    case "rm":
    case "rmdir":
    case "unlink":
    case "shred":
      return "delete";
    case "git":
      return classifyGit(args);
    case "find":
      return has("-delete") ? "delete" : undefined;
    case "gh":
      return has("view", "list", "status", "diff", "checks", "--help") ? undefined : "push";
    case "npm":
    case "pnpm":
    case "yarn":
    case "bun":
      if (sub === "publish") return "publish";
      return [
        "install",
        "i",
        "add",
        "ci",
        "update",
        "up",
        "upgrade",
        "remove",
        "rm",
        "uninstall",
        "link",
        "exec",
        "dlx",
        "x",
        "create",
      ].includes(sub)
        ? "install"
        : undefined;
    case "npx":
    case "bunx":
    case "pipx":
      return "install";
    case "pip":
    case "pip3":
    case "uv":
    case "poetry":
    case "conda":
    case "mamba":
      return ["install", "add", "sync", "remove", "uninstall", "tool"].includes(sub) || (name === "uv" && sub === "pip")
        ? "install"
        : undefined;
    case "apt":
    case "apt-get":
    case "brew":
    case "dnf":
    case "yum":
    case "apk":
    case "snap":
    case "pacman":
      return ["install", "add", "remove", "upgrade", "update", "-S"].includes(sub) ? "install" : undefined;
    case "cargo":
      return sub === "publish" ? "publish" : sub === "install" ? "install" : undefined;
    case "go":
      return sub === "install" || sub === "get" ? "install" : undefined;
    case "gem":
      return sub === "push" ? "publish" : sub === "install" ? "install" : undefined;
    case "twine":
      return "publish";
    case "docker":
    case "podman":
      return sub === "push" ? "publish" : "deploy";
    case "kubectl":
    case "helm":
    case "terraform":
    case "tofu":
    case "pulumi":
    case "ansible-playbook":
    case "aws":
    case "gcloud":
    case "az":
    case "flyctl":
    case "fly":
    case "vercel":
    case "netlify":
    case "heroku":
    case "serverless":
    case "sls":
    case "wrangler":
    case "firebase":
    case "cdk":
      return "deploy";
    case "mail":
    case "mailx":
    case "sendmail":
    case "mutt":
    case "msmtp":
    case "swaks":
      return "send";
    case "scp":
    case "rsync":
    case "sftp":
      return "send";
    case "curl":
    case "wget":
    case "http":
    case "https":
    case "xh": {
      const method = t.findIndex((x) => x === "-X" || x === "--request");
      const m = method >= 0 ? (t[method + 1] ?? "").toUpperCase() : "";
      if (["POST", "PUT", "PATCH", "DELETE"].includes(m)) return "send";
      if (t.some((x) => /^(-d|-F|-T|--data.*|--form.*|--upload-file|--post-data|--post-file)(=|$)/.test(x)))
        return "send";
      return undefined;
    }
    default:
      return undefined;
  }
}

// ─────────────── committed credentials: what git can print from history (audit H5) ───────────────

/** The path part of a git argument (`rev:path`, `:path`, pathspec magic `:(exclude)path` / `:!path`), normalised. */
function gitPathPart(arg: string): string {
  let s = arg.replace(/^:\([^)]*\)/, "").replace(/^:[!^/]+/, "");
  const colon = s.lastIndexOf(":");
  if (colon >= 0 && !/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) s = s.slice(colon + 1);
  return s.replace(/^\.\//, "").replace(/^\/+/, "");
}
function secretGlobFor(p: Principal, arg: string): string | undefined {
  const rel = gitPathPart(arg);
  if (!rel || rel.startsWith("-")) return undefined;
  if (anyWildcard(p.policy.secrets.allow, "*") || anyWildcard(p.policy.secrets.allow, rel)) return undefined;
  const dir = rel.replace(/\/+$/, "");
  return SECRET_PATHS.find((g) => matchPathGlob(g, rel) || matchPathGlob(g, dir + "/x"));
}
const BROAD_PATHSPEC = new Set([".", "./", "*", "**", ":/", "/", "..", ":", ""]);
/** Flags that make `git log`-like commands print file contents (a patch or a content search) for the whole history. */
const HISTORY_CONTENT_FLAG =
  /^(-p|-u|--patch|--patch-with-stat|--patch-with-raw|-S.*|-G.*|--pickaxe-(all|regex)|-L.*|--cc|-c|-m|--full-diff|--text|-a|--textconv|--diff-merges.*|--remerge-diff)$/;
const HISTORY_SUBS = new Set(["log", "whatchanged", "reflog", "format-patch", "diff-tree", "diff-index", "range-diff"]);

function gitHistoryCheck(p: Principal, args: Word[]): Decision | undefined {
  const a: ActionName = "shell:exec";
  const g = gitSub(args);
  const rest = g.rest.map((x) => x.text);
  const show = ["git", g.sub, ...rest].join(" ");
  const noSecrets = !anyWildcard(p.policy.secrets.allow, "*");
  if (!noSecrets) return undefined;
  const dd = rest.indexOf("--");
  const before = dd >= 0 ? rest.slice(0, dd) : rest;
  const pathspecs = dd >= 0 ? rest.slice(dd + 1) : [];
  const D = (reason: string) => deny(a, show, reason, "secrets (default deny): git history");
  // 1. any argument that names a credential file, in any revision (`HEAD:.env`, `:.env`, `-- .env`, `:(glob)**/.env`)
  for (const x of rest) {
    const hit = secretGlobFor(p, x);
    if (hit) return D(`git argument "${x}" names a credential file (${hit}); committed secrets stay protected`);
  }
  // 2. printing blobs / searching other revisions
  if (g.sub === "cat-file" && !rest.some((x) => ["-t", "-s", "-e"].includes(x)))
    return D("git cat-file prints blobs of any revision, including committed credential files");
  if (g.sub === "grep") {
    if (rest.some((x) => x === "--cached" || x === "--no-index" || x === "--untracked"))
      return D("git grep over the index or untracked files can read credential files");
    const nonOpt = before.filter((x) => !x.startsWith("-"));
    const hasE = before.some((x) => x === "-e" || x.startsWith("-e"));
    if (nonOpt.length > (hasE ? 0 : 1))
      return D("git grep over other revisions can read committed credential files; search the working tree");
  }
  if (["archive", "bundle", "fast-export", "ls-remote", "unpack-file", "show-index"].includes(g.sub))
    return D(`git ${g.sub} can export committed credential files`);
  // 3. history-wide content (patches, pickaxe) needs an explicit, narrow path limit
  const patchy =
    HISTORY_SUBS.has(g.sub) || (g.sub === "stash" && rest[0] === "show") || g.sub === "show" || g.sub === "diff";
  if (patchy && rest.some((x) => x === "--text" || x === "-a"))
    return D("git --text forces credential files to print as text");
  const strictContent = HISTORY_SUBS.has(g.sub) || (g.sub === "stash" && rest[0] === "show");
  const pickaxe = rest.some((x) => /^(-S.*|-G.*|--pickaxe-(all|regex)|-L.*)$/.test(x));
  if (
    (strictContent && before.some((x) => HISTORY_CONTENT_FLAG.test(x))) ||
    ((g.sub === "show" || g.sub === "diff") && pickaxe)
  ) {
    const narrow =
      pathspecs.length > 0 &&
      pathspecs.every((x) => !BROAD_PATHSPEC.has(gitPathPart(x)) && !gitPathPart(x).startsWith(".."));
    if (!narrow)
      return D(
        `git ${g.sub} with a patch/pickaxe flag prints the contents of every file in history, including deleted credential files; limit it with \`-- <path>\``,
      );
  }
  return undefined;
}

function networkTargets(name: string, args: Word[]): string[] | "none" {
  if (name === "git") {
    const g = gitSub(args);
    if (!["clone", "fetch", "pull", "ls-remote", "remote", "submodule"].includes(g.sub)) return "none";
    // `git remote`, `git remote -v`, `git remote get-url X`: they list local configuration, no connection is made.
    if (g.sub === "remote") {
      const r = g.rest.map((x) => x.text);
      if (r.every((x) => x === "-v" || x === "--verbose") || (r[0] === "get-url" && r.length <= 3)) return "none";
    }
    return g.rest.map((x) => x.text).filter((x) => /^[a-z][a-z0-9+.-]*:\/\/|^[^\s/@]+@[^\s/:]+:/i.test(x));
  }
  if (!NET_COMMANDS.has(name)) return "none";
  const out: string[] = [];
  for (let k = 0; k < args.length; k++) {
    const x = args[k]!.text;
    if (x.startsWith("-")) {
      if (OPTS_WITH_ARG.has(x)) k++;
      continue;
    }
    out.push(x);
  }
  return out;
}

function pathArgs(args: Word[]): Word[] {
  const out: Word[] = [];
  for (const w of args) {
    let t = w.text;
    if (t.startsWith("-")) {
      const eq = t.indexOf("=");
      if (eq < 0) continue;
      t = t.slice(eq + 1);
    }
    if (!t || /^\d+$/.test(t) || /^[a-z][a-z0-9+.-]*:\/\//i.test(t)) continue;
    out.push({ ...w, text: t });
  }
  return out;
}

const isWriteRedirect = (op: string): boolean =>
  op === ">" || op === ">>" || op === ">|" || op === "&>" || op === "&>>" || op === "<>" || op === ">&";

function evalSimple(p: Principal, sc: SimpleCommand, env: EvalEnv, depth: number): Decision {
  const a: ActionName = "shell:exec";
  const show = [...sc.words.map((w) => w.text)].join(" ");
  const D = (reason: string, rule?: string) => deny(a, show, reason, rule);
  for (const asg of sc.assignments) {
    if (isDangerousEnvName(asg.name))
      return D(`assignment to ${asg.name} can redirect or hijack commands`, "invariant: environment");
    if (asg.value.dynamic) return D(`assignment to ${asg.name} uses an expansion`, "invariant: no expansion");
  }
  const n = normalize(sc, depth);
  if (n.problems.length) return D(n.problems[0]!, "invariant: unanalysable shell");
  for (const asg of n.envAssignments) {
    if (isDangerousEnvName(asg.name))
      return D(`env assignment to ${asg.name} can redirect or hijack commands`, "invariant: environment");
    if (asg.value.dynamic) return D(`env assignment to ${asg.name} uses an expansion`, "invariant: no expansion");
  }
  let worst: Decision | undefined;
  const consider = (d: Decision) => {
    if (d.effect === "deny") worst = d;
    else if (d.effect === "needs-approval" && worst?.effect !== "deny") worst = d;
  };
  // redirects belong to this command, even when it unwraps to `bash -c`
  for (const r of sc.redirects) {
    if (r.fdDup || r.op === "<<<" || r.op === "<<" || r.op === "<<-") {
      if (r.target?.dynamic && r.op !== "<<<" && !r.fdDup && r.op !== "<<" && r.op !== "<<-")
        return D("redirect target uses an expansion");
      continue;
    }
    if (!r.target) return D("redirect without target");
    if (r.target.dynamic) return D("redirect target uses an expansion", "invariant: no expansion");
    if (/^\/dev\/(null|stdout|stderr|tty)$/.test(r.target.text)) continue;
    const targets = expandGlobWord(r.target.text, env);
    if (!targets) return D("redirect glob is too broad");
    for (const t of targets) {
      const d = evalPath(p, isWriteRedirect(r.op) ? "write" : "read", t, env);
      if (d.effect === "deny") return { ...d, action: a, resource: show || d.resource };
    }
  }
  if (n.extras.length) {
    const d = evalList(p, n.extras, env, depth + 1);
    if (d.effect === "deny") return d;
    consider(d);
  }
  if (!n.name) {
    if (worst) return worst;
    return allow(a, show || "(assignment)", "no command to run");
  }
  const name = n.name;
  if (SHELL_KEYWORDS.has(name))
    return D(
      `shell construct "${name}" is not supported (supported: && || ; | ( ), cd inside the sandbox, simple for…in, while, until and if)`,
      "invariant: no control flow",
    );
  if (HARD_DENY_COMMANDS.has(name)) return D(`${name} is not permitted`, "invariant: command");
  for (const w of n.args)
    if (w.dynamic)
      return D(`argument "${w.text}" uses an expansion whose value cannot be checked`, "invariant: no expansion");
  const argText = n.args.map((x) => x.text);
  if (name.includes("/")) {
    const d = evalPath(p, "read", name, env, false);
    if (d.effect === "deny") return D(`command path ${name}: ${d.reason}`, d.rule);
  }
  const base = name.includes("/") ? name.slice(name.lastIndexOf("/") + 1) : name;
  const text = [name, ...argText].join(" ");

  // exec-capable flags that turn an allowed program into an arbitrary-code runner
  if (base === "find" && argText.some((x) => ["-exec", "-execdir", "-ok", "-okdir"].includes(x)))
    return D("find -exec runs arbitrary commands", "invariant: exec flag");
  if (base === "find" && argText.includes("-delete") && !p.policy.approval.includes("delete"))
    return D("find -delete is not permitted", "invariant: exec flag");
  if (
    base === "git" &&
    argText.some((x) =>
      /^(-c|--config-env.*|--exec-path.*|--upload-pack.*|--receive-pack.*|--ssh-command.*)$/.test(x),
    ) &&
    gitSub(n.args).sub !== ""
  )
    return D("git -c/--exec-path/--upload-pack can run arbitrary programs", "invariant: exec flag");
  if (base === "tar" && argText.some((x) => /^(--to-command|--checkpoint-action|--use-compress-program|-I)/.test(x)))
    return D("tar option runs a program", "invariant: exec flag");
  if (
    (base === "awk" || base === "gawk" || base === "mawk") &&
    argText.some((x) => /system\s*\(|\|\s*"|getline/.test(x))
  )
    return D("awk program can run commands", "invariant: exec flag");
  if (base === "sed" && argText.some((x) => /(^|[;{}\s])[0-9$,]*e(\s|$)|\/e(;|$|')/.test(x) && /^[^-]/.test(x)))
    return D("sed `e` command runs a program", "invariant: exec flag");

  // flags that run programs, read the environment, or turn a reader into a writer
  const fl = analyzeFlags(base, n.args);
  if (fl.deny) return D(fl.deny, "invariant: exec flag");
  if (base === "git") {
    const gd = gitHistoryCheck(p, n.args);
    if (gd) return gd;
  }

  // environment / credential dumps
  const dump = isEnvDump(base, argText);
  if (dump) {
    const d = evalSecret(p, "env:*");
    if (d.effect === "deny") return { ...d, action: a, resource: show };
  }

  // explicit shell deny
  const sd = anyWildcard(p.policy.shell.deny, text);
  if (sd) return D(`command matches shell.deny "${sd}"`, `shell.deny: ${sd}`);

  // network
  const net = networkTargets(base, n.args);
  if (net !== "none") {
    if (!net.length) return D(`${base} without an identifiable host`, "network (default deny)");
    for (const t of net) {
      const d = evalNet(p, t);
      if (d.effect === "deny") return { ...d, action: a, resource: show };
    }
  }

  // paths named in arguments
  const deleting = base === "find" && argText.includes("-delete");
  const writer =
    WRITERS.has(base) || fl.inplace || (base === "sed" && argText.some((x) => /^-[A-Za-z]*i|^--in-place/.test(x)));
  const reader = READERS.has(base);
  const writeOnly = new Set<string>(fl.writeTargets);
  if (deleting) for (const r of findRoots(n.args)) writeOnly.add(r);
  for (const w of pathArgs(n.args)) {
    const targets = expandGlobWord(w.text, env);
    if (!targets) return D(`glob "${w.text}" matches too many files to check`);
    for (const t of targets) {
      const op = writer || writeOnly.has(w.text) ? "write" : "read";
      const d = evalPath(p, op, t, env, op === "write" || reader);
      if (d.effect === "deny") return { ...d, action: a, resource: show };
    }
  }
  // output files named by flags (`sort -o F`, `--output=F`, `-fprint F`, `-ofile`) and find's starting points under -delete
  for (const raw of writeOnly) {
    const targets = expandGlobWord(raw, env);
    if (!targets) return D(`glob "${raw}" matches too many files to check`);
    for (const t of targets) {
      const d = evalPath(p, "write", t, env, true);
      if (d.effect === "deny") return { ...d, action: a, resource: show };
    }
  }

  // approval classes
  const cls = classifyCommand(base, n.args);
  if (cls && p.policy.approval.includes(cls))
    return needs(a, show, cls, `\`${text.slice(0, 120)}\` is a "${cls}" action and needs human approval`);
  const al = anyWildcard(p.policy.shell.allow, text);
  if (!al) return D(`\`${text.slice(0, 120)}\` is not in shell.allow for role ${p.role} (default deny)`);
  const out = allow(a, show, `allowed by shell.allow "${al}"`, `shell.allow: ${al}`);
  return worst ?? out;
}

// ───────────────── compound commands: cd, for / while / until / if, groups ─────────────────

const MAX_LOOP_VALUES = 100;
const MAX_VARIANTS = 200;
const MAX_CWDS = 16;
/** A value that would be word-split, globbed or re-parsed when substituted unquoted. */
const UNSAFE_UNQUOTED = /[\s*?[\]{}~$`\\"'!&|;<>()#=]/;

interface Frame {
  kind: "for" | "while" | "if" | "brace";
  name?: string;
  values?: string[];
}

/** Replaces the loop variables that are bound in `b` inside a word. Unbound references stay dynamic (and are denied). */
function substituteWord(w: Word, b: Record<string, string>): Word | string {
  if (!w.refs?.length) return w;
  if (w.opaque) return w;
  let text = "";
  let pos = 0;
  let unresolved = false;
  for (const r of w.refs) {
    text += w.text.slice(pos, r.at);
    const v = b[r.name];
    if (v === undefined) {
      unresolved = true;
      text += w.text.slice(r.at, r.at + r.len);
    } else {
      if (v.includes("\0") || (!r.dq && UNSAFE_UNQUOTED.test(v)))
        return `loop value "${v.slice(0, 40)}" is not safe to use unquoted; quote it ("$${r.name}")`;
      text += v;
    }
    pos = r.at + r.len;
  }
  text += w.text.slice(pos);
  return { ...w, text, dynamic: unresolved, ...(unresolved ? {} : { refs: [] }) };
}

function substituteCommand(sc: SimpleCommand, b: Record<string, string>): SimpleCommand | string {
  const words: Word[] = [];
  for (const w of sc.words) {
    const r = substituteWord(w, b);
    if (typeof r === "string") return r;
    words.push(r);
  }
  const assignments: SimpleCommand["assignments"] = [];
  for (const a of sc.assignments) {
    const r = substituteWord(a.value, b);
    if (typeof r === "string") return r;
    assignments.push({ name: a.name, value: r });
  }
  const redirects: SimpleCommand["redirects"] = [];
  for (const rd of sc.redirects) {
    if (!rd.target) {
      redirects.push(rd);
      continue;
    }
    const r = substituteWord(rd.target, b);
    if (typeof r === "string") return r;
    redirects.push({ ...rd, target: r });
  }
  return { assignments, words, redirects };
}

const usesVar = (sc: SimpleCommand, names: Set<string>): boolean =>
  [
    ...sc.words,
    ...sc.assignments.map((a) => a.value),
    ...sc.redirects.flatMap((r) => (r.target ? [r.target] : [])),
  ].some((w) => w.refs?.some((r) => names.has(r.name)));

/**
 * Evaluates a list of simple commands, understanding the structure the parser flattened away:
 *  - `cd DIR` with a literal directory inside the sandbox. Because the parser does not keep `&&`/`||`/subshell
 *    structure, every later command is checked in EVERY directory it could be running in (the starting one plus
 *    each `cd` target so far). A command is allowed only if it is allowed in all of them.
 *  - `for NAME in WORDS; do …; done` with a static list (globs are expanded now): the body is checked once per
 *    value with `$NAME` replaced. `while`/`until`/`if`/`{ }` only group commands; their conditions are real commands
 *    that are checked like any other. `cd` inside a loop, `case`, `select`, `[[`, functions are still refused.
 * Everything else about each simple command is unchanged: this only decides WHICH commands are checked and in WHICH
 * working directory; the per-command analysis (flags, paths, secrets, network, approvals) is `evalSimple`.
 */
function evalList(p: Principal, cmds: SimpleCommand[], env: EvalEnv, depth: number): Decision {
  const a: ActionName = "shell:exec";
  const show = (sc: SimpleCommand) => sc.words.map((w) => w.text).join(" ");
  const frames: Frame[] = [];
  let cwds: string[] = [env.cwd ?? env.root];
  let pending: Decision | undefined;
  let last: Decision | undefined;
  let count = 0;
  const bad = (sc: SimpleCommand, reason: string, rule = "invariant: no control flow") =>
    deny(a, show(sc), reason, rule);

  const variants = (): Record<string, string>[] | undefined => {
    let acc: Record<string, string>[] = [{}];
    for (const f of frames) {
      if (f.kind !== "for") continue;
      const next: Record<string, string>[] = [];
      for (const b of acc) for (const v of f.values ?? []) next.push({ ...b, [f.name!]: v });
      acc = next;
      if (acc.length > MAX_VARIANTS) return undefined;
    }
    return acc;
  };

  for (const orig of cmds) {
    let sc = orig;
    let words = sc.words;
    // leading keywords of compound commands
    for (let guard = 0; guard < 8 && words.length; guard++) {
      const w0 = words[0]!;
      if (w0.dynamic || w0.quoted) break;
      const k = w0.text;
      if (k === "for") {
        if (sc.redirects.length || sc.assignments.length)
          return bad(sc, "a redirect on a for loop head is not supported");
        const nm = words[1];
        if (
          !nm ||
          nm.dynamic ||
          !/^[A-Za-z_][A-Za-z0-9_]*$/.test(nm.text) ||
          words[2]?.text !== "in" ||
          words[2]?.quoted
        )
          return bad(sc, "only `for NAME in WORD…` loops are supported");
        if (isDangerousEnvName(nm.text))
          return bad(sc, `loop variable ${nm.text} can redirect or hijack commands`, "invariant: environment");
        const values: string[] = [];
        for (const lw of words.slice(3)) {
          if (lw.dynamic)
            return bad(sc, `loop list item "${lw.text}" is not known statically`, "invariant: no expansion");
          const found = new Set<string>();
          for (const c of cwds) {
            const ex = expandGlobWord(lw.text, { ...env, cwd: c });
            if (!ex) return bad(sc, `loop glob "${lw.text}" matches too many files to check`);
            for (const x of ex) found.add(x);
          }
          values.push(...found);
          if (values.length > MAX_LOOP_VALUES)
            return bad(sc, `loop has more than ${MAX_LOOP_VALUES} items; split it up`);
        }
        frames.push({ kind: "for", name: nm.text, values });
        if (!variants()) return bad(sc, "nested loops expand to too many iterations to check");
        words = [];
        break;
      }
      if (k === "while" || k === "until" || k === "if") {
        frames.push({ kind: k === "if" ? "if" : "while" });
        words = words.slice(1);
        continue;
      }
      if (k === "{") {
        frames.push({ kind: "brace" });
        words = words.slice(1);
        continue;
      }
      if (k === "do" || k === "then" || k === "else" || k === "elif" || k === "!") {
        words = words.slice(1);
        continue;
      }
      if (k === "done" || k === "fi" || k === "}") {
        const top = frames.pop();
        const ok =
          k === "done"
            ? top?.kind === "for" || top?.kind === "while"
            : k === "fi"
              ? top?.kind === "if"
              : top?.kind === "brace";
        if (!ok) return bad(sc, `unbalanced "${k}"`);
        words = words.slice(1);
        continue;
      }
      break;
    }
    if (words !== sc.words) sc = { assignments: sc.assignments, words, redirects: sc.redirects };
    if (!sc.words.length && !sc.assignments.length && !sc.redirects.length) continue;

    // cd
    if (sc.words[0] && !sc.words[0].dynamic && sc.words[0].text === "cd") {
      if (frames.some((f) => f.kind === "for" || f.kind === "while"))
        return bad(sc, "cd inside a loop is not supported");
      if (sc.redirects.length || sc.assignments.length || sc.words.length !== 2)
        return bad(sc, "cd must have exactly one literal directory and no redirects");
      const t = sc.words[1]!;
      if (t.dynamic || t.glob || t.text.startsWith("-") || t.text.startsWith("~") || !t.text)
        return bad(sc, `cd target "${t.text}" is not a plain directory path`, "invariant: command");
      const next = new Set(cwds);
      for (const c of cwds) {
        const r = resolvePath(t.text, { ...env, cwd: c });
        if (r.problem || !r.inside)
          return bad(sc, `cd target "${t.text}" is outside the sandbox`, "invariant: command");
        const rd = evalPath(p, "read", r.real, env, false);
        if (rd.effect === "deny")
          return bad(sc, `cd target "${t.text}": ${rd.reason}`, rd.rule ?? "invariant: command");
        next.add(r.real);
      }
      if (next.size > MAX_CWDS) return bad(sc, "too many directory changes to check");
      cwds = [...next];
      count++;
      continue;
    }

    const names = new Set(frames.filter((f) => f.kind === "for").map((f) => f.name!));
    let subs: SimpleCommand[] = [sc];
    if (names.size && usesVar(sc, names)) {
      subs = [];
      for (const b of variants() ?? []) {
        const r = substituteCommand(sc, b);
        if (typeof r === "string") return bad(sc, r, "invariant: no expansion");
        subs.push(r);
      }
    }
    for (const c of cwds)
      for (const one of subs) {
        const d = evalSimple(p, one, { ...env, cwd: c }, depth);
        count++;
        if (d.effect === "deny") return d;
        if (d.effect === "needs-approval") pending ??= d;
        last = d;
      }
  }
  if (frames.length)
    return deny(a, cmds.map(show).join("; "), "unterminated loop, if or group", "invariant: no control flow");
  if (pending) return pending;
  if (last) return last;
  return allow(a, "(no command)", count ? "only directory changes" : "no command to run");
}

function evalShell(p: Principal, command: string, env: EvalEnv): Decision {
  const a: ActionName = "shell:exec";
  const parsed = parseShell(command);
  if (parsed.problems.length)
    return deny(a, command, `cannot analyse the command: ${parsed.problems[0]}`, "invariant: unanalysable shell");
  if (!parsed.commands.length) return deny(a, command, "empty command");
  const d = evalList(p, parsed.commands, env, 0);
  if (d.effect === "deny" || d.effect === "needs-approval") return { ...d, resource: command };
  return {
    ...d,
    resource: command,
    reason: parsed.commands.length > 1 ? `all ${parsed.commands.length} commands allowed` : d.reason,
  };
}

// ─────────────────────────────── public API ───────────────────────────────

/**
 * Evaluates one action by one principal. Default deny; an explicit deny wins; a classified action whose class the
 * role lists under `approval` returns `needs-approval` instead of allow.
 */
export function evaluate(principal: Principal, action: ActionName, resource: string, env: EvalEnv): Decision {
  try {
    switch (action) {
      case "tool:use":
        return evalTool(principal, resource);
      case "fs:read":
        return evalPath(principal, "read", resource, env);
      case "fs:write":
        return evalPath(principal, "write", resource, env);
      case "shell:exec":
        return evalShell(principal, resource, env);
      case "net:connect":
        return evalNet(principal, resource);
      case "secret:read":
        return evalSecret(principal, resource);
    }
  } catch (e) {
    return deny(action, resource, `policy evaluation failed closed: ${e instanceof Error ? e.message : String(e)}`);
  }
}

export interface ToolCall {
  tool_name: string;
  tool_input?: Record<string, unknown>;
}
export interface ToolDecision {
  effect: Effect;
  reason: string;
  rule?: string;
  approvalClass?: ApprovalClass;
  /** Short description of what was attempted (command, path, url, tool name). */
  resource: string;
  decisions: Decision[];
  /** Stable id of this exact action, used by approval grants. */
  fingerprint: string;
}

const str = (v: unknown): string => (typeof v === "string" ? v : "");

/** JSON with object keys sorted at every depth, so two different inputs can never share a representation (audit H4). */
export function canonicalJson(v: unknown): string {
  if (v === null || typeof v !== "object") return JSON.stringify(v) ?? "null";
  if (Array.isArray(v)) return `[${v.map((x) => canonicalJson(x === undefined ? null : x)).join(",")}]`;
  const o = v as Record<string, unknown>;
  return `{${Object.keys(o)
    .filter((k) => o[k] !== undefined)
    .sort()
    .map((k) => `${JSON.stringify(k)}:${canonicalJson(o[k])}`)
    .join(",")}}`;
}

function fingerprintOf(p: Principal, call: ToolCall): string {
  const sorted = canonicalJson(call.tool_input ?? {});
  return createHash("sha256").update(`${p.org}\n${call.tool_name}\n${sorted}`).digest("hex").slice(0, 24);
}

/** Maps a Claude Code tool call to the set of actions it performs and evaluates all of them. */
export function evaluateToolCall(principal: Principal, call: ToolCall, env: EvalEnv): ToolDecision {
  const input = call.tool_input ?? {};
  const name = call.tool_name;
  const ds: Decision[] = [evaluate(principal, "tool:use", name, env)];
  let resource = name;
  const pathOf = (...keys: string[]) => keys.map((k) => str(input[k])).find(Boolean) ?? "";
  try {
    switch (name) {
      case "Read":
      case "NotebookRead": {
        resource = pathOf("file_path", "notebook_path");
        ds.push(evaluate(principal, "fs:read", resource, env));
        break;
      }
      case "Grep":
      case "Glob": {
        const base = pathOf("path") || ".";
        resource = `${str(input.pattern)} in ${base}`.slice(0, 200);
        ds.push(evaluate(principal, "fs:read", base, env));
        if (name === "Glob") {
          const pat = str(input.pattern);
          const lead = pat.split(/[*?[{]/)[0] ?? "";
          if (isAbsolute(pat) || pat.split("/").includes(".."))
            ds.push(evaluate(principal, "fs:read", lead || pat, env));
        }
        break;
      }
      case "Write":
      case "Edit":
      case "MultiEdit":
      case "NotebookEdit": {
        resource = pathOf("file_path", "notebook_path");
        ds.push(evaluate(principal, "fs:write", resource, env));
        const content = [
          str(input.content),
          str(input.new_string),
          str(input.new_source),
          ...(Array.isArray(input.edits)
            ? (input.edits as { new_string?: unknown }[]).map((e) => str(e.new_string))
            : []),
        ].join("\n");
        if (looksLikeSecret(content))
          ds.push(deny("fs:write", resource, "the content to write looks like a secret", "invariant: secret content"));
        break;
      }
      case "Bash": {
        resource = str(input.command);
        ds.push(evaluate(principal, "shell:exec", resource, env));
        break;
      }
      case "WebFetch": {
        resource = str(input.url);
        if (!/^https?:\/\//i.test(resource)) ds.push(deny("net:connect", resource, "only http(s) URLs may be fetched"));
        else ds.push(evaluate(principal, "net:connect", resource, env));
        break;
      }
      default:
        if (name.startsWith("mcp__")) resource = `${name} ${JSON.stringify(input).slice(0, 160)}`;
    }
  } catch (e) {
    ds.push(deny("tool:use", name, `policy evaluation failed closed: ${e instanceof Error ? e.message : String(e)}`));
  }
  const firstDeny = ds.find((d) => d.effect === "deny");
  const firstNeeds = ds.find((d) => d.effect === "needs-approval");
  const decided = firstDeny ?? firstNeeds ?? ds[ds.length - 1]!;
  return {
    effect: decided.effect,
    reason: decided.reason,
    ...(decided.rule ? { rule: decided.rule } : {}),
    ...(decided.approvalClass ? { approvalClass: decided.approvalClass } : {}),
    resource,
    decisions: ds,
    fingerprint: fingerprintOf(principal, call),
  };
}

export { wildcardMatch };
