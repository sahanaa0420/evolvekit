/**
 * Regression test (audit H1): every package must declare what its non-test sources import, so a clean clone
 * (`pnpm install --frozen-lockfile && pnpm build`) resolves without relying on a stray hoisted node_modules entry.
 */
import { readFileSync, readdirSync, statSync, existsSync } from "node:fs";
import { builtinModules } from "node:module";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = join(import.meta.dirname, "..");

function packageDirs(): string[] {
  const out: string[] = [];
  for (const group of ["packages", join("packages", "adapters")]) {
    const g = join(ROOT, group);
    if (!existsSync(g)) continue;
    for (const d of readdirSync(g)) {
      const dir = join(g, d);
      if (existsSync(join(dir, "package.json"))) out.push(dir);
    }
  }
  return out;
}

function sources(dir: string): string[] {
  const out: string[] = [];
  const walk = (d: string): void => {
    for (const f of readdirSync(d)) {
      const p = join(d, f);
      if (statSync(p).isDirectory()) {
        if (f !== "node_modules" && f !== "dist" && f !== "assets") walk(p);
      } else if (/\.ts$/.test(f) && !/\.(test|e2e)\.ts$/.test(f) && !f.endsWith(".d.ts")) out.push(p);
    }
  };
  if (existsSync(join(dir, "src"))) walk(join(dir, "src"));
  return out;
}

const SPEC = /(?:^|\n)\s*(?:import|export)\s[^"'`\n;]*?\bfrom\s+["']([^"']+)["']|(?:^|\n)\s*import\s+["']([^"']+)["']/g;

function externalName(spec: string): string | undefined {
  if (spec.startsWith(".") || spec.startsWith("node:")) return undefined;
  const parts = spec.split("/");
  const name = spec.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0]!;
  return builtinModules.includes(name) ? undefined : name;
}

describe("package dependencies are declared", () => {
  for (const dir of packageDirs()) {
    const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8")) as {
      name: string;
      dependencies?: Record<string, string>;
      peerDependencies?: Record<string, string>;
    };
    it(pkg.name, () => {
      const declared = new Set([...Object.keys(pkg.dependencies ?? {}), ...Object.keys(pkg.peerDependencies ?? {})]);
      const missing = new Set<string>();
      for (const file of sources(dir)) {
        const text = readFileSync(file, "utf8");
        for (const m of text.matchAll(SPEC)) {
          const name = externalName((m[1] ?? m[2])!);
          if (name && name !== pkg.name && !declared.has(name)) missing.add(name);
        }
      }
      expect([...missing]).toEqual([]);
    });
  }
});
