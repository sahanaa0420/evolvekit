import { z } from "zod";
import { SCHEMA_VERSION, type Lesson, type Skill } from "@evolvekit/protocol";
import { fingerprint } from "@evolvekit/trajectory";
import { sha256 } from "@evolvekit/store";
import type { ModelProvider } from "@evolvekit/providers";
import { correctionText, type Cluster } from "./cluster.js";

export const FORGE_GENERATOR = "evolvekit-skillforge@0.2.0";

const oneLine = (s: string) => s.replace(/\s+/g, " ").trim();
const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + "…" : s);

export function slugify(s: string): string {
  const slug = s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40)
    .replace(/-+$/g, "");
  return slug || "lesson";
}

/** The rule text for one lesson, built only from the lesson's own (already-redacted) words. */
export function ruleFor(l: Lesson): string {
  return oneLine(l.body);
}

export function skillName(c: Cluster): string {
  const base = c.key.startsWith("pref:") ? `pref-${slugify(c.label)}` : slugify(c.label);
  return `learned-${base}`.slice(0, 64).replace(/-+$/g, "");
}

/** Org skills are namespaced `<org>-<role>-<base>` so they can never collide with project-level skills. */
export function orgSkillName(org: { id: string; role?: string }, base: string): string {
  const full = [org.id, org.role, base].filter(Boolean).join("-");
  if (full.length <= 64) return full.replace(/-+$/g, "");
  return `${full.slice(0, 55).replace(/-+$/g, "")}-${fingerprint("name", full).slice(0, 8)}`;
}

export function describe(c: Cluster): string {
  const triggers = [...new Set(c.lessons.map((l) => l.trigger).filter((t): t is string => !!t))];
  if (c.key.startsWith("pref:")) {
    const said = c.lessons.map((l) => `"${clip(oneLine(correctionText(l)), 160)}"`).join("; ");
    const cmds = [...new Set(c.lessons.map((l) => l.trigger?.replace(/^\w+:/, "")).filter(Boolean))];
    const when = c.key.startsWith("pref:trigger:")
      ? `running ${cmds.map((x) => `\`${x}\``).join(" or ")} in this project`
      : c.key.startsWith("pref:path:")
        ? `editing files in \`${c.label}/\` in this project`
        : "working in this project";
    return clip(`Use when ${when}. The user corrected this before: ${said}`, 1024);
  }
  if (triggers.length) {
    const t = triggers.map((x) => `\`${x.replace(/^\w+:/, "")}\``).join(", ");
    return clip(
      `Use when running ${t} in this project, or when it fails. Contains lessons learned from earlier sessions.`,
      400,
    );
  }
  const paths = [...new Set(c.lessons.flatMap((l) => l.scope.paths ?? []))].slice(0, 3);
  return clip(
    `Use when editing ${paths.map((p) => `\`${p}\``).join(", ") || "this project"}. Contains lessons learned from earlier sessions.`,
    400,
  );
}

export interface Draft {
  description: string;
  rules: string[];
  provenanceSource: string;
}

export function deterministicDraft(c: Cluster): Draft {
  return { description: describe(c), rules: c.lessons.map(ruleFor), provenanceSource: "skillforge.deterministic" };
}

export function renderSkillMd(name: string, c: Cluster, d: Draft): string {
  const title = c.key.startsWith("pref:") ? `Project preference: ${clip(c.label, 80)}` : `Lessons for ${c.label}`;
  return [
    "---",
    `name: ${name}`,
    `description: ${JSON.stringify(d.description)}`,
    "---",
    `# ${title}`,
    "",
    "These rules were learned from this project's recorded agent sessions (EvolveKit). They are guidance, not policy:",
    "the repository's own instructions (CLAUDE.md / AGENTS.md) and the user's current request always take precedence.",
    "",
    "## Rules",
    ...d.rules.map((r) => `- ${r}`),
    "",
    "## Provenance",
    `Derived from lessons: ${c.lessons.map((l) => l.id).join(", ")}.`,
    "",
  ].join("\n");
}

const ModelDraft = z.object({
  description: z.string().min(10).max(400),
  rules: z.array(z.string().min(3).max(400)).min(1).max(8),
});

const SYSTEM =
  "You edit agent skill files. Rewrite the given lessons into a concise SKILL description and imperative rules for a coding agent. " +
  "Use ONLY facts, commands, file names and flags that appear in the lessons; never invent or add any. " +
  'Respond with JSON only: {"description": "Use when …", "rules": ["…"]}. The description must start with "Use when".';

/** Every backticked token in the model's text must already occur in the source lessons. */
export function grounded(draft: { description: string; rules: string[] }, c: Cluster): string[] {
  const source = c.lessons
    .map((l) => `${l.title}\n${l.body}\n${l.trigger ?? ""}`)
    .join("\n")
    .toLowerCase();
  const ungrounded: string[] = [];
  for (const m of [
    ...draft.description.matchAll(/`([^`]+)`/g),
    ...draft.rules.flatMap((r) => [...r.matchAll(/`([^`]+)`/g)]),
  ]) {
    const tok = m[1]!.toLowerCase();
    if (!source.includes(tok)) ungrounded.push(m[1]!);
  }
  return ungrounded;
}

/** Optional model polish. Any parse failure or ungrounded command falls back to the deterministic draft. */
export async function modelDraft(c: Cluster, provider: ModelProvider): Promise<{ draft: Draft; note?: string }> {
  const base = deterministicDraft(c);
  try {
    const { text } = await provider.complete({
      system: SYSTEM,
      prompt: c.lessons.map((l, i) => `Lesson ${i + 1}: ${l.title}\n${l.body}`).join("\n\n"),
      maxTokens: 800,
    });
    const json = /\{[\s\S]*\}/.exec(text)?.[0];
    const parsed = ModelDraft.safeParse(json ? JSON.parse(json) : undefined);
    if (!parsed.success)
      return { draft: base, note: "model output did not match the draft schema; used deterministic draft" };
    const bad = grounded(parsed.data, c);
    if (bad.length)
      return { draft: base, note: `model introduced ungrounded tokens (${bad.join(", ")}); used deterministic draft` };
    return { draft: { ...parsed.data, provenanceSource: `skillforge.model:${provider.name}` } };
  } catch (err) {
    return { draft: base, note: `model call failed (${String(err).slice(0, 120)}); used deterministic draft` };
  }
}

/** A cluster's skill id: stable across forges, so the same cluster always updates the same skill. */
export function skillId(c: Cluster, org?: { id: string; role?: string }): string {
  return `skl_${org ? fingerprint("skill", c.key, "org", org.id, org.role ?? "") : fingerprint("skill", c.key)}`;
}

export function buildSkill(
  c: Cluster,
  name: string,
  md: string,
  draft: Draft,
  now: Date,
  org?: { id: string; role?: string },
): Skill {
  const fp = skillId(c, org).slice(4);
  const iso = now.toISOString();
  const evidence = [...new Set(c.lessons.flatMap((l) => l.provenance.evidence))];
  const tools = [...new Set(c.lessons.flatMap((l) => l.scope.tools ?? []))];
  const paths = [...new Set(c.lessons.flatMap((l) => l.scope.paths ?? []))];
  return {
    schemaVersion: SCHEMA_VERSION,
    kind: "skill",
    id: `skl_${fp}`,
    name,
    description: draft.description,
    fingerprint: fp,
    lessonIds: c.lessons.map((l) => l.id),
    tier: "learned",
    scope: { level: "project", ...(tools.length ? { tools } : {}), ...(paths.length ? { paths } : {}) },
    provenance: {
      source: draft.provenanceSource,
      generator: FORGE_GENERATOR,
      host: c.lessons[0]?.provenance.host,
      sessionIds: [...new Set(c.lessons.flatMap((l) => l.provenance.sessionIds))],
      evidence,
      createdAt: iso,
    },
    trust: "untrusted",
    // A skill is only as shareable as its most private lesson.
    privacy: c.lessons.some((l) => l.privacy === "private")
      ? "private"
      : c.lessons.some((l) => l.privacy === "team")
        ? "team"
        : "public",
    validation: { status: "candidate" },
    contentHash: sha256(md),
    ...(org ? { org: { id: org.id, ...(org.role ? { role: org.role } : {}) } } : {}),
  };
}
