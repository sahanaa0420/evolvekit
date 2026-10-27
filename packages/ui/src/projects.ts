import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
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
