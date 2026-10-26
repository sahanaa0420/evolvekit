import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { Redactor, pathsIn } from "./redact.js";

const r = new Redactor();
const red = (s: string) => {
  const m = new Map<string, number>();
  return { out: r.redactString(s, m), rules: [...m.keys()] };
};

describe("redaction", () => {
  it.each([
    ["anthropic-key", "key sk-ant-api03-AAAAAAAAAAAAAAAAAAAAAAAAAAAA"],
    ["openai-key", "OPENAI sk-proj-abcdefghijklmnopqrstuvwxyz12"],
    ["github-token", "ghp_abcdefghijklmnopqrstuvwxyz0123456789"],
    ["aws-access-key", "AKIAIOSFODNN7EXAMPLE"],
    ["slack-token", "xoxb-1234567890-abcdefghij"],
    ["jwt", "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U"],
    ["private-key", "-----BEGIN RSA PRIVATE KEY-----\nMIIabc\n-----END RSA PRIVATE KEY-----"],
  ])("redacts %s", (rule, input) => {
    const { out, rules } = red(input);
    expect(rules).toContain(rule);
    expect(out).toContain(`[REDACTED:${rule}]`);
  });
  it("keeps the key name in assignments and bearer headers", () => {
    expect(red("export CLAUDE_CODE_OAUTH_TOKEN=abcdef123456").out).toBe(
      "export CLAUDE_CODE_OAUTH_TOKEN=[REDACTED:secret-assignment]",
    );
    expect(red("Authorization: Bearer abcdefghijklmnopqrstu").out).toBe("Authorization: Bearer [REDACTED:bearer]");
    expect(red("postgres://admin:hunter2@db:5432/x").out).toBe("postgres://admin:[REDACTED:url-credentials]@db:5432/x");
  });
  it("leaves ordinary developer text alone", () => {
    for (const s of [
      "pnpm test -- --run",
      "git tag v0.1.1",
      "const tokenCount = 5",
      "see https://example.com/a/b",
      "TOKEN_LIMIT=10",
    ]) {
      expect(red(s).out).toBe(s);
    }
  });
  it("truncates long fields and records it", () => {
    const { out, rules } = { ...red("x".repeat(9000)) };
    expect(out.length).toBeLessThan(8100);
    expect(rules).toContain("truncated");
  });
  it("deep-redacts without mutating input", () => {
    const input = { a: ["ghp_abcdefghijklmnopqrstuvwxyz0123456789"], b: { n: 1 } };
    const out = r.redactValue(input);
    expect(out.a[0]).toBe("[REDACTED:github-token]");
    expect(input.a[0]).toMatch(/^ghp_/);
  });
  it("honours .agentlearnignore and built-in sensitive paths", () => {
    const root = mkdtempSync(join(tmpdir(), "ig-"));
    writeFileSync(join(root, ".agentlearnignore"), "secrets/\n*.sqlite\n");
    const rr = new Redactor({ root });
    expect(rr.isIgnoredPath(join(root, "secrets/a.txt"))).toBe(true);
    expect(rr.isIgnoredPath(join(root, "db.sqlite"))).toBe(true);
    expect(rr.isIgnoredPath(join(root, ".env"))).toBe(true);
    expect(rr.isIgnoredPath(join(root, "src/a.ts"))).toBe(false);
    expect(rr.isIgnoredPath("/elsewhere/a.ts")).toBe(false);
    expect(rr.isIgnoredPath("/elsewhere/.env")).toBe(true);
    expect(rr.isIgnoredPath("/elsewhere/secrets/a.txt")).toBe(false); // project rules are root-relative
  });
  it("finds file paths in tool payloads", () => {
    expect(pathsIn({ file_path: "/a", nested: { path: "/b" }, command: "ls" })).toEqual(["/a", "/b"]);
  });
});
