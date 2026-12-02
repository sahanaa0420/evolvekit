import {
  closeSync,
  constants,
  copyFileSync,
  existsSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readSync,
  realpathSync,
  rmSync,
} from "node:fs";
import { createHash } from "node:crypto";
import { join, relative, resolve, sep } from "node:path";
import { spawnSync } from "node:child_process";
import { HARD_READ_DENY, SECRET_PATHS, matchPathGlob, type Org } from "@evolvekit/policy";
import { OrgError, ensureDir, paths } from "./layout.js";
import { dockerStatus } from "./orgs.js";

export type SandboxMode = "worktree" | "clone" | "copy" | "empty" | "container";

export interface SandboxInfo {
  /** `clone` = a self-contained git clone (used with kernel isolation: the main repo's .git is never mounted). */
  mode: Exclude<SandboxMode, "container">;
  dir: string;
  branch?: string;
  /** Files removed from the sandbox because the role may not read them. */
  pruned: string[];
}

const git = (cwd: string, args: string[]) =>
  spawnSync("git", args, {
    cwd,
    encoding: "utf8",
    timeout: 60_000,
    maxBuffer: 64 * 1024 * 1024, // `ls-tree -r` of a large repository is several MB
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
  });

export function isGitRepoWithCommit(dir: string): boolean {
  return git(dir, ["rev-parse", "--verify", "-q", "HEAD"]).status === 0;
}

/** `auto` picks the sandbox the org type calls for. `container` is only honoured when docker is present. */
export function resolveMode(org: Org): SandboxMode {
  const m = org.sandbox.mode;
  if (m !== "auto") return m;
  switch (org.type) {
    case "engineering":
      return "worktree";
    case "marketing":
      return "empty";
    default:
      return "copy";
  }
}

const COPY_SKIP = new Set([".git", ".agentlearn", "node_modules"]);

function walk(dir: string, base: string, visit: (rel: string) => void): void {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.name === ".git") continue;
    const abs = join(dir, e.name);
    const rel = relative(base, abs).split(sep).join("/");
    if (e.isDirectory()) walk(abs, base, visit);
    else visit(rel);
  }
}

/** Globs that must not exist inside this role's sandbox. */
export function prunePatterns(org: Org, roleId: string): string[] {
  const role = org.roles.find((r) => r.id === roleId);
  if (!role) throw new OrgError(`org ${org.id} has no role "${roleId}"`);
  const p = role.policy;
  const secretsOpen = p.secrets.allow.length > 0;
  return [
    ".agentlearn/**",
    ...HARD_READ_DENY.filter(
      (g) => g !== ".mcp.json" && g !== ".claude/settings*" && g !== ".git/config" && g !== ".git/**/config",
    ),
    ...(secretsOpen ? [] : SECRET_PATHS),
    ...p.files.read.deny,
  ];
}

export function pruneSandbox(dir: string, patterns: string[], worktree: boolean): string[] {
  const hit: string[] = [];
  walk(dir, dir, (rel) => {
    if (patterns.some((g) => matchPathGlob(g, rel))) hit.push(rel);
  });
  if (worktree && hit.length) {
    for (let i = 0; i < hit.length; i += 200)
      git(dir, ["update-index", "--skip-worktree", "--", ...hit.slice(i, i + 200)]);
  }
  for (const rel of hit) rmSync(join(dir, rel), { force: true });
  return hit;
}

export interface SandboxOptions {
  /** Kernel isolation will be applied: git work happens in a standalone clone instead of a linked worktree. */
  isolated?: boolean;
  /** Start from this ref instead of HEAD (task handoff). */
  base?: string;
}

export function createSandbox(
  root: string,
  org: Org,
  agentId: string,
  roleId: string,
  opts: SandboxOptions = {},
): SandboxInfo {
  let mode = resolveMode(org);
  if (mode === "container") {
    const d = dockerStatus();
    throw new OrgError(
      `sandbox.mode: container (docker/podman) is not implemented${d.available ? "" : " and docker is not available here"}. ` +
        `For real containment set sandbox.isolation: bwrap (kernel namespaces) with mode worktree, copy or empty.`,
    );
  }
  if (mode === "worktree" && opts.isolated) mode = "clone";
  const dir = join(paths(root, org.id).sandboxes, agentId);
  if (existsSync(dir)) throw new OrgError(`sandbox ${dir} already exists`);
  const repoRel = org.scope.repos[0] ?? ".";
  const repo = resolve(root, repoRel);
  if (repo !== resolve(root) && !repo.startsWith(resolve(root) + sep))
    throw new OrgError("scope.repos escapes the project");
  // …and not through a symlink either (a link inside the project to another repository).
  if (existsSync(repo)) {
    const realRepo = realpathSync(repo);
    const realRoot = realpathSync(root);
    if (realRepo !== realRoot && !realRepo.startsWith(realRoot + sep))
      throw new OrgError("scope.repos escapes the project (through a symlink)");
  }
  const patterns = prunePatterns(org, roleId);

  if (mode === "empty") {
    ensureDir(dir);
    return { mode, dir, pruned: [] };
  }
  if (mode === "copy") {
    ensureDir(paths(root, org.id).sandboxes);
    copyTree(repo, dir, repo);
    return { mode, dir, pruned: pruneSandbox(dir, patterns, false) };
  }
  // worktree
  const top = git(repo, ["rev-parse", "--show-toplevel"]);
  if (top.status !== 0)
    throw new OrgError(
      `${repo} is not a git repository, so agents cannot get a branch of it. Either run \`git init && git add -A && git commit -m init\` there, or give agents a plain copy instead: \`evolve org create … --sandbox copy\` (or set sandbox.mode: copy in org.yaml, or Settings → Sandbox in the UI).`,
    );
  // git prints the real path; the project path may go through a symlink (macOS: /var -> /private/var)
  if (realpathSync(top.stdout.trim()) !== realpathSync(repo))
    throw new OrgError(`${repo} is not the top of a git repository; point scope.repos at the repo root or use copy`);
  if (!isGitRepoWithCommit(repo))
    throw new OrgError(
      "the repository has no commits yet: make one commit (`git add -A && git commit -m init`), or use sandbox.mode: copy",
    );
  const branch = `evolvekit/org/${org.id}/${agentId}`;
  const base = opts.base ?? "HEAD";
  ensureDir(paths(root, org.id).sandboxes);
  if (mode === "clone") {
    const c = git(root, ["-c", "protocol.file.allow=always", "clone", "-q", "--no-hardlinks", "--no-tags", repo, dir]);
    if (c.status !== 0) throw new OrgError(`git clone failed: ${c.stderr.trim().split("\n")[0]}`);
    // No way back to the real repository from inside: the branch is brought home with `evolve org collect`.
    git(dir, ["remote", "remove", "origin"]);
    if (base !== "HEAD") {
      const f = git(dir, ["fetch", "-q", repo, `${base}:refs/heads/evk-base`]);
      if (f.status !== 0) throw new OrgError(`cannot start from ${base}: ${f.stderr.trim().split("\n")[0]}`);
    }
    const b = git(dir, ["checkout", "-q", "-b", branch, base === "HEAD" ? "HEAD" : "evk-base"]);
    if (b.status !== 0) throw new OrgError(`git checkout failed: ${b.stderr.trim().split("\n")[0]}`);
    if (base !== "HEAD") git(dir, ["branch", "-q", "-D", "evk-base"]);
    return { mode, dir, branch, pruned: pruneSandbox(dir, patterns, true) };
  }
  const r = git(repo, ["worktree", "add", "-q", "-b", branch, dir, base]);
  if (r.status !== 0) throw new OrgError(`git worktree add failed: ${r.stderr.trim().split("\n")[0]}`);
  return { mode, dir, branch, pruned: pruneSandbox(dir, patterns, true) };
}

/** Recursive copy with the sandbox exclusions. (Not `cpSync`: the destination lives inside the source.) */
function copyTree(src: string, dst: string, base: string): void {
  mkdirSync(dst, { recursive: true });
  for (const name of readdirSync(src)) {
    const from = join(src, name);
    const rel = relative(base, from).split(sep).join("/");
    if (COPY_SKIP.has(rel.split("/")[0]!)) continue;
    if (rel === ".claude/settings.local.json") continue;
    const st = lstatSync(from);
    // Symlinks are never copied: a link could point outside the sandbox.
    if (st.isSymbolicLink()) continue;
    if (st.isDirectory()) copyTree(from, join(dst, name), base);
    else if (st.isFile()) copyFileSync(from, join(dst, name));
  }
}

/** Removes the working copy. The git branch (the agent's work) is kept unless `deleteBranch`. */
export function removeSandbox(root: string, org: Org, agentId: string, deleteBranch = false): void {
  const dir = join(paths(root, org.id).sandboxes, agentId);
  const repo = resolve(root, org.scope.repos[0] ?? ".");
  if (existsSync(join(dir, ".git")) && lstatSync(join(dir, ".git")).isFile()) {
    git(repo, ["worktree", "remove", "--force", dir]);
    if (deleteBranch) git(repo, ["branch", "-D", `evolvekit/org/${org.id}/${agentId}`]);
  }
  rmSync(dir, { recursive: true, force: true });
  git(repo, ["worktree", "prune"]);
  mkdirSync(paths(root, org.id).sandboxes, { recursive: true });
}

/**
 * Reads a regular file without following symlinks or blocking on FIFOs, checking type and size on the SAME open
 * descriptor that is read (a running agent cannot swap the path in between). undefined = not a regular file.
 */
function readRegularCapped(path: string, cap: number): Buffer | "too-big" | undefined {
  let fd: number;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch {
    return undefined;
  }
  try {
    const st = fstatSync(fd);
    if (!st.isFile()) return undefined;
    if (st.size > cap) return "too-big";
    const buf = Buffer.alloc(st.size);
    let off = 0;
    while (off < st.size) {
      const n = readSync(fd, buf, off, st.size - off, off);
      if (n === 0) break;
      off += n;
    }
    return buf.subarray(0, off);
  } finally {
    closeSync(fd);
  }
}

/**
 * Files in the sandbox that differ from the collected branch (new or changed, not yet committed).
 * Git is NEVER run inside the sandbox: the agent controls a clone's .git/config (core.fsmonitor, hooks…), and
 * running git there on the host would execute it. The branch's tree is read from the trusted repository and
 * compared by git blob hash computed here. Symlinks are skipped (never followed); the walk is capped.
 */
export function uncommittedFiles(
  repo: string,
  branch: string,
  dir: string,
  cap = 20_000,
  byteBudget = 256 * 1024 * 1024,
): string[] {
  const tree = new Map<string, string>();
  for (const e of git(repo, ["ls-tree", "-r", "-z", branch]).stdout.split("\0")) {
    const m = /^\d+ blob ([0-9a-f]+)\t(.+)$/s.exec(e);
    if (m) tree.set(m[2]!, m[1]!);
  }
  const out: string[] = [];
  let seen = 0;
  let hashed = 0;
  let overBudget = false;
  const visit = (d: string): void => {
    let ents;
    try {
      ents = readdirSync(d, { withFileTypes: true });
    } catch {
      // The agent made it unreadable: report it rather than fail the whole collect.
      out.push(`${relative(dir, d).split(sep).join("/")}/ (unreadable)`);
      return;
    }
    for (const ent of ents) {
      if (ent.name === ".git" || ++seen > cap) continue;
      const abs = join(d, ent.name);
      if (ent.isDirectory()) visit(abs);
      else if (ent.isFile()) {
        const rel = relative(dir, abs).split(sep).join("/");
        if (hashed >= byteBudget) {
          // Over the hashing budget: new files can still be told apart cheaply; changed ones cannot (fail closed).
          if (!tree.has(rel)) out.push(rel);
          else overBudget = true;
          continue;
        }
        const buf = readRegularCapped(abs, 50 * 1024 * 1024);
        if (buf !== undefined && buf !== "too-big") hashed += buf.length;
        if (buf === undefined) continue; // swapped for a link, FIFO or device since the listing: skip
        const sha =
          buf === "too-big" ? "" : createHash("sha1").update(`blob ${buf.length}\0`).update(buf).digest("hex");
        if (tree.get(rel) !== sha) out.push(rel);
      }
    }
  };
  visit(dir);
  out.sort();
  if (overBudget || seen > cap) out.push("(not all files were checked: over the hashing budget; inspect the sandbox)");
  return out;
}

/** Brings a clone-sandbox branch home as an ordinary local branch (a fetch: nothing from the clone is executed). */
export function collectBranch(
  root: string,
  org: Org,
  agentId: string,
): { branch: string; head: string; ahead: number; uncommitted: string[] } {
  const dir = join(paths(root, org.id).sandboxes, agentId);
  const branch = `evolvekit/org/${org.id}/${agentId}`;
  const repo = resolve(root, org.scope.repos[0] ?? ".");
  if (!existsSync(join(dir, ".git"))) throw new OrgError(`No sandbox for ${agentId} (already cleaned?)`);
  if (!lstatSync(join(dir, ".git")).isFile()) {
    const f = git(repo, ["-c", "protocol.file.allow=always", "fetch", "-q", "--no-tags", dir, `+${branch}:${branch}`]);
    if (f.status !== 0) throw new OrgError(`collect failed: ${f.stderr.trim().split("\n")[0]}`);
  }
  const ahead = Number(git(repo, ["rev-list", "--count", `HEAD..${branch}`]).stdout.trim()) || 0;
  return {
    branch,
    head: git(repo, ["rev-parse", branch]).stdout.trim(),
    ahead,
    uncommitted: uncommittedFiles(repo, branch, dir),
  };
}

// ── leftover branches ─────────────────────────────────────────────────────────────────────────────────

export interface OrgBranch {
  /** Full branch name, `evolvekit/org/<org>/<agent>`. */
  name: string;
  agent: string;
  /** Every commit on it is already in the repository's current HEAD: deleting it loses nothing. */
  merged: boolean;
  /** Commits that exist only on this branch. */
  ahead: number;
  /** Still checked out in a live worktree (an agent may be using it). */
  checkedOut: boolean;
}

/** The `evolvekit/org/<org>/*` branches in the org's repository, with whether deleting each would lose work. */
export function listOrgBranches(root: string, org: Org): OrgBranch[] {
  const repo = resolve(root, org.scope.repos[0] ?? ".");
  if (!existsSync(repo) || git(repo, ["rev-parse", "--git-dir"]).status !== 0) return [];
  const prefix = `evolvekit/org/${org.id}/`;
  const refs = git(repo, ["for-each-ref", "--format=%(refname:short)", `refs/heads/${prefix}`]);
  if (refs.status !== 0) return [];
  const wt = git(repo, ["worktree", "list", "--porcelain"]).stdout;
  const checked = new Set(
    wt
      .split("\n")
      .filter((l) => l.startsWith("branch "))
      .map((l) => l.slice("branch refs/heads/".length)),
  );
  const hasHead = isGitRepoWithCommit(repo);
  return refs.stdout
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l.startsWith(prefix))
    .map((name) => {
      const ahead = hasHead ? Number(git(repo, ["rev-list", "--count", `HEAD..${name}`]).stdout.trim()) || 0 : 1;
      return {
        name,
        agent: name.slice(prefix.length),
        merged: hasHead && ahead === 0,
        ahead,
        checkedOut: checked.has(name),
      };
    });
}

/**
 * Deletes leftover agent branches. By default only branches whose commits are already in HEAD (nothing is lost);
 * `includeUnmerged` also deletes branches that hold work nobody has merged. Branches of running agents and branches
 * checked out in a live worktree are never touched.
 */
export function cleanOrgBranches(
  root: string,
  org: Org,
  opts: { includeUnmerged?: boolean; busyAgents?: string[]; dryRun?: boolean } = {},
): { deleted: string[]; kept: { name: string; reason: string }[] } {
  const repo = resolve(root, org.scope.repos[0] ?? ".");
  const busy = new Set(opts.busyAgents ?? []);
  const deleted: string[] = [];
  const kept: { name: string; reason: string }[] = [];
  for (const b of listOrgBranches(root, org)) {
    if (busy.has(b.agent)) kept.push({ name: b.name, reason: "its agent is still running" });
    else if (b.checkedOut) kept.push({ name: b.name, reason: "it is checked out in a working copy" });
    else if (!b.merged && !opts.includeUnmerged)
      kept.push({ name: b.name, reason: `${b.ahead} commit(s) exist only here (not merged)` });
    else if (opts.dryRun) deleted.push(b.name);
    else if (git(repo, ["branch", "-D", b.name]).status === 0) deleted.push(b.name);
    else kept.push({ name: b.name, reason: "git refused to delete it" });
  }
  return { deleted, kept };
}
