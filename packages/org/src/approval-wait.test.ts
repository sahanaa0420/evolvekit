import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { initAgentLearn } from "@evolvekit/store";
import {
  createOrg,
  guardDecision,
  killOrg,
  listApprovals,
  loadOrg,
  paths,
  readAudit,
  resolveApproval,
  saveAgent,
  updateOrg,
  type GuardEnv,
} from "./index.js";

/**
 * Approval wait (ADR-0014): by default an action that needs approval HOLDS the tool call while a human decides.
 * Approve releases it, reject and timeout return a clear message. `waitSeconds: 0` is the old fail-at-once behaviour.
 */

let root: string;
let env: GuardEnv;
let sbx: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "apr-wait-"));
  initAgentLearn(root, "p");
  createOrg(root, { name: "W", goal: "g", type: "engineering", templates: ["backend-engineer"] });
  sbx = realpathSync(mkdirSync(join(paths(root, "w").sandboxes, "backend-engineer-1"), { recursive: true }) as string);
  saveAgent(root, {
    id: "backend-engineer-1",
    org: "w",
    role: "backend-engineer",
    task: "t",
    status: "running",
    model: "haiku",
    startedAt: new Date().toISOString(),
    sandbox: { mode: "copy", dir: sbx },
    reservedUsd: 0.1,
  });
  env = {
    EVOLVEKIT_ORG: "w",
    EVOLVEKIT_ROLE: "backend-engineer",
    EVOLVEKIT_AGENT: "backend-engineer-1",
    EVOLVEKIT_ROOT: root,
    EVOLVEKIT_SANDBOX: sbx,
  };
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const push = () =>
  JSON.stringify({
    hook_event_name: "PreToolUse",
    tool_name: "Bash",
    tool_input: { command: "git push origin HEAD" },
    tool_use_id: "toolu_wait",
    cwd: sbx,
  });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const waitFor = async (f: () => boolean, ms = 4_000) => {
  const t = Date.now();
  while (!f()) {
    if (Date.now() - t > ms) throw new Error("condition not met");
    await sleep(40);
  }
};
const pending = () => listApprovals(root, "w", "pending");

describe("approval wait", () => {
  it("defaults to holding the call for 300 seconds; 0 is the old behaviour; the cap is 900", () => {
    expect(loadOrg(root, "w").approvals.waitSeconds).toBe(300);
    expect(() => updateOrg(root, "w", { approvals: { waitSeconds: 901 } })).toThrow();
    expect(() => updateOrg(root, "w", { approvals: { waitSeconds: -1 } })).toThrow();
    expect(updateOrg(root, "w", { approvals: { waitSeconds: 0 } }).approvals.waitSeconds).toBe(0);
  });

  it("waitSeconds 0 fails at once and queues (the old behaviour)", async () => {
    updateOrg(root, "w", { approvals: { waitSeconds: 0 } });
    const t = Date.now();
    const r = await guardDecision(push(), env);
    expect(Date.now() - t).toBeLessThan(2_000);
    expect(r.exit).toBe(2);
    expect(r.message).toMatch(/queued as apr_/);
    expect(pending()).toHaveLength(1);
  });

  it("holds the call, and a human approval RELEASES it (exit 0) with the wait on the audit row", async () => {
    updateOrg(root, "w", { approvals: { waitSeconds: 20 } });
    const call = guardDecision(push(), env);
    let settled = false;
    void call.then(() => (settled = true));
    await waitFor(() => pending().length === 1);
    await sleep(900);
    expect(settled).toBe(false); // really held: nothing returned while the human has not decided
    resolveApproval(root, "w", pending()[0]!.id, "approve", "Sahana PS", "ok to push");
    const r = await call;
    expect(r.exit).toBe(0);
    expect(r.effect).toBe("granted");
    const g = readAudit(root, "w").find((x) => x.effect === "granted" && x.callId === "toolu_wait")!;
    expect(g.waitedMs).toBeGreaterThan(800);
    expect(g.reason).toMatch(/released/);
    expect(g.callId).toBe("toolu_wait");
    // the grant was consumed by the released call: the same action asks again next time
    updateOrg(root, "w", { approvals: { waitSeconds: 0 } });
    expect((await guardDecision(push(), env)).exit).toBe(2);
  });

  it("a rejection ends the wait with a clear, final message that carries the human's note", async () => {
    updateOrg(root, "w", { approvals: { waitSeconds: 20 } });
    const call = guardDecision(push(), env);
    await waitFor(() => pending().length === 1);
    resolveApproval(root, "w", pending()[0]!.id, "reject", "Sahana PS", "not on a Friday");
    const r = await call;
    expect(r.exit).toBe(2);
    expect(r.effect).toBe("deny");
    expect(r.message).toMatch(/REJECTED/);
    expect(r.message).toMatch(/Sahana PS/);
    expect(r.message).toMatch(/not on a Friday/);
    expect(r.message).toMatch(/Do not retry/);
    const row = readAudit(root, "w")
      .filter((x) => x.effect === "deny")
      .at(-1)!;
    expect(row.waitedMs).toBeGreaterThanOrEqual(0);
  });

  it("a timeout says the action did NOT run, leaves the approval pending, and a later approval lets a retry through", async () => {
    updateOrg(root, "w", { approvals: { waitSeconds: 1 } });
    const t = Date.now();
    const r = await guardDecision(push(), env);
    expect(Date.now() - t).toBeGreaterThanOrEqual(900);
    expect(r.exit).toBe(2);
    expect(r.message).toMatch(/nobody decided/);
    expect(r.message).toMatch(/NOT run/);
    expect(r.message).toMatch(/still queued/);
    expect(pending()).toHaveLength(1);
    const row = readAudit(root, "w")
      .filter((x) => x.effect === "needs-approval")
      .at(-1)!;
    expect(row.reason).toMatch(/no decision within/);
    expect(row.waitedMs).toBeGreaterThanOrEqual(900);
    // a human decides after the agent gave up; the retry (a resumed run) goes straight through
    resolveApproval(root, "w", pending()[0]!.id, "approve", "Sahana PS");
    const again = await guardDecision(push(), env);
    expect(again.exit).toBe(0);
    expect(again.effect).toBe("granted");
  });

  it("the org kill switch ends a wait at once", async () => {
    updateOrg(root, "w", { approvals: { waitSeconds: 30 } });
    const call = guardDecision(push(), env);
    await waitFor(() => pending().length === 1);
    const t = Date.now();
    killOrg(root, "w", "test");
    const r = await call;
    expect(Date.now() - t).toBeLessThan(3_000);
    expect(r.exit).toBe(2);
    expect(r.message).toMatch(/kill switch/);
  });

  it("a plain denied action never waits", async () => {
    updateOrg(root, "w", { approvals: { waitSeconds: 30 } });
    const t = Date.now();
    const r = await guardDecision(
      JSON.stringify({
        hook_event_name: "PreToolUse",
        tool_name: "Read",
        tool_input: { file_path: ".env" },
        cwd: sbx,
      }),
      env,
    );
    expect(Date.now() - t).toBeLessThan(1_500);
    expect(r.effect).toBe("deny");
    expect(pending()).toHaveLength(0);
  });
});

describe("usability: an install approval warns when the org has no network", () => {
  it("says on the approval that approving cannot help without scope.network", async () => {
    updateOrg(root, "w", { approvals: { waitSeconds: 0 } });
    const install = JSON.stringify({
      hook_event_name: "PreToolUse",
      tool_name: "Bash",
      tool_input: { command: "npm install lodash" },
      tool_use_id: "toolu_inst",
      cwd: sbx,
    });
    await guardDecision(install, env);
    expect(pending()[0]?.reason).toMatch(/network scope allows no hosts/);
    updateOrg(root, "w", {
      scope: { ...loadOrg(root, "w").scope, network: ["registry.npmjs.org"] },
    });
    const second = JSON.stringify({
      hook_event_name: "PreToolUse",
      tool_name: "Bash",
      tool_input: { command: "npm install left-pad" },
      tool_use_id: "toolu_inst2",
      cwd: sbx,
    });
    await guardDecision(second, env);
    const reasons = pending().map((a) => a.reason);
    expect(reasons.filter((r) => /network scope/.test(r))).toHaveLength(1);
  });
});
