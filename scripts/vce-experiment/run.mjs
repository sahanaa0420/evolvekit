#!/usr/bin/env node
/**
 * Orchestrator: runs every (arm, rep) sequence, `--parallel` at a time, rep-major (so stopping early leaves equal reps
 * per arm), and stops launching when the measured spend passes --max-usd.
 *   node run.mjs <outDir> [--reps 8] [--arms baseline,critic,curation,full] [--parallel 4] [--max-usd 4]
 */
import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const [out, ...rest] = process.argv.slice(2);
const opt = (k, d) => (rest.includes(k) ? rest[rest.indexOf(k) + 1] : d);
const reps = Number(opt("--reps", "8"));
const arms = opt("--arms", "baseline,critic,curation,full").split(",");
const parallel = Number(opt("--parallel", "4"));
const maxUsd = Number(opt("--max-usd", "4"));
const HERE = fileURLToPath(new URL(".", import.meta.url));
const queue = [];
for (let r = 1; r <= reps; r++) for (const a of arms) queue.push([a, r]);
let spent = 0;
const spentOf = (a, r) => {
  const f = join(out, `${a}-r${r}.json`);
  return existsSync(f) ? JSON.parse(readFileSync(f, "utf8")).totalUsd : 0;
};
let running = 0;
await new Promise((done) => {
  const next = () => {
    while (running < parallel && queue.length) {
      // worst case a sequence costs ~$0.25; keep a margin so the cap is not exceeded
      if (spent + running * 0.25 + 0.25 > maxUsd) {
        queue.length = 0;
        break;
      }
      const [a, r] = queue.shift();
      if (existsSync(join(out, `${a}-r${r}.json`))) continue;
      running++;
      const p = spawn(process.execPath, [join(HERE, "run-seq.mjs"), a, String(r), out], {
        stdio: ["ignore", "inherit", "inherit"],
      });
      p.on("exit", (code) => {
        running--;
        spent += spentOf(a, r);
        if (code !== 0) console.error(`sequence ${a} r${r} exited ${code}`);
        next();
      });
    }
    if (!running && !queue.length) done();
  };
  next();
});
console.log(`done; measured spend $${spent.toFixed(4)}`);
