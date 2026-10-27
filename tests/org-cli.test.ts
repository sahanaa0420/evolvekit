import { execFileSync, spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { run, tmp } from "./helpers.js";

const BIN = fileURLToPath(new URL("../packages/cli/dist/bin.js", import.meta.url));

async function proj() {
  const t = tmp();
  await run(t.dir, ["init"]);
  execFileSync("git", ["init", "-q"], { cwd: t.dir });
  execFileSync("git", ["-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "--allow-empty", "-m", "i"], {
    cwd: t.dir,
  });
  return t;
}

describe("evolve org (CLI)", () => {
  it("create → list → show → validate → templates", async () => {
    const t = await proj();
    const c = await run(t.dir, [
      "org",
      "create",
      "Acme Eng",
      "--type",
      "engineering",
      "--goal",
      "ship v1",
      "--budget-org",
      "2",
      "--budget-agent",
      "0.5",
    ]);
    expect(c.code, c.err).toBe(0);
    expect(c.out).toMatch(/acme-eng/);
    expect((await run(t.dir, ["org", "list"])).out).toMatch(/acme-eng\s+engineering/);
    const s = await run(t.dir, ["org", "show", "acme-eng"]);
    expect(s.out).toMatch(/backend-engineer/);
    expect(s.out).toMatch(/\$2/);
    expect((await run(t.dir, ["org", "validate", "acme-eng"])).code).toBe(0);
    expect((await run(t.dir, ["org", "templates"])).out).toMatch(/social-publisher/);
    expect((await run(t.dir, ["org", "create", "X", "--type", "nope"])).code).toBe(2);
    expect((await run(t.dir, ["org", "show", "../x"])).code).toBe(2);
    t.cleanup();
  });

  it("approve/reject need a human name and a pending item", async () => {
    const t = await proj();
    await run(t.dir, ["org", "create", "a", "--type", "engineering"]);
    expect((await run(t.dir, ["org", "approve", "a", "apr_0000000000"])).code).toBe(2);
    expect((await run(t.dir, ["org", "approve", "a", "apr_0000000000", "--by", "claude"])).code).toBe(2);
    expect((await run(t.dir, ["org", "approve", "a", "apr_0000000000", "--by", "Sahana"])).err).toMatch(
      /No approval|not found/i,
    );
    t.cleanup();
  });

  it("kill and stop flip org state; start is refused afterwards", async () => {
    const t = await proj();
    await run(t.dir, ["org", "create", "a", "--type", "engineering"]);
    expect((await run(t.dir, ["org", "stop", "a"])).code).toBe(0);
    expect((await run(t.dir, ["org", "list"])).out).toMatch(/stopped/);
    const r = await run(t.dir, ["org", "start", "a", "--role", "backend-engineer", "--task", "x"]);
    expect(r.code).toBe(2);
    expect(r.err).toMatch(/stopped/);
    expect((await run(t.dir, ["org", "kill", "a"])).code).toBe(0);
    expect((await run(t.dir, ["org", "list"])).out).toMatch(/killed/);
    expect((await run(t.dir, ["org", "resume", "a"])).code).toBe(0);
    expect((await run(t.dir, ["org", "list"])).out).toMatch(/active/);
    t.cleanup();
  });
});

describe("evolve org guard (the real binary, as Claude Code runs it)", () => {
  const guard = (input: string, env: Record<string, string> = {}) =>
    spawnSync(process.execPath, [BIN, "org", "guard"], {
      input,
      encoding: "utf8",
      env: { PATH: process.env.PATH ?? "", ...env },
    });
  it("exits 2 (block) on garbage, empty input, and missing identity: it can never fail open", () => {
    for (const input of [
      "",
      "garbage",
      "{}",
      JSON.stringify({ hook_event_name: "PreToolUse", tool_name: "Read", tool_input: {} }),
    ]) {
      const r = guard(input);
      expect(r.status, input).toBe(2);
      expect(r.stderr.length).toBeGreaterThan(0);
    }
  });
  it("exits 2 when the project root is not an EvolveKit project", () => {
    const t = tmp();
    writeFileSync(join(t.dir, "x"), "");
    const r = guard(
      JSON.stringify({ hook_event_name: "PreToolUse", tool_name: "Read", tool_input: { file_path: "x" }, cwd: t.dir }),
      {
        EVOLVEKIT_ORG: "o",
        EVOLVEKIT_ROLE: "r",
        EVOLVEKIT_AGENT: "a",
        EVOLVEKIT_ROOT: t.dir,
        EVOLVEKIT_SANDBOX: t.dir,
      },
    );
    expect(r.status).toBe(2);
    t.cleanup();
  });
});
