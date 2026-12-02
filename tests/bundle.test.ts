/**
 * The published package is ONE file plus its data: `npx evolvekit demo` downloads `evolvekit` and better-sqlite3,
 * nothing else. This builds it the way `npm publish` does (prepack) and runs it like a user would.
 */
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { builtinModules } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const PKG = join(import.meta.dirname, "..", "packages", "evolvekit");
const BIN = join(PKG, "dist", "bin.js");
const tmp = mkdtempSync(join(tmpdir(), "evk-bundle-"));
const env = { ...process.env, EVOLVEKIT_HOME: join(tmp, "home") };

beforeAll(() => {
  execFileSync(process.execPath, [join(PKG, "build.mjs")], { stdio: "pipe" });
}, 120_000);
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

describe("the published evolvekit package", () => {
  it("is a single bundle whose only runtime dependency is better-sqlite3", () => {
    const code = readFileSync(BIN, "utf8");
    expect(code.startsWith("#!/usr/bin/env node\n")).toBe(true);
    // Module specifiers only (package-name characters), so text such as `values["from"]` is not mistaken for one.
    const bare = [
      ...code.matchAll(/(?:\bfrom\s*|\bimport\s*\(\s*|\brequire\s*\(\s*)["']([@a-z0-9][a-z0-9._@/:-]*)["']/g),
    ]
      .map((m) => m[1]!)
      .map((s) => (s.startsWith("@") ? s.split("/").slice(0, 2).join("/") : s.split("/")[0]!))
      .filter((s) => !s.startsWith("node:") && !builtinModules.includes(s));
    expect([...new Set(bare)]).toEqual(["better-sqlite3"]);
    const pkg = JSON.parse(readFileSync(join(PKG, "package.json"), "utf8")) as {
      dependencies: Record<string, string>;
      bin: Record<string, string>;
    };
    expect(Object.keys(pkg.dependencies)).toEqual(["better-sqlite3"]);
    expect(pkg.bin).toEqual({ evolve: "dist/bin.js", evolvekit: "dist/bin.js" }); // npm's own normal form: no warning on publish
  });

  it("ships the bundle, the demo data and the dashboard assets", () => {
    const out = execFileSync("npm", ["pack", "--dry-run", "--json", "--ignore-scripts"], {
      cwd: PKG,
      encoding: "utf8",
    });
    const files = (JSON.parse(out) as { files: { path: string }[] }[])[0]!.files.map((f) => f.path);
    for (const f of [
      "dist/bin.js",
      "assets/index.html",
      "assets/ux.js",
      "assets/trace-view.js",
      "README.md",
      "LICENSE",
      "THIRD_PARTY_LICENSES.md",
    ])
      expect(files).toContain(f);
    expect(files.some((f) => f.startsWith("demo/recorded/"))).toBe(true);
    expect(files.some((f) => f.startsWith("demo/sessions/"))).toBe(true);
  });

  it("carries its own license and the license of every third-party package bundled into it", () => {
    expect(readFileSync(join(PKG, "LICENSE"), "utf8")).toMatch(/Apache License/);
    const notices = readFileSync(join(PKG, "THIRD_PARTY_LICENSES.md"), "utf8");
    for (const name of ["zod", "js-yaml", "ignore"])
      expect(notices).toMatch(new RegExp(`^## ${name} \\S+ \\(MIT\\)$`, "m"));
    expect(notices).toMatch(/Permission is hereby granted/);
    expect(notices).not.toMatch(/@evolvekit\//); // our own packages are covered by LICENSE
  });

  it("runs --help and the demo", () => {
    expect(execFileSync(process.execPath, [BIN, "--help"], { encoding: "utf8", env })).toMatch(/^evolve \d+\.\d+\.\d+/);
    const dir = join(tmp, "demo");
    const out = execFileSync(process.execPath, [BIN, "demo", "--no-ui", "--dir", dir], { encoding: "utf8", env });
    expect(out).toMatch(/0\/18 without the skill → 17\/18 with it/);
    expect(existsSync(join(dir, ".claude/skills/learned-project-preferences/SKILL.md"))).toBe(true);
  }, 60_000);

  it("serves the dashboard from the bundled assets", async () => {
    const dir = join(tmp, "demo");
    if (!existsSync(dir)) execFileSync(process.execPath, [BIN, "demo", "--no-ui", "--dir", dir], { env });
    const ui = spawn(process.execPath, [BIN, "ui", "--port", "0", "--project", dir], { env });
    try {
      const url = await new Promise<string>((resolve, reject) => {
        let buf = "";
        ui.stdout.on("data", (d: Buffer) => {
          buf += d.toString();
          const m = /http:\/\/127\.0\.0\.1:\d+\//.exec(buf);
          if (m) resolve(m[0]);
        });
        ui.on("exit", (c) => reject(new Error(`ui exited ${c}: ${buf}`)));
      });
      const res = await fetch(url);
      expect(res.status).toBe(200);
      const html = await res.text();
      expect(html).toMatch(/<html/i);
      expect(html).not.toContain("__EVOLVEKIT_UX_CSS__"); // the bundled ux.css was found and inlined
    } finally {
      ui.kill();
    }
  }, 30_000);
});
