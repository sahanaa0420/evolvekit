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

/** Waiting is off (`approvals.waitSeconds: 0`): the call fails at once and the approval is queued. */
const MSG_APPROVAL = (id: string, cls: string, reason: string) =>
  `EvolveKit: this action needs human approval (${cls}): ${reason}. It was queued as ${id}. A human must approve it; ` +
  `do not retry it. Continue with other permitted work or finish and report that ${id} is waiting.`;

/** The agent waited the full time and nobody decided. The action did NOT run. */
const MSG_TIMEOUT = (id: string, cls: string, secs: number) =>
  `EvolveKit: nobody decided approval ${id} (${cls}) within ${secs}s, so this action was NOT run. ` +
  `It is still queued: if a human approves it later, the run can be resumed with it. ` +
  `Do not retry it or look for a way around it. Continue with other permitted work, or finish and say in your report ` +
  `that ${id} is still waiting.`;

const MSG_REJECTED = (id: string, by: string | undefined, note: string | undefined) =>
  `EvolveKit: a human REJECTED this action (${id}${by ? ", by " + by : ""}${note ? `: "${note.slice(0, 200)}"` : ""}). ` +
  `It will not be allowed. Do not retry it or look for a way around it; carry on without it, or finish and report what is blocked.`;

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
    extra: {
      resource?: string;
      rule?: string;
      approvalClass?: string;
      approvalId?: string;
      fingerprint?: string;
      waitedMs?: number;
    } = {},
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
      ...(extra.waitedMs !== undefined ? { waitedMs: extra.waitedMs } : {}),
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
  // needs-approval: a human's one-time grant for this exact action, otherwise queue it and (by default) wait.
  const granted = (g: { id: string; resolvedBy?: string | undefined }, waitedMs?: number): GuardResult => {
    audit(
      "granted",
      waitedMs === undefined
        ? `approved by ${g.resolvedBy ?? "a human"} (${g.id}): ${d.reason}`
        : `approved by ${g.resolvedBy ?? "a human"} after ${Math.round(waitedMs / 1000)}s; the blocked call was released (${g.id}): ${d.reason}`,
      { ...common, approvalId: g.id, ...(waitedMs !== undefined ? { waitedMs } : {}) },
    );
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
  // Approving an install that cannot reach a registry would waste the human's decision and the agent's turns.
  const reasonText =
    d.approvalClass === "install" && org.scope.network.length === 0
      ? `${d.reason}. Note: this org's network scope allows no hosts, so the package manager cannot reach a registry even if you approve (add hosts to scope.network first)`
      : d.reason;
  const a = requestApproval(root, {
    org: orgId,
    role: roleId,
    agent,
    tool,
    resource: d.resource,
    approvalClass: d.approvalClass ?? "unknown",
    reason: reasonText,
    fingerprint: d.fingerprint,
  });
  const waitSeconds = org.approvals.waitSeconds;
  audit(
    "needs-approval",
    waitSeconds > 0 ? `${reasonText} (the call is paused for up to ${waitSeconds}s while a human decides)` : reasonText,
    { ...common, approvalId: a.id },
  );
  if (waitSeconds <= 0)
    return { exit: 2, message: MSG_APPROVAL(a.id, d.approvalClass ?? "action", d.reason), effect: "needs-approval" };
  // The call stays blocked (the host is waiting on this hook) until a human approves, rejects, the org is killed,
  // or the time runs out. An approval releases it: the agent continues as if the action had been allowed.
  const started = Date.now();
  const deadline = started + waitSeconds * 1000;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 400));
    if (isKilled(root, orgId)) return block("the org kill switch is engaged while waiting for approval");
    if (getAgent(root, orgId, agent)?.status === "killed") return block("this agent was killed while waiting");
    const cur = getApproval(root, orgId, a.id);
    if (cur?.status === "rejected") {
      audit("deny", `rejected by ${cur.resolvedBy ?? "a human"} (${a.id}); the blocked call was refused`, {
        ...common,
        approvalId: a.id,
        waitedMs: Date.now() - started,
      });
      return { exit: 2, message: MSG_REJECTED(a.id, cur.resolvedBy, cur.note), effect: "deny" };
    }
    if (cur?.status === "approved") {
      const g = takeGrant(root, orgId, roleId, d.fingerprint);
      if (g) return granted(g, Date.now() - started);
    }
    if (cur && cur.status !== "pending" && cur.status !== "approved") break; // expired (org kill) or consumed elsewhere
  }
  const waited = Date.now() - started;
  audit(
    "needs-approval",
    `no decision within ${Math.round(waited / 1000)}s; the call was refused, ${a.id} stays pending`,
    { ...common, approvalId: a.id, waitedMs: waited },
  );
  return { exit: 2, message: MSG_TIMEOUT(a.id, d.approvalClass ?? "action", waitSeconds), effect: "needs-approval" };
}
