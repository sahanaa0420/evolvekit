#!/usr/bin/env node
/* global process, console, URL */
/**
 * Walk every screen of the dashboard like a brand-new user and save screenshots (Playwright, real Chromium, real
 * server; needs `pnpm build`). Used for the before/after UX evidence.
 *
 *   node scripts/ux-shots.mjs <out-dir> [--populated <project-with-.agentlearn>] [--org <id>]
 *
 * Phase 1 uses an empty registry and a brand-new folder; phase 2 (if --populated) a project that already has an org
 * with traces. Nothing here calls a model.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium } from "playwright";
import { startUi } from "../packages/ui/dist/index.js";

const [out, ...rest] = process.argv.slice(2);
if (!out) throw new Error("usage: ux-shots.mjs <out-dir> [--populated DIR] [--org ID]");
const opt = (k) => (rest.includes(k) ? rest[rest.indexOf(k) + 1] : undefined);
mkdirSync(out, { recursive: true });
const cli = resolve(new URL("../packages/cli/dist/bin.js", import.meta.url).pathname);
const home = () => join(mkdtempSync(join(tmpdir(), "evk-ux-home-")), "projects.json");

const fresh = mkdtempSync(join(tmpdir(), "evk-ux-fresh-"));
const sh = (...a) => execFileSync("git", a, { cwd: fresh, encoding: "utf8" });
sh("init", "-q");
sh("config", "user.email", "t@t");
sh("config", "user.name", "t");
writeFileSync(join(fresh, "README.md"), "# my app\n");
sh("add", "-A");
sh("commit", "-qm", "init");

const browser = await chromium.launch();
const log = [];
const errors = [];
let n = 0;
async function shot(page, name, full = false) {
  n++;
  const file = `${String(n).padStart(2, "0")}-${name}.png`;
  await page.addStyleTag({ content: "#jobs{display:none!important}" }).catch(() => {});
  await page.screenshot({ path: join(out, file), fullPage: full });
  log.push(file);
}
async function settle(page) {
  await page.waitForTimeout(450);
}

// ── phase 1: nothing set up
{
  const ui = await startUi({ cliPath: cli, port: 0, projects: [], registryFile: home() });
  const page = await browser.newPage({ viewport: { width: 1360, height: 900 } });
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(ui.url);
  await settle(page);
  await shot(page, "first-open-no-project");
  await page.locator("#addp").click();
  await settle(page);
  await shot(page, "add-project-dialog");
  await page.locator(".modal input").first().fill(fresh);
  if (await page.locator("#pick-use").count()) {
    // the guided folder picker (after): type the path, open it, use it
    await page.locator(".modal input").first().press("Enter");
    await settle(page);
    await page.locator("#pick-use").click();
  } else await page.locator(".modal button", { hasText: /^Add/ }).click();
  await settle(page);
  await shot(page, "project-added-not-set-up");
  const init = page.getByRole("button", { name: /Initiali[sz]e|Set up this folder|Set up/i }).first();
  await init.click().catch(() => {});
  await page.waitForTimeout(2500);
  await shot(page, "after-setup-overview", true);
  for (const v of ["start", "inbox", "trajectories", "lessons", "skills", "evaluations", "orgs", "traces", "audit"]) {
    await page.goto(ui.url + "#/" + v);
    await settle(page);
    await shot(page, `empty-${v}`);
  }
  // org wizard
  await page.goto(ui.url + "#/orgs");
  await settle(page);
  const create = page
    .getByRole("button", { name: /New (org|team)|Create your first (org|team)|Build a custom team/i })
    .first();
  await create.click().catch(() => {});
  await settle(page);
  await shot(page, "orgs-create-wizard-step1");
  await page.close();
  await ui.close();
}

// ── phase 2: a project that already has an org with real runs
const pop = opt("--populated");
if (pop) {
  const ui = await startUi({ cliPath: cli, port: 0, projects: [resolve(pop)], registryFile: home() });
  const org = opt("--org") ?? "exp";
  const page = await browser.newPage({ viewport: { width: 1360, height: 900 } });
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(ui.url);
  await settle(page);
  await shot(page, "populated-overview", true);
  await page.goto(ui.url + "#/orgs");
  await settle(page);
  await shot(page, "populated-orgs");
  await page.goto(ui.url + "#/orgs/" + org);
  await settle(page);
  await page.waitForTimeout(1200);
  await shot(page, "populated-org-live", true);
  await page.goto(ui.url + "#/traces");
  await settle(page);
  await shot(page, "populated-traces");
  await page.emulateMedia({ colorScheme: "dark" });
  await page.goto(ui.url + "#/orgs/" + org);
  await settle(page);
  await page.waitForTimeout(1000);
  await shot(page, "populated-org-dark", true);
  await page.emulateMedia({ colorScheme: "light" });
  await page.goto(ui.url + "#/inbox");
  await settle(page);
  await shot(page, "populated-inbox");
  await page.close();
  // mobile
  const m = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  m.on("pageerror", (e) => errors.push(e.message));
  await m.goto(ui.url);
  await settle(m);
  await shot(m, "mobile-overview");
  await m.goto(ui.url + "#/orgs/" + org);
  await settle(m);
  await m.waitForTimeout(1000);
  await shot(m, "mobile-org", true);
  await m.goto(ui.url + "#/start");
  await settle(m);
  await shot(m, "mobile-start");
  await m
    .locator("#menu")
    .click()
    .catch(() => {});
  await settle(m);
  await shot(m, "mobile-menu-drawer");
  await m.close();
  await ui.close();
}
await browser.close();
console.log(log.join("\n"));
if (errors.length) console.log("PAGE ERRORS:\n" + errors.join("\n"));
