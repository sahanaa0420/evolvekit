import { chromium, type Browser } from "playwright";

/** Playwright's Chromium, or an already-installed one via EVK_CHROMIUM (when the browser revisions differ). */
export const launchBrowser = (): Promise<Browser> =>
  chromium.launch(process.env["EVK_CHROMIUM"] ? { executablePath: process.env["EVK_CHROMIUM"] } : {});
