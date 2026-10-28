/**
 * Command-specific flag knowledge for the shell evaluator (audit H2, H3, H5, H6, M1).
 *
 * An allowed program can be turned into a writer, a deleter or a code runner by a flag: `sort -o FILE`,
 * `find -fprint FILE`, `eslint --fix`, `rg --pre CMD`. The evaluator must therefore know, per command, which
 * flags (a) name an output file, (b) rewrite their input files in place, (c) run another program, (d) read the
 * environment. Anything listed here is checked as a write / denied; unknown commands keep the old behaviour.
 */
import type { Word } from "./shell.js";

interface OutSpec {
  /** Single-letter flags whose value is an output file (`-o FILE`, `-oFILE`, clustered `-uo FILE`). */
  short?: string;
  /** Single-letter flags of this command that take a value (so a cluster stops scanning at them). */
  shortArgs?: string;
  /** `--long FILE`, `--long=FILE`, and `--long.sub=FILE`. */
  long?: string[];
  /** Single-dash primaries (find) whose next word is a file. */
  primaries?: string[];
}

const OUTPUT: Record<string, OutSpec> = {
  sort: { short: "o", shortArgs: "koTtSY", long: ["--output"] },
  tree: { short: "o", shortArgs: "PILHToO", long: ["--output"] },
  eslint: { short: "o", shortArgs: "oc", long: ["--output-file", "--cache-location"] },
  curl: {
    short: "oDc",
    shortArgs: "oDcHdXuAemTFwxpbtrz",
    long: ["--output", "--dump-header", "--cookie-jar", "--trace", "--trace-ascii", "--stderr"],
  },
  wget: { short: "Ooa", shortArgs: "OoaPUiBeTt", long: ["--output-document", "--output-file", "--append-output"] },
  gcc: { short: "o", shortArgs: "oIDLlxJ" },
  "g++": { short: "o", shortArgs: "oIDLlxJ" },
  cc: { short: "o", shortArgs: "oIDLlxJ" },
  "c++": { short: "o", shortArgs: "oIDLlxJ" },
  clang: { short: "o", shortArgs: "oIDLlxJ" },
  "clang++": { short: "o", shortArgs: "oIDLlxJ" },
  rustc: { short: "o", shortArgs: "oLCl", long: ["--out-dir"] },
  find: { primaries: ["-fprint", "-fprint0", "-fprintf", "-fls"] },
  vitest: { long: ["--outputFile", "--output-file", "--coverage.reportsDirectory", "--cache.dir"] },
  jest: { long: ["--outputFile", "--output-file", "--coverageDirectory", "--cacheDirectory"] },
  pytest: {
    long: ["--junitxml", "--junit-xml", "--resultlog", "--html", "--report-log", "--basetemp", "--log-file"],
  },
  tsc: { long: ["--outFile", "--out", "--outDir", "--declarationDir", "--tsBuildInfoFile"] },
  mypy: {
    long: ["--junit-xml", "--cache-dir", "--html-report", "--txt-report", "--xml-report", "--linecount-report"],
  },
  ruff: { long: ["--output-file", "--cache-dir"] },
  black: { long: ["--output"] },
  phpunit: { long: ["--log-junit", "--coverage-html", "--coverage-clover"] },
  dd: {},
};

/** `git` subcommands that take `-o FILE` as an output. */
const GIT_OUT_SHORT = new Set(["archive", "format-patch"]);
const GIT_OUT_LONG = ["--output"];

/** If a flag in the list is present, the command rewrites its file arguments in place. */
const INPLACE: Record<string, string[]> = {
  prettier: ["--write", "-w"],
  eslint: ["--fix", "--fix-type"],
  ruff: ["--fix", "--fix-only", "--unsafe-fixes"],
  biome: ["--write", "--apply", "--apply-unsafe", "--fix"],
  stylelint: ["--fix"],
  gofmt: ["-w"],
  goimports: ["-w"],
  autopep8: ["-i", "--in-place"],
  "clang-format": ["-i"],
  shfmt: ["-w"],
};
/** Formatters that rewrite their files unless one of the listed "check only" flags is given. */
const INPLACE_UNLESS: Record<string, string[]> = {
  black: ["--check", "--diff", "--help", "--version"],
  isort: ["--check", "--check-only", "-c", "--diff", "--help", "--version"],
  rustfmt: ["--check", "--help", "--version"],
};

export interface FlagFindings {
  /** Output files named by flags (evaluated as writes). */
  writeTargets: string[];
  /** Every file argument is rewritten in place (evaluated as writes). */
  inplace: boolean;
  /** Deny reasons for flags that run another program or read the environment. */
  deny?: string;
}

function valuesOf(base: string, spec: OutSpec, t: string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < t.length; i++) {
    const x = t[i]!;
    for (const L of spec.long ?? []) {
      if (x === L) {
        if (t[i + 1] !== undefined) out.push(t[i + 1]!);
      } else if (x.startsWith(L + "=") || (x.startsWith(L + ".") && x.includes("="))) {
        out.push(x.slice(x.indexOf("=") + 1));
      }
    }
    for (const P of spec.primaries ?? []) if (x === P && t[i + 1] !== undefined) out.push(t[i + 1]!);
    if (spec.short && /^-[A-Za-z][^-]*$/.test(x) && !x.startsWith("--")) {
      for (let k = 1; k < x.length; k++) {
        const c = x[k]!;
        const takes = (spec.shortArgs ?? spec.short).includes(c);
        if (!takes) continue;
        const rest = x.slice(k + 1);
        if (spec.short.includes(c)) {
          if (rest) out.push(rest.replace(/^=/, ""));
          else if (t[i + 1] !== undefined) out.push(t[i + 1]!);
        }
        break; // the remainder of the token (or the next word) belongs to this flag
      }
    }
  }
  return out;
}

function gitSubOf(t: string[]): { sub: string; rest: string[] } {
  let k = 0;
  while (k < t.length) {
    const x = t[k]!;
    if (x === "-C" || x === "--git-dir" || x === "--work-tree" || x === "-c") k += 2;
    else if (x.startsWith("-")) k++;
    else break;
  }
  return { sub: t[k] ?? "", rest: t.slice(k + 1) };
}

const stripPath = (s: string): string => s.replace(/\/+$/, "");

/** Analyse the flags of one normalised command. `args` excludes the command name. */
export function analyzeFlags(base: string, args: Word[]): FlagFindings {
  const t = args.map((w) => w.text);
  const res: FlagFindings = { writeTargets: [], inplace: false };
  const spec = OUTPUT[base];
  if (spec) res.writeTargets.push(...valuesOf(base, spec, t));

  if (base === "git") {
    const g = gitSubOf(t);
    res.writeTargets.push(
      ...valuesOf(base, { long: GIT_OUT_LONG, ...(GIT_OUT_SHORT.has(g.sub) ? { short: "o" } : {}) }, g.rest),
    );
    if (g.sub === "bundle" && g.rest[0] === "create" && g.rest[1]) res.writeTargets.push(g.rest[1]);
    if (g.sub === "diff" || g.sub === "log" || g.sub === "show") {
      if (g.rest.some((x) => x === "--ext-diff" || x.startsWith("--extcmd")))
        res.deny = "git --ext-diff/--extcmd can run an external program";
    }
    if (["difftool", "mergetool", "filter-branch", "instaweb", "daemon", "web--browse", "send-email"].includes(g.sub))
      res.deny = `git ${g.sub} can run arbitrary programs`;
    if (g.sub === "bisect" && g.rest[0] === "run") res.deny = "git bisect run executes a command";
    if (g.sub === "rebase" && g.rest.some((x) => x === "-x" || x === "--exec" || x.startsWith("--exec=")))
      res.deny = "git rebase --exec runs a command";
    if (g.sub === "submodule" && g.rest.includes("foreach")) res.deny = "git submodule foreach runs a command";
    if (g.sub === "grep" && g.rest.some((x) => /^(-O.*|--open-files-in-pager.*)$/.test(x)))
      res.deny = "git grep -O/--open-files-in-pager runs a program";
  }

  if (base === "rg" || base === "ripgrep") {
    if (
      t.some(
        (x) => x === "--pre" || x.startsWith("--pre=") || x === "--hostname-bin" || x.startsWith("--hostname-bin="),
      )
    )
      res.deny = "rg --pre/--hostname-bin runs a program";
  }
  if (base === "sort" && t.some((x) => x === "--compress-program" || x.startsWith("--compress-program=")))
    res.deny = "sort --compress-program runs a program";

  // environment readers
  if (base === "jq" || base === "yq" || base === "gojq" || base === "jaq") {
    const all = t.join("\n");
    if (/(^|[^.\w$"'])(env|strenv)\b|\$ENV\b/.test(all))
      res.deny = `${base} can read the process environment (env / $ENV)`;
    else if (t.some((x) => x === "-f" || x === "--from-file" || x.startsWith("--from-file=") || x === "-L"))
      res.deny = `${base} -f/--from-file/-L loads program text that cannot be checked`;
    else if (/(^|[\s;|(])(import|include)\s+"/.test(all))
      res.deny = `${base} import/include loads program text that cannot be checked`;
  }
  if ((base === "awk" || base === "gawk" || base === "mawk") && t.some((x) => /\bENVIRON\b/.test(x)))
    res.deny = "awk ENVIRON reads the process environment";

  // in-place rewriters
  const inplaceFlags = INPLACE[base];
  if (inplaceFlags?.some((f) => t.some((x) => x === f || x.startsWith(f + "=")))) res.inplace = true;
  const unless = INPLACE_UNLESS[base];
  if (unless && !t.some((x) => unless.includes(x))) res.inplace = true;
  if (
    (base === "ruff" || base === "cargo") &&
    t[0] === (base === "ruff" ? "format" : "fmt") &&
    !t.some((x) => x === "--check" || x === "--diff")
  )
    res.inplace = true;
  if (base === "dd") for (const x of t) if (x.startsWith("of=")) res.writeTargets.push(x.slice(3));

  // archives and compressors
  if (base === "tar") {
    let writes = false;
    let extracting = false;
    for (let i = 0; i < t.length; i++) {
      const x = t[i]!;
      if (["-f", "--file", "-C", "--directory", "-I", "-T", "-X"].includes(x)) {
        i++;
        continue;
      }
      if (["--create", "--append", "--update"].includes(x)) writes = true;
      if (["--extract", "--get"].includes(x)) writes = extracting = true;
      const cluster = i === 0 && /^[A-Za-z]+$/.test(x) ? x : /^-[A-Za-z]+$/.test(x) ? x.slice(1) : "";
      if (/[cruxA]/.test(cluster)) writes = true;
      if (/x/.test(cluster)) extracting = true;
    }
    if (writes) {
      const f = t.findIndex((x) => x === "-f" || x === "--file");
      if (f >= 0 && t[f + 1]) res.writeTargets.push(t[f + 1]!);
      else if (/^-?[A-Za-z]*f[A-Za-z]*$/.test(t[0] ?? "") && t[1] && !t[1].startsWith("-"))
        res.writeTargets.push(t[1]!);
      for (const x of t) if (x.startsWith("--file=")) res.writeTargets.push(x.slice(7));
      if (extracting) {
        const c = t.findIndex((x) => x === "-C" || x === "--directory");
        res.writeTargets.push(c >= 0 && t[c + 1] ? t[c + 1]! : ".");
      }
    }
  }
  if (["gzip", "bzip2", "xz", "zstd", "lz4", "gunzip", "bunzip2", "unxz", "unzstd"].includes(base)) {
    const readOnly = t.some((x) => ["-c", "--stdout", "--to-stdout", "-t", "--test", "-l", "--list"].includes(x));
    if (!readOnly) res.inplace = true;
  }
  if (base === "unzip" && !t.some((x) => x === "-l" || x === "-p" || x === "-t" || x === "-Z")) {
    const d = t.findIndex((x) => x === "-d");
    res.writeTargets.push(d >= 0 && t[d + 1] ? t[d + 1]! : ".");
  }
  if (base === "zip" && t.find((x) => !x.startsWith("-"))) res.writeTargets.push(t.find((x) => !x.startsWith("-"))!);

  res.writeTargets = [...new Set(res.writeTargets.map((x) => x).filter((x) => x && x !== "-"))].map((x) =>
    x === "." ? x : stripPath(x),
  );
  return res;
}

/** The starting points of a `find` command (the words before the first primary or operator). */
export function findRoots(args: Word[]): string[] {
  const out: string[] = [];
  for (const w of args) {
    if (w.text.startsWith("-") && w.text !== "-") break;
    if (w.text === "(" || w.text === "!" || w.text === ")") break;
    out.push(w.text);
  }
  return out.length ? out : ["."];
}
