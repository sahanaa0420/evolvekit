import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { appendTraceFile, createOrg, orgTraceFile, saveAgent } from "@evolvekit/org";
import { run, tmp } from "./helpers.js";

// assembled so no scanner sees a literal key
const FAKE = "gh" + "p_" + "a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8";

describe("evolve trace (CLI)", () => {
  it("lists runs and exports a redacted JSON or HTML trace to a file or stdout", async () => {
    const t = tmp();
    await run(t.dir, ["init"]);
    execFileSync("git", ["init", "-q"], { cwd: t.dir });
    expect((await run(t.dir, ["trace", "list"])).out).toMatch(/No traces yet/);
    createOrg(t.dir, {
      name: "Acme",
      goal: "g",
      type: "engineering",
      templates: ["backend-engineer"],
      budget: { orgUsd: 1, agentUsd: 0.2 },
    });
    saveAgent(t.dir, {
      id: "backend-engineer-1",
      org: "acme",
      role: "backend-engineer",
      task: "x",
      status: "done",
      model: "haiku",
      startedAt: "2026-10-28T10:00:00.000Z",
      sandbox: { mode: "clone", dir: t.dir },
      reservedUsd: 0.2,
      costUsd: 0.0031,
      costKind: "actual",
    });
    appendTraceFile(orgTraceFile(t.dir, "acme", "backend-engineer-1"), [
      {
        v: 1,
        ts: "2026-10-28T10:00:00.000Z",
        agent: "backend-engineer-1",
        kind: "prompt",
        title: "x",
        text: `x ${FAKE}`,
      },
      {
        v: 1,
        ts: "2026-10-28T10:00:01.000Z",
        agent: "backend-engineer-1",
        kind: "result",
        title: "done",
        ok: true,
        usage: { usd: 0.0031, kind: "actual" },
      },
    ]);

    const list = await run(t.dir, ["trace", "list"]);
    expect(list.out).toMatch(/org\s+acme\/backend-engineer-1\s+\[done\]\s+\$0\.0031/);
    expect(JSON.parse((await run(t.dir, ["trace", "list", "--json"])).out)[0].ref).toBe("acme/backend-engineer-1");

    const json = await run(t.dir, ["trace", "export", "acme/backend-engineer-1"]);
    expect(json.code).toBe(0);
    expect(json.out).not.toContain(FAKE);
    expect(JSON.parse(json.out)).toMatchObject({ format: "evolvekit-trace", version: 1 });

    const file = join(t.dir, "t.html");
    const html = await run(t.dir, [
      "trace",
      "export",
      "acme/backend-engineer-1",
      "--format",
      "html",
      "--out",
      "t.html",
    ]);
    expect(html.out).toMatch(/Wrote html trace .* \(2 events, secrets redacted\)/);
    expect(existsSync(file)).toBe(true);
    expect(readFileSync(file, "utf8")).not.toContain(FAKE);

    expect((await run(t.dir, ["trace", "export", "acme/nope-1"])).code).toBe(2);
    expect((await run(t.dir, ["trace", "export"])).code).toBe(2);
    expect((await run(t.dir, ["trace", "export", "acme/backend-engineer-1", "--format", "pdf"])).code).toBe(2);
    expect((await run(t.dir, ["trace", "nope"])).code).toBe(2);
  });
});
