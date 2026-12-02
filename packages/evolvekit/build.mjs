// Builds the published `evolvekit` package: one bundle of the CLI and every @evolvekit/* package, plus the files the
// code reads at runtime, laid out so its `new URL("../demo/" | "../assets/…", import.meta.url)` paths resolve.
// better-sqlite3 (a native addon) stays a normal dependency. Run after `pnpm build`; `npm publish` runs it (prepack).
import { build } from "esbuild";
import { cpSync, existsSync, rmSync } from "node:fs";
import { URL, fileURLToPath } from "node:url";

const here = (p) => fileURLToPath(new URL(p, import.meta.url));
const entry = here("../cli/dist/bin.js");
if (!existsSync(entry)) throw new Error(`${entry} is missing: run \`pnpm build\` at the repository root first.`);

for (const d of ["dist", "demo", "assets"]) rmSync(here(d), { recursive: true, force: true });
await build({
  entryPoints: [entry],
  outfile: here("dist/bin.js"),
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node20",
  external: ["better-sqlite3"],
  // Bundled CommonJS dependencies (js-yaml, ignore) call require(); give the ES module one.
  banner: {
    js: 'import { createRequire as __evkRequire } from "node:module";\nconst require = __evkRequire(import.meta.url);',
  },
  logLevel: "warning",
});
cpSync(here("../cli/demo"), here("demo"), { recursive: true });
cpSync(here("../ui/assets"), here("assets"), { recursive: true });
