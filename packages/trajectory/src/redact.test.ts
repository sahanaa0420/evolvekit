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
  // audit M4: formats the redactor used to miss
  it.each([
    ["aws-secret-key", "secret is wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY ok", "wJalrXUtnFEMI"],
    ["aws-secret-key", "wJalrXUtnFEMIK7MDENGbPxRfiCYEXAMPLEKEY12", "wJalrXUtnFEMI"],
    ["cli-credentials", "curl -u admin:hunter2pass https://x.example.com", "hunter2pass"],
    ["cli-credentials", "curl --user 'admin:hunter2pass' https://x", "hunter2pass"],
    ["cli-credentials", "curl --user=admin:hunter2pass https://x", "hunter2pass"],
    ["cli-credentials", "curl --proxy-user bob:s3cretpw http://p", "s3cretpw"],
    [
      "sendgrid-key",
      "SG." + "AbCdEfGhIjKlMnOpQrStUv.AbCdEfGhIjKlMnOpQrStUvWxYz0123456789abcdefg",
      "AbCdEfGhIjKlMnOpQrStUv",
    ],
    ["twilio-key", "SK" + "0123456789abcdef0123456789abcdef", "0123456789abcdef0123456789abcdef"],
    ["twilio-key", "AC" + "fedcba9876543210fedcba9876543210", "fedcba9876543210fedcba9876543210"],
    ["secret-assignment", '{"password": "correct horse battery staple"}', "horse"],
    ["secret-assignment", "password='correct horse battery staple'", "staple"],
    ["secret-assignment", 'DB_PASSWORD = "two words here"', "words"],
  ])("redacts %s in %j", (rule, input, secret) => {
    const { out, rules } = red(input);
    expect(rules).toContain(rule);
    expect(out).not.toContain(secret);
  });
  it("does not over-redact hashes, ids and prose", () => {
    for (const s of [
      "commit 0123456789abcdef0123456789abcdef01234567",
      "sha1 da39a3ee5e6b4b0d3255bfef95601890afd80709",
      "a/very/long/path/that/is/forty/chars/long.ts",
      "ThisIsAnOrdinaryCamelCaseIdentifierWithNoDigits",
      "the password field is optional",
      "tail -u a",
      "SKU12345 and ACME corp",
    ])
      expect(red(s).out).toBe(s);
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

describe("redaction hardening (review findings)", () => {
  it("redacts JSON-style secrets and secret-named keys", () => {
    const m = new Map<string, number>();
    expect(r.redactString('{"password": "hunter2hunter2"}', m)).not.toContain("hunter2");
    expect(r.redactValue({ api_key: "abc", nested: { client_secret: "xyz" } })).toEqual({
      api_key: "[REDACTED:secret-key]",
      nested: { client_secret: "[REDACTED:secret-key]" },
    });
  });
  it.each([
    ["stripe-key", "sk_live_abcdefghijklmnop1234"],
    ["npm-token", "npm_abcdefghijklmnopqrstuvwxyz0123456789"],
    ["gitlab-token", "glpat-abcdefghijklmnopqrst"],
    ["huggingface-token", "hf_abcdefghijklmnopqrstuvwxyzABCDEF"],
    ["basic-auth", "Authorization: Basic dXNlcjpwYXNzd29yZA=="],
  ])("redacts %s", (rule, input) => {
    expect(red(input).rules).toContain(rule);
  });
  it("drops reasoning-like keys anywhere in a payload", () => {
    const m = new Map<string, number>();
    const out = r.redactValue({ content: [{ type: "thinking", thinking: "secret plan" }, { text: "hi" }] }, m);
    expect(JSON.stringify(out)).not.toContain("secret plan");
    expect(m.get("reasoning-dropped")).toBe(1);
  });
  it("detects shell commands touching sensitive files and tolerates odd paths", () => {
    expect(r.commandTouchesIgnored("cat .env")).toBe(true);
    expect(r.commandTouchesIgnored("cat ~/.aws/credentials")).toBe(true);
    expect(r.commandTouchesIgnored("grep -r TODO src")).toBe(false);
    expect(r.isIgnoredPath("./.npmrc")).toBe(true);
    expect(r.isIgnoredPath("../x/.netrc")).toBe(true);
    expect(() => r.isIgnoredPath("")).not.toThrow();
  });
});
