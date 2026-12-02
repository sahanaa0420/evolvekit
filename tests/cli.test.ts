import { spawnSync } from "node:child_process";
import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { fixtureLines, ingest, run, tmp } from "./helpers.js";

const cleanups: (() => void)[] = [];
afterEach(() => cleanups.splice(0).forEach((c) => c()));
const fresh = () => {
  const t = tmp();
  cleanups.push(t.cleanup);
  return t.dir;
};

describe("evolve CLI", () => {
  it("prints help and rejects unknown commands with exit 2", async () => {
    expect((await run(fresh(), [])).out).toContain("Usage: evolve");
    expect((await run(fresh(), ["frobnicate"])).code).toBe(2);
  });
  it("--help after a command prints help and runs nothing (ui must not start a server, init must not write)", async () => {
    const dir = fresh();
    for (const args of [
      ["ui", "--help"],
      ["init", "-h"],
      ["reflect", "--help"],
    ]) {
      const r = await run(dir, args);
      expect(r.code).toBe(0);
      expect(r.out).toContain("Usage: evolve");
    }
    expect(existsSync(join(dir, ".agentlearn"))).toBe(false);
  });
  it("requires init before other commands", async () => {
    const r = await run(fresh(), ["status"]);
    expect(r.code).toBe(2);
    expect(r.err).toContain("evolve init");
  });
  it("init → status → trajectories → inspect", async () => {
    const dir = fresh();
    expect((await run(dir, ["init"])).out).toContain("Initialized");
    expect((await run(dir, ["init"])).out).toContain("Already initialized");
    await ingest(dir, "pnpm-failure");
    const st = JSON.parse((await run(dir, ["status", "--json"])).out);
    expect(st).toMatchObject({ sessions: 1, events: 10, lessons: 0 });
    const tr = (await run(dir, ["trajectories"])).out;
    expect(tr).toMatch(/ses_[0-9a-f]+ {2}claude-code .* events=10 failures=1/);
    const ins = (await run(dir, ["inspect", "last"])).out;
    expect(ins).toContain("tool.result    Bash FAILED exit=1");
    const prefix = /ses_[0-9a-f]{6}/.exec(tr)![0];
    expect((await run(dir, ["inspect", prefix])).code).toBe(0);
    expect((await run(dir, ["inspect", "ses_zzz"])).code).toBe(2);
  });
  it("hook never fails the host and never writes to stdout", async () => {
    const dir = fresh();
    for (const stdin of [
      "",
      "not json",
      "{}",
      JSON.stringify({ hook_event_name: "Stop", session_id: "x", cwd: dir }),
    ]) {
      const r = await run(dir, ["hook", "claude"], stdin);
      expect(r).toEqual({ code: 0, out: "", err: "" });
    }
    expect(existsSync(join(dir, ".agentlearn"))).toBe(false); // not initialised → records nothing
  });
  it("attach/detach claude round-trips and doctor reports it", async () => {
    const dir = fresh();
    await run(dir, ["init"]);
    expect((await run(dir, ["attach", "claude"])).out).toContain("settings.local.json");
    expect(JSON.parse((await run(dir, ["status", "--json"])).out).claude.attached).toBe(true);
    const doc = JSON.parse((await run(dir, ["doctor", "--json"])).out);
    expect(doc.checks.find((c: { name: string }) => c.name === "hook command paths exist").ok).toBe(false); // fake bin path in tests
    await run(dir, ["detach", "claude"]);
    expect(existsSync(join(dir, ".claude/settings.local.json"))).toBe(false);
    expect((await run(dir, ["attach", "vim"])).code).toBe(2);
  });
  it("doctor passes on a healthy store and catches index drift; reindex fixes it", async () => {
    const dir = fresh();
    await run(dir, ["init"]);
    await ingest(dir, "user-correction");
    expect((await run(dir, ["doctor"])).code).toBe(0);
    const { DatabaseSync } = await import("node:sqlite");
    const db = new DatabaseSync(join(dir, ".agentlearn/index.sqlite"));
    db.exec("DELETE FROM events WHERE seq > 3");
    db.close();
    expect((await run(dir, ["doctor"])).code).toBe(1);
    expect((await run(dir, ["reindex"])).out).toContain("12 events");
    expect((await run(dir, ["doctor"])).code).toBe(0);
  });
});

describe("a project cloned with .agentlearn committed", () => {
  it("records hook events although git did not bring the empty data folders", async () => {
    const t = tmp();
    await run(t.dir, ["init"]);
    // git stores files, not empty folders: a clone has the manifest and .gitignore, nothing else
    for (const d of ["trajectories", "lessons", "skills", "logs", "backups"])
      rmSync(join(t.dir, ".agentlearn", d), { recursive: true, force: true });
    await ingest(t.dir, "user-correction");
    expect(JSON.parse((await run(t.dir, ["status", "--json"])).out).events).toBeGreaterThan(0);
    t.cleanup();
  });
});

describe("unknown commands", () => {
  it("`evolve claude` explains that Claude Code runs on its own and is recorded by the hooks", async () => {
    for (const host of ["claude", "codex"]) {
      const r = await run(process.cwd(), [host]);
      expect(r.code).toBe(2);
      expect(r.err).toMatch(new RegExp(`run \`${host}\` on its own`));
      expect(r.err).toMatch(new RegExp(`evolve attach ${host}`));
      expect(r.err).not.toMatch(/Usage: evolve <command>/); // no wall of help text
    }
  });
  it("an unknown command gets a short pointer to --help, not the whole help text", async () => {
    const r = await run(process.cwd(), ["frobnicate"]);
    expect(r.code).toBe(2);
    expect(r.err).toMatch(/Unknown command "frobnicate"\. Run `evolve --help`/);
    expect(r.err).not.toMatch(/Usage: evolve <command>/);
  });
});

describe("hooks as real processes", () => {
  it("print nothing on stdout or stderr (hosts can show hook output) and still record the event", async () => {
    // Guards the node:sqlite "experimental feature" warning that Node 22 prints when the module loads.
    const t = tmp();
    await run(t.dir, ["init"]);
    const cli = fileURLToPath(new URL("../packages/cli/dist/bin.js", import.meta.url));
    const r = spawnSync(process.execPath, [cli, "hook", "claude"], {
      input: fixtureLines("user-correction", t.dir)[0],
      cwd: t.dir,
      encoding: "utf8",
    });
    expect(r.status).toBe(0);
    expect(r.stdout).toBe("");
    expect(r.stderr).toBe("");
    expect((await run(t.dir, ["status", "--json"])).out).toMatch(/"events":1\b|"events": 1\b/);
    t.cleanup();
  });
});

describe("first-run messages", () => {
  it("inspect last on a project with no sessions says what to do", async () => {
    const t = tmp();
    await run(t.dir, ["init"]);
    const r = await run(t.dir, ["inspect", "last"]);
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/No sessions recorded yet.*evolve attach claude/s);
    t.cleanup();
  });
  it("--help lists the eval cost and planning flags", async () => {
    const r = await run(process.cwd(), ["--help"]);
    for (const f of ["--plan", "--yes", "--trials", "--max-budget-usd", "demo", "mcp", "ingest"])
      expect(r.out).toContain(f);
  });
  it("doctor tells you to re-attach when hook paths broke (node or checkout moved)", async () => {
    const t = tmp();
    await run(t.dir, ["init"]);
    await run(t.dir, ["attach", "claude"]); // helpers install hooks pointing at /opt/evolvekit/bin.js, which does not exist
    const r = await run(t.dir, ["doctor"]);
    expect(r.out).toMatch(/re-run `evolve attach claude`/);
    t.cleanup();
  });
});
