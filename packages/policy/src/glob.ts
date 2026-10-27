/** Minimal glob support: `**`, `*`, `?`, `[abc]`, `{a,b}`. Matching is on POSIX-style relative paths. */
const cache = new Map<string, RegExp>();

export function globToRegExp(glob: string): RegExp {
  const hit = cache.get(glob);
  if (hit) return hit;
  let re = "";
  let i = 0;
  let brace = 0;
  while (i < glob.length) {
    const c = glob[i]!;
    if (c === "*") {
      if (glob[i + 1] === "*") {
        i += 2;
        if (glob[i] === "/") {
          i++;
          re += "(?:.*/)?";
        } else re += ".*";
      } else {
        i++;
        re += "[^/]*";
      }
      continue;
    }
    if (c === "?") re += "[^/]";
    else if (c === "[") {
      const end = glob.indexOf("]", i + 2);
      if (end < 0) re += "\\[";
      else {
        let body = glob.slice(i + 1, end);
        if (body.startsWith("!")) body = "^" + body.slice(1);
        re += `[${body.replace(/\\/g, "\\\\")}]`;
        i = end;
      }
    } else if (c === "{") {
      brace++;
      re += "(?:";
    } else if (c === "}" && brace > 0) {
      brace--;
      re += ")";
    } else if (c === "," && brace > 0) re += "|";
    else re += c.replace(/[.+^$()|\\/]/g, "\\$&");
    i++;
  }
  const out = new RegExp(`^${re}$`, "s");
  cache.set(glob, out);
  return out;
}

export const hasGlobChars = (s: string): boolean => /[*?[\]{}]/.test(s);

/** Path glob match. A directory-style probe (`a/b/`) is also tried so `a/b/**` covers `a/b` itself. */
export function matchPathGlob(glob: string, rel: string): boolean {
  const re = globToRegExp(glob);
  return re.test(rel) || re.test(rel.endsWith("/") ? rel : rel + "/");
}

/** Wildcard match used for commands, hosts and tool names: `*` matches any run of characters, `?` one. */
export function wildcardMatch(pattern: string, text: string): boolean {
  const key = `w:${pattern}`;
  let re = cache.get(key);
  if (!re) {
    re = new RegExp(
      "^" +
        pattern
          .split("")
          .map((c) => (c === "*" ? ".*" : c === "?" ? "." : c.replace(/[.+^${}()|[\]\\/]/g, "\\$&")))
          .join("") +
        "$",
      "s",
    );
    cache.set(key, re);
  }
  return re.test(text);
}

export const anyWildcard = (patterns: readonly string[], text: string): string | undefined =>
  patterns.find((p) => wildcardMatch(p, text));
