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

export const Budget = z
  .object({
    orgUsd: z.number().positive().max(10_000).default(5),
    agentUsd: z.number().positive().max(1_000).default(1),
    maxTurns: z.number().int().positive().max(500).default(20),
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
