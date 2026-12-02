import { SCHEMA_VERSION, type Lesson } from "@evolvekit/protocol";
import { fingerprint, type TrajectoryEvent } from "@evolvekit/trajectory";
import { semanticFailureFor } from "./semantic.js";

export const GENERATOR = "evolvekit-reflex@0.3.0";
export const SEMANTIC_DISCOUNT = 0.6;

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
  okSource?: "host" | "inferred";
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
  /** True when `ok` was overridden from the output (exit status was hidden or unavailable). Lower confidence. */
  semantic?: boolean;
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

/** File paths named in a Codex `apply_patch` body. */
export function patchedFiles(patch: string | undefined): string[] {
  return [...(patch ?? "").matchAll(/^\*\*\* (?:Update|Add|Delete) File: (.+)$/gm)].map((m) => m[1]!.trim());
}

export const EDIT_TOOLS = new Set(["Edit", "Write", "MultiEdit", "NotebookEdit", "apply_patch"]);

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
    const patchFiles = r.toolName === "apply_patch" ? patchedFiles(input.command) : [];
    const filePath = input.file_path ?? input.path ?? patchFiles[0];
    const isPatch = r.toolName === "apply_patch";
    const action = isPatch
      ? `apply_patch ${patchFiles.join(" ")}`.trim()
      : (input.command ?? (filePath ? `${r.toolName} ${filePath}` : r.toolName));
    const family =
      input.command && !isPatch ? `${r.toolName}:${commandFamily(input.command)}` : `${r.toolName}:${filePath ?? ""}`;
    let ok = r.ok;
    let error = r.error;
    let semantic = false;
    if (ok && r.toolName === "Bash") {
      const f = semanticFailureFor(input.command, r.output, r.okSource === "inferred");
      if (f) {
        ok = false;
        semantic = true;
        error = f.excerpt;
      }
    }
    out.push({
      ...(call ? { call } : {}),
      result: e,
      toolName: r.toolName,
      ok,
      action,
      family,
      ...(error ? { error } : {}),
      ...(semantic ? { semantic } : {}),
      index,
    });
  });
  return out;
}

function lesson(
  heuristic: string,
  key: string,
  parts: Pick<Lesson, "title" | "body" | "confidence" | "scope"> & { trigger?: string; semantic?: boolean },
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
      source: `reflex.heuristic:${heuristic}${parts.semantic ? "+semantic" : ""}`,
      generator: GENERATOR,
      host: evidence[0]?.host.name,
      sessionIds: [...new Set(evidence.map((e) => e.sessionId))],
      evidence: [...new Set(evidence.map((e) => e.id))],
      createdAt: iso,
    },
    // Failures inferred from output text (not an exit status) are weaker evidence.
    confidence: Math.round(parts.confidence * (parts.semantic ? SEMANTIC_DISCOUNT : 1) * 100) / 100,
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
    // A check command that passed after a successful edit was fixed by the edit (fix-procedure records that),
    // not by this command variant. Failed edits, and edits around other commands, change nothing here.
    if (
      f.toolName === "Bash" &&
      VERIFY_FAMILY.test(f.family) &&
      uses.some(
        (u) =>
          u.index > f.index &&
          u.index < fix.index &&
          u.result.sessionId === f.result.sessionId &&
          EDIT_TOOLS.has(u.toolName) &&
          u.ok,
      )
    )
      return;
    const key = `${f.family}|${errorSignature(f.error)}|${fix.action}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push(
      lesson(
        "failure-success",
        key,
        {
          title: `\`${short(f.action, 60)}\` failed; \`${short(fix.action, 60)}\` worked`,
          body: `${f.semantic ? "(Failure inferred from the command output; the host gave no exit status.)\n" : ""}In this project \`${f.action}\` failed with: ${short(errorSignature(f.error), 160)}\nThe working alternative was \`${fix.action}\`. Prefer it in similar situations.`,
          trigger: f.family,
          confidence: 0.55,
          semantic: !!(f.semantic || fix.semantic),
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

/** A file's path relative to the project, or undefined when it is outside it (or the project folder is unknown). */
function projectPath(path: string, cwd: string | undefined): string | undefined {
  const p = path.replaceAll("\\", "/");
  if (!/^(\/|[A-Za-z]:\/)/.test(p)) return p.startsWith("../") ? undefined : p.replace(/^\.\//, "");
  const c = cwd?.replaceAll("\\", "/").replace(/\/+$/, "");
  return c && p.startsWith(c + "/") ? p.slice(c.length + 1) : undefined;
}

/** H2: user prompts that correct the agent after it has acted. */
export function userCorrections(events: TrajectoryEvent[], now: Date): Lesson[] {
  const out: Lesson[] = [];
  const actedIn = new Set<string>();
  let lastStop: TrajectoryEvent | undefined;
  /** The agent's last action in the current turn, per session: what a correction is about. */
  const lastAction = new Map<string, { event: TrajectoryEvent; family?: string; path?: string }>();
  for (const e of events) {
    if (e.type === "tool.call" || e.type === "agent.stop") actedIn.add(e.sessionId);
    if (e.type === "agent.stop") lastStop = e;
    if (e.type === "tool.call") {
      const d = e.data as { toolName?: string; input?: ToolCallInput };
      const path = d.input?.file_path ?? d.input?.path;
      const cmd = d.input?.command;
      const rel = path ? projectPath(path, e.cwd) : undefined;
      lastAction.set(e.sessionId, {
        event: e,
        ...(cmd && d.toolName === "Bash" ? { family: commandFamily(cmd) } : {}),
        ...(!cmd && rel ? { path: rel } : {}),
      });
    }
    if (e.type !== "user.prompt") continue;
    // A prompt starts a new turn: what the agent did before it is not what a later correction is about.
    const act = lastAction.get(e.sessionId);
    lastAction.delete(e.sessionId);
    if (!actedIn.has(e.sessionId)) continue;
    // Quote bars, bullets and quotes pasted in front ("▎ No, …", "> No, …", "- Don't …") are not part of what was said.
    const text = String((e.data as { text?: string }).text ?? "")
      .trim()
      .replace(/^[\s>▎▍▌▏│|*•·\-–—"'“”‘’]+/u, "")
      .trim();
    if (!CORRECTION_FOR_TEST.test(text)) continue;
    const norm = text.toLowerCase().replace(/\s+/g, " ");
    // Only the command family goes into the text: the full command (which may carry --force or rm -rf, and would
    // then fail the safety lint along with the user's rule) stays in the evidence.
    const what = act?.family
      ? `After the agent ran \`${act.family}\`, the user`
      : act?.path
        ? `After the agent edited \`${act.path}\`, the user`
        : "The user";
    out.push(
      lesson(
        "user-correction",
        norm,
        {
          title: `User correction: ${short(text.split("\n")[0] ?? text, 120)}`,
          body: `${what} corrected it: "${short(text, 600)}"\nApply this preference in future work in this project.`,
          confidence: 0.7,
          ...(act?.family ? { trigger: `Bash:${act.family}` } : {}),
          scope: { level: "project", ...(act?.path ? { paths: [act.path] } : {}) },
        },
        [act?.event, lastStop?.sessionId === e.sessionId ? lastStop : undefined, e].filter(
          (x): x is TrajectoryEvent => !!x,
        ),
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
          semantic: us.every((u) => u.semantic),
          scope: { level: "project", tools: [first.toolName] },
        },
        us.flatMap((u) => [u.call, u.result]).filter((x): x is TrajectoryEvent => !!x),
        now,
      ),
    );
  }
  return out;
}

const VERIFY_FAMILY = /\b(test|tests|build|lint|typecheck|tsc|pytest|vitest|jest|mocha|check|verify|make|cargo|go)\b/;

/**
 * H4 (Q4): a verification command (test/build/lint…) failed, files were edited, and the same
 * command then passed. Records which files the fix touched. Identical command is expected here.
 */
export function fixProcedures(events: TrajectoryEvent[], now: Date, window = 25): Lesson[] {
  const uses = toolUses(events);
  const out: Lesson[] = [];
  const seen = new Set<string>();
  uses.forEach((f, i) => {
    if (f.ok || f.toolName !== "Bash" || !VERIFY_FAMILY.test(f.family)) return;
    const later = uses
      .slice(i + 1)
      .filter((u) => u.result.sessionId === f.result.sessionId && u.index - f.index <= window);
    const passIdx = later.findIndex((u) => u.ok && u.toolName === "Bash" && intentOf(u) === intentOf(f));
    if (passIdx < 0) return;
    const between = later.slice(0, passIdx);
    const edits = between.filter((u) => EDIT_TOOLS.has(u.toolName) && u.ok);
    if (edits.length === 0) return;
    const pass = later[passIdx]!;
    const files = [...new Set(edits.map((u) => u.action.replace(/^\w+ /, "").split(" ")[0]!).filter(Boolean))].slice(
      0,
      5,
    );
    const key = `${intentOf(f)}|${errorSignature(f.error)}|${files.join(",")}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push(
      lesson(
        "fix-procedure",
        key,
        {
          title: `\`${short(f.action, 50)}\` failed (${short(errorSignature(f.error), 60)}); fixed by editing ${files.join(", ")}`,
          body: `\`${f.action}\` failed with: ${short(errorSignature(f.error), 160)}\nThe agent then edited ${files.join(", ")} and \`${pass.action}\` passed. If this error recurs, start by inspecting those files.`,
          trigger: f.family,
          confidence: 0.45,
          semantic: !!(f.semantic || pass.semantic),
          scope: { level: "project", tools: ["Bash"], paths: files },
        },
        [f.call, f.result, ...edits.flatMap((u) => [u.call, u.result]), pass.call, pass.result].filter(
          (x): x is TrajectoryEvent => !!x,
        ),
        now,
      ),
    );
  });
  return out;
}

/** H5: one file edited many times in a session: a hotspot worth planning before touching. */
export function editChurn(events: TrajectoryEvent[], now: Date, min = 4): Lesson[] {
  const byFile = new Map<string, ToolUse[]>();
  for (const u of toolUses(events)) {
    if (!u.ok || !EDIT_TOOLS.has(u.toolName)) continue;
    const file = u.action.replace(/^\w+ /, "").split(" ")[0] ?? "";
    if (!file) continue;
    const key = `${u.result.sessionId}|${file}`;
    byFile.set(key, [...(byFile.get(key) ?? []), u]);
  }
  const out: Lesson[] = [];
  for (const [key, us] of byFile) {
    if (us.length < min) continue;
    const file = key.split("|")[1]!;
    out.push(
      lesson(
        "edit-churn",
        file,
        {
          title: `\`${short(file, 80)}\` needed ${us.length} edits in one session`,
          body: `\`${file}\` was edited ${us.length} times in a single session. Read it fully and plan the change before editing, and run its tests after each change.`,
          confidence: Math.min(0.5, 0.25 + 0.05 * us.length),
          scope: { level: "project", paths: [file] },
        },
        us.flatMap((u) => [u.call, u.result]).filter((x): x is TrajectoryEvent => !!x),
        now,
      ),
    );
  }
  return out;
}
