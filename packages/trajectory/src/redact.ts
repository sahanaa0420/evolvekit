import ignore, { type Ignore } from "ignore";
import { readFileSync, existsSync } from "node:fs";
import { basename, join, isAbsolute, normalize, relative } from "node:path";
import { IGNORE_FILE } from "@evolvekit/protocol";

export interface SecretRule {
  name: string;
  pattern: RegExp;
  /** Replace only this capture group (1-based) instead of the whole match. */
  group?: number;
}

/** Conservative secret patterns. Order matters: specific before generic. */
export const DEFAULT_RULES: SecretRule[] = [
  { name: "private-key", pattern: /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g },
  { name: "anthropic-key", pattern: /\bsk-ant-[A-Za-z0-9_-]{20,}/g },
  { name: "openai-key", pattern: /\bsk-(?:proj-)?[A-Za-z0-9_-]{20,}/g },
  { name: "github-token", pattern: /\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{40,})/g },
  { name: "aws-access-key", pattern: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g },
  { name: "slack-token", pattern: /\bxox[abpors]-[A-Za-z0-9-]{10,}/g },
  { name: "stripe-key", pattern: /\b(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{16,}/g },
  { name: "npm-token", pattern: /\bnpm_[A-Za-z0-9]{36}\b/g },
  { name: "gitlab-token", pattern: /\bglpat-[A-Za-z0-9_-]{20,}/g },
  { name: "huggingface-token", pattern: /\bhf_[A-Za-z0-9]{30,}/g },
  { name: "google-api-key", pattern: /\bAIza[0-9A-Za-z_-]{35}\b/g },
  { name: "jwt", pattern: /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g },
  { name: "sendgrid-key", pattern: /\bSG\.[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}/g },
  { name: "twilio-key", pattern: /\b(?:SK|AC)[0-9a-f]{32}\b/g },
  // `curl -u user:pass`, `--user user:pass`, `--proxy-user user:pass`
  {
    name: "cli-credentials",
    pattern: /((?:^|\s)(?:-u|--user|--proxy-user)(?:\s+|=)["']?[^\s:"']+:)([^\s"']+)/g,
    group: 2,
  },
  // A bare AWS secret access key: exactly 40 base64 characters of mixed case with a digit (not a hex hash).
  {
    name: "aws-secret-key",
    pattern:
      /(?<![A-Za-z0-9/+=_.-])(?=[A-Za-z0-9/+]*[A-Z])(?=[A-Za-z0-9/+]*[a-z])(?=[A-Za-z0-9/+]*[0-9])[A-Za-z0-9/+]{40}(?![A-Za-z0-9/+=_.-])/g,
  },
  { name: "bearer", pattern: /\b(Bearer\s+)([A-Za-z0-9._~+/=-]{16,})/gi, group: 2 },
  { name: "basic-auth", pattern: /\b(Basic\s+)([A-Za-z0-9+/]{12,}={0,2})/g, group: 2 },
  { name: "url-credentials", pattern: /\b([a-z][a-z0-9+.-]*:\/\/[^\s:/@]+:)([^\s@/]+)(@)/gi, group: 2 },
  // Quoted values run to the closing quote, so "correct horse battery staple" is redacted whole.
  {
    name: "secret-assignment",
    pattern:
      /\b([A-Z0-9_-]*(?:SECRET|TOKEN|PASSWORD|PASSWD|API_?KEY|PRIVATE_KEY|ACCESS_KEY|CLIENT_SECRET)[A-Z0-9_-]*["']?\s*[=:]\s*")(?!\[REDACTED)([^"\n]{6,})(")/gi,
    group: 2,
  },
  {
    name: "secret-assignment",
    pattern:
      /\b([A-Z0-9_-]*(?:SECRET|TOKEN|PASSWORD|PASSWD|API_?KEY|PRIVATE_KEY|ACCESS_KEY|CLIENT_SECRET)[A-Z0-9_-]*["']?\s*[=:]\s*')(?!\[REDACTED)([^'\n]{6,})(')/gi,
    group: 2,
  },
  {
    name: "secret-assignment",
    pattern:
      /\b([A-Z0-9_-]*(?:SECRET|TOKEN|PASSWORD|PASSWD|API_?KEY|PRIVATE_KEY|ACCESS_KEY|CLIENT_SECRET)[A-Z0-9_-]*["']?\s*[=:]\s*["']?)(?!\[REDACTED)([^\s"',}]{6,})/gi,
    group: 2,
  },
];

/** Always excluded, inside or outside the project. */
export const SENSITIVE_PATHS = [
  ".env",
  ".env.*",
  "*.pem",
  "*.key",
  "*.p12",
  "*.pfx",
  "id_rsa*",
  "id_ed25519*",
  "id_ecdsa*",
  ".npmrc",
  ".pypirc",
  ".netrc",
  ".git-credentials",
  ".aws/",
  ".ssh/",
  ".gnupg/",
  ".docker/config.json",
  ".kube/config",
  ".agentlearn/",
];

/** Keys whose values are always secret, regardless of format. */
const SECRET_KEY =
  /^(password|passwd|secret|client_secret|api_?key|access_?token|refresh_?token|auth_?token|private_?key|token)$/i;

/** Keys that could carry model reasoning; dropped wherever they appear. */
const REASONING_KEY = /^(thinking|reasoning|reasoning_content|chain_of_thought|redacted_thinking)$/i;

export interface RedactionReport {
  rule: string;
  count: number;
}

export interface RedactorOptions {
  rules?: SecretRule[];
  /** Strings longer than this are truncated (bytes approximated by chars). */
  maxFieldChars?: number;
  /** Project root, used to resolve `.agentlearnignore`. */
  root?: string;
  /** Extra ignore patterns (gitignore syntax). */
  ignorePatterns?: string[];
}

export class Redactor {
  private readonly rules: SecretRule[];
  private readonly maxFieldChars: number;
  private readonly ig: Ignore;
  private readonly root: string | undefined;

  constructor(opts: RedactorOptions = {}) {
    this.rules = opts.rules ?? DEFAULT_RULES;
    this.maxFieldChars = opts.maxFieldChars ?? 8_000;
    this.root = opts.root;
    this.ig = ignore();
    // Always-ignored sensitive files.
    this.ig.add(SENSITIVE_PATHS);
    if (opts.root) {
      const f = join(opts.root, IGNORE_FILE);
      if (existsSync(f)) this.ig.add(readFileSync(f, "utf8"));
    }
    if (opts.ignorePatterns) this.ig.add(opts.ignorePatterns);
  }

  /** True if the path is excluded by `.agentlearnignore` (or defaults). */
  isIgnoredPath(p: string): boolean {
    try {
      return this.isIgnoredPathUnsafe(p);
    } catch {
      return false; // `ignore` throws on unusual inputs; never drop the event
    }
  }

  /** True if a shell command mentions an ignored path (e.g. `cat .env`). */
  commandTouchesIgnored(cmd: string): boolean {
    return cmd
      .split(/[\s;|&<>()'"`=]+/)
      .filter((t) => t && !t.startsWith("-"))
      .some((t) => this.isIgnoredPath(t) || /(^|\/)\.(aws|ssh|gnupg)\//.test(t));
  }

  private isIgnoredPathUnsafe(p: string): boolean {
    p = p.replace(/^~\//, "/~/");
    let rel = normalize(p).replace(/^\.\//, "");
    if (isAbsolute(p)) {
      rel = this.root ? relative(this.root, p) : p.replace(/^\/+/, "");
      // Outside the project: still protect well-known sensitive files by name.
      if (!this.root || rel.startsWith("..")) return this.ig.ignores(basename(p));
    }
    if (!rel || rel === "." || rel.startsWith("..")) return this.ig.ignores(basename(p));
    return this.ig.ignores(rel);
  }

  redactString(s: string, report: Map<string, number>): string {
    let out = s;
    for (const rule of this.rules) {
      out = out.replace(rule.pattern, (...m: unknown[]) => {
        report.set(rule.name, (report.get(rule.name) ?? 0) + 1);
        if (rule.group === undefined) return `[REDACTED:${rule.name}]`;
        const groups = m.slice(1, -2) as (string | undefined)[];
        return groups.map((g, i) => (i + 1 === rule.group ? `[REDACTED:${rule.name}]` : (g ?? ""))).join("");
      });
    }
    if (out.length > this.maxFieldChars) {
      report.set("truncated", (report.get("truncated") ?? 0) + 1);
      out = out.slice(0, this.maxFieldChars) + `…[truncated ${out.length - this.maxFieldChars} chars]`;
    }
    return out;
  }

  /** Deep-redacts any JSON-like value. Never mutates the input. */
  redactValue<T>(v: T, report: Map<string, number> = new Map()): T {
    const walk = (x: unknown): unknown => {
      if (typeof x === "string") return this.redactString(x, report);
      if (Array.isArray(x)) return x.map(walk);
      if (x && typeof x === "object") {
        const o: Record<string, unknown> = {};
        for (const [k, val] of Object.entries(x)) {
          if (REASONING_KEY.test(k)) {
            report.set("reasoning-dropped", (report.get("reasoning-dropped") ?? 0) + 1);
            continue;
          }
          if (SECRET_KEY.test(k) && typeof val === "string" && val.length > 0 && !val.startsWith("[REDACTED")) {
            report.set("secret-key", (report.get("secret-key") ?? 0) + 1);
            o[k] = "[REDACTED:secret-key]";
            continue;
          }
          o[k] = walk(val);
        }
        return o;
      }
      return x;
    };
    return walk(v) as T;
  }

  static toReport(m: Map<string, number>): RedactionReport[] {
    return [...m.entries()].map(([rule, count]) => ({ rule, count }));
  }
}

/**
 * Collects candidate file paths from a tool payload: keys such as file_path, path, filePath, notebook_path,
 * target_file, filename, file, dir, directory, cwd (and arrays of them). Erring towards more paths only means more
 * `.agentlearnignore` matches, never fewer.
 */
const PATH_KEY =
  /^(file_?path|filepath|path|paths|notebook_path|target_file|target_path|filename|file|files|dir|directory|cwd|source|destination)$/i;
export function pathsIn(v: unknown): string[] {
  const out: string[] = [];
  const walk = (x: unknown, depth: number): void => {
    if (depth > 4 || !x || typeof x !== "object") return;
    for (const [k, val] of Object.entries(x)) {
      if (typeof val === "string" && PATH_KEY.test(k)) out.push(val);
      else if (Array.isArray(val) && PATH_KEY.test(k))
        out.push(...val.filter((p): p is string => typeof p === "string"));
      else walk(val, depth + 1);
    }
  };
  walk(v, 0);
  return out;
}
