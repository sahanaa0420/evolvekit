/**
 * Browser end-to-end test of Verify · Curate · Evolve in the Orgs dashboard (real Chromium, real server, real files).
 *
 * No agent runs and nothing is spent: the critic reviews, curated runs and metric points are written with the same
 * library calls the board uses, then everything else goes through the real UI: toggling the features, reading the
 * cards, running a supervisor pass, and a human deciding the team-change proposal in the approval queue (the CLI
 * applies it). Set EVK_SHOTS=<dir> to write screenshots.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { chromium, type Browser, type Page } from "playwright";
import { initAgentLearn } from "@evolvekit/store";
import {
  createOrg,
  listApprovals,
  loadOrg,
  recordCuration,
  recordMetric,
  recordReview,
  configureOrg,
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
    browser = await chromium.launch();
  } catch (e) {
    launchError = (e as Error).message.split("\n")[0] ?? "";
    return;
  }
  root = mkdtempSync(join(tmpdir(), "evk-vce-e2e-"));
  initAgentLearn(root, "e2e");
  const sh = (...a: string[]) => execFileSync("git", a, { cwd: root, encoding: "utf8" });
  sh("init", "-q");
  sh("config", "user.email", "t@t");
  sh("config", "user.name", "t");
  writeFileSync(join(root, ".gitignore"), ".agentlearn/\n");
  writeFileSync(join(root, "README.md"), "# throwaway demo\n");
  sh("add", "-A");
  sh("commit", "-qm", "init");
  createOrg(root, {
    id: "vce-squad",
    name: "VCE squad",
    goal: "demo",
    type: "engineering",
    templates: ["backend-engineer", "code-reviewer"],
    budget: { orgUsd: 1, agentUsd: 0.2 },
  });
  ui = await startUi({
    cliPath: CLI,
    port: 0,
    projects: [root],
    registryFile: join(mkdtempSync(join(tmpdir(), "evk-vce-home-")), "projects.json"),
  });
  page = await browser.newPage({ viewport: { width: 1360, height: 1000 } });
}, 60_000);

afterAll(async () => {
  await browser?.close();
  await ui?.close();
  if (root) rmSync(root, { recursive: true, force: true });
});

async function shot(name: string): Promise<void> {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  await page.addStyleTag({ content: "#jobs{display:none!important}" }); // the floating jobs list overlaps element shots
  await page.locator("#vce-card").screenshot({ path: join(SHOTS, `${name}.png`) });
}
const ready = (): boolean => {
  if (!browser) {
    process.stderr.write(`e2e skipped: chromium cannot be launched here (${launchError})\n`);
    return false;
  }
  return true;
};

describe("Verify · Curate · Evolve UI", () => {
  it("toggles the features, shows reviews/curation/metric, and a human decides the team change", async () => {
    if (!ready()) return;
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(ui.url + "#/orgs/vce-squad");
    await page.locator("#vce-card").waitFor();
    expect(loadOrg(root, "vce-squad").verify.critic.enabled).toBe(false);
    await shot("01-vce-off");

    // 1. the toggles write org.yaml
    await page.locator("#vce-verify-critic-enabled").check();
    await page.waitForFunction(
      () => (document.querySelector("#vce-verify-critic-enabled") as HTMLInputElement).checked,
    );
    await expect.poll(() => loadOrg(root, "vce-squad").verify.critic.enabled).toBe(true);
    await page.locator("#vce-curation-enabled").check();
    await expect.poll(() => loadOrg(root, "vce-squad").curation.enabled).toBe(true);
    configureOrg(root, "vce-squad", [
      "supervisor.metric.name=pass-rate",
      "supervisor.metric.source=recorded",
      "supervisor.window=3",
    ]);
    await page.locator("#vce-supervisor-enabled").check();
    await expect.poll(() => loadOrg(root, "vce-squad").supervisor.enabled).toBe(true);

    // 2. what the board would have written
    const base = { task: "t1", round: 1, diffBytes: 400, costUsd: 0.0031, model: "haiku" };
    recordReview(root, "vce-squad", {
      ...base,
      ts: new Date().toISOString(),
      agent: "backend-engineer-1",
      verdict: "revise",
      diffSha: "a1b2c3",
      issues: [{ severity: "blocker", text: "slugify('') returns undefined instead of an empty string" }],
    });
    recordReview(root, "vce-squad", {
      ...base,
      ts: new Date().toISOString(),
      agent: "backend-engineer-2",
      round: 2,
      verdict: "accept",
      diffSha: "d4e5f6",
      issues: [],
    });
    recordCuration(root, "vce-squad", {
      agent: "backend-engineer-3",
      task: "t2",
      role: "backend-engineer",
      class: "environment",
      confidence: "high",
      evidence: ["the project has no such npm script (test)"],
      actionable: false,
    });
    recordCuration(root, "vce-squad", {
      agent: "backend-engineer-2",
      task: "t1",
      role: "backend-engineer",
      class: "success",
      confidence: "high",
      evidence: ["the critic accepted the change"],
      actionable: false,
      taskText: "implement slugify",
      summary: "done",
    });
    for (let i = 0; i < 6; i++)
      recordMetric(root, "vce-squad", {
        metric: "pass-rate",
        value: 0.5,
        task: `t${i}`,
        agent: `x${i}`,
        source: "recorded",
      });
    await page.reload();
    const card = page.locator("#vce-card");
    await card.getByText("2 review(s): 1 accept · 1 revise").waitFor();
    await card.getByText("environment 1").waitFor();
    await card
      .locator("#vce-plateau")
      .getByText(/Plateau/)
      .waitFor();
    await card.locator("#vce-reviews summary").click();
    await card.locator("#vce-curation summary").click();
    await card.getByText(/slugify\(''\) returns undefined/).waitFor();
    await shot("02-vce-on-plateau");

    // 3. the supervisor pass queues ONE proposal; nothing changes until a human decides
    await page.locator("#btn-supervise").click();
    await page.locator("#vce-proposals").getByText("pending").waitFor({ timeout: 20_000 });
    const [apr] = listApprovals(root, "vce-squad", "pending");
    expect(apr).toMatchObject({ approvalClass: "team-change", agent: "supervisor" });
    const rolesBefore = JSON.stringify(loadOrg(root, "vce-squad").roles.map((r) => r.policy));
    await page.locator(`#team-change-${apr!.id}`).waitFor();
    await shot("03-vce-proposal");
    await page
      .locator("#approvals-card")
      .screenshot({ path: SHOTS ? join(SHOTS, "04-team-change-approval.png") : "/dev/null" });

    // 4. a typed human name + confirmation approves; the CLI applies it
    const approvals = page.locator("#approvals-card");
    await approvals.locator(`input[data-apr="${apr!.id}"]`).fill("Sahana PS");
    await approvals.getByText("I decide this myself").click();
    await approvals.getByRole("button", { name: "Approve once" }).click();
    await card.locator("#vce-proposals").getByText("applied").waitFor({ timeout: 20_000 });
    expect(JSON.stringify(loadOrg(root, "vce-squad").roles.map((r) => r.policy))).toBe(rolesBefore);
    expect(loadOrg(root, "vce-squad").roles.some((r) => (r.description ?? "").includes("[mandate:"))).toBe(true);
    await card.locator("#vce-evolution summary").click();
    await card.locator("#vce-doc summary").click();
    await shot("05-vce-applied-history");
    expect(errors).toEqual([]);
  }, 90_000);
});
