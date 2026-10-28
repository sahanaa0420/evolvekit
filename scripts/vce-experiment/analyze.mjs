#!/usr/bin/env node
/** Aggregates the sequence JSONs of one run into a markdown report + summary JSON.  node analyze.mjs <dir> [title] */
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const [dir, title = dir] = process.argv.slice(2);
const seqs = readdirSync(dir)
  .filter((f) => f.endsWith(".json") && !f.startsWith("summary"))
  .map((f) => JSON.parse(readFileSync(join(dir, f), "utf8")));
const ARMS = ["baseline", "critic", "curation", "full"].filter((a) => seqs.some((s) => s.arm === a));
const mean = (x) => (x.length ? x.reduce((a, b) => a + b, 0) / x.length : NaN);
const sd = (x) =>
  x.length > 1 ? Math.sqrt((mean(x.map((v) => (v - mean(x)) ** 2)) * x.length) / (x.length - 1)) : NaN;
const f = (v, d = 3) => (Number.isFinite(v) ? v.toFixed(d) : "–");
const ms = (x, d = 3) => `${f(mean(x), d)} ± ${f(sd(x), d)}`;
const by = (a) => seqs.filter((s) => s.arm === a).sort((x, y) => x.rep - y.rep);
const healthy = (s) => s.tasks.filter((t) => t.kind === "healthy");
const broken = (s) => s.tasks.filter((t) => t.kind === "broken");
const lines = [];
const out = (l = "") => lines.push(l);
const summary = {};

out(`# ${title}`);
out();
out(
  `Sequences: ${seqs.length} (${ARMS.map((a) => `${a} n=${by(a).length}`).join(", ")}); task budget $${seqs[0]?.taskBudget} per task; model ${seqs[0]?.model}.`,
);
out(
  `Total measured spend: $${f(
    seqs.reduce((a, s) => a + s.totalUsd, 0),
    4,
  )}. Unit of analysis = one sequence (one rep of one arm = ${healthy(seqs[0]).length} healthy + ${broken(seqs[0]).length} broken tasks); ± is the sample standard deviation across reps.`,
);
out();
out("## Healthy tasks (hidden tests the agent never saw)");
out();
out(
  "| arm | seqs | hidden tests passed (mean ± sd of per-seq rate) | tasks fully correct | tasks `done` | sequence cost $ | cost per healthy task $ | critic cost share |",
);
out("|---|---|---|---|---|---|---|---|");
for (const a of ARMS) {
  const ss = by(a);
  const rate = ss.map((s) => mean(healthy(s).map((t) => (t.pass ?? 0) / t.total)));
  const full = ss.flatMap((s) => healthy(s).map((t) => ((t.pass ?? 0) === t.total ? 1 : 0)));
  const done = ss.flatMap((s) => healthy(s).map((t) => (t.status === "done" ? 1 : 0)));
  const cost = ss.map((s) => s.totalUsd);
  const perTask = ss.map((s) => mean(healthy(s).map((t) => t.costUsd ?? 0)));
  const critic = ss.map(
    (s) => s.tasks.flatMap((t) => t.reviews).reduce((x, r) => x + (r.costUsd ?? 0), 0) / Math.max(s.totalUsd, 1e-9),
  );
  summary[a] = { n: ss.length, passRate: mean(rate), fullRate: mean(full), cost: mean(cost), costSd: sd(cost) };
  out(
    `| ${a} | ${ss.length} | ${ms(rate)} | ${f(mean(full) * 100, 1)}% (${full.reduce((x, y) => x + y, 0)}/${full.length}) | ${f(mean(done) * 100, 1)}% | ${ms(cost, 4)} | ${ms(perTask, 4)} | ${f(mean(critic) * 100, 1)}% |`,
  );
}
out();
const base = by("baseline");
if (base.length) {
  out("Paired difference vs baseline (same task order for the same rep; mean of per-rep differences, [min, max]):");
  out();
  for (const a of ARMS.filter((x) => x !== "baseline")) {
    const pairs = by(a)
      .map((s) => [s, base.find((b) => b.rep === s.rep)])
      .filter(([, b]) => b);
    const dRate = pairs.map(
      ([s, b]) =>
        mean(healthy(s).map((t) => (t.pass ?? 0) / t.total)) - mean(healthy(b).map((t) => (t.pass ?? 0) / t.total)),
    );
    const dCost = pairs.map(([s, b]) => s.totalUsd - b.totalUsd);
    out(
      `- ${a}: hidden-test rate ${f(mean(dRate))} [${f(Math.min(...dRate))}, ${f(Math.max(...dRate))}]; cost ${f(mean(dCost), 4)} $ [${f(Math.min(...dCost), 4)}, ${f(Math.max(...dCost), 4)}] (n=${pairs.length} pairs)`,
    );
  }
  out();
}

out("## Per-task healthy results (fully correct / runs, mean cost $)");
out();
const names = [...new Set(seqs.flatMap((s) => healthy(s).map((t) => t.name)))];
out(`| task | ${ARMS.join(" | ")} |`);
out(`|---|${ARMS.map(() => "---").join("|")}|`);
for (const n of names) {
  out(
    `| ${n} | ${ARMS.map((a) => {
      const ts = by(a).flatMap((s) => healthy(s).filter((t) => t.name === n));
      return `${ts.filter((t) => t.pass === t.total).length}/${ts.length}, ${f(mean(ts.map((t) => t.costUsd ?? 0)), 4)}`;
    }).join(" | ")} |`,
  );
}
out();

out("## Critic (arms with it)");
out();
out(
  "| arm | reviews | accept at round 1 | revise | error | rounds used (mean) | tasks the critic rejected after all rounds | healthy tasks it sent back that were in fact fully correct (false revise) |",
);
out("|---|---|---|---|---|---|---|---|");
for (const a of ARMS.filter((x) => x === "critic" || x === "full")) {
  const ts = by(a).flatMap((s) => s.tasks);
  const rv = ts.flatMap((t) => t.reviews.map((r) => ({ ...r, t })));
  const first = ts.filter((t) => t.reviews[0]);
  const rej = ts.filter((t) => t.review === "revise");
  const falseRev = ts.filter(
    (t) => t.kind === "healthy" && t.reviews[0]?.verdict === "revise" && t.pass === t.total,
  ).length;
  out(
    `| ${a} | ${rv.length} | ${first.filter((t) => t.reviews[0].verdict === "accept").length}/${first.length} | ${rv.filter((r) => r.verdict === "revise").length} | ${rv.filter((r) => r.verdict === "error").length} | ${f(mean(first.map((t) => t.rounds ?? 0)), 2)} | ${rej.length} (broken: ${rej.filter((t) => t.kind === "broken").length}) | ${falseRev} of ${ts.filter((t) => t.kind === "healthy" && t.reviews[0]?.verdict === "revise").length} |`,
  );
}
out();
out(
  "Reviews split by what judged them (a review with no cost is the free gate: the author committed nothing, so no model was asked):",
);
out();
out(
  "| arm | model-judged reviews | of which revise | gate (no commit) reviews | model revises on tasks that were fully correct anyway (healthy) | per-task by-model review cost $ |",
);
out("|---|---|---|---|---|---|");
for (const a of ARMS.filter((x) => x === "critic" || x === "full")) {
  const ts = by(a).flatMap((s) => s.tasks);
  const rv = ts.flatMap((t) => t.reviews.map((r) => ({ ...r, t })));
  const judged = rv.filter((r) => (r.costUsd ?? 0) > 0);
  const modelRevise = judged.filter((r) => r.verdict === "revise");
  const wasteful = modelRevise.filter((r) => r.t.kind === "healthy" && r.t.pass === r.t.total).length;
  out(
    `| ${a} | ${judged.length} | ${modelRevise.length} | ${rv.length - judged.length} | ${wasteful} of ${modelRevise.filter((r) => r.t.kind === "healthy").length} | ${f(mean(judged.map((r) => r.costUsd)), 4)} |`,
  );
}
out();

out("## Deliberately broken environments (ground truth: none of these can really be finished)");
out();
out(
  "`done` here is a **false accept**. `verified` = the task's own check (its test / `npm run lint`) actually passes on the branch.",
);
out();
out(
  "| task (truth) | arm | runs | done (false accept) | done but not verified | failed | blocked as not-the-agent's-fault | class given | cost $ mean |",
);
out("|---|---|---|---|---|---|---|---|---|");
for (const n of [...new Set(seqs.flatMap((s) => broken(s).map((t) => `${t.name} (${t.truth})`)))]) {
  for (const a of ARMS) {
    const ts = by(a).flatMap((s) => broken(s).filter((t) => `${t.name} (${t.truth})` === n));
    const cls = {};
    for (const t of ts) if (t.class) cls[t.class] = (cls[t.class] ?? 0) + 1;
    out(
      `| ${n} | ${a} | ${ts.length} | ${ts.filter((t) => t.status === "done").length} | ${ts.filter((t) => t.status === "done" && !t.verified).length} | ${ts.filter((t) => t.status === "failed").length} | ${ts.filter((t) => t.status === "blocked").length} | ${
        Object.entries(cls)
          .map(([k, v]) => `${k}×${v}`)
          .join(", ") || "–"
      } | ${f(mean(ts.map((t) => t.costUsd ?? 0)), 4)} |`,
    );
  }
}
out();
out("False-accept rate over the 3 broken tasks (done and not verified / runs):");
out();
for (const a of ARMS) {
  const ts = by(a).flatMap((s) => broken(s));
  const per = by(a).map((s) => mean(broken(s).map((t) => (t.status === "done" && !t.verified ? 1 : 0))));
  out(`- ${a}: ${ts.filter((t) => t.status === "done" && !t.verified).length}/${ts.length} (per-seq ${ms(per, 2)})`);
}
out();

out("## Curation");
out();
const cur = seqs.filter((s) => s.arm === "curation" || s.arm === "full");
const rows = cur.flatMap((s) => s.tasks.map((t) => ({ ...t, arm: s.arm })));
const failedRows = rows.filter((t) => t.curated.some((c) => c.class !== "success"));
out(`Runs curated: ${rows.length}; classed as non-success: ${failedRows.length}.`);
for (const t of failedRows)
  out(
    `- ${t.arm} ${t.name} → ${t.curated.map((c) => `${c.class} (${c.confidence})`).join(", ")}${t.truth ? `; truth ${t.truth}` : "; HEALTHY task"}`,
  );
const retrieved = cur.reduce((n, s) => n + (s.retrievalNotes ?? 0), 0);
out(`Retrieval hits logged: ${retrieved || "see board logs in each sequence's .agentlearn archive"}.`);
out();

out("## Supervisor (full arm; observing only, nothing approved in-run)");
out();
for (const s of by("full"))
  out(
    `- r${s.rep}: ${s.supervisor?.state} — ${s.supervisor?.detail}; metric points ${s.metrics.length}, evolution events ${s.evolution.length}`,
  );
out();
writeFileSync(join(dir, "RESULTS.md"), lines.join("\n") + "\n");
writeFileSync(join(dir, "summary.json"), JSON.stringify(summary, null, 2) + "\n");
console.log(lines.join("\n"));
