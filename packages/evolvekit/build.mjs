// Builds the published `evolvekit` package: one bundle of the CLI and every @evolvekit/* package, plus the files the
// code reads at runtime, laid out so its `new URL("../demo/" | "../assets/…", import.meta.url)` paths resolve.
// It has no runtime dependencies: SQLite is Node's built-in `node:sqlite`. Run after `pnpm build`; `npm publish` runs
// it (prepack).
import { build } from "esbuild";
import { cpSync, existsSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { URL, fileURLToPath } from "node:url";

const here = (p) => fileURLToPath(new URL(p, import.meta.url));
const entry = here("../cli/dist/bin.js");
if (!existsSync(entry)) throw new Error(`${entry} is missing: run \`pnpm build\` at the repository root first.`);

for (const d of ["dist", "demo", "assets", "LICENSE", "THIRD_PARTY_LICENSES.md"])
  rmSync(here(d), { recursive: true, force: true });
const { metafile } = await build({
  absWorkingDir: here("."),
  metafile: true,
  entryPoints: [entry],
  outfile: here("dist/bin.js"),
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node20",
  // Bundled CommonJS dependencies (js-yaml, ignore) call require(); give the ES module one.
  banner: {
    js: 'import { createRequire as __evkRequire } from "node:module";\nconst require = __evkRequire(import.meta.url);',
  },
  logLevel: "warning",
});
cpSync(here("../cli/demo"), here("demo"), { recursive: true });
cpSync(here("../ui/assets"), here("assets"), { recursive: true });
cpSync(here("../../LICENSE"), here("LICENSE"));

// The bundle contains third-party code, so its license notices ship with it (MIT and similar require that).
const roots = new Set();
for (const input of Object.keys(metafile.inputs)) {
  const m = /^(.*node_modules\/(?:@[^/]+\/)?[^/]+)\//.exec(input);
  if (m) roots.add(join(here("."), m[1]));
}
const notices = [...roots]
  .map((dir) => {
    const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
    const file = readdirSync(dir).find((f) => /^licen[cs]e([.-]|$)/i.test(f));
    if (!file) throw new Error(`${pkg.name}: no license file to ship with the bundle`);
    return { name: pkg.name, version: pkg.version, license: pkg.license, text: readFileSync(join(dir, file), "utf8") };
  })
  .sort((a, b) => a.name.localeCompare(b.name));
writeFileSync(
  here("THIRD_PARTY_LICENSES.md"),
  "# Third-party licenses\n\n`dist/bin.js` bundles these packages. Their licenses follow.\n\n" +
    notices
      .map((n) => `## ${n.name} ${n.version} (${n.license})\n\n\`\`\`text\n${n.text.trim()}\n\`\`\`\n`)
      .join("\n") +
    // the dashboard stylesheet embeds a font, which ships under its own license
    `\n## Antonio font (OFL-1.1)\n\n\`assets/ux.css\` embeds a latin subset of it.\n\n\`\`\`text\n${readFileSync(here("../ui/assets/FONT-LICENSE-Antonio.txt"), "utf8").trim()}\n\`\`\`\n`,
);
