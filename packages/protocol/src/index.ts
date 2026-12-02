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
  /**
   * Set when this artifact arrived from another machine/bundle. Its evidence ids need not resolve
   * locally, and its original trust/validation are NOT inherited (see `evolve import`).
   */
  imported: z
    .object({
      from: z.string(),
      bundleId: z.string(),
      importedAt: z.string().datetime(),
      originalStatus: z.string().optional(),
      originalTrust: z.string().optional(),
    })
    .optional(),
});
export type Provenance = z.infer<typeof Provenance>;

export const Trust = z.enum(["untrusted", "reviewed", "trusted"]);
export const Privacy = z.enum(["private", "team", "public"]);
export const ValidationStatus = z.enum(["candidate", "validated", "rejected", "deprecated"]);

export const Validation = z.object({
  status: ValidationStatus,
  evaluatedAt: z.string().datetime().optional(),
  notes: z.string().optional(),
  /** Evaluations (evl_*) that moved this artifact's status. */
  evaluationIds: z.array(z.string()).optional(),
  /** Human review (who/when), set only by an explicit `evolve review`. */
  reviewedBy: z.string().optional(),
  reviewedAt: z.string().datetime().optional(),
});

export const Decay = z.object({
  halfLifeDays: z.number().positive(),
  lastReinforcedAt: z.string().datetime(),
  reinforcements: z.number().int().nonnegative(),
});
export type Decay = z.infer<typeof Decay>;

/**
 * Amendment: org-scoped learning. A lesson or skill learned by an org's agents carries this tag and stays
 * inside that org (and role) unless explicitly exported with `--org`. Importing always strips it.
 */
export const OrgTag = z.object({
  id: z.string().regex(/^[a-z0-9][a-z0-9-]{0,47}$/),
  role: z
    .string()
    .regex(/^[a-z0-9][a-z0-9-]{0,47}$/)
    .optional(),
});
export type OrgTag = z.infer<typeof OrgTag>;

export const Lesson = z.object({
  schemaVersion: z.literal(SCHEMA_VERSION),
  kind: z.literal("lesson"),
  id: z.string().regex(/^les_[a-z0-9]+$/),
  /** Stable hash of the lesson's semantic content; used for dedup/reinforcement. */
  fingerprint: z.string().min(8),
  title: z.string().min(1).max(200),
  body: z.string().min(1),
  /** A model's rephrasing (reflect --provider). Kept apart from `body`, which is the evidence. */
  suggestion: z.string().max(2000).optional(),
  trigger: z.string().optional(),
  tier: PrecedenceTier.default("learned"),
  scope: Scope,
  provenance: Provenance,
  confidence: z.number().min(0).max(1),
  trust: Trust.default("untrusted"),
  privacy: Privacy.default("private"),
  validation: Validation,
  decay: Decay,
  org: OrgTag.optional(),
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

// ───────────────────────── skills, evaluations, promotions, bundles ─────────────────────────
// Additive artifacts within the 0.1 draft (see docs/protocol-agentlearn.md, "Amendments").

export const SKILL_NAME_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** Sidecar `skill.agentlearn.json` next to a portable `SKILL.md` (frontmatter: name + description only). */
export const Skill = z.object({
  schemaVersion: z.literal(SCHEMA_VERSION),
  kind: z.literal("skill"),
  id: z.string().regex(/^skl_[a-z0-9]+$/),
  /** Directory name and SKILL.md `name`; unique within a project. */
  name: z.string().regex(SKILL_NAME_RE).max(64),
  description: z.string().min(10).max(1024),
  /** Hash of the sorted lesson fingerprints this skill was synthesised from. */
  fingerprint: z.string().min(8),
  lessonIds: z.array(z.string()).min(1),
  tier: PrecedenceTier.default("learned"),
  scope: Scope,
  provenance: Provenance,
  trust: Trust.default("untrusted"),
  privacy: Privacy.default("private"),
  validation: Validation,
  /** sha256 of the SKILL.md bytes at synthesis/last approved edit. Used to detect tampering. */
  contentHash: z.string().length(64),
  org: OrgTag.optional(),
});
export type Skill = z.infer<typeof Skill>;

export const ArmStats = z.object({
  trials: z.number().int().nonnegative(),
  passes: z.number().int().nonnegative(),
  meanTurns: z.number().nonnegative().nullable(),
  meanCostUsd: z.number().nonnegative().nullable(),
  meanDurationMs: z.number().nonnegative().nullable(),
  /** Trials in which the skill was actually loaded (treatment arm only). */
  skillInvoked: z.number().int().nonnegative().optional(),
  /** Of those, trials where the agent used the Skill tool itself (the rest read the skill file directly). */
  skillTool: z.number().int().nonnegative().optional(),
});
export type ArmStats = z.infer<typeof ArmStats>;

export const TrialRecord = z.object({
  taskId: z.string(),
  arm: z.enum(["baseline", "treatment"]),
  trial: z.number().int().nonnegative(),
  passed: z.boolean(),
  turns: z.number().nullable(),
  costUsd: z.number().nullable(),
  durationMs: z.number().nullable(),
  skillInvoked: z.boolean().optional(),
  skillTool: z.boolean().optional(),
  /** Names of tools the agent called, never their content or any model reasoning. */
  toolNames: z.array(z.string()).default([]),
  verifierOutput: z.string().optional(),
  error: z.string().optional(),
  /** Model id the host reported for this trial. */
  model: z.string().optional(),
});
export type TrialRecord = z.infer<typeof TrialRecord>;

export const Evaluation = z.object({
  schemaVersion: z.literal(SCHEMA_VERSION),
  kind: z.literal("evaluation"),
  id: z.string().regex(/^evl_[a-z0-9]+$/),
  createdAt: z.string().datetime(),
  subject: z.object({ kind: z.enum(["skill", "lesson"]), id: z.string(), contentHash: z.string().optional() }),
  harness: z.object({
    name: z.string(),
    version: z.string(),
    /** `real` runners drive an actual agent; `scripted` runners exist for unit tests and can never promote. */
    runner: z.object({
      kind: z.enum(["real", "scripted"]),
      name: z.string(),
      /** The model as requested (an alias such as `haiku`). */
      model: z.string().optional(),
      /** The model id the host reported actually running. */
      resolvedModel: z.string().optional(),
    }),
  }),
  suite: z.object({
    name: z.string(),
    primaryTasks: z.array(z.string()).min(1),
    guardTasks: z.array(z.string()).default([]),
    trialsPerArm: z.number().int().positive(),
  }),
  safety: z.object({ passed: z.boolean(), findings: z.array(z.string()) }),
  baseline: ArmStats,
  treatment: ArmStats,
  guard: z.object({
    baselinePasses: z.number().int(),
    treatmentPasses: z.number().int(),
    /** The smaller arm's guard trials (v1/v2 compared raw counts over this). */
    trials: z.number().int(),
    /** gate/v3: each arm's completed guard trials, so rates are compared. */
    baselineTrials: z.number().int().optional(),
    treatmentTrials: z.number().int().optional(),
  }),
  stats: z.object({
    passRateDelta: z.number().nullable(),
    turnsRelativeChange: z.number().nullable(),
    costRelativeChange: z.number().nullable(),
    /** Fisher exact, one-sided (treatment better), on pass counts; null if undefined. */
    fisherP: z.number().nullable(),
    /** Fisher with roles swapped: small means the skill made things significantly worse. */
    reverseFisherP: z.number().nullable().optional(),
    /** One-sided permutation test that mean turns are lower with the skill (within-task under gate/v3). */
    turnsP: z.number().nullable().optional(),
    /** gate/v3 (absent on older records). */
    method: z.string().optional(),
    /** Mantel–Haenszel pass-rate difference across tasks. */
    deltaMH: z.number().nullable().optional(),
    /** 95% Newcombe hybrid-score interval for the pass-rate difference. */
    deltaCI: z.tuple([z.number(), z.number()]).nullable().optional(),
    /** Exact stratified (CMH) one-sided p: the skill helps / hurts. */
    stratifiedP: z.number().nullable().optional(),
    reverseStratifiedP: z.number().nullable().optional(),
    /** Guard pass rate with − without the skill, and the exact stratified p that it is worse. */
    guardDelta: z.number().nullable().optional(),
    guardReverseP: z.number().nullable().optional(),
  }),
  /** Total model spend of the evaluation, including retried, errored and guard trials. */
  spentUsd: z.number().nullable().optional(),
  /** Attempts whose cost the host never reported (crash, timeout): `spentUsd` is a lower bound when > 0. */
  unpricedAttempts: z.number().int().nonnegative().optional(),
  trials: z.array(TrialRecord),
  decision: z.object({
    verdict: z.enum(["promote", "hold", "reject"]),
    rule: z.string(),
    reasons: z.array(z.string()),
  }),
});
export type Evaluation = z.infer<typeof Evaluation>;

export const TRUST_LADDER = ["untrusted", "reviewed", "trusted"] as const;

export const PromotionRecord = z.object({
  schemaVersion: z.literal(SCHEMA_VERSION),
  kind: z.literal("promotion"),
  id: z.string().regex(/^prm_[a-z0-9]+$/),
  ts: z.string().datetime(),
  subject: z.object({ kind: z.enum(["skill", "lesson"]), id: z.string() }),
  field: z.enum(["validation", "trust"]),
  from: z.string(),
  to: z.string(),
  /** `gate:<policy>` for automatic decisions; `human:<name>` for review/trust; `decay`/`conflict` for demotions. */
  actor: z.string(),
  evaluationId: z.string().optional(),
  reasons: z.array(z.string()),
});
export type PromotionRecord = z.infer<typeof PromotionRecord>;

export const BundleFile = z.object({
  /** POSIX relative path inside the bundle; validated to stay inside it. */
  path: z.string().min(1),
  sha256: z.string().length(64),
  content: z.string(),
});

export const Bundle = z.object({
  schemaVersion: z.literal(SCHEMA_VERSION),
  kind: z.literal("agentlearn-bundle"),
  id: z.string().regex(/^bnd_[a-z0-9]+$/),
  createdAt: z.string().datetime(),
  generator: z.string(),
  audience: z.enum(["self", "team", "public"]),
  source: z.object({ project: z.string() }),
  files: z.array(BundleFile),
  /** sha256 over the sorted `path:sha256` lines: tamper evidence for the whole bundle. */
  digest: z.string().length(64),
});
export type Bundle = z.infer<typeof Bundle>;
