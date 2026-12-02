import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Skill } from "@evolvekit/protocol";
import { Store, listSkills, readSkill, writeSkill } from "@evolvekit/store";
import type { ModelProvider } from "@evolvekit/providers";
import { clusterLessons, type ClusterOptions } from "./cluster.js";
import { lintSkill, ruleFindings } from "./lint.js";
import {
  buildSkill,
  deterministicDraft,
  modelDraft,
  orgSkillName,
  renderSkillMd,
  skillId,
  skillName,
} from "./synth.js";

/** Reads the repo's own instruction files: precedence says these outrank learned guidance. */
export function readPolicyTexts(root: string): string[] {
  return ["CLAUDE.md", "AGENTS.md", ".claude/CLAUDE.md"]
    .map((f) => join(root, f))
    .filter((p) => existsSync(p))
    .map((p) => readFileSync(p, "utf8"));
}

export interface ForgeOptions extends ClusterOptions {
  provider?: ModelProvider;
  /** Lessons to consider; defaults to every lesson in the store. */
  lessonIds?: string[];
}

export interface ForgeEntry {
  name: string;
  id: string;
  action: "created" | "updated" | "unchanged" | "rejected-by-lint";
  lessons: number;
  notes: string[];
}

/**
 * lessons → skills. Deterministic by default; a provider may polish wording but is grounded-checked.
 * Skills start (and after any content change, return to) `candidate`: only Evaluate can promote them.
 */
export async function forgeSkills(store: Store, o: ForgeOptions = {}): Promise<ForgeEntry[]> {
  const now = o.now ?? new Date();
  const all = store.lessons().filter((l) => !o.lessonIds || o.lessonIds.includes(l.id));
  const policy = readPolicyTexts(store.root);
  const out: ForgeEntry[] = [];
  const before = listSkills(store.root);
  for (const c of clusterLessons(all, o)) {
    const id = skillId(c, o.org);
    let name = o.org ? orgSkillName(o.org, skillName(c)) : skillName(c);
    // Names come from (clipped) text, so two clusters can share one. The first keeps it; this one gets its own.
    const holder = readSkill(store.root, name);
    if (holder && holder.skill.id !== id) name = `${name.slice(0, 57).replace(/-+$/g, "")}-${id.slice(4, 10)}`;
    const existing = readSkill(store.root, name);
    // Lessons a validated skill already carries (e.g. under a name from an older forge) are not forged twice.
    const cover = existing
      ? undefined
      : before.find(
          (s) =>
            s.skill.id !== id &&
            s.skill.validation.status === "validated" &&
            c.lessons.every((l) => s.skill.lessonIds.includes(l.id)),
        );
    if (cover) {
      out.push({
        name: cover.skill.name,
        id: cover.skill.id,
        action: "unchanged",
        lessons: c.lessons.length,
        notes: [`already covered by ${cover.skill.name}`],
      });
      continue;
    }
    const notes: string[] = [];
    let draft = deterministicDraft(c);
    if (o.provider) {
      const r = await modelDraft(c, o.provider);
      draft = r.draft;
      if (r.note) notes.push(r.note);
    }
    // Rule-level safety: drop an individual rule that carries a dangerous instruction instead of
    // discarding every other (safe) rule; the whole-skill lint below remains the final guard.
    const kept = draft.rules.filter((r) => ruleFindings(r).length === 0);
    for (const r of draft.rules.filter((x) => !kept.includes(x)))
      notes.push(`dropped unsafe rule (${ruleFindings(r).join("; ")}): ${r.slice(0, 80)}`);
    draft = { ...draft, rules: kept };
    if (kept.length === 0) {
      out.push({
        name,
        id: "",
        action: "rejected-by-lint",
        lessons: c.lessons.length,
        notes: [...notes, "no safe rule left"],
      });
      continue;
    }
    const md = renderSkillMd(name, c, draft);
    const lint = lintSkill(md, { expectedName: name, policyTexts: policy });
    const skill: Skill = buildSkill(c, name, md, draft, now, o.org);
    if (!lint.passed) {
      out.push({
        name,
        id: skill.id,
        action: "rejected-by-lint",
        lessons: c.lessons.length,
        notes: [...notes, ...lint.findings],
      });
      continue;
    }
    if (existing && existing.skill.contentHash === skill.contentHash) {
      out.push({ name, id: skill.id, action: "unchanged", lessons: c.lessons.length, notes });
      continue;
    }
    // A changed skill is a different artifact: evaluation and trust do not carry over.
    writeSkill(store.root, skill, md);
    out.push({ name, id: skill.id, action: existing ? "updated" : "created", lessons: c.lessons.length, notes });
  }
  return out;
}

export { listSkills };
