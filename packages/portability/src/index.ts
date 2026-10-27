import { readFileSync, writeFileSync } from "node:fs";
import {
  Bundle,
  Lesson,
  SCHEMA_VERSION,
  Skill,
  SKILL_NAME_RE,
  isCompatibleSchemaVersion,
  type Lesson as LessonT,
  type Skill as SkillT,
} from "@evolvekit/protocol";
import { Store, listSkills, readSkill, sha256, writeSkill } from "@evolvekit/store";
import { Redactor, sortableId } from "@evolvekit/trajectory";
import { lintSkill, readPolicyTexts } from "@evolvekit/skillforge";

/**
 * `.agentlearn` portability: one self-contained JSON bundle of lessons and skills (never raw trajectories,
 * evaluation trials, logs, or the SQLite index).
 *  - export: audience-filtered by privacy, refused outright if any file contains secret-like content.
 *  - import: every artifact arrives UNTRUSTED and as a CANDIDATE with provenance.imported, regardless of what
 *    the bundle claims. Imported skills must still pass the local safety lint and win an evaluation on THIS
 *    project before they are ever installed.
 */

export const GENERATOR = "evolvekit-portability@0.1.0";
export const LIMITS = { maxFiles: 500, maxFileBytes: 256 * 1024, maxBundleBytes: 8 * 1024 * 1024 } as const;
const AUDIENCE_RANK = { self: 0, team: 1, public: 2 } as const;
const PRIVACY_RANK = { private: 0, team: 1, public: 2 } as const;

export type Audience = keyof typeof AUDIENCE_RANK;
const visible = (privacy: keyof typeof PRIVACY_RANK, a: Audience) => PRIVACY_RANK[privacy] >= AUDIENCE_RANK[a];

export function digestOf(files: { path: string; sha256: string }[]): string {
  return sha256(
    [...files]
      .sort((a, b) => a.path.localeCompare(b.path))
      .map((f) => `${f.path}:${f.sha256}`)
      .join("\n"),
  );
}

export class BundleError extends Error {}

export interface ExportOptions {
  audience?: Audience;
  /**
   * Org-scoped artifacts never leave through a normal export. `org` exports exactly that org's lessons
   * and skills (and nothing else).
   */
  org?: string;
  project?: string;
  now?: Date;
}
export interface ExportResult {
  bundle: Bundle;
  lessons: number;
  skills: number;
  omitted: { kind: string; id: string; reason: string }[];
}

/** Returns the reason an artifact must be left out, or undefined if it may be exported. */
function orgFilter(artifactOrg: string | undefined, wanted: string | undefined): string | undefined {
  if (wanted) return artifactOrg === wanted ? undefined : `not part of org "${wanted}"`;
  return artifactOrg ? `org-scoped (${artifactOrg}): export with --org ${artifactOrg}` : undefined;
}

export function exportBundle(store: Store, o: ExportOptions = {}): ExportResult {
  const audience = o.audience ?? "self";
  const redactor = new Redactor({ maxFieldChars: 1_000_000 });
  const files: Bundle["files"] = [];
  const omitted: ExportResult["omitted"] = [];
  const leaks: string[] = [];
  const add = (path: string, content: string) => {
    const rep = new Map<string, number>();
    redactor.redactString(content, rep);
    if (rep.size) leaks.push(`${path} (${[...rep.keys()].join(", ")})`);
    files.push({ path, sha256: sha256(content), content });
  };

  let lessons = 0;
  for (const l of store.lessons()) {
    const scoped = orgFilter(l.org?.id, o.org);
    if (scoped) {
      omitted.push({ kind: "lesson", id: l.id, reason: scoped });
      continue;
    }
    if (!visible(l.privacy, audience)) {
      omitted.push({
        kind: "lesson",
        id: l.id,
        reason: `privacy "${l.privacy}" not shareable with audience "${audience}"`,
      });
      continue;
    }
    add(`lessons/${l.id}.json`, JSON.stringify(l, null, 2) + "\n");
    lessons++;
  }
  let skills = 0;
  for (const s of listSkills(store.root)) {
    const scoped = orgFilter(s.skill.org?.id, o.org);
    if (scoped) {
      omitted.push({ kind: "skill", id: s.skill.id, reason: scoped });
      continue;
    }
    if (!visible(s.skill.privacy, audience)) {
      omitted.push({
        kind: "skill",
        id: s.skill.id,
        reason: `privacy "${s.skill.privacy}" not shareable with audience "${audience}"`,
      });
      continue;
    }
    if (sha256(s.markdown) !== s.skill.contentHash) {
      omitted.push({ kind: "skill", id: s.skill.id, reason: "SKILL.md modified since forging (contentHash mismatch)" });
      continue;
    }
    add(`skills/${s.skill.name}/SKILL.md`, s.markdown);
    add(`skills/${s.skill.name}/skill.agentlearn.json`, JSON.stringify(s.skill, null, 2) + "\n");
    skills++;
  }
  if (leaks.length)
    throw new BundleError(`Export refused: secret-like content found in ${leaks.join("; ")}. Nothing was written.`);
  const now = o.now ?? new Date();
  const bundle: Bundle = {
    schemaVersion: SCHEMA_VERSION,
    kind: "agentlearn-bundle",
    id: sortableId("bnd", now.getTime()),
    createdAt: now.toISOString(),
    generator: GENERATOR,
    audience,
    source: { project: o.project ?? store.manifest.project.name },
    files,
    digest: digestOf(files),
  };
  return { bundle: Bundle.parse(bundle), lessons, skills, omitted };
}

export function writeBundle(path: string, b: Bundle): void {
  writeFileSync(path, JSON.stringify(b, null, 2) + "\n", { mode: 0o600 });
}

const LESSON_PATH = /^lessons\/(les_[a-z0-9]+)\.json$/;
const SKILL_PATH = /^skills\/([a-z0-9]+(?:-[a-z0-9]+)*)\/(SKILL\.md|skill\.agentlearn\.json)$/;

/** Structural + integrity validation. Throws BundleError on anything off. Pure. */
export function verifyBundle(raw: unknown): Bundle {
  const parsed = Bundle.safeParse(raw);
  if (!parsed.success)
    throw new BundleError(`Not a valid agentlearn bundle: ${parsed.error.issues[0]?.message ?? "schema mismatch"}`);
  const b = parsed.data;
  if (!isCompatibleSchemaVersion(b.schemaVersion))
    throw new BundleError(`Unsupported schema version ${b.schemaVersion}`);
  if (b.files.length > LIMITS.maxFiles)
    throw new BundleError(`Too many files (${b.files.length} > ${LIMITS.maxFiles})`);
  let total = 0;
  const seen = new Set<string>();
  for (const f of b.files) {
    if (!LESSON_PATH.test(f.path) && !SKILL_PATH.test(f.path))
      throw new BundleError(`Unexpected or unsafe path in bundle: "${f.path}"`);
    if (seen.has(f.path)) throw new BundleError(`Duplicate path: ${f.path}`);
    seen.add(f.path);
    const size = Buffer.byteLength(f.content);
    total += size;
    if (size > LIMITS.maxFileBytes) throw new BundleError(`File too large: ${f.path}`);
    if (sha256(f.content) !== f.sha256) throw new BundleError(`Checksum mismatch for ${f.path}: bundle was modified`);
  }
  if (total > LIMITS.maxBundleBytes) throw new BundleError("Bundle too large");
  if (digestOf(b.files) !== b.digest) throw new BundleError("Bundle digest mismatch: file list was modified");
  return b;
}

export interface ImportOptions {
  from?: string;
  now?: Date;
  dryRun?: boolean;
}
export interface ImportResult {
  bundleId: string;
  lessons: { imported: string[]; skipped: { id: string; reason: string }[] };
  skills: { imported: string[]; skipped: { name: string; reason: string }[] };
}

export function importBundle(store: Store, raw: unknown, o: ImportOptions = {}): ImportResult {
  const b = verifyBundle(raw);
  const now = (o.now ?? new Date()).toISOString();
  const imported = (orig: { status?: string; trust?: string }) => ({
    from: o.from ?? b.source.project,
    bundleId: b.id,
    importedAt: now,
    ...(orig.status ? { originalStatus: orig.status } : {}),
    ...(orig.trust ? { originalTrust: orig.trust } : {}),
  });
  const res: ImportResult = {
    bundleId: b.id,
    lessons: { imported: [], skipped: [] },
    skills: { imported: [], skipped: [] },
  };
  const existing = store.lessons();
  const policy = readPolicyTexts(store.root);

  for (const f of b.files) {
    const lm = LESSON_PATH.exec(f.path);
    if (!lm) continue;
    const id = lm[1]!;
    let l: LessonT;
    try {
      l = Lesson.parse(JSON.parse(f.content));
    } catch (e) {
      res.lessons.skipped.push({ id, reason: `invalid lesson: ${String(e).slice(0, 80)}` });
      continue;
    }
    if (l.id !== id) {
      res.lessons.skipped.push({ id, reason: "id does not match file name" });
      continue;
    }
    if (existing.some((x) => x.id === l.id || x.fingerprint === l.fingerprint)) {
      res.lessons.skipped.push({ id, reason: "already present (same id or fingerprint)" });
      continue;
    }
    const { org: _orgTag, ...lessonBody } = l;
    void _orgTag; // an imported artifact belongs to the importing project, never to the exporter's org
    const safe: LessonT = {
      ...lessonBody,
      trust: "untrusted",
      validation: { status: "candidate", notes: `imported from ${b.source.project}; must be re-validated locally` },
      provenance: { ...l.provenance, imported: imported({ status: l.validation.status, trust: l.trust }) },
    };
    if (!o.dryRun) store.putLesson(safe);
    res.lessons.imported.push(id);
  }

  const names = new Set(b.files.map((f) => SKILL_PATH.exec(f.path)?.[1]).filter((x): x is string => !!x));
  for (const name of names) {
    const md = b.files.find((f) => f.path === `skills/${name}/SKILL.md`);
    const sc = b.files.find((f) => f.path === `skills/${name}/skill.agentlearn.json`);
    const skip = (reason: string) => res.skills.skipped.push({ name, reason });
    if (!md || !sc || !SKILL_NAME_RE.test(name)) {
      skip("incomplete (needs SKILL.md and skill.agentlearn.json)");
      continue;
    }
    let s: SkillT;
    try {
      s = Skill.parse(JSON.parse(sc.content));
    } catch (e) {
      skip(`invalid skill sidecar: ${String(e).slice(0, 80)}`);
      continue;
    }
    if (s.name !== name) {
      skip("sidecar name does not match directory");
      continue;
    }
    if (sha256(md.content) !== s.contentHash) {
      skip("SKILL.md does not match the sidecar's contentHash");
      continue;
    }
    const lint = lintSkill(md.content, { expectedName: name, policyTexts: policy });
    if (!lint.passed) {
      skip(`failed local safety lint: ${lint.findings.join("; ")}`);
      continue;
    }
    const have = readSkill(store.root, name);
    if (have) {
      skip(
        have.skill.contentHash === s.contentHash
          ? "identical skill already present"
          : "a different skill with this name already exists locally",
      );
      continue;
    }
    const { org: _skillOrg, ...skillBody } = s;
    void _skillOrg;
    const safe: SkillT = {
      ...skillBody,
      trust: "untrusted",
      validation: { status: "candidate", notes: `imported from ${b.source.project}; must be evaluated locally` },
      provenance: { ...s.provenance, imported: imported({ status: s.validation.status, trust: s.trust }) },
    };
    if (!o.dryRun) writeSkill(store.root, safe, md.content);
    res.skills.imported.push(name);
  }
  return res;
}

export function readBundleFile(path: string): unknown {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch (e) {
    throw new BundleError(`Cannot read bundle ${path}: ${String(e).slice(0, 100)}`);
  }
}

/** Sets privacy on a lesson or skill so it can be shared with a wider audience (explicit user action). */
export function setPrivacy(store: Store, ref: string, privacy: "private" | "team" | "public"): string {
  const l = store.getLesson(ref);
  if (l) {
    store.putLesson({ ...l, privacy });
    return `lesson ${l.id}`;
  }
  const s = listSkills(store.root).find((x) => x.skill.name === ref || x.skill.id === ref);
  if (s) {
    writeSkill(store.root, { ...s.skill, privacy }, s.markdown);
    return `skill ${s.skill.name}`;
  }
  throw new BundleError(`No lesson or skill "${ref}".`);
}
