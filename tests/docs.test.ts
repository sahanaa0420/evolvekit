/** Regression test (audit doc findings): numbers quoted in the docs must match the code. */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ROLE_TEMPLATES } from "@evolvekit/policy";

const ROOT = join(import.meta.dirname, "..");
const read = (f: string) => readFileSync(join(ROOT, f), "utf8");

describe("docs match the code", () => {
  it("quote the real number of role templates", () => {
    const n = String(ROLE_TEMPLATES.length);
    expect(read("README.md")).toContain(`${n} role templates`);
    expect(read("docs/orgs.md")).toContain(`(${n}: `);
    expect(read("docs/orgs.md")).toContain(`the ${n} roles`);
  });
  it("README quick start uses commands that exist", () => {
    const readme = read("README.md");
    expect(readme).toContain("pnpm install && pnpm build");
    expect(readme).toContain("packages/cli/dist/bin.js");
  });
});
