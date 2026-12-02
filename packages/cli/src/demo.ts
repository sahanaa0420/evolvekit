import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";
import { SCHEMA_VERSION, Lesson, Skill, type Evaluation, type TrialRecord } from "@evolvekit/protocol";
import { Store, initAgentLearn, writeEvaluation, writeSkill } from "@evolvekit/store";
import { Observer, parseConversations, toObservations } from "@evolvekit/observer";
import { isClaudeHookPayload, mapClaudeHook } from "@evolvekit/adapter-claude";
import { reflect } from "@evolvekit/reflex";
import { forgeSkills } from "@evolvekit/skillforge";
import { HARNESS, analyze } from "@evolvekit/evaluate";
import { applyEvaluation } from "@evolvekit/promote";
import { REUSE_HOSTS, installSkills } from "@evolvekit/reuse";
import { sortableId } from "@evolvekit/trajectory";

const DATA = fileURLToPath(new URL("../demo/", import.meta.url));
const MARKER = ".evolvekit-demo";

export class DemoError extends Error {}

const lstatExists = (p: string): boolean => {
  try {
    lstatSync(p);
    return true;
  } catch {
    return false;
  }
};

export interface DemoSummary {
  dir: string;
  sessions: number;
  lessons: number;
  candidates: number;
  promoted: string;
  evaluation: Evaluation;
}

/**
 * Builds a demo project with no model calls: synthetic Claude Code sessions and an OpenAI-format transcript go
 * through the real pipeline (observe → reflect → forge), and the REAL skill from recorded run B2 is added with its
 * 60 real trials, re-analysed under gate/v3, promoted and installed.
 */
/**
 * The token that proves a folder is a demo THIS user created: kept in their private EvolveKit home and written into
 * the folder's marker. A marker copied or committed from elsewhere does not carry it, so that folder is never wiped.
 */
function demoToken(home: string): string {
  const f = join(home, "demo-token");
  if (!existsSync(f)) {
    mkdirSync(home, { recursive: true, mode: 0o700 });
    writeFileSync(f, randomBytes(16).toString("hex") + "\n", { mode: 0o600, flag: "wx" });
  }
  return readFileSync(f, "utf8").trim();
}

export async function buildDemo(dir: string, home: string): Promise<DemoSummary> {
  const token = demoToken(home);
  if (existsSync(dir) || lstatExists(dir)) {
    if (lstatSync(dir).isSymbolicLink()) throw new DemoError(`${dir} is a symlink; choose a real folder with --dir.`);
    if (readdirSync(dir).length) {
      const marker = join(dir, MARKER);
      const mine = existsSync(marker) && readFileSync(marker, "utf8").includes(token);
      if (!mine) throw new DemoError(`${dir} exists and is not a demo you created; choose another --dir.`);
      rmSync(dir, { recursive: true, force: true });
    }
  }
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  chmodSync(dir, 0o700);
  initAgentLearn(dir, "evolvekit-demo");
  writeFileSync(join(dir, MARKER), `Created by \`evolve demo\`; safe to delete.\n${token}\n`);
  const store = Store.open(dir);
  try {
    const observer = new Observer(store);
    let sessions = 0;
    for (const f of readdirSync(join(DATA, "sessions")).sort()) {
      for (const line of readFileSync(join(DATA, "sessions", f), "utf8")
        .split("\n")
        .filter(Boolean)) {
        // Substitute after parsing: a path with \\ or " (every Windows path) would break the JSON text.
        const p = JSON.parse(line, (_k, v: unknown) =>
          typeof v === "string" ? v.replaceAll("/repo/demo", dir) : v,
        ) as unknown;
        if (!isClaudeHookPayload(p)) continue;
        const obs = mapClaudeHook(p);
        if (obs) observer.observe(obs);
      }
      sessions++;
    }
    for (const [i, c] of parseConversations(readFileSync(join(DATA, "ingest", "openai-chat.json"), "utf8")).entries()) {
      for (const o of toObservations(c, { host: "agent", source: "openai-chat.json", index: i })) observer.observe(o);
      sessions++;
    }
    const events = store.sessions(1000).flatMap((s) => store.events(s.id));
    for (const l of reflect(events).lessons) store.upsertLesson(l);
    const forged = await forgeSkills(store);

    // The recorded real run: its lesson, its skill, and its trials.
    const rec = (f: string) => readFileSync(join(DATA, "recorded", f), "utf8");
    store.upsertLesson(Lesson.parse(JSON.parse(rec("lesson.json"))));
    const skill = Skill.parse(JSON.parse(rec("skill.agentlearn.json")));
    writeSkill(dir, skill, rec("SKILL.md"));
    const run = JSON.parse(rec("trials.json")) as {
      suite: string;
      kinds: Record<string, "primary" | "guard">;
      trials: TrialRecord[];
      aggregates: { treatmentSkillInvoked: number; treatmentSkillTool: number };
    };
    const trials = run.trials.map((t) => ({ ...t, costUsd: null, durationMs: null, toolNames: [] }));
    const a = analyze({
      records: trials,
      kinds: run.kinds,
      runnerKind: "real",
      safetyPassed: true,
      safetyFindings: [],
      skillInvoked: run.aggregates.treatmentSkillInvoked,
    });
    const ev: Evaluation = {
      schemaVersion: SCHEMA_VERSION,
      kind: "evaluation",
      id: sortableId("evl", Date.now()),
      createdAt: new Date().toISOString(),
      subject: { kind: "skill", id: skill.id, contentHash: skill.contentHash },
      harness: { ...HARNESS, runner: { kind: "real", name: "claude-code-cli", model: "haiku" } },
      suite: {
        name: run.suite,
        primaryTasks: Object.keys(run.kinds).filter((k) => run.kinds[k] === "primary"),
        guardTasks: Object.keys(run.kinds).filter((k) => run.kinds[k] === "guard"),
        trialsPerArm: 6,
      },
      safety: { passed: true, findings: [] },
      ...a,
      treatment: { ...a.treatment, skillTool: run.aggregates.treatmentSkillTool },
      decision: {
        ...a.decision,
        reasons: [
          ...a.decision.reasons,
          "re-analysed by `evolve demo` from the recorded trials of real run B2 (docs/evidence/e2e/run2-owner-header)",
        ],
      },
      trials,
    };
    writeEvaluation(dir, ev);
    applyEvaluation(dir, skill.name, ev.id);
    for (const host of REUSE_HOSTS) installSkills(dir, { host, names: [skill.name] });
    return {
      dir,
      sessions,
      lessons: store.lessons().length,
      candidates: forged.length,
      promoted: skill.name,
      evaluation: ev,
    };
  } finally {
    store.close();
  }
}

export function demoReport(d: DemoSummary): string[] {
  const e = d.evaluation;
  const ci = e.stats.deltaCI;
  const p = e.stats.stratifiedP;
  return [
    `EvolveKit demo ready in ${d.dir} (no model calls, no cost)`,
    `  ${d.sessions} recorded sessions → ${d.lessons} lessons → ${d.candidates} candidate skills (not trusted until tested)`,
    `  1 skill promoted by a REAL A/B evaluation: ${d.promoted}`,
    `    ${e.harness.runner.model}: ${e.baseline.passes}/${e.baseline.trials} without the skill → ${e.treatment.passes}/${e.treatment.trials} with it; guards ${e.guard.baselinePasses}/${e.guard.baselineTrials} vs ${e.guard.treatmentPasses}/${e.guard.treatmentTrials}`,
    `    difference ${e.stats.deltaMH?.toFixed(3)}${ci ? ` (95% CI ${ci[0].toFixed(3)} to ${ci[1].toFixed(3)})` : ""}, exact stratified p = ${p === null || p === undefined ? "n/a" : p.toExponential(1)}`,
    `  installed for Claude Code (.claude/skills) and every Agent Skills client (.agents/skills)`,
  ];
}
