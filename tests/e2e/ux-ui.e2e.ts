/// <reference lib="dom" />
/**
 * Browser end-to-end tests of the dashboard's first-run journey and its everyday UX (real Chromium, real server,
 * real files). The agent is a stand-in `claude` (EVOLVEKIT_CLAUDE): it runs the REAL permission guard for a push when
 * the task asks for one, so approvals, holds and costs are the product's own. Nothing is spent. Set EVK_SHOTS=<dir>
 * for screenshots.
 */
import { launchBrowser } from "./launch.js";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect as chai, it } from "vitest";
import { type Browser, type Locator, type Page } from "playwright";
import { listApprovals, listOrgs, loadOrg } from "@evolvekit/org";
import { startUi, type RunningUi } from "@evolvekit/ui";

/** Auto-retrying assertions for Locators (vitest's expect has no Playwright matchers); anything else is plain chai. */
async function poll(check: () => Promise<boolean>, what: string, timeout = 15_000): Promise<void> {
  const end = Date.now() + timeout;
  for (;;) {
    const ok = await check().catch(() => false);
    if (ok) return;
    if (Date.now() > end) throw new Error(`timed out waiting for: ${what}`);
    await new Promise((r) => setTimeout(r, 100));
  }
}
const matches = (actual: string, want: string | RegExp, exact: boolean): boolean =>
  typeof want === "string" ? (exact ? actual.trim() === want : actual.includes(want)) : want.test(actual);
function pw(loc: Locator, neg = false) {
  const assert = (what: string, check: () => Promise<boolean>) =>
    poll(async () => (await check()) !== neg, (neg ? "not " : "") + what + " " + loc.toString());
  const api = {
    toHaveText: (w: string | RegExp) =>
      assert(`text ${String(w)}`, async () => matches((await loc.first().textContent()) ?? "", w, true)),
    toContainText: (w: string | RegExp) =>
      assert(`contains ${String(w)}`, async () => matches((await loc.first().textContent()) ?? "", w, false)),
    toBeVisible: () => assert("visible", () => loc.first().isVisible()),
    toBeHidden: () => assert("hidden", async () => !(await loc.first().isVisible())),
    toHaveAttribute: (n: string, w: string | RegExp) =>
      assert(`attr ${n}=${String(w)}`, async () => {
        const v = await loc.first().getAttribute(n);
        return v !== null && matches(v, w, true);
      }),
    toBeFocused: () => assert("focused", () => loc.first().evaluate((e) => e === document.activeElement)),
    toBeInViewport: () =>
      assert("in viewport", () =>
        loc.first().evaluate((e) => {
          const r = e.getBoundingClientRect();
          return r.right > 0 && r.left < window.innerWidth && r.width > 0;
        }),
      ),
  };
  return Object.assign(api, { not: neg ? api : undefined });
}
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function expect(v: unknown, msg?: string): any {
  if (v && typeof v === "object" && "first" in v && "waitFor" in v) {
    const l = v as Locator;
    const p = pw(l);
    return Object.assign(p, { not: pw(l, true) });
  }
  return chai(v, msg);
}

const CLI = fileURLToPath(new URL("../../packages/cli/dist/bin.js", import.meta.url));
const SHOTS = process.env["EVK_SHOTS"];

const FAKE = `#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
const args = process.argv.slice(2);
const task = readFileSync(0, "utf8");
const out = (o) => console.log(JSON.stringify(o));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
out({ type: "system", subtype: "init", session_id: "11111111-2222-3333-4444-555555555555" });
out({ type: "assistant", message: { id: "m1", model: "claude-haiku-4-5", usage: { input_tokens: 100, output_tokens: 20 }, content: [{ type: "text", text: "Reading the project" }] } });
await sleep(900);
let said = "Added the README section.";
if (task.includes("PUSH")) {
  const settings = JSON.parse(readFileSync(args[args.indexOf("--settings") + 1], "utf8"));
  const cmd = settings.hooks.PreToolUse[0].hooks[0].command;
  const r = spawnSync(cmd, { shell: true, input: JSON.stringify({ hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command: "git push origin HEAD" }, cwd: process.cwd() }), encoding: "utf8" });
  said = "push hook status " + r.status;
}
out({ type: "assistant", message: { id: "m2", content: [{ type: "text", text: said }] } });
out({ type: "result", subtype: "success", is_error: false, total_cost_usd: 0.0031, num_turns: 2, result: said });
`;

let browser: Browser | undefined;
let launchError = "";
let ui: RunningUi;
let page: Page;
let parent: string;
let project: string;
const errors: string[] = [];

beforeAll(async () => {
  try {
    browser = await launchBrowser();
  } catch (e) {
    launchError = (e as Error).message.split("\n")[0] ?? "";
    return;
  }
  const home = realpathSync(mkdtempSync(join(tmpdir(), "evk-ux-")));
  parent = join(home, "projects");
  mkdirSync(parent);
  const fake = join(home, "claude-fake.mjs");
  writeFileSync(fake, FAKE);
  chmodSync(fake, 0o755);
  process.env["EVOLVEKIT_CLAUDE"] = fake;
  ui = await startUi({ cliPath: CLI, port: 0, projects: [], registryFile: join(home, "projects.json") });
  page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  page.on("pageerror", (e) => errors.push(e.message));
}, 60_000);

afterAll(async () => {
  delete process.env["EVOLVEKIT_CLAUDE"];
  await browser?.close();
  await ui?.close();
});

const ready = () => {
  if (!browser) {
    process.stderr.write(`e2e skipped: chromium cannot be launched here (${launchError})\n`);
    return false;
  }
  return true;
};
async function shot(name: string): Promise<void> {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  await page.screenshot({ path: join(SHOTS, `${name}.png`) });
}
async function startRun(task: string): Promise<void> {
  await page.getByRole("radio", { name: /One AI developer/ }).click();
  await page.locator("#start-task").fill(task);
  await page.locator("#start-ck").check();
  await page.locator("#start-go").click();
}

describe("first run: project → team → task → watch it run", () => {
  it("starts from nothing but clicks: new project folder, set up, pick a team, run, see the real cost", async () => {
    if (!ready()) return;
    await page.goto(ui.url);
    await page.waitForURL(/#\/start/);
    await page.getByRole("heading", { name: /Let an AI team work on your project/ }).waitFor();
    await shot("ux-01-start-empty");
    await page.locator("#start-choose").click();
    await page.getByRole("dialog", { name: /Choose your project folder/ }).waitFor();
    // jump to the sandbox parent folder by pasting its path, then create a brand-new project in it
    await page.getByLabel("Paste a folder path").fill(parent);
    await page.getByLabel("Paste a folder path").press("Enter");
    await page.getByRole("dialog").getByText("Start a brand-new project folder here").click();
    await page.getByLabel("New folder name").fill("demo-app");
    await shot("ux-02-folder-picker");
    await page.getByRole("button", { name: /Create it/ }).click();
    project = join(parent, "demo-app");
    await page.locator("#start-init").waitFor();
    expect(existsSync(join(project, ".git"))).toBe(true);
    await page.locator("#start-init").click();
    await page.getByRole("radio", { name: /Documentation writer/ }).waitFor();
    // the run button refuses until a team, a task and the cost box are all there
    await page.locator("#start-go").click();
    expect(listOrgs(project)).toHaveLength(0);
    await shot("ux-03-pick-team");
    await startRun("Add a README section that explains how to run the tests");
    await page.locator("#watch").waitFor();
    await shot("ux-04-watching");
    await page.locator("#watch-done").waitFor({ timeout: 60_000 });
    await expect(page.locator("#watch-status")).toHaveText("Finished");
    await expect(page.locator("#watch-done")).toContainText("$0.0031");
    await expect(page.locator("#watch-done")).toContainText("separate branch");
    await shot("ux-05-finished");
    const [org] = listOrgs(project);
    expect(org!.id).toBe("first-solo");
    expect(loadOrg(project, "first-solo").budget.agentUsd).toBe(0.25); // the lowered default
    // reloading in the middle of a finished run does not lose it
    await page.reload();
    await page.locator("#watch-done").waitFor();
    await page.locator("#start-again").click();
    await page.locator("#start-task").waitFor();
  }, 120_000);

  it("a run that needs a push waits for you, inline, and only a named human can release it", async () => {
    if (!ready()) return;
    await page.goto(ui.url + "#/start");
    await startRun("Please PUSH your branch when done");
    const card = page.locator("#main .apr").first();
    await card.waitFor({ timeout: 60_000 });
    await expect(page.locator("#watch-status")).toHaveText("Waiting for you");
    await expect(card).toContainText("push code to a remote");
    await expect(card).toContainText("is paused on this right now");
    await shot("ux-06-waiting-inline");
    const [pending] = listApprovals(project, "first-solo-2", "pending");
    expect(pending?.resource).toMatch(/git push/);
    // 1. no name, 2. a machine name, 3. no confirmation: all refused, nothing decided
    await card.getByRole("button", { name: "Approve once" }).click();
    await expect(card.locator(".err")).toContainText(/own name/);
    await card.getByLabel("Your name").fill("ui");
    await card.locator("input[type=checkbox]").check();
    await card.getByRole("button", { name: "Approve once" }).click();
    await expect(card.locator(".err")).toContainText(/name|human/i, { timeout: 15_000 });
    expect(listApprovals(project, "first-solo-2", "pending")).toHaveLength(1);
    // a real name works, and the decision is recorded under it
    await card.getByLabel("Your name").fill("Asha Rao");
    await card.getByRole("button", { name: "Approve once" }).click();
    await page.locator("#watch-done").waitFor({ timeout: 60_000 });
    const decided = listApprovals(project, "first-solo-2").find((a) => a.id === pending!.id)!;
    expect(["approved", "consumed"]).toContain(decided.status);
    expect(decided.resolvedBy).toContain("Asha Rao");
  }, 150_000);
});

describe("approvals inbox and notifications", () => {
  it("shows a pending approval in the bell and the inbox, with the waiting agent, and decides it there", async () => {
    if (!ready()) return;
    await page.goto(ui.url + "#/start");
    await page.locator("#start-again, #start-task").first().waitFor();
    if (await page.locator("#start-again").count()) await page.locator("#start-again").click();
    await startRun("PUSH it for me");
    await page.locator("#main .apr").first().waitFor({ timeout: 60_000 });
    // leave the watch page: the bell and the sidebar still show it, and a toast says who is waiting
    await page.goto(ui.url + "#/orgs");
    await expect(page.locator("#bell-count")).toHaveText("1", { timeout: 15_000 });
    await expect(page.locator("#nav-inbox .n")).toHaveText("1");
    await page.locator("#bell").click();
    await expect(page.getByRole("dialog", { name: "Notifications" })).toContainText("wants to push code to a remote");
    await page.keyboard.press("Escape");
    await page.locator("#nav-inbox").click();
    const card = page.locator("#inbox-list .apr").first();
    await card.waitFor();
    await expect(card).toContainText("backend-engineer");
    await expect(card).toContainText("Its task: PUSH it for me");
    await expect(card).toContainText("is paused on this right now");
    await shot("ux-07-inbox");
    await card.getByLabel("Your name").fill("Asha Rao");
    await card.getByRole("button", { name: "Reject" }).click();
    await expect(card.locator(".err")).toContainText(/decide this myself/);
    await card.locator("input[type=checkbox]").check();
    await card.getByRole("button", { name: "Reject" }).click();
    await expect(page.getByText("Nothing is waiting for you")).toBeVisible({ timeout: 20_000 });
    await expect(page.locator("#nav-inbox .n")).toBeHidden();
    await expect(page.locator("#bell")).toHaveAttribute("aria-label", /0 waiting for your approval|nothing new/);
    const all = listApprovals(project, "first-solo-3");
    expect(all[0]!.status).toBe("rejected");
    expect(all[0]!.resolvedBy).toContain("Asha Rao");
  }, 150_000);
});

describe("one switch for the quality checks, with a cost preview", () => {
  it("shows the cost before turning on, applies all three, and off is one click", async () => {
    if (!ready()) return;
    await page.goto(ui.url + "#/orgs/first-solo");
    const sw = page.locator("#vce-switch");
    await sw.waitFor();
    await expect(sw).toHaveAttribute("aria-checked", "false");
    await sw.click();
    const dlg = page.getByRole("dialog", { name: /Turn on quality checks/ });
    await expect(dlg).toContainText("Most one task can cost");
    await expect(dlg.locator("#vce-pre-off")).toHaveText("$0.2500");
    await expect(dlg.locator("#vce-pre-on")).toHaveText(/^\$0\.[5-9]\d+$/);
    await shot("ux-08-vce-confirm");
    expect(loadOrg(project, "first-solo").verify.critic.enabled).toBe(false); // nothing changed yet
    await dlg.getByRole("button", { name: "Cancel" }).click();
    await expect(sw).toHaveAttribute("aria-checked", "false");
    await sw.click();
    await page.locator("#vce-confirm-go").click();
    await expect(sw).toHaveAttribute("aria-checked", "true");
    const on = loadOrg(project, "first-solo");
    expect([on.verify.critic.enabled, on.curation.enabled, on.supervisor.enabled]).toEqual([true, true, true]);
    await expect(page.locator("#vce-explain")).toContainText("Reviewer");
    await expect(page.locator("#vce-explain")).toContainText("Coach");
    await shot("ux-09-vce-on");
    await sw.click(); // turning off needs no confirmation
    await expect(sw).toHaveAttribute("aria-checked", "false");
    const off = loadOrg(project, "first-solo");
    expect([off.verify.critic.enabled, off.curation.enabled, off.supervisor.enabled]).toEqual([false, false, false]);
  }, 60_000);
});

describe("leftover branches", () => {
  it("offers a safe clean-up of merged agent branches", async () => {
    if (!ready()) return;
    // Without the first test's project, cwd would be undefined and git would run in the real repo.
    if (!project)
      throw new Error("needs the project the first-run test creates: run the whole file, not this test alone");
    const g = (...a: string[]) => execFileSync("git", a, { cwd: project, stdio: "pipe" });
    const home = g("rev-parse", "--abbrev-ref", "HEAD").toString().trim(); // main or master, per git config
    g("branch", "evolvekit/org/first-solo/old-merged"); // same commit as HEAD: already merged
    g("checkout", "-q", "-b", "evolvekit/org/first-solo/old-unmerged");
    writeFileSync(join(project, "x.txt"), "unmerged work\n");
    g("add", "x.txt");
    g("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "work");
    g("checkout", "-q", home);
    await page.goto(ui.url + "#/orgs/first-solo");
    const box = page.locator("#branch-cleanup");
    await box.waitFor({ timeout: 15_000 });
    await expect(box).toContainText("2 leftover branch");
    await expect(box).toContainText("1 already merged");
    await page.locator("#btn-clean-branches").click();
    await expect(page.locator("#branch-cleanup")).toContainText("1 leftover branch");
    const left = g("branch", "--list", "evolvekit/org/first-solo/*").toString();
    expect(left).toContain("old-unmerged"); // work that was never merged is never deleted without a confirmation
    expect(left).not.toContain("old-merged");
    expect(existsSync(join(project, "x.txt"))).toBe(false);
  }, 60_000);
});

describe("keyboard, focus and screen-reader basics", () => {
  it("has a skip link first, names every field, announces pages, and closes dialogs with Escape", async () => {
    if (!ready()) return;
    await page.goto(ui.url + "#/orgs");
    await page.reload();
    await page.locator("#main h1").waitFor();
    await page.keyboard.press("Tab");
    await expect(page.locator(".skip")).toBeFocused();
    await expect(page.locator("#nav a[aria-current=page]")).toHaveText(/Teams/);
    await expect(page.locator("#sr")).toContainText("Teams page loaded");
    for (const view of ["start", "orgs", "inbox", "traces", "audit", "overview", "orgs/first-solo"]) {
      await page.goto(ui.url + "#/" + view);
      await page.locator("#main h1, #main h2").first().waitFor();
      const unnamed = await page.evaluate(() =>
        Array.from(document.querySelectorAll("#main input:not([type=hidden]), #main select, #main textarea"))
          .filter((e) => (e as HTMLElement).offsetParent !== null)
          .filter((e) => {
            const el = e as HTMLInputElement;
            return !(
              el.getAttribute("aria-label") ||
              el.getAttribute("aria-labelledby") ||
              (el.labels && el.labels.length)
            );
          })
          .map((e) => e.outerHTML.slice(0, 80)),
      );
      expect(unnamed.join(" | "), view).toBe("");
      const rows = await page.evaluate(
        () => Array.from(document.querySelectorAll("tr.click")).filter((r) => (r as HTMLElement).tabIndex < 0).length,
      );
      expect(rows, `${view}: clickable rows reachable by keyboard`).toBe(0);
    }
    // a dialog traps focus, is announced as a dialog, and Escape puts focus back on the button that opened it
    await page.goto(ui.url + "#/orgs/first-solo");
    await page.locator("#btn-start").focus();
    await page.keyboard.press("Enter");
    const dlg = page.getByRole("dialog", { name: "Start an agent" });
    await dlg.waitFor();
    await page.keyboard.press("Escape");
    await expect(dlg).toBeHidden();
    await expect(page.locator("#btn-start")).toBeFocused();
    // tabbing in a dialog never leaves it
    await page.keyboard.press("Enter");
    await dlg.waitFor();
    const seen: string[] = [];
    for (let i = 0; i < 12; i++) {
      await page.keyboard.press("Tab");
      seen.push(
        await page.evaluate(() => {
          const a = document.activeElement as HTMLElement;
          return (a.closest(".modal") ? "in:" : "OUT:") + a.tagName + "#" + a.id;
        }),
      );
    }
    expect(
      seen.filter((x) => x.startsWith("OUT")),
      seen.join(" "),
    ).toEqual([]);
    expect(await page.evaluate(() => !!document.activeElement!.closest(".modal"))).toBe(true);
    await page.keyboard.press("Escape");
  }, 60_000);

  it("light, dark and auto themes persist", async () => {
    if (!ready()) return;
    await page.goto(ui.url + "#/orgs");
    await page.evaluate(() => localStorage.removeItem("evk.theme"));
    await page.reload();
    await page.locator("#theme").click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
    await page.locator("#theme").click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
    await shot("ux-10-dark");
    await page.reload();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
    await page.locator("#theme").click();
    await expect(page.locator("html")).not.toHaveAttribute("data-theme", /.+/);
  });
});

describe("mobile", () => {
  it("collapses into a drawer and never scrolls sideways", async () => {
    if (!ready()) return;
    const m = await browser!.newPage({ viewport: { width: 390, height: 844 } });
    m.on("pageerror", (e) => errors.push(e.message));
    for (const view of ["start", "orgs", "inbox", "traces", "orgs/first-solo", "overview"]) {
      await m.goto(ui.url + "#/" + view);
      await m.locator("#main h1, #main h2").first().waitFor();
      await m.waitForTimeout(300);
      const over = await m.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      expect(over, `${view} overflows the screen by ${over}px`).toBeLessThanOrEqual(1);
    }
    await m.goto(ui.url + "#/start");
    await expect(m.locator("#menu")).toBeVisible();
    await expect(m.locator("#nav")).not.toBeInViewport();
    await m.locator("#menu").click();
    await expect(m.locator("#nav")).toBeInViewport();
    await m.locator("#nav-orgs").click();
    await expect(m.locator("#nav")).not.toBeInViewport();
    if (SHOTS) await m.screenshot({ path: join(SHOTS, "ux-11-mobile-orgs.png") });
    await m.close();
    expect(errors).toEqual([]);
  }, 60_000);
});
