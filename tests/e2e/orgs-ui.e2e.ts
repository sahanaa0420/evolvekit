import { launchBrowser } from "./launch.js";
/**
 * Browser end-to-end test of the Orgs UI (real Chromium, real server, real files on disk).
 *
 * Not part of `pnpm test` (it needs a browser): run `pnpm test:e2e`. It skips itself when Chromium cannot be
 * launched. Everything happens in a throwaway project in a temp directory; no agent is started and nothing is
 * spent. The pending approval is created by the real guard, exactly as a running agent's `git push` would.
 *
 * Set EVK_SHOTS=<dir> to write screenshots of each step there.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type Browser, type Page } from "playwright";
import { initAgentLearn } from "@evolvekit/store";
import {
  getAgent,
  getApproval,
  guardDecision,
  listApprovals,
  loadOrg,
  saveAgent,
  createSandbox,
  updateOrg,
} from "@evolvekit/org";
import { startUi, type RunningUi } from "@evolvekit/ui";

const CLI = fileURLToPath(new URL("../../packages/cli/dist/bin.js", import.meta.url));
const SHOTS = process.env["EVK_SHOTS"];

let browser: Browser | undefined;
let launchError = "";
let ui: RunningUi;
let root: string;
let page: Page;

beforeAll(async () => {
  try {
    browser = await launchBrowser();
  } catch (e) {
    launchError = (e as Error).message.split("\n")[0] ?? "";
    return;
  }
  root = mkdtempSync(join(tmpdir(), "evk-e2e-"));
  initAgentLearn(root, "e2e");
  const sh = (...a: string[]) => execFileSync("git", a, { cwd: root, encoding: "utf8" });
  sh("init", "-q");
  sh("config", "user.email", "t@t");
  sh("config", "user.name", "t");
  writeFileSync(join(root, ".gitignore"), ".agentlearn/\n");
  writeFileSync(join(root, "README.md"), "# throwaway demo\n");
  sh("add", "-A");
  sh("commit", "-qm", "init");
  ui = await startUi({
    cliPath: CLI,
    port: 0,
    projects: [root],
    registryFile: join(mkdtempSync(join(tmpdir(), "evk-e2e-home-")), "projects.json"),
  });
  page = await browser.newPage({ viewport: { width: 1360, height: 900 } });
}, 60_000);

afterAll(async () => {
  await browser?.close();
  await ui?.close();
  if (root) rmSync(root, { recursive: true, force: true });
});

async function shot(name: string): Promise<void> {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  await page.screenshot({ path: join(SHOTS, `${name}.png`), fullPage: true });
}

const ready = () => {
  if (!browser) {
    process.stderr.write(`e2e skipped: chromium cannot be launched here (${launchError})\n`);
    return false;
  }
  return true;
};

describe("Orgs UI in a real browser", () => {
  it("wizard: creates an org with kernel isolation selected, from nothing but clicks and typing", async () => {
    if (!ready()) return;
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(ui.url);
    await page.goto(ui.url + "#/orgs/new");
    await page.getByPlaceholder("e.g. Payments API team").fill("E2E Squad");
    await page.getByPlaceholder(/What should this org achieve/).fill("Fix small bugs, safely.");
    await shot("01-wizard-goal");
    await page.click("#wiz-next");
    await page.waitForSelector("#wiz-isolation");
    await page.selectOption("#wiz-isolation", "auto");
    await shot("02-wizard-scope-isolation");
    await page.click("#wiz-next");
    await page.click("#wiz-next");
    await shot("03-wizard-review");
    await page.click("#wiz-create");
    await page.waitForURL(/#\/orgs\/e2e-squad/);
    await page.locator("#approvals-card").waitFor();
    expect(loadOrg(root, "e2e-squad").sandbox.isolation).toBe("auto");
    await shot("04-org-live-empty");
    expect(errors).toEqual([]);
  });

  it("a human approves a pending push by typing their name; a machine-like name is refused", async () => {
    if (!ready()) return;
    // an agent record + the real guard turn `git push` into a pending approval, with no model involved
    // This test drives the guard in-process with no agent: use the refuse-at-once mode (waitSeconds 0),
    // otherwise the new default would hold the call for minutes waiting for the click below.
    updateOrg(root, "e2e-squad", { approvals: { waitSeconds: 0 } });
    const org = loadOrg(root, "e2e-squad");
    const role = org.roles.find((r) => r.id === "backend-engineer")!.id;
    const sb = createSandbox(root, org, "e2e-1", role);
    saveAgent(root, {
      id: "e2e-1",
      org: org.id,
      role,
      task: "demo task (no model is run in this test)",
      status: "running",
      model: "haiku",
      startedAt: new Date().toISOString(),
      sandbox: { mode: sb.mode, dir: sb.dir, ...(sb.branch ? { branch: sb.branch } : {}) },
      reservedUsd: 0.05,
    });
    const r = await guardDecision(
      JSON.stringify({
        hook_event_name: "PreToolUse",
        tool_name: "Bash",
        tool_input: { command: "git push origin HEAD" },
        cwd: sb.dir,
      }),
      {
        EVOLVEKIT_ORG: org.id,
        EVOLVEKIT_ROLE: role,
        EVOLVEKIT_AGENT: "e2e-1",
        EVOLVEKIT_ROOT: root,
        EVOLVEKIT_SANDBOX: sb.dir,
      },
    );
    expect(r.effect).toBe("needs-approval");
    const [pending] = listApprovals(root, org.id, "pending");
    expect(pending?.resource).toMatch(/git push/);
    const id = pending!.id;

    await page.goto(ui.url + "#/orgs/e2e-squad");
    const card = page.locator("#approvals-card");
    await card.getByText(id).waitFor();
    await card.locator("pre", { hasText: "git push origin HEAD" }).waitFor();
    await shot("05-pending-approval");

    const name = card.locator(`input[data-apr="${id}"]`);
    // 1. no checkbox, no decision
    await name.fill("Sahana");
    await card.getByRole("button", { name: "Approve once" }).click();
    await page
      .getByText(/decide|confirm|yourself/i)
      .first()
      .waitFor();
    expect(getApproval(root, org.id, id)?.status).toBe("pending");

    // 2. a bot-like name is refused even with the box ticked
    await name.fill("claude");
    await card.getByText("I decide this myself").click();
    await card.getByRole("button", { name: "Approve once" }).click();
    await page
      .getByText(/own name|not a bot/i)
      .first()
      .waitFor();
    await shot("06-machine-name-refused");
    expect(getApproval(root, org.id, id)?.status).toBe("pending");
    for (const n of ["ui", "auto", "bot", "system"]) {
      await name.fill(n);
      await card.getByRole("button", { name: "Approve once" }).click();
      await page.waitForTimeout(150);
      expect(getApproval(root, org.id, id)?.status).toBe("pending");
    }

    // 3. a human name decides
    await name.fill("Sahana PS");
    await card.getByRole("button", { name: "Approve once" }).click();
    await page.getByText(/Decided \(1\)/).waitFor();
    await shot("07-approved-by-typed-name");
    const done = getApproval(root, org.id, id)!;
    expect(done.status).toBe("approved");
    expect(done.resolvedBy).toBe("Sahana PS");
    expect(getAgent(root, org.id, "e2e-1")?.status).toBe("running");

    // the grant is one-time and bound to the role: the identical push passes once, then needs approval again
    const env = {
      EVOLVEKIT_ORG: org.id,
      EVOLVEKIT_ROLE: role,
      EVOLVEKIT_AGENT: "e2e-1",
      EVOLVEKIT_ROOT: root,
      EVOLVEKIT_SANDBOX: sb.dir,
    };
    const push = JSON.stringify({
      hook_event_name: "PreToolUse",
      tool_name: "Bash",
      tool_input: { command: "git push origin HEAD" },
      cwd: sb.dir,
    });
    expect((await guardDecision(push, env)).effect).toBe("granted");
    expect((await guardDecision(push, env)).effect).toBe("needs-approval");
  });

  it("the audit page shows the decisions the guard made", async () => {
    if (!ready()) return;
    await page.goto(ui.url + "#/orgs/e2e-squad");
    const feed = page.locator("#feed-card");
    await feed.getByText("granted").first().waitFor();
    await feed.getByText("needs-approval").first().waitFor();
    await shot("08-audit-feed");
  });
});
