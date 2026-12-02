/* The dashboard's design tokens and its small browser-side helpers, tested without a browser. */
import { mkdtempSync } from "node:fs";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startUi, type RunningUi } from "./index.js";

const asset = (n: string) => readFileSync(fileURLToPath(new URL(`../assets/${n}`, import.meta.url)), "utf8");
const CSS = asset("ux.css");
const JS = asset("ux.js");

type Tokens = Record<string, string>;
const vars = (block: string): Tokens =>
  Object.fromEntries([...block.matchAll(/--([a-z0-9-]+):\s*(#[0-9a-fA-F]{3,8})\b/g)].map((m) => [m[1]!, m[2]!]));
function blocks(): { light: Tokens; darkAuto: Tokens; darkChosen: Tokens } {
  const light = vars(/^:root\{([^}]*)\}/m.exec(CSS)![1]!);
  const darkAuto = vars(/:root:not\(\[data-theme="light"\]\)\{([^}]*)\}/.exec(CSS)![1]!);
  const darkChosen = vars(/:root\[data-theme="dark"\]\{([^}]*)\}/.exec(CSS)![1]!);
  return { light, darkAuto, darkChosen };
}
function lum(hex: string): number {
  let h = hex.slice(1);
  if (h.length === 3) h = [...h].map((c) => c + c).join("");
  const c = [0, 2, 4]
    .map((i) => parseInt(h.slice(i, i + 2), 16) / 255)
    .map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * c[0]! + 0.7152 * c[1]! + 0.0722 * c[2]!;
}
export const contrast = (a: string, b: string): number => {
  const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
  return (x! + 0.05) / (y! + 0.05);
};

describe("design tokens meet WCAG AA", () => {
  const { light, darkAuto, darkChosen } = blocks();
  // [foreground, background, minimum ratio]: text is 4.5, the focus ring and other UI shapes 3.
  const PAIRS: [string, string, number][] = [
    ["ink", "bg", 4.5],
    ["ink", "panel", 4.5],
    ["ink", "code", 4.5],
    ["ink", "warnbg", 4.5],
    ["ink", "okbg", 4.5],
    ["mut", "bg", 4.5],
    ["mut", "panel", 4.5],
    ["mut", "code", 4.5],
    ["acc", "bg", 4.5],
    ["acc", "panel", 4.5],
    ["acc", "acc2", 4.5],
    ["on-acc", "acc", 4.5],
    ["arm0", "panel", 3], // the "without the skill" arm of the staff is a non-text graphic: 3:1
    ["on-sig", "warn", 4.5], // the rail's pending count
    ["on-sig", "bad", 4.5], // the bell count
    ["ok", "okbg", 4.5],
    ["ok", "panel", 4.5],
    ["warn", "warnbg", 4.5],
    ["warn", "panel", 4.5],
    ["bad", "badbg", 4.5],
    ["bad", "panel", 4.5],
    ["info", "infobg", 4.5],
    ["info", "panel", 4.5],
    ["focus", "bg", 3],
    ["focus", "panel", 3],
  ];
  for (const [name, t] of [
    ["light", light],
    ["dark (OS preference)", darkAuto],
    ["dark (chosen)", darkChosen],
  ] as const) {
    it(`${name}: every text and focus colour pair is readable`, () => {
      const bad = PAIRS.filter(([f, b, min]) => contrast(t[f]!, t[b]!) < min).map(
        ([f, b, min]) => `${f} on ${b} = ${contrast(t[f]!, t[b]!).toFixed(2)} (< ${min})`,
      );
      expect(bad).toEqual([]);
    });
  }
  it("the token blocks were parsed (so the checks above are not vacuous)", () => {
    expect(Object.keys(light).length).toBeGreaterThan(15);
    expect(Object.keys(darkChosen).length).toBeGreaterThan(15);
    expect(contrast("#000000", "#ffffff")).toBeCloseTo(21, 0);
    expect(contrast("#777777", "#ffffff")).toBeLessThan(4.5); // a grey that fails AA does fail here
  });
  it("the two dark definitions agree, so 'auto' and 'dark' look the same", () => {
    for (const k of Object.keys(darkChosen)) expect(darkAuto[k], k).toBe(darkChosen[k]);
  });
});

/** Runs the pure helpers of ux.js without a DOM: the browser globals it touches at load time are stubbed. */
function helpers() {
  const stub = { getItem: () => null, setItem: () => {} };
  return new Function(
    "localStorage",
    "h",
    `${JS}\nreturn { friendly, plainPlateau, approvalPlain, APPROVAL_PLAIN, APPROVAL_WHY, OB_EXAMPLES };`,
  )(stub, () => null) as {
    friendly: (m: string, s?: number) => { title: string; text: string; tips: string[] };
    plainPlateau: (p: unknown, sv?: unknown) => string;
    approvalPlain: (a: { approvalClass: string }) => string;
    APPROVAL_PLAIN: Record<string, string>;
    APPROVAL_WHY: Record<string, string>;
    OB_EXAMPLES: string[];
  };
}

describe("plain-language helpers", () => {
  const u = helpers();
  it("turns raw errors into a title and something to try", () => {
    const cases: [string, number | undefined, RegExp][] = [
      ["spawn claude ENOENT", undefined, /Claude CLI/],
      ["Failed to fetch", undefined, /not answering/],
      ["Forbidden", 403, /session/],
      ["fatal: not a git repository", undefined, /git repository/],
      ["org budget exhausted", undefined, /budget/],
      ["Confirm: tick the box", 428, /confirmation/],
      ["approval needs your own name", 422, /own name/],
    ];
    for (const [msg, status, title] of cases) {
      const f = u.friendly(msg, status);
      expect(f.title, msg).toMatch(title);
      expect(f.text).toBe(msg); // the technical message is never hidden
      expect(f.tips.length).toBeGreaterThan(0);
    }
    expect(u.friendly("something odd").title).toBe("Something went wrong");
  });
  it("explains a plateau reading without jargon, and 'target reached' as good news", () => {
    expect(
      u.plainPlateau(
        { plateau: false, reason: "target 1 reached (1.000)", curMean: 1, n: 10 },
        { metric: { name: "Tasks done" } },
      ),
    ).toMatch(/Goal reached.*Tasks done/);
    expect(u.plainPlateau({ plateau: false, reason: "need 6 points since the last change, have 2", n: 2 })).toMatch(
      /needs 6 finished tasks.*has 2/,
    );
    expect(u.plainPlateau({ plateau: true, reason: "x", prevMean: 0.5, curMean: 0.5, n: 6 })).toMatch(/Stuck/);
  });
  it("every approval class has plain wording and a reason", () => {
    for (const k of ["push", "deploy", "send", "delete", "publish", "install", "team-change"]) {
      expect(u.APPROVAL_PLAIN[k], k).toBeTruthy();
      expect(u.APPROVAL_WHY[k], k).toBeTruthy();
    }
    expect(u.approvalPlain({ approvalClass: "unknown-class" })).toBe("unknown-class");
  });
  it("offers first-run example tasks that are small", () => {
    expect(u.OB_EXAMPLES.length).toBeGreaterThanOrEqual(3);
    for (const e of u.OB_EXAMPLES) expect(e.length).toBeLessThan(100);
  });
});

describe("the served page", () => {
  let ui: RunningUi;
  let html = "";
  beforeAll(async () => {
    ui = await startUi({
      cliPath: "/nonexistent",
      port: 0,
      projects: [],
      registryFile: join(mkdtempSync(join(tmpdir(), "evk-assets-")), "p.json"),
    });
    html = await (await fetch(ui.url)).text();
  });
  afterAll(async () => ui.close());
  it("has no unreplaced placeholders and ships the design system and the UX layer", () => {
    expect(html).not.toMatch(/__EVOLVEKIT_[A-Z_]+__/);
    expect(html).toContain("--on-acc");
    expect(html).toContain("function uxInit");
  });
  it("has the accessibility landmarks: skip link, main, live regions, labelled navigation", () => {
    expect(html).toContain('class="skip" href="#main"');
    expect(html).toMatch(/<main id="main" tabindex="-1">/);
    expect(html).toContain('id="toasts"');
    expect(html).toContain('aria-live="polite"');
    expect(html).toContain('aria-label="Main"');
    expect(html).toContain('<html lang="en">');
  });
  it("keeps the token out of anything but its own constant", () => {
    expect(html.match(/const TOKEN="[0-9a-f]+"/g)?.length).toBe(1);
  });
});
