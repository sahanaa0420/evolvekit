import { z } from "zod";

/** Version of the `org.yaml` document. Bump on breaking changes; readers refuse unknown majors. */
export const ORG_SCHEMA_VERSION = 1;

export const APPROVAL_CLASSES = ["push", "deploy", "send", "delete", "publish", "install"] as const;
export const ApprovalClass = z.enum(APPROVAL_CLASSES);
export type ApprovalClass = z.infer<typeof ApprovalClass>;

export const ORG_TYPES = ["engineering", "marketing", "testing", "custom"] as const;
export const OrgType = z.enum(ORG_TYPES);
export type OrgType = z.infer<typeof OrgType>;

export const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,47}$/;
const Slug = z.string().regex(SLUG_RE, "lowercase letters, digits and dashes (max 48)");

const AllowDeny = z
  .object({
    allow: z.array(z.string().min(1).max(300)).default([]),
    deny: z.array(z.string().min(1).max(300)).default([]),
  })
  .default({});
export type AllowDeny = z.infer<typeof AllowDeny>;

/** An IAM-style policy. Everything not allowed is denied; an explicit deny always wins. */
export const Policy = z.object({
  /** Claude tool names (globs allowed, e.g. `mcp__github__*`). */
  tools: AllowDeny,
  files: z.object({ read: AllowDeny, write: AllowDeny }).default({}),
  /** Command patterns matched against each parsed simple command (`*` = any text). */
  shell: AllowDeny,
  /** Credential-like paths and environment names the role may touch (the default is none). */
  secrets: AllowDeny,
  /** Hostnames (`*.example.com` allowed). */
  network: AllowDeny,
  /** Action classes that always need a human, even when otherwise allowed. */
  approval: z.array(ApprovalClass).default([...APPROVAL_CLASSES]),
});
export type Policy = z.infer<typeof Policy>;

export const Role = z.object({
  id: Slug,
  title: z.string().max(120).optional(),
  description: z.string().max(600).optional(),
  /** Role template this was created from (informational). */
  template: z.string().max(80).optional(),
  policy: Policy,
});
export type Role = z.infer<typeof Role>;

export const Scope = z
  .object({
    /** Sandbox sources, relative to the project root. */
    repos: z.array(z.string().min(1).max(300)).default(["."]),
    /** Globs the org may MODIFY (reads are governed by roles). Empty = no extra narrowing. */
    paths: z.array(z.string().min(1).max(300)).default([]),
    /** If non-empty, only these tools may be used by any role. */
    tools: z.array(z.string().min(1).max(100)).default([]),
    /** MCP servers whose tools (`mcp__<name>__*`) may be used. */
    connectors: z.array(z.string().min(1).max(100)).default([]),
    /** Hosts any role may reach. Empty = no network at all. */
    network: z.array(z.string().min(1).max(200)).default([]),
  })
  .default({});
export type Scope = z.infer<typeof Scope>;

/** First-run defaults are deliberately small: raise them in Settings once you have seen what a run costs. */
export const DEFAULT_ORG_USD = 1;
export const DEFAULT_AGENT_USD = 0.25;
export const DEFAULT_MAX_TURNS = 15;

export const Budget = z
  .object({
    orgUsd: z.number().positive().max(10_000).default(DEFAULT_ORG_USD),
    agentUsd: z.number().positive().max(1_000).default(DEFAULT_AGENT_USD),
    maxTurns: z.number().int().positive().max(500).default(DEFAULT_MAX_TURNS),
  })
  .default({});
export type Budget = z.infer<typeof Budget>;

export const SANDBOX_MODES = ["auto", "worktree", "copy", "empty", "container"] as const;
/** `bwrap` = kernel namespaces (see docs/orgs.md). `auto` uses it when it works. `none` = directory sandbox only. */
/**
 * `auto` = the best OS backend this machine has (bwrap on Linux, seatbelt on macOS); with none it WARNS and runs
 * with policy checks only. `required` = any OS backend, and refuse to start when there is none.
 */
export const ISOLATION_MODES = ["none", "auto", "required", "bwrap", "seatbelt"] as const;

/**
 * Verify, Curate, Evolve (ADR-0015). All off by default.
 * - `verify.critic`: an independent reviewer (no tools, sees only the task and the diff) that must accept a board task
 *   before it counts as done; on "revise" the author gets the findings and tries again, up to `rounds` reviews.
 * - `curation`: classify every failed run (agent fault / environment / flaky / infeasible / noisy judge) before anything
 *   learns from it, and give new agents a few similar prior successes as context.
 * - `supervisor`: watches one metric, detects a plateau and PROPOSES team changes into the approval queue. It can never
 *   change permissions, scope, budget or isolation, and nothing it proposes applies without a human approval.
 */
export const VerifyConfig = z
  .object({
    critic: z
      .object({
        enabled: z.boolean().default(false),
        rounds: z.number().int().min(1).max(3).default(2),
        model: z.string().max(60).optional(),
        /** Cap for one review call (USD). The task's total spend is still bound by the agent cap. */
        maxUsd: z.number().positive().max(1).default(0.03),
      })
      .default({}),
  })
  .default({});
export type VerifyConfig = z.infer<typeof VerifyConfig>;

export const CurationConfig = z
  .object({
    enabled: z.boolean().default(false),
    /** How many similar prior successes to give an agent as context (0 = none). */
    retrieve: z.number().int().min(0).max(5).default(2),
  })
  .default({});
export type CurationConfig = z.infer<typeof CurationConfig>;

export const METRIC_SOURCES = ["task_pass_rate", "critic_accept_rate", "cost_per_task", "recorded", "command"] as const;
export const SupervisorConfig = z
  .object({
    enabled: z.boolean().default(false),
    metric: z
      .object({
        name: z.string().min(1).max(60),
        /** `recorded`: values you add with `evolve org metric`; `command`: a command YOU wrote prints a number (run by the CLI as you). */
        source: z.enum(METRIC_SOURCES).default("task_pass_rate"),
        command: z.string().max(300).optional(),
        direction: z.enum(["up", "down"]).default("up"),
        /** Optional goal: at or past it there is no plateau to fix. */
        target: z.number().optional(),
      })
      .optional(),
    /** Number of latest points compared, and how little they may move (fraction of the value range, absolute for 0..1 metrics). */
    window: z.number().int().min(3).max(30).default(5),
    epsilon: z.number().min(0).max(1).default(0.05),
  })
  .default({});
export type SupervisorConfig = z.infer<typeof SupervisorConfig>;

export const Org = z.object({
  version: z.literal(ORG_SCHEMA_VERSION),
  id: Slug,
  name: z.string().min(1).max(120),
  goal: z.string().min(1).max(2000),
  type: OrgType,
  scope: Scope,
  budget: Budget,
  /** Agent host. `codex` is experimental: see docs/orgs.md (Codex host) for what is and is not enforced. */
  host: z.enum(["claude", "codex"]).default("claude"),
  /** Model alias passed to the host (cheap by default). */
  model: z.string().max(60).default("haiku"),
  sandbox: z
    .object({ mode: z.enum(SANDBOX_MODES).default("auto"), isolation: z.enum(ISOLATION_MODES).default("none") })
    .default({}),
  /**
   * An action that needs approval is held (the tool call blocks) for up to `waitSeconds` while a human decides:
   * approve releases it, reject or timeout returns a clear message. 0 = the old behaviour: fail at once and queue it.
   */
  approvals: z.object({ waitSeconds: z.number().int().min(0).max(900).default(300) }).default({}),
  verify: VerifyConfig,
  curation: CurationConfig,
  supervisor: SupervisorConfig,
  roles: z
    .array(Role)
    .min(1)
    .max(40)
    .refine((rs) => new Set(rs.map((r) => r.id)).size === rs.length, "role ids must be unique"),
});
export type Org = z.infer<typeof Org>;
export type OrgInput = z.input<typeof Org>;

export interface Principal {
  org: string;
  role: string;
  agent: string;
  type: OrgType;
  policy: Policy;
  scope: Scope;
}

export function principalFor(org: Org, roleId: string, agent: string): Principal {
  const role = org.roles.find((r) => r.id === roleId);
  if (!role) throw new Error(`org ${org.id} has no role "${roleId}"`);
  return { org: org.id, role: role.id, agent, type: org.type, policy: role.policy, scope: org.scope };
}
