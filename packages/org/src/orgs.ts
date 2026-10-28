import { bwrapStatus } from "./isolation.js";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import {
  ORG_SCHEMA_VERSION,
  Org,
  Role,
  SLUG_RE,
  getTemplate,
  lintPolicy,
  roleFromTemplate,
  type OrgInput,
  type OrgType,
  type PolicyWarning,
} from "@evolvekit/policy";
import { listAgents, spendOf, isKilled, isStopped, ACTIVE } from "./agents.js";
import { listApprovals } from "./approvals.js";
import { listDir, orgDir, orgsDir, OrgError, paths, writeAtomic, ensureDir } from "./layout.js";
import { parseOrgYaml, stringifyOrg } from "./yaml.js";

export const DEFAULT_TEMPLATES: Record<OrgType, string[]> = {
  engineering: ["backend-engineer", "code-reviewer", "unit-test-engineer", "documentation-engineer"],
  testing: ["unit-test-engineer", "e2e-test-engineer", "adversarial-qa"],
  marketing: ["marketer", "copywriter", "social-publisher", "seo-analyst"],
  custom: ["code-reviewer"],
};

export interface CreateOrgInput {
  id?: string;
  name: string;
  goal: string;
  type: OrgType;
  scope?: OrgInput["scope"];
  budget?: OrgInput["budget"];
  model?: string;
  host?: "claude" | "codex";
  sandbox?: OrgInput["sandbox"];
  approvals?: OrgInput["approvals"];
  verify?: OrgInput["verify"];
  curation?: OrgInput["curation"];
  supervisor?: OrgInput["supervisor"];
  /** Role template ids, or `{template, id}` to instantiate under another role id. Defaults per org type. */
  templates?: (string | { template: string; id?: string })[];
  /** Fully specified roles (merged after the templates). */
  roles?: Role[];
}

export const slugify = (s: string): string =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48) || "org";

export function buildOrg(i: CreateOrgInput): Org {
  const roles: Role[] = [];
  const chosen = i.templates ?? (i.roles?.length ? [] : DEFAULT_TEMPLATES[i.type]);
  for (const t of chosen) {
    const tid = typeof t === "string" ? t : t.template;
    if (!getTemplate(tid)) throw new OrgError(`Unknown role template "${tid}". See \`evolve org templates\`.`);
    roles.push(roleFromTemplate(tid, typeof t === "string" ? tid : (t.id ?? tid)));
  }
  roles.push(...(i.roles ?? []));
  const id = i.id ?? slugify(i.name);
  if (!SLUG_RE.test(id)) throw new OrgError(`invalid org id "${id}" (lowercase letters, digits, dashes; max 48)`);
  const r = Org.safeParse({
    version: ORG_SCHEMA_VERSION,
    id,
    name: i.name,
    goal: i.goal,
    type: i.type,
    ...(i.scope ? { scope: i.scope } : {}),
    ...(i.budget ? { budget: i.budget } : {}),
    ...(i.model ? { model: i.model } : {}),
    ...(i.host ? { host: i.host } : {}),
    ...(i.sandbox ? { sandbox: i.sandbox } : {}),
    ...(i.approvals ? { approvals: i.approvals } : {}),
    ...(i.verify ? { verify: i.verify } : {}),
    ...(i.curation ? { curation: i.curation } : {}),
    ...(i.supervisor ? { supervisor: i.supervisor } : {}),
    roles,
  });
  if (!r.success)
    throw new OrgError(
      "Invalid org:\n" + r.error.issues.map((x) => `  - ${x.path.join(".") || "(root)"}: ${x.message}`).join("\n"),
    );
  return r.data;
}

export function saveOrg(root: string, org: Org): void {
  writeAtomic(paths(root, org.id).org, stringifyOrg(org));
}

/** Run data that must never be committed by a stray `git add -A`: agent clones (embedded repos), raw logs and traces. */
export const ORG_GITIGNORE = [
  "orgs/*/sandboxes/",
  "orgs/*/runs/",
  "orgs/*/traces/",
  "orgs/*/agents/",
  "orgs/*/sessions.jsonl",
];

/** Appends any missing ORG_GITIGNORE lines to `.agentlearn/.gitignore` (older projects get them on the next org create). */
export function ensureOrgGitignore(root: string): void {
  const p = join(root, ".agentlearn", ".gitignore");
  const cur = existsSync(p) ? readFileSync(p, "utf8") : "";
  const have = new Set(cur.split("\n").map((l) => l.trim()));
  const add = ORG_GITIGNORE.filter((l) => !have.has(l));
  if (!add.length) return;
  writeFileSync(
    p,
    `${cur}${cur && !cur.endsWith("\n") ? "\n" : ""}${cur.includes("EvolveKit orgs") ? "" : "# EvolveKit orgs: agent clones, raw runs and traces stay local\n"}${add.join("\n")}\n`,
  );
}

export function createOrg(root: string, input: CreateOrgInput): Org {
  const org = buildOrg(input);
  if (existsSync(paths(root, org.id).org)) throw new OrgError(`Org "${org.id}" already exists.`);
  ensureDir(orgDir(root, org.id));
  saveOrg(root, org);
  ensureOrgGitignore(root);
  return org;
}

export function loadOrg(root: string, id: string): Org {
  const p = paths(root, id).org;
  if (!existsSync(p)) throw new OrgError(`No org "${id}". See \`evolve org list\`.`);
  return parseOrgYaml(readFileSync(p, "utf8"));
}

export function tryLoadOrg(root: string, id: string): Org | undefined {
  try {
    return loadOrg(root, id);
  } catch {
    return undefined;
  }
}

export function deleteOrg(root: string, id: string): void {
  const running = listAgents(root, id).filter((a) => ACTIVE.includes(a.status));
  if (running.length) throw new OrgError(`Org ${id} has running agents; kill it first.`);
  rmSync(orgDir(root, id), { recursive: true, force: true });
}

/** Replaces or adds one role (zod-validated). The guard re-reads org.yaml on every call, so edits apply live. */
export function upsertRole(root: string, orgId: string, role: unknown): Org {
  const r = Role.safeParse(role);
  if (!r.success)
    throw new OrgError(
      "Invalid role:\n" + r.error.issues.map((x) => `  - ${x.path.join(".")}: ${x.message}`).join("\n"),
    );
  const org = loadOrg(root, orgId);
  const roles = org.roles.some((x) => x.id === r.data.id)
    ? org.roles.map((x) => (x.id === r.data.id ? r.data : x))
    : [...org.roles, r.data];
  const next = Org.parse({ ...org, roles });
  saveOrg(root, next);
  return next;
}

export function removeRole(root: string, orgId: string, roleId: string): Org {
  const org = loadOrg(root, orgId);
  if (org.roles.length <= 1) throw new OrgError("An org needs at least one role.");
  if (listAgents(root, orgId).some((a) => a.role === roleId && ACTIVE.includes(a.status)))
    throw new OrgError(`Role ${roleId} has running agents.`);
  const next = Org.parse({ ...org, roles: org.roles.filter((r) => r.id !== roleId) });
  saveOrg(root, next);
  return next;
}

export type OrgPatch = Partial<
  Pick<
    Org,
    | "name"
    | "goal"
    | "model"
    | "host"
    | "scope"
    | "budget"
    | "sandbox"
    | "approvals"
    | "verify"
    | "curation"
    | "supervisor"
  >
>;

export function updateOrg(root: string, orgId: string, patch: OrgPatch): Org {
  const org = loadOrg(root, orgId);
  const r = Org.safeParse({ ...org, ...patch });
  if (!r.success)
    throw new OrgError(
      "Invalid org:\n" + r.error.issues.map((x) => `  - ${x.path.join(".")}: ${x.message}`).join("\n"),
    );
  saveOrg(root, r.data);
  return r.data;
}

// ── validation ─────────────────────────────────────────────────────────────────────────────────────────

export interface Validation {
  ok: boolean;
  errors: string[];
  warnings: PolicyWarning[];
  org?: Org;
}

export function dockerStatus(): { available: boolean; detail: string } {
  const r = spawnSync("docker", ["info", "--format", "{{.ServerVersion}}"], { encoding: "utf8", timeout: 4_000 });
  if (r.error || r.status !== 0)
    return { available: false, detail: r.error ? "docker is not installed" : "docker daemon is not reachable" };
  return { available: true, detail: `docker ${r.stdout.trim()}` };
}

export function validateOrg(root: string, id: string): Validation {
  let org: Org;
  try {
    org = loadOrg(root, id);
  } catch (e) {
    return { ok: false, errors: [(e as Error).message], warnings: [] };
  }
  const errors: string[] = [];
  const warnings: PolicyWarning[] = [];
  if (org.id !== id) errors.push(`org.yaml id "${org.id}" does not match its directory "${id}"`);
  for (const r of org.roles) warnings.push(...lintPolicy(r.id, r.policy, org.type));
  const w = (message: string) => warnings.push({ role: "(org)", message });
  for (const repo of org.scope.repos) {
    const p = resolve(root, repo);
    if (!p.startsWith(resolve(root))) errors.push(`scope.repos "${repo}" is outside the project`);
    else if (!existsSync(p)) errors.push(`scope.repos "${repo}" does not exist`);
  }
  if (org.sandbox.mode === "container")
    errors.push(
      "sandbox.mode: container (docker/podman) is not implemented; use sandbox.isolation: bwrap for kernel-level containment",
    );
  if (org.sandbox.isolation === "bwrap" && !bwrapStatus().available)
    errors.push(`sandbox.isolation is bwrap but it is unavailable here: ${bwrapStatus().detail}`);
  if (org.host === "codex") {
    w(
      "host codex is experimental: hooks are a guardrail, not a boundary; no kernel isolation; no live USD metering (the agent's cap is booked as an upper bound); hosted tools such as web search bypass hooks; not run against a real model here",
    );
    if (org.sandbox.isolation === "bwrap") errors.push("sandbox.isolation bwrap is not supported with host codex");
  } else if (org.sandbox.isolation === "none")
    w(
      "sandbox.isolation is none: agents run as your OS user in a plain directory sandbox (policy only, no containment)",
    );
  if (org.sandbox.isolation !== "none" && org.type === "marketing")
    w("marketing orgs have no shell or files to contain; isolation adds nothing there");
  if (org.type === "marketing" && org.sandbox.mode === "worktree") errors.push("marketing orgs have no repo sandbox");
  if (org.type === "marketing" && org.sandbox.mode === "container")
    errors.push("marketing orgs run without a shell; container mode does not apply");
  if (org.scope.network.length === 0) w("scope.network is empty: no role can reach the network");
  if (org.budget.agentUsd > org.budget.orgUsd)
    w("agentUsd is larger than orgUsd; each agent is capped by the remaining org budget");
  return { ok: errors.length === 0, errors, warnings, org };
}

// ── listing ────────────────────────────────────────────────────────────────────────────────────────────

export interface OrgSummary {
  id: string;
  name: string;
  goal: string;
  type: OrgType;
  roles: number;
  state: "active" | "stopped" | "killed";
  agents: { total: number; running: number };
  spend: { actualUsd: number; reservedUsd: number; orgUsd: number; agentUsd: number };
  pendingApprovals: number;
  invalid?: string;
}

export function summarizeOrg(root: string, id: string): OrgSummary {
  const sp = spendOf(root, id);
  const agents = listAgents(root, id);
  let org: Org | undefined;
  let invalid: string | undefined;
  try {
    org = loadOrg(root, id);
  } catch (e) {
    invalid = (e as Error).message.split("\n")[0];
  }
  return {
    id,
    name: org?.name ?? id,
    goal: org?.goal ?? "",
    type: org?.type ?? "custom",
    roles: org?.roles.length ?? 0,
    state: isKilled(root, id) ? "killed" : isStopped(root, id) ? "stopped" : "active",
    agents: { total: agents.length, running: agents.filter((a) => ACTIVE.includes(a.status)).length },
    spend: {
      actualUsd: sp.actualUsd,
      reservedUsd: sp.reservedUsd,
      orgUsd: org?.budget.orgUsd ?? 0,
      agentUsd: org?.budget.agentUsd ?? 0,
    },
    pendingApprovals: listApprovals(root, id, "pending").length,
    ...(invalid ? { invalid } : {}),
  };
}

export function listOrgs(root: string): OrgSummary[] {
  return listDir(orgsDir(root))
    .filter((d) => SLUG_RE.test(d) && existsSync(paths(root, d).org))
    .sort()
    .map((d) => summarizeOrg(root, d));
}

// ── verify / curate / evolve settings ──────────────────────────────────────────────────────────────────

const CONFIG_ROOTS = ["verify", "curation", "supervisor"] as const;

/**
 * `evolve org config <id> verify.critic.enabled=true supervisor.metric.name=pass-rate …`: sets keys under
 * verify, curation or supervisor only (never roles, scope, budget or policy), then validates the whole org.
 * Values are JSON when they parse as JSON (true, 3, 0.05), else a string.
 */
export function configureOrg(root: string, orgId: string, assignments: string[]): Org {
  const org = loadOrg(root, orgId);
  const next: Record<string, unknown> = {
    verify: structuredClone(org.verify),
    curation: structuredClone(org.curation),
    supervisor: structuredClone(org.supervisor),
  };
  for (const a of assignments) {
    const eq = a.indexOf("=");
    if (eq < 1) throw new OrgError(`"${a}" is not KEY=VALUE`);
    const path = a.slice(0, eq).split(".");
    if (!(CONFIG_ROOTS as readonly string[]).includes(path[0] ?? ""))
      throw new OrgError(
        `"${path[0]}" cannot be set here: only ${CONFIG_ROOTS.join(", ")} (use org.yaml for the rest)`,
      );
    if (path.some((k) => k === "__proto__" || k === "constructor" || k === "prototype"))
      throw new OrgError(`bad key "${a.slice(0, eq)}"`);
    const raw = a.slice(eq + 1);
    let val: unknown = raw;
    try {
      val = JSON.parse(raw);
    } catch {
      /* a plain string */
    }
    let cur = next as Record<string, unknown>;
    for (const k of path.slice(0, -1)) {
      const n = cur[k];
      cur = (typeof n === "object" && n !== null ? n : (cur[k] = {})) as Record<string, unknown>;
    }
    cur[path.at(-1)!] = val;
  }
  return updateOrg(root, orgId, next as OrgPatch);
}
