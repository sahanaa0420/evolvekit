/**
 * A deliberately conservative POSIX-shell reader. It does NOT execute or fully emulate a shell: it extracts every
 * simple command (including those inside `$(…)`, backticks, subshells and `bash -c '…'`), every redirect and every
 * word, and flags anything whose meaning cannot be known statically (variables, brace expansion, process
 * substitution, `eval`…). Callers treat every flag as a denial: unknown means no.
 */

export interface Word {
  text: string;
  /** Contains an expansion whose value is unknown (`$X`, `$(…)`, `` `…` ``, `$'…'`, brace list, `~user`). */
  dynamic: boolean;
  /** Contains an unquoted `* ? [` glob character. */
  glob: boolean;
  /** Some part of the word was quoted. */
  quoted: boolean;
  /** Plain `$NAME` / `${NAME}` references inside `text` (positions are offsets into `text`). Lets a `for` loop bind them. */
  refs?: VarRef[];
  /** Contains an expansion that is not a plain variable reference (`$(…)`, `$1`, `${x:-y}`, `~user`, brace list…). */
  opaque?: boolean;
}
export interface VarRef {
  at: number;
  len: number;
  name: string;
  /** The reference sits inside double quotes (so its value is not word-split or globbed). */
  dq: boolean;
}
export interface Redirect {
  op: string;
  target?: Word;
  /** `>&2`, `2>&1`, `<&-`: no file involved. */
  fdDup: boolean;
}
export interface SimpleCommand {
  assignments: { name: string; value: Word }[];
  words: Word[];
  redirects: Redirect[];
}
export interface ParsedShell {
  commands: SimpleCommand[];
  /** Constructs that cannot be analysed. Any entry means "deny". */
  problems: string[];
}

const MAX_DEPTH = 6;
const MAX_LEN = 20_000;
const NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
export const SHELL_KEYWORDS = new Set([
  "if",
  "then",
  "else",
  "elif",
  "fi",
  "while",
  "until",
  "do",
  "done",
  "for",
  "case",
  "esac",
  "select",
  "function",
  "coproc",
  "{",
  "}",
  "[[",
]);

interface WordBuilder {
  text: string;
  dynamic: boolean;
  glob: boolean;
  quoted: boolean;
  refs: VarRef[];
  opaque: boolean;
  assignName?: string;
  started: boolean;
}
const newWord = (): WordBuilder => ({
  text: "",
  dynamic: false,
  glob: false,
  quoted: false,
  refs: [],
  opaque: false,
  started: false,
});
const VAR_RE = /^(?:([A-Za-z_][A-Za-z0-9_]*)|\{([A-Za-z_][A-Za-z0-9_]*)\})/;
const emptyCmd = (): SimpleCommand => ({ assignments: [], words: [], redirects: [] });

/** Reads `$( … )` starting just after the opening parenthesis. */
function readParen(src: string, start: number): { inner: string; end: number } | undefined {
  let depth = 1;
  let i = start;
  while (i < src.length) {
    const c = src[i]!;
    if (c === "\\") i += 2;
    else if (c === "'") {
      const e = src.indexOf("'", i + 1);
      if (e < 0) return undefined;
      i = e + 1;
    } else if (c === '"') {
      i++;
      while (i < src.length && src[i] !== '"') {
        if (src[i] === "\\") i++;
        else if (src[i] === "$" && src[i + 1] === "(") {
          const sub = readParen(src, i + 2);
          if (!sub) return undefined;
          i = sub.end - 1;
        }
        i++;
      }
      i++;
    } else if (c === "(") {
      depth++;
      i++;
    } else if (c === ")") {
      depth--;
      if (depth === 0) return { inner: src.slice(start, i), end: i + 1 };
      i++;
    } else i++;
  }
  return undefined;
}

function readBacktick(src: string, start: number): { inner: string; end: number } | undefined {
  let i = start;
  let inner = "";
  while (i < src.length) {
    const c = src[i]!;
    if (c === "\\" && (src[i + 1] === "`" || src[i + 1] === "\\" || src[i + 1] === "$")) {
      inner += src[i + 1];
      i += 2;
    } else if (c === "`") return { inner, end: i + 1 };
    else {
      inner += c;
      i++;
    }
  }
  return undefined;
}

export function parseShell(src: string, depth = 0): ParsedShell {
  const out: ParsedShell = { commands: [], problems: [] };
  if (depth > MAX_DEPTH) {
    out.problems.push("command nesting too deep");
    return out;
  }
  if (src.length > MAX_LEN) {
    out.problems.push("command too long to analyse");
    return out;
  }
  if (src.includes("\0")) {
    out.problems.push("NUL byte in command");
    return out;
  }
  let cur = emptyCmd();
  let word: WordBuilder | undefined;
  let pending: Redirect | undefined;
  const heredocs: { delim: string; quoted: boolean; strip: boolean }[] = [];
  let i = 0;

  const merge = (inner: string): void => {
    const sub = parseShell(inner, depth + 1);
    out.commands.push(...sub.commands);
    out.problems.push(...sub.problems);
  };
  const w = (): WordBuilder => (word ??= newWord());
  const flushWord = (): void => {
    if (!word || !word.started) {
      word = undefined;
      return;
    }
    const b = word;
    word = undefined;
    const done: Word = {
      text: b.text,
      dynamic: b.dynamic,
      glob: b.glob,
      quoted: b.quoted,
      ...(b.refs.length ? { refs: b.refs } : {}),
      ...(b.opaque ? { opaque: true } : {}),
    };
    if (pending) {
      pending.target = done;
      if (pending.op === ">&" || pending.op === "<&") pending.fdDup = /^(\d+-?|-)$/.test(done.text);
      if (pending.op === "<<" || pending.op === "<<-")
        heredocs.push({ delim: done.text, quoted: done.quoted, strip: pending.op === "<<-" });
      cur.redirects.push(pending);
      pending = undefined;
    } else if (cur.words.length === 0 && b.assignName !== undefined) {
      cur.assignments.push({ name: b.assignName, value: { ...done, text: done.text.slice(b.assignName.length + 1) } });
    } else cur.words.push(done);
  };
  const endCommand = (): void => {
    flushWord();
    if (pending) {
      out.problems.push("redirect without a target");
      pending = undefined;
    }
    if (cur.words.length || cur.assignments.length || cur.redirects.length) out.commands.push(cur);
    cur = emptyCmd();
  };
  const redirect = (op: string, len: number): void => {
    // A bare number right before the operator is a file-descriptor prefix (`2>file`).
    if (word && !word.quoted && /^\d+$/.test(word.text) && !word.dynamic) word = undefined;
    else flushWord();
    pending = { op, fdDup: false };
    i += len;
  };

  while (i < src.length) {
    const c = src[i]!;
    if (c === "\\") {
      if (src[i + 1] === "\n") {
        i += 2;
        continue;
      }
      const b = w();
      b.started = true;
      b.quoted = true;
      b.text += src[i + 1] ?? "";
      i += 2;
      continue;
    }
    if (c === "'") {
      const e = src.indexOf("'", i + 1);
      const b = w();
      b.started = true;
      b.quoted = true;
      if (e < 0) {
        out.problems.push("unterminated single quote");
        break;
      }
      b.text += src.slice(i + 1, e);
      i = e + 1;
      continue;
    }
    if (c === '"') {
      const b = w();
      b.started = true;
      b.quoted = true;
      i++;
      let closed = false;
      while (i < src.length) {
        const d = src[i]!;
        if (d === '"') {
          closed = true;
          i++;
          break;
        }
        if (d === "\\") {
          const n = src[i + 1] ?? "";
          if ('$`"\\'.includes(n)) b.text += n;
          else if (n !== "\n") b.text += "\\" + n;
          i += 2;
          continue;
        }
        if (d === "$" && src[i + 1] === "(") {
          if (src[i + 2] === "(") {
            out.problems.push("arithmetic expansion");
            break;
          }
          const sub = readParen(src, i + 2);
          if (!sub) {
            out.problems.push("unterminated command substitution");
            break;
          }
          merge(sub.inner);
          b.dynamic = true;
          b.opaque = true;
          b.text += "$(…)";
          i = sub.end;
          continue;
        }
        if (d === "`") {
          const sub = readBacktick(src, i + 1);
          if (!sub) {
            out.problems.push("unterminated backtick");
            break;
          }
          merge(sub.inner);
          b.dynamic = true;
          b.opaque = true;
          b.text += "`…`";
          i = sub.end;
          continue;
        }
        if (d === "$") {
          const m = VAR_RE.exec(src.slice(i + 1, i + 90));
          if (m) {
            const len = 1 + m[0].length;
            b.refs.push({ at: b.text.length, len, name: (m[1] ?? m[2])!, dq: true });
            b.text += src.slice(i, i + len);
            b.dynamic = true;
            i += len;
            continue;
          }
          if (src[i + 1] === "?") {
            // `$?` is only the last exit status (0-255): it cannot name a file, a host or a command.
            b.text += "$?";
            i += 2;
            continue;
          }
          if (/[{0-9?$!@#*-]/.test(src[i + 1] ?? "")) {
            b.dynamic = true;
            b.opaque = true;
            b.opaque = true;
          }
        }
        b.text += d;
        i++;
      }
      if (!closed) {
        out.problems.push("unterminated double quote");
        break;
      }
      continue;
    }
    if (c === "`") {
      const sub = readBacktick(src, i + 1);
      const b = w();
      b.started = true;
      if (!sub) {
        out.problems.push("unterminated backtick");
        break;
      }
      merge(sub.inner);
      b.dynamic = true;
      b.opaque = true;
      b.text += "`…`";
      i = sub.end;
      continue;
    }
    if (c === "$") {
      const n = src[i + 1] ?? "";
      const b = w();
      b.started = true;
      if (n === "(") {
        if (src[i + 2] === "(") {
          out.problems.push("arithmetic expansion");
          break;
        }
        const sub = readParen(src, i + 2);
        if (!sub) {
          out.problems.push("unterminated command substitution");
          break;
        }
        merge(sub.inner);
        b.dynamic = true;
        b.opaque = true;
        b.text += "$(…)";
        i = sub.end;
        continue;
      }
      if (n === "'" || n === '"') {
        b.dynamic = true;
        b.opaque = true;
        b.text += "$";
        i++;
        continue;
      }
      const vm = VAR_RE.exec(src.slice(i + 1, i + 90));
      if (vm) {
        const len = 1 + vm[0].length;
        b.refs.push({ at: b.text.length, len, name: (vm[1] ?? vm[2])!, dq: false });
        b.text += src.slice(i, i + len);
        b.dynamic = true;
        i += len;
        continue;
      }
      if (n === "{") {
        const e = src.indexOf("}", i + 2);
        b.dynamic = true;
        b.opaque = true;
        b.text += e < 0 ? src.slice(i) : src.slice(i, e + 1);
        i = e < 0 ? src.length : e + 1;
        continue;
      }
      if (n === "?") {
        b.text += "$?";
        i += 2;
        continue;
      }
      b.text += "$";
      if (/[A-Za-z_0-9?$!@#*-]/.test(n)) {
        b.dynamic = true;
        b.opaque = true;
      }
      i++;
      continue;
    }
    if ((c === "<" || c === ">") && src[i + 1] === "(") {
      out.problems.push("process substitution");
      break;
    }
    if (c === " " || c === "\t" || c === "\r") {
      flushWord();
      i++;
      continue;
    }
    if (c === "\n") {
      endCommand();
      i++;
      // Consume here-document bodies that began on the line we just ended.
      while (heredocs.length) {
        const h = heredocs.shift()!;
        let body = "";
        let found = false;
        while (i < src.length) {
          let e = src.indexOf("\n", i);
          if (e < 0) e = src.length;
          let line = src.slice(i, e);
          i = Math.min(e + 1, src.length);
          if (h.strip) line = line.replace(/^\t+/, "");
          if (line === h.delim) {
            found = true;
            break;
          }
          body += line + "\n";
        }
        if (!found) out.problems.push("unterminated here-document");
        if (!h.quoted) scanText(body);
      }
      continue;
    }
    if (c === "#" && !word) {
      const e = src.indexOf("\n", i);
      i = e < 0 ? src.length : e;
      continue;
    }
    if (c === ";" || c === "|" || c === "&" || c === "(" || c === ")") {
      if (c === "&" && src[i + 1] === ">") {
        const op = src[i + 2] === ">" ? "&>>" : "&>";
        redirect(op, op.length);
        continue;
      }
      if (c === "(" && (cur.words.length || cur.assignments.length))
        out.problems.push("function definition or array syntax");
      endCommand();
      if ((c === ";" || c === "|" || c === "&") && src[i + 1] === c) i++;
      else if (c === "|" && src[i + 1] === "&") i++;
      i++;
      continue;
    }
    if (c === "<" || c === ">") {
      const three = src.slice(i, i + 3);
      const two = src.slice(i, i + 2);
      if (three === "<<<") redirect("<<<", 3);
      else if (three === "<<-") redirect("<<-", 3);
      else if (two === "<<") redirect("<<", 2);
      else if (two === ">>") redirect(">>", 2);
      else if (two === ">&") redirect(">&", 2);
      else if (two === "<&") redirect("<&", 2);
      else if (two === ">|") redirect(">|", 2);
      else if (two === "<>") redirect("<>", 2);
      else redirect(c, 1);
      continue;
    }
    // ordinary character
    const b = w();
    b.started = true;
    if (
      c === "=" &&
      b.assignName === undefined &&
      !b.quoted &&
      NAME_RE.test(b.text) &&
      cur.words.length === 0 &&
      !pending
    )
      b.assignName = b.text;
    if (c === "*" || c === "?" || c === "[") b.glob = true;
    if (c === "{" && /[,]|\.\./.test(src.slice(i, src.indexOf("}", i) < 0 ? i : src.indexOf("}", i)))) {
      b.dynamic = true;
      b.opaque = true;
    }
    if (c === "~" && b.text === "" && !/[/\s;&|)]|^$/.test(src[i + 1] ?? "")) {
      b.dynamic = true; // ~user
      b.opaque = true;
    }
    b.text += c;
    i++;
  }
  endCommand();
  return out;

  /** Finds `$(…)` and backticks inside a here-document body and analyses them as commands. */
  function scanText(body: string): void {
    for (let k = 0; k < body.length; k++) {
      if (body[k] === "\\") k++;
      else if (body[k] === "$" && body[k + 1] === "(") {
        const sub = readParen(body, k + 2);
        if (!sub) {
          out.problems.push("unterminated substitution in here-document");
          return;
        }
        merge(sub.inner);
        k = sub.end - 1;
      } else if (body[k] === "`") {
        const sub = readBacktick(body, k + 1);
        if (!sub) {
          out.problems.push("unterminated backtick in here-document");
          return;
        }
        merge(sub.inner);
        k = sub.end - 1;
      }
    }
  }
}

// ───────────────────────────── normalisation ─────────────────────────────

const SHELLS = new Set(["sh", "bash", "zsh", "dash", "ksh", "ash", "fish"]);
export const HARD_DENY_COMMANDS = new Set([
  "eval",
  "source",
  ".",
  "xargs",
  "sudo",
  "su",
  "doas",
  "cd",
  "pushd",
  "popd",
  "alias",
  "unalias",
  "trap",
  "watch",
  "parallel",
  "busybox",
  "at",
  "batch",
  "crontab",
  "systemd-run",
  "chroot",
  "unshare",
  "nsenter",
  "bwrap",
  "setpriv",
  "capsh",
  "mount",
  "umount",
  "script",
  "disown",
  "setsid",
  "coproc",
  "enable",
  "builtin-eval",
  "declare-eval",
]);
const DANGEROUS_ENV =
  /^(PATH|IFS|ENV|BASH_ENV|SHELLOPTS|BASHOPTS|PS4|PROMPT_COMMAND|CDPATH|GLOBIGNORE|HOME|SHELL|LD_.*|DYLD_.*|NODE_OPTIONS|NODE_PATH|PYTHON.*|PERL5?LIB|PERL5OPT|RUBY.*|GIT_.*|BASH_.*|npm_config_.*|NPM_CONFIG_.*|XDG_.*|EDITOR|VISUAL|PAGER)$/;
export const isDangerousEnvName = (n: string): boolean => DANGEROUS_ENV.test(n);

export interface Normalized {
  name: string;
  args: Word[];
  /** Commands that came from `bash -c '…'` (evaluated in addition to / instead of the wrapper). */
  extras: SimpleCommand[];
  problems: string[];
  /** Environment assignments from `env A=b cmd` wrappers. */
  envAssignments: { name: string; value: Word }[];
}

/** Strips wrapper commands (`env`, `command`, `time`, `nohup`, `timeout`, `nice`, `exec`) and unwraps `sh -c`. */
export function normalize(cmd: SimpleCommand, depth = 0): Normalized {
  const res: Normalized = { name: "", args: [], extras: [], problems: [], envAssignments: [] };
  let words = cmd.words;
  for (let guard = 0; guard < 16 && words.length; guard++) {
    const first = words[0]!;
    if (first.dynamic) {
      res.problems.push("command name is not statically known");
      return res;
    }
    const name = first.text.replace(/^\\+/, "");
    const rest = words.slice(1);
    if (name === "env") {
      let k = 0;
      while (k < rest.length) {
        const t = rest[k]!.text;
        if (t === "-i" || t === "-" || t === "--ignore-environment") k++;
        else if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(t)) {
          res.envAssignments.push({
            name: t.slice(0, t.indexOf("=")),
            value: { ...rest[k]!, text: t.slice(t.indexOf("=") + 1) },
          });
          k++;
        } else if (t.startsWith("-")) {
          res.problems.push(`env option ${t} is not supported`);
          return res;
        } else break;
      }
      words = rest.slice(k);
      if (!words.length) {
        res.name = "env";
        return res;
      }
      continue;
    }
    if (name === "command") {
      const t = rest[0]?.text;
      if (t === "-v" || t === "-V") {
        res.name = "command";
        res.args = rest;
        return res;
      }
      words = t === "-p" ? rest.slice(1) : rest;
      continue;
    }
    if (name === "builtin" || name === "nohup" || name === "time" || name === "exec") {
      let r = rest;
      if (name === "time" && r[0]?.text === "-p") r = r.slice(1);
      if (name === "exec" && r[0]?.text.startsWith("-")) {
        res.problems.push("exec option is not supported");
        return res;
      }
      words = r;
      continue;
    }
    if (name === "nice") {
      words = rest[0]?.text === "-n" ? rest.slice(2) : rest[0]?.text.startsWith("-") ? rest.slice(1) : rest;
      continue;
    }
    if (name === "timeout") {
      let k = 0;
      while (k < rest.length && rest[k]!.text.startsWith("-"))
        k += rest[k]!.text === "-s" || rest[k]!.text === "-k" ? 2 : 1;
      words = rest.slice(k + 1);
      continue;
    }
    if (SHELLS.has(name) || SHELLS.has(name.split("/").pop() ?? "")) {
      const ci = rest.findIndex((x) => /^-[A-Za-z]*c[A-Za-z]*$/.test(x.text));
      const script = ci >= 0 ? rest[ci + 1] : undefined;
      if (!script) {
        res.problems.push(`${name} without -c would run an opaque script`);
        return res;
      }
      if (script.dynamic) {
        res.problems.push(`${name} -c script is not statically known`);
        return res;
      }
      const inner = parseShell(script.text, depth + 1);
      res.problems.push(...inner.problems);
      res.extras.push(...inner.commands);
      res.name = ""; // the wrapper itself is transparent
      return res;
    }
    res.name = name;
    res.args = rest;
    return res;
  }
  return res;
}
