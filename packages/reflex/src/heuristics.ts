import { SCHEMA_VERSION, type Lesson } from "@evolvekit/protocol";
import { fingerprint, type TrajectoryEvent } from "@evolvekit/trajectory";

export const GENERATOR = "evolvekit-reflex@0.1.0";

interface ToolCallInput {
  command?: string;
  file_path?: string;
  path?: string;
}
interface ToolResultData {
  toolName: string;
  toolCallId?: string;
  ok: boolean;
  error?: string;
  output?: unknown;
}

/** A failed or successful tool use with its originating call joined in. */
export interface ToolUse {
  call?: TrajectoryEvent;
  result: TrajectoryEvent;
  toolName: string;
  ok: boolean;
  /** Human-readable action, e.g. the Bash command. */
  action: string;
  /** Coarse grouping key: "Bash:pnpm test", "Edit:src/a.ts". */
  family: string;
  error?: string;
  index: number;
}

export function errorSignature(err: string | undefined): string {
  const lines = (err ?? "")
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l && !/^Exit code \d+$/.test(l));
  const line =
    lines.find((l) => /(error|ERR!|fatal|exception|not a function|not found|cannot|denied|refused)/i.test(l)) ??
    lines[0] ??
    (err ?? "").trim();
  return line
    .replace(/\/[\w./-]+/g, "<path>")
    .replace(/\b\d+(\.\d+)*\b/g, "<n>")
    .slice(0, 120);
}

function commandFamily(cmd: string): string {
  const toks = cmd
    .trim()
    .replace(/^(cd \S+ && )+/, "")
    .split(/\s+/)
    .filter((t) => !/^\w+=/.test(t));
  const [a, b] = toks;
  if (!a) return "";
  // "pnpm test", "npm run build", "git commit", "pytest"
  if (
    [
      "npm",
      "pnpm",
      "yarn",
      "bun",
      "npx",
      "git",
      "cargo",
      "go",
      "uv",
      "pip",
      "make",
      "docker",
      "python",
      "python3",
      "node",
    ].includes(a) &&
    b
  )
    return b === "run" && toks[2] ? `${a} run ${toks[2]}` : `${a} ${b}`;
  return a;
}

const PACKAGE_MANAGERS = new Set(["npm", "pnpm", "yarn", "bun"]);

/**
 * Intent: what the action is trying to do, independent of which runner does it.
 * "npm install" and "pnpm install" share intent "pm install".
 */
export function intentOf(u: Pick<ToolUse, "family" | "toolName">): string {
  const m = /^Bash:(\S+) (.+)$/.exec(u.family);
  if (m && PACKAGE_MANAGERS.has(m[1]!)) return `Bash:pm ${m[2]!.replace(/^run /, "")}`;
  return u.family;
}

const tokens = (s: string) => new Set(s.split(/\s+/).filter(Boolean));

/** Jaccard similarity of whitespace tokens. */
export function similarity(a: string, b: string): number {
  const A = tokens(a);
  const B = tokens(b);
  const inter = [...A].filter((t) => B.has(t)).length;
  return inter / (A.size + B.size - inter || 1);
}

/** A success "fixes" a failure if it has the same intent and either swaps the package manager or is a close variant. */
export function isFixFor(f: ToolUse, s: ToolUse): boolean {
  if (intentOf(s) !== intentOf(f)) return false;
  if (intentOf(f).startsWith("Bash:pm ") && f.family !== s.family) return true; // npm install → pnpm install
  return similarity(f.action, s.action) >= 0.5;
}

/** Joins tool.result events to their tool.call by toolCallId within each session. */
export function toolUses(events: TrajectoryEvent[]): ToolUse[] {
  const calls = new Map<string, TrajectoryEvent>();
  const out: ToolUse[] = [];
  events.forEach((e, index) => {
    const d = e.data as { toolCallId?: string };
    if (e.type === "tool.call" && d.toolCallId) calls.set(`${e.sessionId}:${d.toolCallId}`, e);
    if (e.type !== "tool.result") return;
    const r = e.data as unknown as ToolResultData;
    const call = r.toolCallId ? calls.get(`${e.sessionId}:${r.toolCallId}`) : undefined;
    const input = (call?.data as { input?: ToolCallInput } | undefined)?.input ?? {};
    const filePath = input.file_path ?? input.path;
    const action = input.command ?? (filePath ? `${r.toolName} ${filePath}` : r.toolName);
    const family = input.command ? `${r.toolName}:${commandFamily(input.command)}` : `${r.toolName}:${filePath ?? ""}`;
    out.push({
      ...(call ? { call } : {}),
      result: e,
      toolName: r.toolName,
      ok: r.ok,
      action,
      family,
      ...(r.error ? { error: r.error } : {}),
      index,
    });
  });
  return out;
}

function lesson(
  heuristic: string,
  key: string,
  parts: Pick<Lesson, "title" | "body" | "confidence" | "scope"> & { trigger?: string },
  evidence: TrajectoryEvent[],
  now: Date,
): Lesson {
  const fp = fingerprint(heuristic, key);
  const iso = now.toISOString();
  return {
    schemaVersion: SCHEMA_VERSION,
    kind: "lesson",
    id: `les_${fp}`,
    fingerprint: fp,
    title: parts.title.slice(0, 200),
    body: parts.body,
    ...(parts.trigger ? { trigger: parts.trigger } : {}),
    tier: "learned",
    scope: parts.scope,
    provenance: {
      source: `reflex.heuristic:${heuristic}`,
      generator: GENERATOR,
      host: evidence[0]?.host.name,
      sessionIds: [...new Set(evidence.map((e) => e.sessionId))],
      evidence: [...new Set(evidence.map((e) => e.id))],
      createdAt: iso,
    },
    confidence: Math.round(parts.confidence * 100) / 100,
    trust: "untrusted",
    privacy: "private",
    validation: { status: "candidate" },
    decay: { halfLifeDays: 30, lastReinforcedAt: iso, reinforcements: 0 },
  };
}

const short = (s: string, n = 100) => (s.length > n ? s.slice(0, n - 1) + "…" : s);

/** H1: a failing action followed (soon) by a successful variant of it in the same session. */
export function failureThenSuccess(events: TrajectoryEvent[], now: Date, window = 12): Lesson[] {
  const uses = toolUses(events);
  const out: Lesson[] = [];
  const seen = new Set<string>();
  uses.forEach((f, i) => {
    if (f.ok) return;
    const fix = uses
      .slice(i + 1)
      .find((s) => s.ok && s.result.sessionId === f.result.sessionId && isFixFor(f, s) && s.index - f.index <= window);
    if (!fix || fix.action === f.action) return; // identical retry = flaky, not a lesson
    const key = `${f.family}|${errorSignature(f.error)}|${fix.action}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push(
      lesson(
        "failure-success",
        key,
        {
          title: `\`${short(f.action, 60)}\` failed; \`${short(fix.action, 60)}\` worked`,
          body: `In this project \`${f.action}\` failed with: ${short(errorSignature(f.error), 160)}\nThe working alternative was \`${fix.action}\`. Prefer it in similar situations.`,
          trigger: f.family,
          confidence: 0.55,
          scope: { level: "project", tools: [f.toolName] },
        },
        [f.call, f.result, fix.call, fix.result].filter((x): x is TrajectoryEvent => !!x),
        now,
      ),
    );
  });
  return out;
}

export const CORRECTION_FOR_TEST =
  /^(no\b(?![,.!]?\s*(problem|worries|thanks|rush|need)\b)|nope\b|don'?t\b|do not\b|stop\b|wrong\b|that'?s (not|wrong)|actually\b(?![,]?\s+(also|one more|could|can|please add))|never\b|always\b|please (use|don'?t)|instead\b)|\binstead of\b|\bnot .{1,40}, (use|try)\b|\byou should(n'?t| not)? (have )?use/i;

/** H2: user prompts that correct the agent after it has acted. */
export function userCorrections(events: TrajectoryEvent[], now: Date): Lesson[] {
  const out: Lesson[] = [];
  const actedIn = new Set<string>();
  let lastStop: TrajectoryEvent | undefined;
  for (const e of events) {
    if (e.type === "tool.call" || e.type === "agent.stop") actedIn.add(e.sessionId);
    if (e.type === "agent.stop") lastStop = e;
    if (e.type !== "user.prompt" || !actedIn.has(e.sessionId)) continue;
    const text = String((e.data as { text?: string }).text ?? "").trim();
    if (!CORRECTION_FOR_TEST.test(text)) continue;
    const norm = text.toLowerCase().replace(/\s+/g, " ");
    out.push(
      lesson(
        "user-correction",
        norm,
        {
          title: `User correction: ${short(text.split("\n")[0] ?? text, 120)}`,
          body: `The user corrected the agent: "${short(text, 600)}"\nApply this preference in future work in this project.`,
          confidence: 0.7,
          scope: { level: "project" },
        },
        [lastStop?.sessionId === e.sessionId ? lastStop : undefined, e].filter((x): x is TrajectoryEvent => !!x),
        now,
      ),
    );
  }
  return out;
}

/** H3: the same action family failing with the same error signature repeatedly (across sessions). */
export function repeatedFailures(events: TrajectoryEvent[], now: Date, min = 2): Lesson[] {
  const groups = new Map<string, ToolUse[]>();
  for (const u of toolUses(events)) {
    if (u.ok || !errorSignature(u.error)) continue;
    const key = `${u.family}|${errorSignature(u.error)}`;
    groups.set(key, [...(groups.get(key) ?? []), u]);
  }
  const out: Lesson[] = [];
  for (const [key, us] of groups) {
    if (us.length < min) continue;
    const first = us[0]!;
    out.push(
      lesson(
        "repeated-failure",
        key,
        {
          title: `Repeated failure (${us.length}×): ${short(first.family.replace(/^\w+:/, ""), 60)}`,
          body: `\`${first.action}\` failed ${us.length} times with: ${short(errorSignature(first.error), 160)}\nCheck the cause before retrying the same action.`,
          trigger: first.family,
          confidence: Math.min(0.9, 0.3 + 0.15 * us.length),
          scope: { level: "project", tools: [first.toolName] },
        },
        us.flatMap((u) => [u.call, u.result]).filter((x): x is TrajectoryEvent => !!x),
        now,
      ),
    );
  }
  return out;
}
