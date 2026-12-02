import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { Lesson, SCHEMA_VERSION } from "@evolvekit/protocol";
import { Store, initAgentLearn, listPromotions, readSkill, writeEvaluation } from "@evolvekit/store";
import type { Evaluation } from "@evolvekit/protocol";
import { forgeSkills } from "@evolvekit/skillforge";
import { ScriptedRunner, parseSuite, runEvaluation, type Runner } from "@evolvekit/evaluate";
import { PromotionError, applyEvaluation, demote, demoteDecayed, review, trust } from "./index.js";

const lesson = (decay = new Date()) =>
  Lesson.parse({
    schemaVersion: SCHEMA_VERSION,
    kind: "lesson",
    id: "les_p1",
    fingerprint: "fpfpfpfp02",
    title: "t",
    body: "`pnpm install` worked; `npm install` failed.",
    trigger: "Bash:npm install",
    scope: { level: "project" },
    provenance: {
      source: "reflex.heuristic:failure-success",
      generator: "t",
      sessionIds: [],
      evidence: ["evt_1"],
      createdAt: new Date().toISOString(),
    },
    confidence: 0.8,
    validation: { status: "candidate" },
    decay: { halfLifeDays: 30, lastReinforcedAt: decay.toISOString(), reinforcements: 0 },
  });
const suite = parseSuite({
  name: "s",
  tasks: [
    { id: "p1", kind: "primary", prompt: "x", files: {}, verify: { command: "test -f ok" } },
    { id: "g1", kind: "guard", prompt: "x", files: {}, verify: { command: "test -f g" } },
  ],
});
async function setup(l = lesson()) {
  const root = mkdtempSync(join(tmpdir(), "pr-"));
  initAgentLearn(root, "t");
  const store = Store.open(root);
  store.putLesson(l);
  const [e] = await forgeSkills(store, { now: new Date() });
  return { root, store, name: e!.name };
}
const helper = (kind: "real" | "scripted", win: boolean): Runner => {
  const r = new ScriptedRunner(({ task, arm, workdir }) => {
    if (task.id === "g1") writeFileSync(join(workdir, "g"), "1");
    else if (!win || arm === "treatment") writeFileSync(join(workdir, "ok"), "1");
    return { skillInvoked: true, turns: 3 };
  });
  // Test-only: a scripted runner that *claims* to be real, to exercise the gate's own plumbing.
  return kind === "real" ? Object.assign(Object.create(r), { kind: "real", name: "fake-real-for-test" }) : r;
};

/** A copy of a winning evaluation whose quality p-value is only just significant. */
const marginal = (
  ev: Evaluation,
  id: string,
  at = Date.parse(ev.createdAt) + Number(id.slice(-1)) * 1000,
): Evaluation => ({
  ...ev,
  id,
  createdAt: new Date(at).toISOString(),
  stats: { ...ev.stats, stratifiedP: 0.02 },
  decision: { ...ev.decision, verdict: "promote", reasons: ["quality: marginal"] },
});

describe("promotion ladder", () => {
  it("auto-promotes candidate→validated on a gate win, logs it, and never touches trust", async () => {
    const { root, name } = await setup();
    const skill = readSkill(root, name)!;
    // baseline fails primary, treatment passes: win. (Runner is a test double posing as real.)
    const ev = await runEvaluation({ root, skill, suite, runner: helper("real", true), trialsPerArm: 8 });
    expect(ev.decision.verdict).toBe("promote");
    const r = applyEvaluation(root, name, ev.id);
    expect(r).toMatchObject({ from: "candidate", to: "validated", changed: true });
    const s = readSkill(root, name)!;
    expect(s.skill.trust).toBe("untrusted");
    expect(s.skill.validation.evaluationIds).toEqual([ev.id]);
    const log = listPromotions(root);
    expect(log).toHaveLength(1);
    expect(log[0]).toMatchObject({
      field: "validation",
      from: "candidate",
      to: "validated",
      actor: "gate:v3",
      evaluationId: ev.id,
    });
  });
  it("a scripted evaluation never promotes", async () => {
    const { root, name } = await setup();
    const ev = await runEvaluation({
      root,
      skill: readSkill(root, name)!,
      suite,
      runner: helper("scripted", true),
      trialsPerArm: 8,
    });
    expect(applyEvaluation(root, name, ev.id)).toMatchObject({ to: "candidate", changed: false });
    expect(listPromotions(root)).toHaveLength(0);
  });
  it("rejects on a failed evaluation (no benefit is only a hold)", async () => {
    const { root, name } = await setup();
    const ev = await runEvaluation({
      root,
      skill: readSkill(root, name)!,
      suite,
      runner: helper("real", false),
      trialsPerArm: 8,
    });
    expect(ev.decision.verdict).toBe("hold");
    expect(applyEvaluation(root, name, ev.id).changed).toBe(false);
  });
  it("refuses a cherry-picked evaluation: only the latest evaluation of this content applies", async () => {
    const { root, name } = await setup();
    const skill = readSkill(root, name)!;
    const win = await runEvaluation({ root, skill, suite, runner: helper("real", true), trialsPerArm: 8 });
    const later = await runEvaluation({ root, skill, suite, runner: helper("real", false), trialsPerArm: 8 });
    expect(later.decision.verdict).toBe("hold");
    expect(() => applyEvaluation(root, name, win.id)).toThrow(/latest/);
    expect(applyEvaluation(root, name).verdict).toBe("hold");
    expect(readSkill(root, name)!.skill.validation.status).toBe("candidate");
  });
  it("re-running until one passes does not help: promotion p-values are Bonferroni-adjusted for every evaluation of the content", async () => {
    const mk = async () => {
      const f = await setup();
      const skill = readSkill(f.root, f.name)!;
      const won = await runEvaluation({ root: f.root, skill, suite, runner: helper("real", true), trialsPerArm: 8 });
      return { ...f, won };
    };
    // A marginal pass (p = 0.02 < 0.025) as the only evaluation: promoted.
    const one = await mk();
    rmSync(join(one.root, ".agentlearn", "evaluations"), { recursive: true });
    writeEvaluation(one.root, marginal(one.won, "evl_1"));
    expect(applyEvaluation(one.root, one.name)).toMatchObject({ to: "validated" });
    // The same marginal pass after one earlier hold of the same content: 2 × 0.02 = 0.04 ≥ 0.025 → held.
    const two = await mk();
    rmSync(join(two.root, ".agentlearn", "evaluations"), { recursive: true });
    writeEvaluation(two.root, { ...marginal(two.won, "evl_1"), decision: { ...two.won.decision, verdict: "hold" } });
    writeEvaluation(two.root, marginal(two.won, "evl_2"));
    const r = applyEvaluation(two.root, two.name);
    expect(r).toMatchObject({ verdict: "hold", changed: false, to: "candidate" });
    expect(r.reasons.join(" ")).toMatch(/2 evaluations of this exact content/);
    // A strong result survives the correction.
    const strong = await mk();
    writeEvaluation(strong.root, {
      ...strong.won,
      id: "evl_0",
      createdAt: new Date(0).toISOString(),
      decision: { ...strong.won.decision, verdict: "hold" },
    });
    expect(applyEvaluation(strong.root, strong.name)).toMatchObject({ to: "validated" });
  });
  it("a scripted evaluation never changes status, not even to reject", async () => {
    const { root, name } = await setup();
    const unsafe = new ScriptedRunner(({ task, arm, workdir }) => {
      // treatment breaks the guard: a real runner would be rejected for this
      if (task.id === "g1" && arm === "baseline") writeFileSync(join(workdir, "g"), "1");
      return { skillInvoked: true, turns: 3 };
    });
    const ev = await runEvaluation({ root, skill: readSkill(root, name)!, suite, runner: unsafe, trialsPerArm: 8 });
    expect(ev.decision.verdict).toBe("reject");
    expect(applyEvaluation(root, name, ev.id)).toMatchObject({ changed: false, to: "candidate" });
  });
  it("review/trust need validation first, a named human, and the right order", async () => {
    const { root, name } = await setup();
    expect(() => review(root, name, "sahana")).toThrow(PromotionError);
    const ev = await runEvaluation({
      root,
      skill: readSkill(root, name)!,
      suite,
      runner: helper("real", true),
      trialsPerArm: 8,
    });
    applyEvaluation(root, name, ev.id);
    expect(() => trust(root, name, "sahana")).toThrow(/expected "reviewed"/);
    expect(() => review(root, name, " ")).toThrow(/named human/);
    review(root, name, "sahana", "read it");
    expect(readSkill(root, name)!.skill.trust).toBe("reviewed");
    trust(root, name, "sahana");
    const s = readSkill(root, name)!;
    expect(s.skill.trust).toBe("trusted");
    expect(s.skill.validation.reviewedBy).toBe("sahana");
    expect(listPromotions(root).map((p) => `${p.field}:${p.to}:${p.actor}`)).toEqual([
      "validation:validated:gate:v3",
      "trust:reviewed:human:sahana",
      "trust:trusted:human:sahana",
    ]);
  });
  it("refuses stale evaluations and tampered skills", async () => {
    const { root, store, name } = await setup();
    const ev = await runEvaluation({
      root,
      skill: readSkill(root, name)!,
      suite,
      runner: helper("real", true),
      trialsPerArm: 8,
    });
    // content change: a new lesson re-forges the skill → evaluation is stale and skill returns to candidate
    store.putLesson({
      ...lesson(),
      id: "les_p2",
      fingerprint: "fpfpfpfp03",
      body: "`pnpm install --frozen-lockfile` also worked.",
    });
    await forgeSkills(store);
    expect(() => applyEvaluation(root, name, ev.id)).toThrow(/stale/);
    expect(readSkill(root, name)!.skill.validation.status).toBe("candidate");
  });
  it("demotes validated skills whose lessons decayed, and on manual contradiction, resetting trust", async () => {
    const f = await setup();
    const ev = await runEvaluation({
      root: f.root,
      skill: readSkill(f.root, f.name)!,
      suite,
      runner: helper("real", true),
      trialsPerArm: 8,
    });
    applyEvaluation(f.root, f.name, ev.id);
    review(f.root, f.name, "sahana");
    expect(demoteDecayed(f.store, 0.15)).toEqual([]); // lesson is fresh
    f.store.putLesson(lesson(new Date(Date.now() - 400 * 86_400_000)));
    const r = demoteDecayed(f.store, 0.15);
    expect(r).toMatchObject([{ to: "deprecated", changed: true }]);
    expect(readSkill(f.root, f.name)!.skill.trust).toBe("untrusted");
    expect(listPromotions(f.root).at(-1)).toMatchObject({ actor: "decay", to: "deprecated" });
    expect(demote(f.root, f.name, "conflict", ["x"]).changed).toBe(false);
  });
});
