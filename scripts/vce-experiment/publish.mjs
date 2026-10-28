#!/usr/bin/env node
/**
 * Publish the results of a finished (or partial) experiment directory as evidence:
 *   node publish.mjs <expDir> <evidenceDir> [--disclosed-extra-usd N:label,...]
 * Writes <evidenceDir>/results.json (every sequence, a retrieval-hit count per sequence, the analysis summary and the
 * spend disclosure) and <evidenceDir>/RESULTS.md. Never touches the model: it only reads files.
 */
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const [expDir, outDir, ...rest] = process.argv.slice(2);
if (!expDir || !outDir) {
  console.error("usage: publish.mjs <expDir> <evidenceDir> [--extra usd:label ...]");
  process.exit(2);
}
const here = dirname(fileURLToPath(import.meta.url));
const extras = [];
for (let i = 0; i < rest.length; i++)
  if (rest[i] === "--extra") {
    const [usd, ...l] = (rest[++i] ?? "").split(":");
    extras.push({ usd: Number(usd), label: l.join(":") });
  }

execFileSync(
  process.execPath,
  [join(here, "analyze.mjs"), expDir, "Verify · Curate · Evolve: matched-budget haiku experiment"],
  {
    stdio: "ignore",
  },
);
mkdirSync(outDir, { recursive: true });
copyFileSync(join(expDir, "RESULTS.md"), join(outDir, "RESULTS.md"));

const seqs = [];
for (const f of readdirSync(expDir)
  .filter((n) => /^[a-z]+-r\d+\.json$/.test(n))
  .sort()) {
  const j = JSON.parse(readFileSync(join(expDir, f), "utf8"));
  let retrievalHits = null;
  const tgz = join(expDir, f.replace(/\.json$/, ".agentlearn.tgz"));
  try {
    const tmp = mkdtempSync(join(tmpdir(), "vce-pub-"));
    execFileSync("tar", ["-xzf", tgz, "-C", tmp], { stdio: "ignore" });
    const tdir = join(tmp, ".agentlearn/orgs/exp/traces");
    retrievalHits = 0;
    for (const t of readdirSync(tdir))
      if (readFileSync(join(tdir, t), "utf8").includes("Earlier runs of similar tasks")) retrievalHits++;
    rmSync(tmp, { recursive: true, force: true });
  } catch {
    /* no archive */
  }
  delete j.root;
  seqs.push({ ...j, retrievalHits });
}
const summary = JSON.parse(readFileSync(join(expDir, "summary.json"), "utf8"));
const seqUsd = seqs.reduce((a, s) => a + (s.totalUsd ?? 0), 0);
const extra = extras.reduce((a, e) => a + e.usd, 0);
writeFileSync(
  join(outDir, "results.json"),
  JSON.stringify(
    {
      generated: new Date().toISOString(),
      sequences: seqs.length,
      spend: {
        counted_sequences_usd: Number(seqUsd.toFixed(4)),
        disclosed_other_usd: extras,
        total_usd: Number((seqUsd + extra).toFixed(4)),
      },
      summary,
      runs: seqs,
    },
    null,
    1,
  ) + "\n",
);
console.log(
  `published ${seqs.length} sequences, $${seqUsd.toFixed(4)} in sequences + $${extra.toFixed(4)} disclosed other`,
);
