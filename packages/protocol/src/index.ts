/**
 * @evolvekit/protocol — the versioned `.agentlearn/` interchange format.
 *
 * Everything a host adapter or tool needs to read/write learned capability
 * lives here as zod schemas so it can be validated at every boundary.
 */
import { z } from "zod";

export const SCHEMA_VERSION = "0.1" as const;
export const AGENTLEARN_DIR = ".agentlearn" as const;
export const IGNORE_FILE = ".agentlearnignore" as const;

/** Precedence, highest first. Lower tiers must never override higher ones. */
export const PRECEDENCE = ["human", "repo-policy", "validated-skill", "learned", "general"] as const;
export const PrecedenceTier = z.enum(PRECEDENCE);
export type PrecedenceTier = z.infer<typeof PrecedenceTier>;

/** Returns negative if a outranks b. */
export function comparePrecedence(a: PrecedenceTier, b: PrecedenceTier): number {
  return PRECEDENCE.indexOf(a) - PRECEDENCE.indexOf(b);
}

export const Scope = z.object({
  level: z.enum(["session", "project", "user", "global"]),
  paths: z.array(z.string()).optional(),
  tools: z.array(z.string()).optional(),
  hosts: z.array(z.string()).optional(),
});
export type Scope = z.infer<typeof Scope>;

export const Provenance = z.object({
  /** e.g. "reflex.heuristic:failure-success", "human", "model:mock" */
  source: z.string().min(1),
  generator: z.string().min(1),
  host: z.string().optional(),
  sessionIds: z.array(z.string()).default([]),
  /** Event ids (evt_*) that justify this artifact. */
  evidence: z.array(z.string()).min(1),
  createdAt: z.string().datetime(),
});
export type Provenance = z.infer<typeof Provenance>;

export const Trust = z.enum(["untrusted", "reviewed", "trusted"]);
export const Privacy = z.enum(["private", "team", "public"]);
export const ValidationStatus = z.enum(["candidate", "validated", "rejected", "deprecated"]);

export const Validation = z.object({
  status: ValidationStatus,
  evaluatedAt: z.string().datetime().optional(),
  notes: z.string().optional(),
});

export const Decay = z.object({
  halfLifeDays: z.number().positive(),
  lastReinforcedAt: z.string().datetime(),
  reinforcements: z.number().int().nonnegative(),
});
export type Decay = z.infer<typeof Decay>;

export const Lesson = z.object({
  schemaVersion: z.literal(SCHEMA_VERSION),
  kind: z.literal("lesson"),
  id: z.string().regex(/^les_[a-z0-9]+$/),
  /** Stable hash of the lesson's semantic content; used for dedup/reinforcement. */
  fingerprint: z.string().min(8),
  title: z.string().min(1).max(200),
  body: z.string().min(1),
  trigger: z.string().optional(),
  tier: PrecedenceTier.default("learned"),
  scope: Scope,
  provenance: Provenance,
  confidence: z.number().min(0).max(1),
  trust: Trust.default("untrusted"),
  privacy: Privacy.default("private"),
  validation: Validation,
  decay: Decay,
});
export type Lesson = z.infer<typeof Lesson>;

export const Manifest = z.object({
  schemaVersion: z.literal(SCHEMA_VERSION),
  kind: z.literal("agentlearn-manifest"),
  createdAt: z.string().datetime(),
  project: z.object({ name: z.string() }),
  privacy: z.object({
    /** Never persisted, regardless of host: model chain-of-thought. */
    recordReasoning: z.literal(false),
    maxFieldBytes: z.number().int().positive(),
  }),
});
export type Manifest = z.infer<typeof Manifest>;

/** Effective weight after exponential decay (0..1 multiplier on confidence). */
export function decayedConfidence(l: Pick<Lesson, "confidence" | "decay">, now = new Date()): number {
  const ageDays = (now.getTime() - Date.parse(l.decay.lastReinforcedAt)) / 86_400_000;
  return l.confidence * Math.pow(0.5, Math.max(0, ageDays) / l.decay.halfLifeDays);
}

export function isCompatibleSchemaVersion(v: string): boolean {
  const parse = (x: string) => x.split(".").map((n) => Number.parseInt(n, 10));
  const [maj, min] = parse(v);
  const [cmaj, cmin] = parse(SCHEMA_VERSION);
  if (maj === undefined || min === undefined || Number.isNaN(maj) || Number.isNaN(min)) return false;
  return maj === cmaj && min <= (cmin ?? 0);
}
