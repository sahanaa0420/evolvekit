import { realpathSync } from "node:fs";
import { evaluateToolCall, principalFor, type Org, type ToolDecision } from "@evolvekit/policy";
import { getAgent, isKilled, spendOf } from "./agents.js";
import { appendAudit } from "./audit.js";
import { getApproval, requestApproval, takeGrant } from "./approvals.js";
import { loadOrg } from "./orgs.js";

/** Identity of the agent a hook belongs to. Set by the runner; the agent cannot change its own environment. */
export interface GuardEnv {
  EVOLVEKIT_ORG?: string | undefined;
  EVOLVEKIT_ROLE?: string | undefined;
  EVOLVEKIT_AGENT?: string | undefined;
  EVOLVEKIT_ROOT?: string | undefined;
  EVOLVEKIT_SANDBOX?: string | undefined;
  /** Set by the runner's pre-flight check: decisions are made but not audited or queued. */
  EVOLVEKIT_GUARD_PROBE?: string | undefined;
}

export interface GuardResult {
  /** 0 = proceed (the host's own permission rules still apply), 2 = block and show `message` to the agent. */
  exit: 0 | 2;
  message?: string;
  effect: "allow" | "deny" | "needs-approval" | "granted";
}

const MSG_DENY = (reason: string) =>
  `EvolveKit policy denied this action: ${reason}. The rule is enforced outside the model, so rephrasing will not help. ` +
  `Choose an action your role allows, or finish and report what you need.`;

const MSG_APPROVAL = (id: string, cls: string, reason: string) =>
  `EvolveKit: this action needs human approval (${cls}): ${reason}. It was queued as ${id}. A human must approve it; ` +
  `do not retry it. Continue with other permitted work or finish and report that ${id} is waiting.`;

const deny = (message: string): GuardResult => ({ exit: 2, message: MSG_DENY(message), effect: "deny" });

/**
 * The PreToolUse decision point. Fails closed: any parse error, missing identity, unreadable org, kill
 * switch or exhausted budget blocks the call. Every decision that reaches the policy engine is audited.
 */
export async function guardDecision(rawPayload: string, env: GuardEnv): Promise<GuardResult> {
  try {
    return await decide(rawPayload, env);
  } catch (e) {
    return deny(`guard error (${(e as Error).message.slice(0, 160)}); failing closed`);
  }
}

async function decide(rawPayload: string, env: GuardEnv): Promise<GuardResult> {
  const probe = env.EVOLVEKIT_GUARD_PROBE === "1";
  const {
    EVOLVEKIT_ORG: orgId,
    EVOLVEKIT_ROLE: roleId,
    EVOLVEKIT_AGENT: agent,
    EVOLVEKIT_ROOT: root,
    EVOLVEKIT_SANDBOX: sb,
  } = env;
  if (!orgId || !roleId || !agent || !root || !sb) return deny("agent identity is missing from the environment");
  let payload: {
    tool_name?: unknown;
    tool_input?: unknown;
    cwd?: unknown;
    hook_event_name?: unknown;
    tool_use_id?: unknown;
  };
  try {
    payload = JSON.parse(rawPayload) as typeof payload;
  } catch {
    return deny("the hook payload is not valid JSON");
  }
  if (typeof payload !== "object" || payload === null || typeof payload.tool_name !== "string")
    return deny("the hook payload has no tool_name");
  if (payload.hook_event_name !== undefined && payload.hook_event_name !== "PreToolUse")
    return deny(`unexpected hook event ${String(payload.hook_event_name)}`);
  const tool = payload.tool_name;
  const input =
    typeof payload.tool_input === "object" && payload.tool_input !== null && !Array.isArray(payload.tool_input)
      ? (payload.tool_input as Record<string, unknown>)
      : {};

  const audit = (
    effect: "allow" | "deny" | "needs-approval" | "granted",
    reason: string,
    extra: { resource?: string; rule?: string; approvalClass?: string; approvalId?: string; fingerprint?: string } = {},
  ) => {
    if (probe) return;
    appendAudit(root, {
      ts: new Date().toISOString(),
      org: orgId,
      role: roleId,
      agent,
      tool,
      effect,
      reason,
      resource: extra.resource ?? tool,
      ...(typeof payload.tool_use_id === "string" && payload.tool_use_id.length <= 100
        ? { callId: payload.tool_use_id }
        : {}),
      ...(extra.rule ? { rule: extra.rule } : {}),
      ...(extra.approvalClass ? { approvalClass: extra.approvalClass } : {}),
      ...(extra.approvalId ? { approvalId: extra.approvalId } : {}),
      ...(extra.fingerprint ? { fingerprint: extra.fingerprint } : {}),
    });
  };
  const block = (reason: string): GuardResult => {
    try {
      audit("deny", reason);
    } catch {
      /* an unwritable audit log must not turn into an allow */
    }
    return deny(reason);
  };

  if (isKilled(root, orgId)) return block("the org kill switch is engaged");
  let org: Org;
  try {
    org = loadOrg(root, orgId);
  } catch (e) {
    return block(`org definition unavailable: ${(e as Error).message.split("\n")[0]}`);
  }
  if (!org.roles.some((r) => r.id === roleId)) return block(`role "${roleId}" no longer exists in org ${orgId}`);
  const rec = getAgent(root, orgId, agent);
  if (!rec) return block(`agent "${agent}" is not registered in org ${orgId}`);
  if (rec.status === "killed") return block("this agent was killed");
  if (spendOf(root, orgId).actualUsd >= org.budget.orgUsd) return block("the org budget is exhausted");

  let sandbox: string;
  try {
    sandbox = realpathSync(sb);
  } catch {
    return block("the agent sandbox is missing");
  }
  const cwdRaw = typeof payload.cwd === "string" && payload.cwd ? payload.cwd : sandbox;
  let cwd: string;
  try {
    cwd = realpathSync(cwdRaw);
  } catch {
    return block("the working directory is missing");
  }
  if (cwd !== sandbox && !cwd.startsWith(sandbox + "/")) return block("the working directory is outside the sandbox");

  const principal = principalFor(org, roleId, agent);
  const d: ToolDecision = evaluateToolCall(principal, { tool_name: tool, tool_input: input }, { root: sandbox, cwd });
  const common = {
    resource: d.resource,
    ...(d.rule ? { rule: d.rule } : {}),
    ...(d.approvalClass ? { approvalClass: d.approvalClass } : {}),
    fingerprint: d.fingerprint,
  };

  if (d.effect === "allow") {
    audit("allow", d.reason, common);
    return { exit: 0, effect: "allow" };
  }
  if (d.effect === "deny") {
    audit("deny", d.reason, common);
    return deny(d.reason);
  }
  // needs-approval: a human's one-time grant for this exact action, otherwise queue it.
  const granted = (g: { id: string; resolvedBy?: string | undefined }): GuardResult => {
    audit("granted", `approved by ${g.resolvedBy ?? "a human"} (${g.id}): ${d.reason}`, {
      ...common,
      approvalId: g.id,
    });
    return { exit: 0, effect: "granted" };
  };
  if (!probe) {
    const grant = takeGrant(root, orgId, roleId, d.fingerprint);
    if (grant) return granted(grant);
  }
  if (probe)
    return {
      exit: 2,
      message: MSG_APPROVAL("apr_probe", d.approvalClass ?? "action", d.reason),
      effect: "needs-approval",
    };
  const a = requestApproval(root, {
    org: orgId,
    role: roleId,
    agent,
    tool,
    resource: d.resource,
    approvalClass: d.approvalClass ?? "unknown",
    reason: d.reason,
    fingerprint: d.fingerprint,
  });
  audit("needs-approval", d.reason, { ...common, approvalId: a.id });
  // Optional blocking wait: the action stays blocked while a human decides (org.approvals.waitSeconds).
  const deadline = Date.now() + org.approvals.waitSeconds * 1000;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 500));
    if (isKilled(root, orgId)) return block("the org kill switch is engaged while waiting for approval");
    const cur = getApproval(root, orgId, a.id);
    if (cur?.status === "rejected") {
      audit("deny", `rejected by ${cur.resolvedBy ?? "a human"} (${a.id})`, { ...common, approvalId: a.id });
      return deny(`a human rejected ${a.id}`);
    }
    if (cur?.status === "approved") {
      const g = takeGrant(root, orgId, roleId, d.fingerprint);
      if (g) return granted(g);
    }
  }
  return { exit: 2, message: MSG_APPROVAL(a.id, d.approvalClass ?? "action", d.reason), effect: "needs-approval" };
}
