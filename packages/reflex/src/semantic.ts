/**
 * Semantic failure detection (Q3/Q4).
 *
 * Some hosts report success for commands that actually failed:
 *  - piped/compound shell commands (`npm test | tail` exits 0 with tail's status);
 *  - hosts whose Bash hook payload carries no exit status at all (Codex PostToolUse).
 * We therefore scan the *recorded, already-redacted* output for strong failure markers.
 * A semantic failure is always lower confidence than a host-reported one.
 */

/** Flattens a tool output (string, or {stdout, stderr, content,...}) into text. */
export function outputText(output: unknown): string {
  if (typeof output === "string") return output;
  if (!output || typeof output !== "object") return "";
  const o = output as Record<string, unknown>;
  const parts: string[] = [];
  for (const k of ["stdout", "stderr", "output", "content", "text", "message"]) {
    const v = o[k];
    if (typeof v === "string") parts.push(v);
  }
  return parts.join("\n");
}

/** True for pipelines and command lists where the final exit status may hide an earlier failure. */
export function isCompoundCommand(cmd: string): boolean {
  const c = cmd.replace(/(["'])(?:\\.|(?!\1).)*\1/g, "''"); // ignore quoted text
  return /(?<!\|)\|(?!\|)/.test(c) || /\|\|\s*(true|:|echo)\b/.test(c) || /;\s*\S/.test(c);
}

interface Marker {
  name: string;
  re: RegExp;
  /** Return false to veto (e.g. "0 failed"). */
  ok?: (m: RegExpExecArray) => boolean;
}

const nonZero = (m: RegExpExecArray) => Number(m[1]) > 0;

const MARKERS: Marker[] = [
  { name: "tap-fail", re: /^\s*# fail (\d+)\s*$/m, ok: nonZero },
  { name: "node-test-fail", re: /^\s*ℹ fail (\d+)\s*$/m, ok: nonZero },
  { name: "jest-failed", re: /^Tests:\s+(?:.*?,\s*)?(\d+) failed/m, ok: nonZero },
  { name: "pytest-failed", re: /=+ .*?\b(\d+) failed\b/m, ok: nonZero },
  { name: "go-fail", re: /^--- FAIL: /m },
  { name: "go-fail-pkg", re: /^FAIL\s+\S+/m },
  { name: "npm-err", re: /^npm (?:ERR!|error) /m },
  { name: "pnpm-err", re: /\bERR_PNPM_\w+|ELIFECYCLE/ },
  { name: "ts-error", re: /\berror TS\d+:/ },
  { name: "py-traceback", re: /^Traceback \(most recent call last\):/m },
  { name: "rust-error", re: /^error(?:\[E\d+\])?: /m },
  { name: "cmd-not-found", re: /\bcommand not found\b|: not found$/m },
  { name: "no-such-file", re: /\bNo such file or directory\b|\bENOENT\b/ },
  { name: "perm-denied", re: /\bPermission denied\b|\bEACCES\b/ },
  { name: "conn-refused", re: /\bECONNREFUSED\b/ },
  { name: "explicit-exit", re: /^Exit code:? ([1-9]\d*)\b/m },
  { name: "fatal", re: /^fatal: /m },
  { name: "generic-error-line", re: /^(?:Error|ERROR|error)[:!] \S/m },
  { name: "assertion", re: /^\s*(?:AssertionError|AssertionError \[ERR_ASSERTION\])/m },
];

export interface SemanticFailure {
  marker: string;
  /** A short, redaction-safe excerpt around the marker (already-redacted input only). */
  excerpt: string;
}

/** Scans output text. Returns the first strong marker, or undefined. */
export function detectSemanticFailure(text: string): SemanticFailure | undefined {
  if (!text) return undefined;
  for (const m of MARKERS) {
    const r = m.re.exec(text);
    if (!r || (m.ok && !m.ok(r))) continue;
    const start = Math.max(0, text.lastIndexOf("\n", r.index - 1) + 1);
    const excerpt = text
      .slice(start, start + 400)
      .split("\n")
      .slice(0, 4)
      .join("\n")
      .trim();
    return { marker: m.name, excerpt };
  }
  return undefined;
}

const READ_ONLY =
  /^\s*(?:cd [^;&|]+(?:&&|;)\s*)?(?:cat|grep|egrep|rg|head|tail|sed|awk|echo|printf|jq|wc|sort|find|ls|git (?:log|diff|show|blame))\b/;
const READ_ONLY_MARKERS = new Set(["no-such-file", "perm-denied", "cmd-not-found"]);

/**
 * Decides whether a *successful-looking* Bash result is really a failure.
 * Applies only when the exit status is untrustworthy: a compound command, or a host that reports none.
 * Read-only commands (cat/grep/…) are only flagged on short, single-error outputs, since their
 * output legitimately contains error text.
 */
export function semanticFailureFor(
  command: string | undefined,
  output: unknown,
  statusUnknown: boolean,
): SemanticFailure | undefined {
  if (!command) return undefined;
  if (!statusUnknown && !isCompoundCommand(command)) return undefined;
  const text = outputText(output);
  const f = detectSemanticFailure(text);
  if (!f) return undefined;
  if (READ_ONLY.test(command) && (!READ_ONLY_MARKERS.has(f.marker) || text.length > 400)) return undefined;
  return f;
}
