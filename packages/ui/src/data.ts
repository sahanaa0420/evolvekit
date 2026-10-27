import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { AGENTLEARN_DIR, type Evaluation, type Skill } from "@evolvekit/protocol";
import { Store, listEvaluations, listPromotions, listSkills } from "@evolvekit/store";
import { claudeAttachStatus } from "@evolvekit/adapter-claude";
import { codexAttachStatus } from "@evolvekit/adapter-codex";
import { injectionEnabled, readManifest } from "@evolvekit/reuse";

export type Lifecycle = "candidate" | "validated" | "reviewed" | "trusted" | "rejected" | "deprecated";

/** Where a skill is on the ladder. Trust (human) outranks the automatic validation status. */
export function lifecycle(s: Skill): Lifecycle {
  if (s.trust === "trusted") return "trusted";
  if (s.trust === "reviewed") return "reviewed";
  return s.validation.status;
}

const dir = (root: string) => join(root, AGENTLEARN_DIR);

function withStore<T>(root: string, f: (s: Store) => T): T {
  const s = Store.open(root);
  try {
    return f(s);
  } finally {
    s.close();
  }
}

export function status(root: string) {
  const skills = listSkills(root);
  const byState: Record<string, number> = {
    candidate: 0,
    validated: 0,
    reviewed: 0,
    trusted: 0,
    rejected: 0,
    deprecated: 0,
  };
  for (const s of skills) byState[lifecycle(s.skill)] = (byState[lifecycle(s.skill)] ?? 0) + 1;
  const evals = listEvaluations(root);
  const reuse = readManifest(root);
  return withStore(root, (s) => ({
    name: s.manifest.project.name,
    counts: s.counts(),
    skills: { total: skills.length, byState },
    evaluations: {
      total: evals.length,
      latest: evals
        .slice(-1)
        .map((e) => ({ id: e.id, createdAt: e.createdAt, verdict: e.decision.verdict, subject: e.subject.id }))[0],
    },
    claude: claudeAttachStatus(root),
    codex: codexAttachStatus(root),
    reuse: { installed: reuse?.entries.map((e) => e.name) ?? [], injection: injectionEnabled(root) },
  }));
}

export const sessions = (root: string) => withStore(root, (s) => s.sessions(200));

export function session(root: string, ref: string) {
  return withStore(root, (s) => {
    const id = s.resolveSession(ref);
    if (!id) return undefined;
    const row = s.sessions(10_000).find((r) => r.id === id);
    return { session: row, events: s.events(id) };
  });
}

export const lessons = (root: string) => withStore(root, (s) => s.lessons());

export function skills(root: string) {
  return listSkills(root).map((s) => ({ ...s.skill, lifecycle: lifecycle(s.skill), markdown: s.markdown }));
}

export function evaluations(root: string, withTrials = false) {
  const names = new Map(listSkills(root).map((s) => [s.skill.id, s.skill.name]));
  return listEvaluations(root)
    .reverse()
    .map((e: Evaluation) => {
      const { trials, ...rest } = e;
      return { ...rest, subjectName: names.get(e.subject.id) ?? e.subject.id, ...(withTrials ? { trials } : {}) };
    });
}

interface UiLogRow {
  ts: string;
  actor: string;
  action: string;
  detail: string;
}

/** Audit log: gate/human decisions (promotions.jsonl) plus what was run from this UI (logs/ui.log). */
export function audit(root: string) {
  const names = new Map(listSkills(root).map((s) => [s.skill.id, s.skill.name]));
  const rows: UiLogRow[] = listPromotions(root).map((p) => ({
    ts: p.ts,
    actor: p.actor,
    action: `${p.subject.kind} ${names.get(p.subject.id) ?? p.subject.id}: ${p.field} ${p.from} → ${p.to}`,
    detail: p.reasons.join("; ") + (p.evaluationId ? ` [${p.evaluationId}]` : ""),
  }));
  const f = join(dir(root), "logs", "ui.log");
  if (existsSync(f)) {
    for (const line of readFileSync(f, "utf8").split("\n")) {
      if (!line.trim()) continue;
      try {
        const j = JSON.parse(line) as { ts: string; action: string; command: string; exitCode: number | null };
        rows.push({ ts: j.ts, actor: "ui", action: `ran ${j.command}`, detail: `exit ${String(j.exitCode)}` });
      } catch {
        /* skip malformed line */
      }
    }
  }
  return rows.sort((a, b) => b.ts.localeCompare(a.ts));
}

export function exportsList(root: string) {
  const d = join(dir(root), "exports");
  if (!existsSync(d)) return [];
  return readdirSync(d)
    .filter((f) => f.endsWith(".agentlearn.json"))
    .map((f) => ({ file: f, bytes: statSync(join(d, f)).size, mtime: statSync(join(d, f)).mtime.toISOString() }))
    .sort((a, b) => b.mtime.localeCompare(a.mtime));
}
