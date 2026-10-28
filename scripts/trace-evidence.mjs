#!/usr/bin/env node
/**
 * Screenshots of the Traces view for a real project (built output; run `pnpm build` first).
 *
 *   node scripts/trace-evidence.mjs <project-dir> <out-dir> [--pick TEXT] [--live "<task>" --org ORG --role ROLE]
 *
 * --pick selects which listed run the detail screenshots show (default: the first org agent run).
 *
 * Without --live it only photographs the runs already recorded in the project. With --live it starts one real
 * agent (`evolve org start`, model haiku, small budget: this spends real money, a few tenths of a cent) and
 * captures the page while that agent is still running, then again when it has finished.
 */
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium } from "playwright";
import { startUi } from "../packages/ui/dist/index.js";

const [project, out, ...rest] = process.argv.slice(2);
if (!project || !out)
  throw new Error(
    "usage: trace-evidence.mjs <project-dir> <out-dir> [--pick TEXT] [--live TASK --org ORG --role ROLE]",
  );
const opt = (k) => (rest.includes(k) ? rest[rest.indexOf(k) + 1] : undefined);
const cli = resolve(new URL("../packages/cli/dist/bin.js", import.meta.url).pathname);
mkdirSync(out, { recursive: true });

const ui = await startUi({
  cliPath: cli,
  port: 0,
  projects: [resolve(project)],
  registryFile: join(mkdtempSync(join(tmpdir(), "evk-ev-")), "p.json"),
});
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1360, height: 900 } });
const shot = (name, full = false) => page.screenshot({ path: join(out, name + ".png"), fullPage: full });
const text = () => page.locator(".evk .st").count();

try {
  const task = opt("--live");
  if (task) {
    const child = spawn(
      process.execPath,
      [
        cli,
        "org",
        "start",
        opt("--org"),
        "--role",
        opt("--role"),
        "--model",
        "haiku",
        "--max-budget-usd",
        "0.15",
        "--wait",
        "--task",
        task,
      ],
      { cwd: resolve(project), stdio: ["ignore", "pipe", "pipe"] },
    );
    let log = "";
    child.stdout.on("data", (d) => (log += d));
    const done = new Promise((r) => child.on("close", r));
    await page.goto(ui.url + "#/traces");
    await page.locator("tr.click .badge.b-bad", { hasText: "live" }).first().waitFor({ timeout: 60000 });
    await shot("10-live-runs-list");
    await page.locator("tr.click", { hasText: "live" }).first().click();
    await page.locator(".evk .live").waitFor();
    await page.waitForFunction(() => document.querySelectorAll(".evk .st").length >= 6, undefined, { timeout: 60000 });
    await shot("11-live-while-running");
    await done;
    await page.waitForFunction(() => !document.querySelector(".evk .live"), undefined, { timeout: 15000 });
    await shot("12-live-finished", true);
    console.log(log.trim());
  }
  await page.goto("about:blank");
  await page.goto(ui.url + "#/traces");
  await page.locator("tr.click").first().waitFor();
  await shot("20-runs-list");
  await page
    .locator("tr.click", { hasText: "org agent" })
    .filter({ hasText: opt("--pick") ?? "" })
    .first()
    .click();
  await page.locator(".evk .stats").waitFor();
  await page.waitForTimeout(400);
  await shot("21-trace-top");
  await shot("22-trace-full", true);
  await page.getByRole("button", { name: "Problems only" }).click();
  await shot("23-problems-only", true);
  await page.getByRole("button", { name: "Problems only" }).click();
  await page.getByPlaceholder(/Search the trace/).fill("push");
  await shot("24-search-push", true);
  await page.getByPlaceholder(/Search the trace/).fill("");
  await page.getByRole("button", { name: "▶ Replay" }).click();
  for (let i = 0; i < 6; i++) await page.getByTitle("Next step (→)").click();
  await shot("25-replay-step-7");
  console.log("steps shown in replay:", await text());
} finally {
  await browser.close();
  await ui.close();
}
