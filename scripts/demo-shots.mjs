#!/usr/bin/env node
/* global process, console, URL */
/**
 * Screenshots of `evolve demo` for the README (real Chromium, real server, no model calls; needs `pnpm build`).
 *
 *   node scripts/demo-shots.mjs [out-dir]     (default docs/assets/screens; EVK_CHROMIUM=/path/to/chrome optional)
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium } from "playwright";
import { startUi } from "../packages/ui/dist/index.js";
import { listEvaluations } from "../packages/store/dist/index.js";

const out = resolve(process.argv[2] ?? new URL("../docs/assets/screens", import.meta.url).pathname);
mkdirSync(out, { recursive: true });
const cli = new URL("../packages/cli/dist/bin.js", import.meta.url).pathname;
const tmp = mkdtempSync(join(tmpdir(), "evk-shots-"));
// A short, readable path for the pictures (the demo command only ever replaces its own demo folders).
const demo = "/tmp/acme-ledger";
execFileSync(process.execPath, [cli, "demo", "--no-ui", "--dir", demo], { stdio: "inherit" });
const [ev] = listEvaluations(demo);

const ui = await startUi({
  cliPath: cli,
  port: 0,
  projects: [demo],
  cwd: demo,
  registryFile: join(tmp, "projects.json"),
});
// EVK_CHROMIUM: use an already-installed Chromium/Chrome instead of the one this Playwright version expects.
const browser = await chromium.launch(process.env.EVK_CHROMIUM ? { executablePath: process.env.EVK_CHROMIUM } : {});
try {
  for (const scheme of ["light", "dark"]) {
    const page = await browser.newPage({
      viewport: { width: 1280, height: 820 },
      deviceScaleFactor: 2,
      colorScheme: scheme,
    });
    const shot = async (hash, name) => {
      await page.goto(ui.url + hash);
      await page.waitForLoadState("networkidle");
      await page.waitForTimeout(400);
      await page.screenshot({ path: join(out, `${name}-${scheme}.png`) });
      console.log(`${name}-${scheme}.png`);
    };
    await shot("#/skills", "skills");
    await shot(`#/evaluations/${ev.id}`, "evaluation");
    await page.close();
  }
} finally {
  await browser.close();
  await ui.close();
}
