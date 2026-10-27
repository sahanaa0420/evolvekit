import { copyFileSync, existsSync, lstatSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import { spawnSync } from "node:child_process";
import { HARD_READ_DENY, SECRET_PATHS, matchPathGlob, type Org } from "@evolvekit/policy";
import { OrgError, ensureDir, paths } from "./layout.js";
import { dockerStatus } from "./orgs.js";

export type SandboxMode = "worktree" | "copy" | "empty" | "container";

export interface SandboxInfo {
  mode: Exclude<SandboxMode, "container">;
  dir: string;
  branch?: string;
  /** Files removed from the sandbox because the role may not read them. */
  pruned: string[];
}

const git = (cwd: string, args: string[]) =>
  spawnSync("git", args, { cwd, encoding: "utf8", timeout: 60_000, env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } });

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

export function createSandbox(root: string, org: Org, agentId: string, roleId: string): SandboxInfo {
  const mode = resolveMode(org);
  if (mode === "container") {
    const d = dockerStatus();
    throw new OrgError(
      d.available
        ? "container sandboxes are not implemented yet; use worktree or copy"
        : `container mode needs docker, which is unavailable here (${d.detail}). Use sandbox.mode: worktree or copy.`,
    );
  }
  const dir = join(paths(root, org.id).sandboxes, agentId);
  if (existsSync(dir)) throw new OrgError(`sandbox ${dir} already exists`);
  const repoRel = org.scope.repos[0] ?? ".";
  const repo = resolve(root, repoRel);
  if (repo !== resolve(root) && !repo.startsWith(resolve(root) + sep))
    throw new OrgError("scope.repos escapes the project");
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
  if (top.status !== 0) throw new OrgError(`${repo} is not a git repository; use sandbox.mode: copy`);
  if (resolve(top.stdout.trim()) !== repo)
    throw new OrgError(`${repo} is not the top of a git repository; point scope.repos at the repo root or use copy`);
  if (!isGitRepoWithCommit(repo))
    throw new OrgError("the repository has no commits yet; commit once or use sandbox.mode: copy");
  const branch = `evolvekit/org/${org.id}/${agentId}`;
  ensureDir(paths(root, org.id).sandboxes);
  const r = git(repo, ["worktree", "add", "-q", "-b", branch, dir, "HEAD"]);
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
  if (existsSync(join(dir, ".git"))) {
    git(repo, ["worktree", "remove", "--force", dir]);
    if (deleteBranch) git(repo, ["branch", "-D", `evolvekit/org/${org.id}/${agentId}`]);
  }
  rmSync(dir, { recursive: true, force: true });
  git(repo, ["worktree", "prune"]);
  mkdirSync(paths(root, org.id).sandboxes, { recursive: true });
}
