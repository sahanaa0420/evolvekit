import {
  decayedConfidence,
  type Evaluation,
  type PromotionRecord,
  type Skill,
  SCHEMA_VERSION,
} from "@evolvekit/protocol";
import {
  Store,
  appendPromotion,
  findSkill,
  listEvaluations,
  listPromotions,
  readSkill,
  sha256,
  writeSkill,
  type StoredSkill,
} from "@evolvekit/store";
import { listSkills as listSkillsOf } from "@evolvekit/store";
import { sortableId } from "@evolvekit/trajectory";

/**
 * Promotion ladder:  candidate ──(gate, automatic)──▶ validated ──(human)──▶ reviewed ──(human)──▶ trusted
 * Demotions: failed re-evaluation, decay, contradiction, or any content change (→ candidate/untrusted).
 * Every transition is appended to `.agentlearn/promotions.jsonl`. The gate may only ever touch the
 * `validation` field; `trust` moves only on an explicit human action and is never simulated here.
 */

export class PromotionError extends Error {}

function record(
  root: string,
  skill: Skill,
  p: Omit<PromotionRecord, "schemaVersion" | "kind" | "id" | "ts" | "subject">,
  now: Date,
): PromotionRecord {
  const rec: PromotionRecord = {
    schemaVersion: SCHEMA_VERSION,
    kind: "promotion",
    id: sortableId("prm", now.getTime()),
    ts: now.toISOString(),
    subject: { kind: "skill", id: skill.id },
    ...p,
  };
  appendPromotion(root, rec);
  return rec;
}

function save(root: string, s: StoredSkill, next: Skill): StoredSkill {
  return writeSkill(root, next, s.markdown);
}

/** Refuses to act on a skill whose SKILL.md no longer matches the hash that was evaluated. */
function assertIntact(s: StoredSkill): void {
  if (sha256(s.markdown) !== s.skill.contentHash)
    throw new PromotionError(
      `${s.skill.name}: SKILL.md was modified since forging (contentHash mismatch); re-forge or re-evaluate.`,
    );
}

export interface ApplyResult {
  skill: string;
  verdict: Evaluation["decision"]["verdict"];
  from: string;
  to: string;
  changed: boolean;
  reasons: string[];
}

/** Applies an Evaluation's verdict to the skill it evaluated. Stale or scripted evaluations are refused. */
export function applyEvaluation(root: string, skillRef: string, evaluationId?: string, now = new Date()): ApplyResult {
  const s = findSkill(root, skillRef);
  if (!s) throw new PromotionError(`No skill "${skillRef}".`);
  const evals = listEvaluations(root).filter((e) => e.subject.id === s.skill.id);
  const ev = evaluationId ? evals.find((e) => e.id === evaluationId) : evals[evals.length - 1];
  if (!ev) throw new PromotionError(`No evaluation found for ${s.skill.name}. Run \`evolve eval ${s.skill.name}\`.`);
  if (ev.subject.contentHash !== s.skill.contentHash)
    throw new PromotionError(`Evaluation ${ev.id} is stale: the skill changed after it was evaluated.`);
  assertIntact(s);
  const from = s.skill.validation.status;
  const ids = [...new Set([...(s.skill.validation.evaluationIds ?? []), ev.id])];
  let to = from;
  const v = ev.decision.verdict;
  if (v === "promote" && ev.harness.runner.kind === "real" && from === "candidate") to = "validated";
  else if (v === "reject" && from !== "rejected") to = from === "validated" ? "deprecated" : "rejected";
  // `hold` never changes status; a hold on an already-validated skill leaves it in place but is recorded in notes.
  const changed = to !== from;
  const next: Skill = {
    ...s.skill,
    validation: {
      ...s.skill.validation,
      status: to as Skill["validation"]["status"],
      evaluatedAt: ev.createdAt,
      evaluationIds: ids,
      notes: `${v}: ${ev.decision.reasons.join("; ")}`.slice(0, 500),
    },
    // Losing validation also loses any granted trust.
    trust: to === "deprecated" || to === "rejected" ? "untrusted" : s.skill.trust,
  };
  save(root, s, next);
  if (changed)
    record(
      root,
      next,
      {
        field: "validation",
        from,
        to,
        actor: `gate:${/^gate\/(v\d+)/.exec(ev.decision.rule)?.[1] ?? "unknown"}`,
        evaluationId: ev.id,
        reasons: ev.decision.reasons,
      },
      now,
    );
  return { skill: s.skill.name, verdict: v, from, to, changed, reasons: ev.decision.reasons };
}

function humanStep(
  root: string,
  skillRef: string,
  actor: string,
  need: { status: string; trust: Skill["trust"] },
  to: Skill["trust"],
  note: string | undefined,
  now: Date,
): StoredSkill {
  if (!actor.trim()) throw new PromotionError("A named human reviewer is required (--by <name>).");
  const s = findSkill(root, skillRef);
  if (!s) throw new PromotionError(`No skill "${skillRef}".`);
  assertIntact(s);
  if (s.skill.validation.status !== need.status)
    throw new PromotionError(`${s.skill.name} is "${s.skill.validation.status}", must be "${need.status}" first.`);
  if (s.skill.trust !== need.trust)
    throw new PromotionError(`${s.skill.name} trust is "${s.skill.trust}", expected "${need.trust}".`);
  const next: Skill = {
    ...s.skill,
    trust: to,
    validation: {
      ...s.skill.validation,
      ...(to === "reviewed" ? { reviewedBy: actor, reviewedAt: now.toISOString() } : {}),
    },
  };
  const out = save(root, s, next);
  record(
    root,
    next,
    { field: "trust", from: need.trust, to, actor: `human:${actor}`, reasons: [note ?? "explicit human action"] },
    now,
  );
  return out;
}

/** validated → reviewed. Human only. */
export const review = (root: string, ref: string, by: string, note?: string, now = new Date()) =>
  humanStep(root, ref, by, { status: "validated", trust: "untrusted" }, "reviewed", note, now);
/** reviewed → trusted. Human only. */
export const trust = (root: string, ref: string, by: string, note?: string, now = new Date()) =>
  humanStep(root, ref, by, { status: "validated", trust: "reviewed" }, "trusted", note, now);

/** Generic demotion (decay, contradiction, manual). Resets trust. */
export function demote(
  root: string,
  skillRef: string,
  actor: string,
  reasons: string[],
  now = new Date(),
): ApplyResult {
  const s = findSkill(root, skillRef);
  if (!s) throw new PromotionError(`No skill "${skillRef}".`);
  const from = s.skill.validation.status;
  if (from !== "validated")
    return {
      skill: s.skill.name,
      verdict: "hold",
      from,
      to: from,
      changed: false,
      reasons: ["not validated; nothing to demote"],
    };
  const next: Skill = {
    ...s.skill,
    trust: "untrusted",
    validation: { ...s.skill.validation, status: "deprecated", notes: reasons.join("; ").slice(0, 500) },
  };
  save(root, s, next);
  record(root, next, { field: "validation", from, to: "deprecated", actor, reasons }, now);
  return { skill: s.skill.name, verdict: "reject", from, to: "deprecated", changed: true, reasons };
}

/** Demotes validated skills whose every source lesson has decayed below `minWeight`. */
export function demoteDecayed(store: Store, minWeight = 0.15, now = new Date()): ApplyResult[] {
  const out: ApplyResult[] = [];
  for (const s of store.root ? listSkillsOf(store.root) : []) {
    if (s.skill.validation.status !== "validated") continue;
    const ls = s.skill.lessonIds.map((id) => store.getLesson(id)).filter((l): l is NonNullable<typeof l> => !!l);
    if (!ls.length || ls.every((l) => decayedConfidence(l, now) < minWeight))
      out.push(
        demote(
          store.root,
          s.skill.name,
          "decay",
          [`all ${s.skill.lessonIds.length} source lesson(s) decayed below ${minWeight}`],
          now,
        ),
      );
  }
  return out;
}

export { listPromotions, readSkill };
