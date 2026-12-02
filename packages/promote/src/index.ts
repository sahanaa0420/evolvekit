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

/** Applies the LATEST evaluation of the skill's current content. Stale or cherry-picked evaluations are refused; scripted ones never change status. */
export function applyEvaluation(root: string, skillRef: string, evaluationId?: string, now = new Date()): ApplyResult {
  const s = findSkill(root, skillRef);
  if (!s) throw new PromotionError(`No skill "${skillRef}".`);
  const evals = listEvaluations(root).filter((e) => e.subject.id === s.skill.id);
  const current = evals.filter((e) => e.subject.contentHash === s.skill.contentHash);
  const latest = current[current.length - 1];
  if (evaluationId) {
    const ev = evals.find((e) => e.id === evaluationId);
    if (!ev) throw new PromotionError(`No evaluation ${evaluationId} for ${s.skill.name}.`);
    if (ev.subject.contentHash !== s.skill.contentHash)
      throw new PromotionError(`Evaluation ${ev.id} is stale: the skill changed after it was evaluated.`);
    // Re-running until one evaluation passes and applying that one would inflate false promotions.
    if (ev.id !== latest!.id)
      throw new PromotionError(
        `Evaluation ${ev.id} is not the latest of this skill's ${current.length} evaluations (${latest!.id}). Only the latest one can be applied.`,
      );
  }
  const ev = latest;
  if (!ev) {
    if (evals.length)
      throw new PromotionError(`Evaluation ${evals.at(-1)!.id} is stale: the skill changed after it was evaluated.`);
    throw new PromotionError(`No evaluation found for ${s.skill.name}. Run \`evolve eval ${s.skill.name}\`.`);
  }
  assertIntact(s);
  const from = s.skill.validation.status;
  const ids = [...new Set([...(s.skill.validation.evaluationIds ?? []), ev.id])];
  let to = from;
  let v = ev.decision.verdict;
  const reasons = [...ev.decision.reasons];
  // Re-running until one evaluation passes inflates false promotions, so every evaluation of this exact content
  // counts: the promoting p-value must survive a Bonferroni correction for all of them (k attempts → p · k < α).
  const k = current.length;
  if (v === "promote" && k > 1) {
    const quality = reasons.some((r) => r.startsWith("quality"));
    const p = quality ? (ev.stats.stratifiedP ?? ev.stats.fisherP) : ev.stats.turnsP;
    const alpha = /^gate\/v3/.test(ev.decision.rule) ? 0.025 : 0.05;
    if (p === null || p === undefined || p * k >= alpha) {
      v = "hold";
      reasons.push(
        `${k} evaluations of this exact content: Bonferroni-adjusted p = ${p == null ? "n/a" : (p * k).toPrecision(2)} ≥ ${alpha}. Re-running until one passes does not count; change the skill or accept the hold.`,
      );
    }
  }
  // Scripted runners exist for tests: their verdicts are recorded but never change a skill's status.
  const real = ev.harness.runner.kind === "real";
  if (real && v === "promote" && from === "candidate") to = "validated";
  else if (real && v === "reject" && from !== "rejected") to = from === "validated" ? "deprecated" : "rejected";
  // `hold` never changes status; a hold on an already-validated skill leaves it in place but is recorded in notes.
  const changed = to !== from;
  const next: Skill = {
    ...s.skill,
    validation: {
      ...s.skill.validation,
      status: to as Skill["validation"]["status"],
      evaluatedAt: ev.createdAt,
      evaluationIds: ids,
      notes: `${v}: ${reasons.join("; ")}`.slice(0, 500),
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
        reasons,
      },
      now,
    );
  return { skill: s.skill.name, verdict: v, from, to, changed, reasons };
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
