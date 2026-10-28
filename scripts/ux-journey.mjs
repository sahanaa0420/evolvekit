#!/usr/bin/env node
/* global process, console, URL */
/**
 * The first-run journey, recorded: a brand-new project folder → set up → pick a team → one small REAL agent task →
 * watch it run live → read the real cost. Uses the real `claude` CLI (a few cents). Needs a build.
 *
 *   node scripts/ux-journey.mjs <out-dir> [--cap 0.05] [--task "..."]
 *
 * Writes <out-dir>/first-run.webm (Playwright video), step screenshots, and journey.json (what it measured).
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium } from "playwright";
import { startUi } from "../packages/ui/dist/index.js";

const [out, ...rest] = process.argv.slice(2);
if (!out) throw new Error("usage: ux-journey.mjs <out-dir> [--cap 0.05] [--task TEXT]");
const opt = (k, d) => (rest.includes(k) ? rest[rest.indexOf(k) + 1] : d);
const cap = opt("--cap", "0.05");
const task = opt(
  "--task",
  "Create a file HELLO.md with one friendly sentence welcoming people to this project, then stop.",
);
mkdirSync(out, { recursive: true });
const cli = resolve(new URL("../packages/cli/dist/bin.js", import.meta.url).pathname);
const home = mkdtempSync(join(tmpdir(), "evk-journey-"));
const parent = join(home, "projects");
mkdirSync(parent);
const ui = await startUi({ cliPath: cli, port: 0, projects: [], registryFile: join(home, "projects.json") });
const browser = await chromium.launch();
const ctx = await browser.newContext({
  viewport: { width: 1280, height: 800 },
  recordVideo: { dir: join(out, "_video"), size: { width: 1280, height: 800 } },
});
const page = await ctx.newPage();
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
const t0 = Date.now();
const shot = (n) => page.screenshot({ path: join(out, `journey-${n}.png`) });
const beat = (ms = 900) => page.waitForTimeout(ms);
let result;
try {
  await page.goto(ui.url);
  await page.getByRole("heading", { name: /Let an AI team work/ }).waitFor();
  await beat(1500);
  await shot("1-start");
  await page.locator("#start-choose").click();
  await page.getByRole("dialog").waitFor();
  await beat();
  await page.getByLabel("Paste a folder path").fill(parent);
  await page.getByLabel("Paste a folder path").press("Enter");
  await beat();
  await page.getByRole("dialog").getByText("Start a brand-new project folder here").click();
  await page.getByLabel("New folder name").fill("my-first-project");
  await beat();
  await shot("2-folder");
  await page.getByRole("button", { name: /Create it/ }).click();
  const project = join(parent, "my-first-project");
  await page.locator("#start-init").waitFor();
  await beat();
  await page.locator("#start-init").click();
  await page.getByRole("radio", { name: /One AI developer/ }).waitFor();
  await beat();
  await page.getByRole("radio", { name: /One AI developer/ }).click();
  await beat(600);
  await page.locator("#start-task").fill(task);
  await page
    .locator("#start-cap")
    .selectOption({ value: String(Number(cap)) })
    .catch(() => {});
  await page.locator("#start-ck").check();
  await beat();
  await shot("3-ready");
  const tRun = Date.now();
  await page.locator("#start-go").click();
  await page.locator("#watch").waitFor();
  await beat(1500);
  await shot("4-watching");
  let pending = false;
  const deadline = Date.now() + 240_000;
  while (Date.now() < deadline) {
    if (await page.locator("#watch-done").count()) break;
    if (await page.locator("#main .apr").count()) {
      pending = true;
      await shot("4b-waiting-for-you");
      break; // never approved by this script: report it instead
    }
    await page.waitForTimeout(1000);
  }
  const finished = (await page.locator("#watch-done").count()) > 0;
  if (finished) {
    await beat(1500);
    await shot("5-finished");
    await page.locator("#watch-done").scrollIntoViewIfNeeded();
    await beat(1500);
  }
  const text = finished ? await page.locator("#watch-done").innerText() : "";
  const orgDir = join(project, ".agentlearn", "orgs");
  const org = readdirSync(orgDir)[0];
  const yaml = org ? readFileSync(join(orgDir, org, "org.yaml"), "utf8") : "";
  const model = (yaml.match(/^model:\s*(\S+)/m) ?? [])[1] ?? null;
  // bring the finished agent's branch into the project, as a user would (a fetch; nothing is merged)
  if (finished && (await page.locator("#watch-collect").count())) {
    await page.locator("#watch-collect").click();
    await page.waitForTimeout(4000);
    await shot("6-collected");
  }
  const git = (...a) => execFileSync("git", a, { cwd: project, encoding: "utf8" }).trim();
  result = {
    finished,
    sawApprovalPrompt: pending,
    runSeconds: Math.round((Date.now() - tRun) / 1000),
    realCostText: (text.match(/Real cost:\s*([^\n]+)/) ?? [])[1] ?? null,
    model,
    capUsd: Number(cap),
    branches: git("branch", "--list", "evolvekit/*")
      .split("\n")
      .map((s) => s.trim())
      .filter(Boolean),
    projectDir: project,
    errors,
    totalSeconds: Math.round((Date.now() - t0) / 1000),
  };
} finally {
  await ctx.close();
  await browser.close();
  await ui.close();
}
const vids = readdirSync(join(out, "_video")).filter((f) => f.endsWith(".webm"));
if (vids[0]) renameSync(join(out, "_video", vids[0]), join(out, "first-run.webm"));
writeFileSync(join(out, "journey.json"), JSON.stringify(result, null, 2) + "\n");
console.log(JSON.stringify(result, null, 2));
