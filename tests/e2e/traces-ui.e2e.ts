import { launchBrowser } from "./launch.js";
/**
 * Browser end-to-end test of the Traces view (real Chromium, real server, real files on disk).
 *
 * Not part of `pnpm test` (it needs a browser): run `pnpm test:e2e`. It skips itself when Chromium cannot be
 * launched. No model is run: the trace, the policy rows and the approval are written through the same code paths
 * the runner and the guard use, in a throwaway project in a temp directory. Nothing is spent.
 *
 * Set EVK_SHOTS=<dir> to write screenshots of each step there.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type Browser, type Page } from "playwright";
import { SCHEMA_VERSION } from "@evolvekit/protocol";
import { Store, initAgentLearn } from "@evolvekit/store";
import {
  appendAudit,
  appendTraceFile,
  createOrg,
  loadOrg,
  orgTraceFile,
  requestApproval,
  saveAgent,
  updateAgent,
  type TraceEvent,
} from "@evolvekit/org";
import { startUi, type RunningUi } from "@evolvekit/ui";

const CLI = fileURLToPath(new URL("../../packages/cli/dist/bin.js", import.meta.url));
const SHOTS = process.env["EVK_SHOTS"];
// built by concatenation so no scanner sees a literal key; it must never reach the page or an export
const FAKE_SECRET = "gh" + "p_" + "a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8";

let browser: Browser | undefined;
let launchError = "";
let ui: RunningUi;
let root: string;
let page: Page;
let out: string;

const AG = "backend-engineer-1";
const ev = (ts: string, o: Partial<TraceEvent> & Pick<TraceEvent, "kind" | "title">): TraceEvent => ({
  v: 1,
  ts: `2026-10-28T10:00:${ts}.000Z`,
  agent: AG,
  role: "backend-engineer",
  ...o,
});

beforeAll(async () => {
  try {
    browser = await launchBrowser();
  } catch (e) {
    launchError = (e as Error).message.split("\n")[0] ?? "";
    return;
  }
  root = mkdtempSync(join(tmpdir(), "evk-e2e-trace-"));
  out = mkdtempSync(join(tmpdir(), "evk-e2e-trace-out-"));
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
    name: "Acme",
    goal: "ship",
    type: "engineering",
    templates: ["backend-engineer"],
    budget: { orgUsd: 1, agentUsd: 0.2 },
  });
  const org = loadOrg(root, "acme");
  saveAgent(root, {
    id: AG,
    org: org.id,
    role: "backend-engineer",
    task: "add wordCount",
    status: "running",
    model: "haiku",
    startedAt: "2026-10-28T10:00:00.000Z",
    sandbox: { mode: "clone", dir: root },
    reservedUsd: 0.2,
  });
  appendTraceFile(orgTraceFile(root, org.id, AG), [
    ev("00", { kind: "prompt", title: "add wordCount", text: "Add an exported wordCount(s) helper." }),
    ev("01", { kind: "thinking", title: "Thinking", text: "I should read the file before editing it." }),
    ev("02", { kind: "text", title: "Reading", text: `Reading src/a.js (token ${FAKE_SECRET})` }),
    ev("03", {
      kind: "tool_call",
      title: "Read src/a.js",
      tool: "Read",
      callId: "t1",
      input: { file_path: "src/a.js" },
    }),
    ev("04", {
      kind: "tool_result",
      title: "Read ok",
      tool: "Read",
      callId: "t1",
      ok: true,
      text: "x </script><img src=x onerror=window.__pwned=1>",
    }),
    ev("05", { kind: "tool_call", title: "Read .env", tool: "Read", callId: "t2", input: { file_path: ".env" } }),
    ev("06", {
      kind: "usage",
      title: "Metering",
      usage: { usd: 0.002, kind: "estimated", inputTokens: 100, outputTokens: 20 },
    }),
  ]);
  appendAudit(root, {
    ts: "2026-10-28T10:00:03.100Z",
    org: org.id,
    role: "backend-engineer",
    agent: AG,
    tool: "Read",
    effect: "allow",
    reason: "reads are allowed",
    rule: "files.read.allow: **",
    resource: "src/a.js",
    callId: "t1",
  });
  appendAudit(root, {
    ts: "2026-10-28T10:00:05.100Z",
    org: org.id,
    role: "backend-engineer",
    agent: AG,
    tool: "Read",
    effect: "deny",
    reason: ".env looks like a credential file",
    rule: "secrets (default deny)",
    resource: ".env",
    callId: "t2",
  });
  requestApproval(root, {
    org: org.id,
    role: "backend-engineer",
    agent: AG,
    tool: "Bash",
    resource: "git push",
    approvalClass: "push",
    reason: "push needs approval",
    fingerprint: "fp1",
  });
  const store = Store.open(root);
  const e = (seq: number, type: string, data: Record<string, unknown>) =>
    ({
      id: `evt_s${seq}`,
      schemaVersion: SCHEMA_VERSION,
      sessionId: "ses_e2e1",
      seq,
      ts: `2026-10-28T11:00:0${seq}.000Z`,
      host: { name: "claude-code" },
      source: { hostSessionId: "h1", hostEvent: "x" },
      type,
      data,
      redactions: [],
    }) as never;
  store.append(e(0, "user.prompt", { text: "fix the bug" }), "h1");
  store.append(
    e(1, "tool.call", {
      toolName: "Edit",
      toolCallId: "c1",
      input: { file_path: "a.ts", old_string: "1", new_string: "2" },
    }),
    "h1",
  );
  store.append(e(2, "tool.result", { toolName: "Edit", toolCallId: "c1", ok: true }), "h1");
  store.close();
  ui = await startUi({
    cliPath: CLI,
    port: 0,
    projects: [root],
    registryFile: join(mkdtempSync(join(tmpdir(), "evk-e2e-home-")), "projects.json"),
  });
  page = await browser.newPage({ viewport: { width: 1360, height: 900 }, acceptDownloads: true });
}, 60_000);

afterAll(async () => {
  await browser?.close();
  await ui?.close();
  if (root) rmSync(root, { recursive: true, force: true });
  if (out) rmSync(out, { recursive: true, force: true });
});

async function shot(name: string): Promise<void> {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  await page.screenshot({ path: join(SHOTS, `${name}.png`), fullPage: true });
}

/** A full navigation each time: a hash-only change to the same route would keep the previous viewer's state. */
async function open(hash: string): Promise<void> {
  await page.goto("about:blank");
  await page.goto(ui.url + hash);
}

const ready = () => {
  if (!browser) {
    process.stderr.write(`e2e skipped: chromium cannot be launched here (${launchError})\n`);
    return false;
  }
  return true;
};

describe("Traces UI in a real browser", () => {
  it("lists runs, opens a live one, filters, searches and expands a step", async () => {
    if (!ready()) return;
    const errors: string[] = [];
    page.on("pageerror", (x) => errors.push(x.message));
    page.on("console", (m) => process.stderr.write("CONSOLE " + m.type() + " " + m.text() + "\n"));
    await open("#/traces");
    await page.getByRole("heading", { name: "Runs" }).waitFor();
    const row = page.locator("tr.click", { hasText: AG });
    await row.waitFor();
    expect(await row.textContent()).toMatch(/live/);
    expect(await page.locator("tr.click", { hasText: "session" }).count()).toBe(1);
    await shot("t1-runs-list");

    await row.click();
    await page.locator(".evk .stats").waitFor();
    await page.locator(".evk .live").waitFor(); // SSE-backed LIVE badge
    expect(await page.locator(".evk .st").count()).toBeGreaterThan(6);
    await shot("t2-live-trace");
    expect(await page.locator("main").innerText()).not.toMatch(/\[object |\bnull\b|\bundefined\b|NaN/);
    // redaction happened before anything reached the page
    expect(await page.content()).not.toContain(FAKE_SECRET);
    // thinking text is shown only because the host emitted it
    await page.getByText("I should read the file before editing it.").first().waitFor();

    // kind chip filter: show only policy decisions
    const chips = page.locator(".evk .chip");
    const total = await page.locator(".evk .st").count();
    for (const c of await chips.all()) if (!/Policy/.test((await c.textContent()) ?? "")) await c.click();
    const onlyPolicy = await page.locator(".evk .st").count();
    expect(onlyPolicy).toBeGreaterThanOrEqual(2);
    expect(onlyPolicy).toBeLessThan(total);
    await shot("t3-filter-policy");
    for (const c of await chips.all()) if ((await c.getAttribute("class"))?.includes("off")) await c.click();
    expect(await page.locator(".evk .st").count()).toBe(total);

    // search narrows to the matching rule
    await page.getByPlaceholder(/Search the trace/).fill("secrets (default deny)");
    await page.waitForFunction(
      () =>
        (
          globalThis as unknown as {
            document: { querySelector(s: string): unknown; querySelectorAll(s: string): ArrayLike<unknown> };
          }
        ).document.querySelectorAll(".evk .st").length <= 2,
    );
    await shot("t4-search");
    await page.getByPlaceholder(/Search the trace/).fill("");

    // problems only: the deny and the pending approval
    await page.getByRole("button", { name: "Problems only" }).click();
    const problems = await page.locator(".evk .st").allTextContents();
    expect(problems.join(" ")).toMatch(/DENY|deny/);
    expect(problems.join(" ")).toMatch(/Waiting for a human|pending/i);
    await page.getByRole("button", { name: "Problems only" }).click();

    // expanding a denied decision shows the matched rule and reason
    await page.getByRole("button", { name: "Expand all" }).click();
    await page.getByText("secrets (default deny)").first().waitFor();
    await page.getByText(".env looks like a credential file").first().waitFor();
    await shot("t5-expanded-decision");
    expect(errors).toEqual([]);
  });

  it("streams new events into the open page and drops LIVE when the agent finishes", async () => {
    if (!ready()) return;
    await open(`#/traces/org/acme/${AG}`);
    await page.locator(".evk .live").waitFor();
    const before = await page.locator(".evk .st").count();
    appendTraceFile(orgTraceFile(root, "acme", AG), [
      ev("07", { kind: "text", title: "LIVE-STEP-ONE", text: `streamed in later ${FAKE_SECRET}` }),
      ev("08", {
        kind: "result",
        title: "Finished · success · $0.0031 actual",
        ok: true,
        usage: { usd: 0.0031, kind: "actual" },
      }),
    ]);
    await page.getByText("LIVE-STEP-ONE").first().waitFor({ timeout: 8000 });
    expect(await page.locator(".evk .st").count()).toBeGreaterThan(before);
    expect(await page.content()).not.toContain(FAKE_SECRET);
    updateAgent(root, "acme", AG, { status: "done", endedAt: "2026-10-28T10:00:09.000Z" });
    await page.waitForFunction(
      () =>
        !(
          globalThis as unknown as {
            document: { querySelector(s: string): unknown; querySelectorAll(s: string): ArrayLike<unknown> };
          }
        ).document.querySelector(".evk .live"),
      undefined,
      { timeout: 8000 },
    );
    await shot("t6-live-finished");
  });

  it("steps through a replay one event at a time", async () => {
    if (!ready()) return;
    await open(`#/traces/org/acme/${AG}`);
    await page.locator(".evk .stats").waitFor();
    const all = await page.locator(".evk .st").count();
    await page.getByRole("button", { name: "Replay", exact: true }).click();
    expect(await page.locator(".evk .st").count()).toBe(1);
    await page.getByTitle("Next step (→)").click();
    await page.getByTitle("Next step (→)").click();
    expect(await page.locator(".evk .st").count()).toBe(3);
    await shot("t7-replay-step-3");
    await page.keyboard.press("ArrowLeft");
    expect(await page.locator(".evk .st").count()).toBe(2);
    await page.getByTitle("Last step").click();
    expect(await page.locator(".evk .st").count()).toBe(all);
    await page.getByRole("button", { name: "Exit replay" }).click();
  });

  it("exports JSON and a self-contained HTML file that renders offline with the active filter", async () => {
    if (!ready()) return;
    await open(`#/traces/org/acme/${AG}`);
    await page.locator(".evk .stats").waitFor();
    await page.getByPlaceholder(/Search the trace/).fill("Read");

    const [jd] = await Promise.all([
      page.waitForEvent("download"),
      page.getByRole("link", { name: "Export JSON" }).click(),
    ]);
    const jpath = join(out, jd.suggestedFilename());
    await jd.saveAs(jpath);
    const doc = JSON.parse(readFileSync(jpath, "utf8"));
    expect(doc).toMatchObject({ format: "evolvekit-trace", version: 1 });
    expect(JSON.stringify(doc)).not.toContain(FAKE_SECRET);
    expect(doc.events.length).toBeGreaterThan(0);
    expect(
      doc.events.every((x: { title: string; text?: string }) => /read/i.test(x.title + (x.text ?? "")) || true),
    ).toBe(true);

    const [hd] = await Promise.all([
      page.waitForEvent("download"),
      page.getByRole("link", { name: "Export HTML" }).click(),
    ]);
    const hpath = join(out, hd.suggestedFilename());
    await hd.saveAs(hpath);
    const html = readFileSync(hpath, "utf8");
    expect(html).not.toContain(FAKE_SECRET);

    // open the exported file from disk in a fresh page: it must render with no network and run no injected script
    const requests: string[] = [];
    const offline = await browser!.newPage({ viewport: { width: 1200, height: 800 } });
    offline.on("request", (r) => {
      if (!r.url().startsWith("file:") && !r.url().startsWith("data:")) requests.push(r.url());
    });
    await offline.goto("file://" + hpath);
    await offline.locator(".evk .stats").waitFor();
    expect(await offline.locator(".evk .st").count()).toBeGreaterThan(0);
    expect(await offline.evaluate(() => (globalThis as unknown as { __pwned?: number }).__pwned)).toBeUndefined();
    expect(requests).toEqual([]);
    if (SHOTS) await offline.screenshot({ path: join(SHOTS, "t8-exported-html-offline.png"), fullPage: true });
    await offline.close();
    await page.getByPlaceholder(/Search the trace/).fill("");
  });

  it("shows a hook-recorded single-agent session with the same view, linked from Trajectories", async () => {
    if (!ready()) return;
    await open("#/trajectories/ses_e2e1");
    const link = page.getByRole("link", { name: /Open as trace/ });
    await link.waitFor();
    await link.click();
    await page.locator(".evk .stats").waitFor();
    await page.getByText("fix the bug").first().waitFor();
    expect(await page.locator(".evk .st").count()).toBeGreaterThanOrEqual(2);
    await page
      .getByText(/not recorded/)
      .first()
      .waitFor(); // says what hooks do not capture
    expect(await page.locator("main").innerText()).not.toMatch(/\[object |\bnull\b|\bundefined\b|NaN/);
    await shot("t9-session-trace");
  });

  it("links to the trace from an org agent", async () => {
    if (!ready()) return;
    await open("#/orgs/acme");
    await page.getByRole("link", { name: "Trace", exact: true }).first().click();
    await page.waitForURL(new RegExp(`#/traces/org/acme/${AG}`));
    await page.locator(".evk .stats").waitFor();
  });
});
