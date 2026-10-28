import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { AGENTLEARN_DIR } from "@evolvekit/protocol";
import { findRoot } from "@evolvekit/store";

export interface ProjectInfo {
  id: string;
  name: string;
  root: string;
  initialized: boolean;
  /** Where the UI learned about it: --project flag, auto-detected from the working directory, or added in the UI. */
  source: "flag" | "cwd" | "added";
}

export const projectId = (root: string): string =>
  createHash("sha256").update(resolve(root)).digest("hex").slice(0, 10);

/** Local list of projects the user added in the UI. Lives in EVOLVEKIT_HOME or ~/.evolvekit; never contains secrets. */
export function registryPath(): string {
  return join(process.env["EVOLVEKIT_HOME"] ?? join(homedir(), ".evolvekit"), "projects.json");
}

export function readRegistry(file = registryPath()): string[] {
  try {
    const j = JSON.parse(readFileSync(file, "utf8")) as { projects?: unknown };
    return Array.isArray(j.projects) ? j.projects.filter((p): p is string => typeof p === "string") : [];
  } catch {
    return [];
  }
}

export function writeRegistry(paths: string[], file = registryPath()): void {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify({ projects: [...new Set(paths)] }, null, 2) + "\n");
}

export class ProjectSet {
  private flags = new Map<string, "flag" | "cwd">();
  constructor(
    flagRoots: string[],
    cwd: string | undefined,
    private readonly file: string = registryPath(),
  ) {
    // The project you are standing in comes first (it is what the picker selects by default).
    if (cwd) {
      // A cwd that is inside an initialised project selects that project; otherwise the cwd itself is offered for onboarding.
      const found = findRoot(cwd);
      this.flags.set(found ?? resolve(cwd), "cwd");
    }
    for (const p of flagRoots) {
      const root = this.normalise(p);
      if (!this.flags.has(root)) this.flags.set(root, "flag");
    }
  }

  /** `--project` may point at the project root or at its `.agentlearn` directory. */
  private normalise(p: string): string {
    const abs = resolve(p);
    return basename(abs) === AGENTLEARN_DIR ? dirname(abs) : (findRoot(abs) ?? abs);
  }

  list(): ProjectInfo[] {
    const all = new Map<string, ProjectInfo["source"]>(this.flags);
    for (const p of readRegistry(this.file)) if (!all.has(p)) all.set(p, "added");
    return [...all].map(([root, source]) => ({
      id: projectId(root),
      name: basename(root) || root,
      root,
      initialized: existsSync(join(root, AGENTLEARN_DIR, "manifest.json")),
      source,
    }));
  }

  get(id: string): ProjectInfo | undefined {
    return this.list().find((p) => p.id === id);
  }

  add(path: string): ProjectInfo {
    if (!isAbsolute(path)) throw new Error("Give an absolute path (e.g. /home/you/my-repo).");
    if (!existsSync(path) || !statSync(path).isDirectory()) throw new Error(`Not a directory: ${path}`);
    const root = this.normalise(path);
    writeRegistry([...readRegistry(this.file), root], this.file);
    return this.list().find((p) => p.root === root)!;
  }

  /** Forgets a project in the UI. Never touches the project's files. */
  remove(id: string): boolean {
    const p = this.get(id);
    if (!p) return false;
    writeRegistry(
      readRegistry(this.file).filter((r) => r !== p.root),
      this.file,
    );
    return true;
  }
}

// ── folder browser (so nobody has to type an absolute path) ────────────────────────────────────────────

export interface FolderEntry {
  name: string;
  path: string;
  isGit: boolean;
  hasProject: boolean;
}
export interface FolderListing {
  path: string;
  parent: string | null;
  home: string;
  isGit: boolean;
  hasProject: boolean;
  entries: FolderEntry[];
  /** Entries beyond the cap are not listed; say so instead of silently hiding them. */
  truncated: boolean;
}

const MAX_ENTRIES = 300;
const isGitDir = (d: string): boolean => existsSync(join(d, ".git"));
const hasProjectDir = (d: string): boolean => existsSync(join(d, AGENTLEARN_DIR, "manifest.json"));

/** Lists the sub-folders of `path` (default: your home folder). Folders only: file names and contents are never read. */
export function browseDir(path?: string): FolderListing {
  const home = homedir();
  const dir = resolve(path && path.length > 0 ? path : home);
  if (!isAbsolute(dir)) throw new Error("Give an absolute folder path.");
  let st;
  try {
    st = statSync(dir);
  } catch {
    throw new Error(`That folder does not exist: ${dir}`);
  }
  if (!st.isDirectory()) throw new Error(`Not a folder: ${dir}`);
  let names: string[];
  try {
    names = readdirSync(dir, { withFileTypes: true })
      .filter((d) => (d.isDirectory() || d.isSymbolicLink()) && !d.name.startsWith("."))
      .map((d) => d.name)
      .sort((a, b) => a.localeCompare(b));
  } catch {
    throw new Error(`Cannot open ${dir}: permission denied. Pick another folder.`);
  }
  const entries: FolderEntry[] = [];
  for (const name of names) {
    const full = join(dir, name);
    try {
      if (!statSync(full).isDirectory()) continue;
    } catch {
      continue;
    }
    entries.push({ name, path: full, isGit: isGitDir(full), hasProject: hasProjectDir(full) });
    if (entries.length >= MAX_ENTRIES) break;
  }
  const parent = dirname(dir);
  return {
    path: dir,
    parent: parent === dir ? null : parent,
    home,
    isGit: isGitDir(dir),
    hasProject: hasProjectDir(dir),
    entries,
    truncated: names.length > entries.length,
  };
}

/**
 * A brand-new project folder for someone who has none: an empty git repository with one commit (agents need a commit
 * to branch from). Refuses to touch an existing folder.
 */
export function createProjectFolder(parent: string, name: string): string {
  const n = name.trim();
  if (!/^[A-Za-z0-9][A-Za-z0-9._ -]{0,63}$/.test(n))
    throw new Error("Use letters, digits, dots, dashes or spaces for the folder name (max 64).");
  if (!isAbsolute(parent) || !existsSync(parent) || !statSync(parent).isDirectory())
    throw new Error("Pick an existing folder to create it in.");
  const dir = join(resolve(parent), n);
  if (existsSync(dir)) throw new Error(`${dir} already exists. Pick it from the list, or choose another name.`);
  mkdirSync(dir);
  writeFileSync(join(dir, "README.md"), `# ${n}\n\nCreated by EvolveKit as a starting point.\n`);
  const run = (args: string[]) =>
    spawnSync("git", ["-c", "user.name=EvolveKit", "-c", "user.email=evolvekit@localhost", ...args], {
      cwd: dir,
      encoding: "utf8",
      timeout: 30_000,
    });
  const steps = [
    ["init", "-q"],
    ["add", "-A"],
    ["commit", "-q", "-m", "Initial commit"],
  ];
  for (const a of steps) {
    const r = run(a);
    if (r.status !== 0)
      throw new Error(`git ${a[0]} failed: ${(r.stderr || r.error?.message || "").trim()}. Is git installed?`);
  }
  return dir;
}
