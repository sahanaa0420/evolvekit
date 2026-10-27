import { createHash } from "node:crypto";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import {
  AGENTLEARN_DIR,
  Evaluation,
  PromotionRecord,
  SKILL_NAME_RE,
  Skill,
  type Evaluation as EvaluationT,
  type PromotionRecord as PromotionT,
  type Skill as SkillT,
} from "@evolvekit/protocol";

/** File-backed artifacts that sit beside the SQLite-indexed lessons: skills, evaluations, promotions. */
const dirs = (root: string) => ({
  skills: join(root, AGENTLEARN_DIR, "skills"),
  evaluations: join(root, AGENTLEARN_DIR, "evaluations"),
  promotions: join(root, AGENTLEARN_DIR, "promotions.jsonl"),
});

export const sha256 = (s: string | Buffer): string => createHash("sha256").update(s).digest("hex");

function atomicWrite(path: string, data: string): void {
  writeFileSync(path + ".tmp", data, { mode: 0o600 });
  renameSync(path + ".tmp", path);
}

export interface StoredSkill {
  skill: SkillT;
  markdown: string;
  dir: string;
}

export function assertSkillName(name: string): void {
  if (!SKILL_NAME_RE.test(name) || name.length > 64) throw new Error(`Invalid skill name "${name}"`);
}

export function writeSkill(root: string, skill: SkillT, markdown: string): StoredSkill {
  const s = Skill.parse(skill);
  assertSkillName(s.name);
  const dir = join(dirs(root).skills, s.name);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  atomicWrite(join(dir, "SKILL.md"), markdown);
  atomicWrite(join(dir, "skill.agentlearn.json"), JSON.stringify(s, null, 2) + "\n");
  return { skill: s, markdown, dir };
}

export function readSkill(root: string, name: string): StoredSkill | undefined {
  assertSkillName(name);
  const dir = join(dirs(root).skills, name);
  const sidecar = join(dir, "skill.agentlearn.json");
  if (!existsSync(sidecar) || !existsSync(join(dir, "SKILL.md"))) return undefined;
  return {
    skill: Skill.parse(JSON.parse(readFileSync(sidecar, "utf8"))),
    markdown: readFileSync(join(dir, "SKILL.md"), "utf8"),
    dir,
  };
}

export function listSkills(root: string): StoredSkill[] {
  const d = dirs(root).skills;
  if (!existsSync(d)) return [];
  return readdirSync(d)
    .filter((n) => SKILL_NAME_RE.test(n))
    .flatMap((n) => {
      try {
        const s = readSkill(root, n);
        return s ? [s] : [];
      } catch {
        return [];
      }
    })
    .sort((a, b) => a.skill.name.localeCompare(b.skill.name));
}

export function findSkill(root: string, ref: string): StoredSkill | undefined {
  return listSkills(root).find((s) => s.skill.name === ref || s.skill.id === ref);
}

export function removeSkill(root: string, name: string): boolean {
  assertSkillName(name);
  const dir = join(dirs(root).skills, name);
  if (!existsSync(dir)) return false;
  rmSync(dir, { recursive: true });
  return true;
}

export function writeEvaluation(root: string, e: EvaluationT): void {
  const ev = Evaluation.parse(e);
  const d = dirs(root).evaluations;
  mkdirSync(d, { recursive: true, mode: 0o700 });
  atomicWrite(join(d, `${ev.id}.json`), JSON.stringify(ev, null, 2) + "\n");
}

export function listEvaluations(root: string): EvaluationT[] {
  const d = dirs(root).evaluations;
  if (!existsSync(d)) return [];
  return readdirSync(d)
    .filter((f) => f.endsWith(".json"))
    .map((f) => Evaluation.parse(JSON.parse(readFileSync(join(d, f), "utf8"))))
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

export function appendPromotion(root: string, p: PromotionT): void {
  const rec = PromotionRecord.parse(p);
  appendFileSync(dirs(root).promotions, JSON.stringify(rec) + "\n", { mode: 0o600 });
}

export function listPromotions(root: string): PromotionT[] {
  const f = dirs(root).promotions;
  if (!existsSync(f)) return [];
  return readFileSync(f, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((l) => PromotionRecord.parse(JSON.parse(l)));
}
