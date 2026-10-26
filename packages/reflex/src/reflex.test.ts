import { describe, expect, it } from "vitest";
import { CORRECTION_FOR_TEST, isFixFor, similarity } from "./heuristics.js";
import type { ToolUse } from "./heuristics.js";

const use = (action: string, family: string): ToolUse =>
  ({ action, family, toolName: "Bash", ok: true, index: 0, result: {} }) as unknown as ToolUse;

describe("reflex precision (review findings)", () => {
  it("does not link unrelated commands of the same binary", () => {
    expect(isFixFor(use("cat missing.txt", "Bash:cat"), use("cat README.md", "Bash:cat"))).toBe(false);
  });
  it("links close variants and package-manager swaps", () => {
    expect(isFixFor(use("pnpm test", "Bash:pnpm test"), use("pnpm test -- --run", "Bash:pnpm test"))).toBe(true);
    expect(isFixFor(use("npm install", "Bash:npm install"), use("pnpm install", "Bash:pnpm install"))).toBe(true);
    expect(isFixFor(use("npm install", "Bash:npm install"), use("pnpm build", "Bash:pnpm build"))).toBe(false);
    expect(similarity("a b", "a b")).toBe(1);
  });
  it.each([
    ["No, use pnpm", true],
    ["don't touch the tests", true],
    ["Actually, the API is v2", true],
    ["No problem, thanks!", false],
    ["Actually, also add docs", false],
    ["Add a README", false],
  ])("correction detector: %s → %s", (text, expected) => {
    expect(CORRECTION_FOR_TEST.test(text)).toBe(expected);
  });
});
