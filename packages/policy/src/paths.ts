import { lstatSync, readdirSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, normalize, relative, sep } from "node:path";
import { globToRegExp, hasGlobChars } from "./glob.js";

export interface FsLike {
  realpath(p: string): string;
  isSymlink(p: string): boolean;
  readdir(p: string): string[];
}
export const nodeFs: FsLike = {
  realpath: (p) => realpathSync(p),
  isSymlink: (p) => {
    try {
      return lstatSync(p).isSymbolicLink();
    } catch {
      return false;
    }
  },
  readdir: (p) => readdirSync(p),
};

export interface PathEnv {
  /** Sandbox root (the agent's working directory). */
  root: string;
  /** Directory relative paths resolve against (defaults to root). */
  cwd?: string;
  home?: string;
  fs?: FsLike;
  /**
   * The filesystem ignores case (default: macOS and Windows), so `.GIT/hooks` IS `.git/hooks`. Deny rules
   * (protected paths, secrets, role denies) are then matched case-folded; allow rules never are.
   */
  caseInsensitive?: boolean;
}

export const caseInsensitiveByDefault = process.platform === "darwin" || process.platform === "win32";

export interface Resolved {
  /** Lexically normalised absolute path (`..` removed, symlinks NOT followed). */
  lexical: string;
  /** Absolute path with every existing symlink followed. */
  real: string;
  inside: boolean;
  /** POSIX path of `real` relative to the real root ("" for the root itself). Only meaningful if `inside`. */
  rel: string;
  /** Same for the lexical path relative to the lexical root. */
  relLexical: string;
  /** Set when the path cannot be trusted (dangling symlink, unreadable component). */
  problem?: string;
}

const posix = (p: string): string => (sep === "/" ? p : p.split(sep).join("/"));

/** Resolve the longest existing ancestor with realpath, then append the not-yet-existing tail. */
function realish(p: string, fs: FsLike): { real: string; problem?: string } {
  let cur = p;
  const tail: string[] = [];
  for (let i = 0; i < 4096; i++) {
    try {
      const r = fs.realpath(cur);
      return { real: tail.length ? join(r, ...tail.reverse()) : r };
    } catch {
      if (fs.isSymlink(cur)) return { real: p, problem: "dangling or unresolvable symlink" };
      const parent = dirname(cur);
      if (parent === cur) return { real: p };
      tail.push(cur.slice(parent.length).replace(/^[/\\]+/, ""));
      cur = parent;
    }
  }
  return { real: p, problem: "path too deep" };
}

export function resolvePath(raw: string, env: PathEnv): Resolved {
  const fs = env.fs ?? nodeFs;
  const home = env.home ?? homedir();
  let p = raw;
  if (p === "~" || p.startsWith("~/")) p = join(home, p.slice(1));
  const cwd = env.cwd ?? env.root;
  const lexical = normalize(isAbsolute(p) ? p : join(cwd, p));
  const lexRoot = normalize(env.root);
  const { real, problem } = realish(lexical, fs);
  const realRoot = realish(lexRoot, fs).real;
  const within = (path: string, root: string) =>
    path === root || path.startsWith(root.endsWith(sep) ? root : root + sep);
  // The root may be given through a symlink (macOS: /var -> /private/var); a path written with the root's real
  // form is lexically inside too. `cd` hands later commands its real target, so both forms occur.
  const lexBase = within(lexical, lexRoot) ? lexRoot : within(lexical, realRoot) ? realRoot : undefined;
  const inside = within(real, realRoot) && lexBase !== undefined;
  const out: Resolved = {
    lexical,
    real,
    inside,
    rel: inside ? posix(relative(realRoot, real)) : "",
    relLexical: lexBase !== undefined ? posix(relative(lexBase, lexical)) : "",
  };
  if (problem) out.problem = problem;
  return out;
}

/** Expand a shell glob word against the file system. Returns undefined if it would be too broad. */
export function expandGlobWord(word: string, env: PathEnv, cap = 400): string[] | undefined {
  if (!hasGlobChars(word)) return [word];
  const fs = env.fs ?? nodeFs;
  const abs = isAbsolute(word);
  const segs = word.split("/").filter((s, i) => s !== "" || i === 0);
  let current: string[] = [abs ? "/" : ""];
  const base = (c: string) => (c === "" ? (env.cwd ?? env.root) : c);
  for (let i = abs ? 1 : 0; i < segs.length; i++) {
    const seg = segs[i]!;
    const next: string[] = [];
    for (const c of current) {
      if (!hasGlobChars(seg)) {
        next.push(c === "" ? seg : c === "/" ? "/" + seg : c + "/" + seg);
      } else {
        let names: string[];
        try {
          // `c` is relative to the command's cwd (not the process cwd) unless it is absolute
          names = fs.readdir(c === "" || isAbsolute(c) ? base(c) : join(env.cwd ?? env.root, c));
        } catch {
          continue;
        }
        const re = globToRegExp(seg === "**" ? "*" : seg);
        for (const n of names) {
          if (!re.test(n)) continue;
          next.push(c === "" ? n : c === "/" ? "/" + n : c + "/" + n);
          if (next.length > cap) return undefined;
        }
      }
    }
    current = next;
    if (!current.length) break;
  }
  return current.length ? current : [word];
}
