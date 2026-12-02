import { existsSync, readFileSync, appendFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { sessionIdFor, sortableId } from "@evolvekit/trajectory";
import { Store, findRoot, initAgentLearn } from "./index.js";
import { tmp } from "../../../tests/helpers.js";

const cleanups: (() => void)[] = [];
afterEach(() => cleanups.splice(0).forEach((c) => c()));

function fresh() {
  const t = tmp();
  cleanups.push(t.cleanup);
  initAgentLearn(t.dir, "demo");
  return t.dir;
}

const evt = (hsid: string, type: "user.prompt" | "session.end" = "user.prompt") => ({
  schemaVersion: "0.1" as const,
  id: sortableId("evt"),
  sessionId: sessionIdFor("test", hsid),
  ts: new Date().toISOString(),
  host: { name: "test" },
  source: { hostSessionId: hsid, hostEvent: "x" },
  type,
  data: type === "user.prompt" ? { text: "hi" } : {},
  redactions: [],
});

describe("store", () => {
  it("init is idempotent and writes a private-by-default .gitignore", () => {
    const dir = fresh();
    expect(initAgentLearn(dir).created).toBe(false);
    const gi = readFileSync(join(dir, ".agentlearn/.gitignore"), "utf8");
    expect(gi).toContain("trajectories/");
    expect(findRoot(join(dir))).toBe(dir);
  });
  it("refuses to open an uninitialised dir", () => {
    const t = tmp();
    cleanups.push(t.cleanup);
    expect(() => Store.open(t.dir)).toThrow(/evolve init/);
  });
  it("assigns contiguous seq per session and writes JSONL + index", () => {
    const s = Store.open(fresh());
    const a = [0, 1, 2].map(() => s.append(evt("A"), "A"));
    const b = s.append(evt("B"), "B");
    s.append(evt("A", "session.end"), "A");
    expect(a.map((e) => e.seq)).toEqual([0, 1, 2]);
    expect(b.seq).toBe(0);
    const lines = readFileSync(s.trajectoryPath(a[0]!.sessionId), "utf8").trim().split("\n");
    expect(lines).toHaveLength(4);
    const sess = s.sessions();
    expect(sess.find((x) => x.id === a[0]!.sessionId)?.ended_at).not.toBeNull();
    expect(s.counts()).toMatchObject({ sessions: 2, events: 5 });
    s.close();
  });
  it("rejects invalid events without writing anything", () => {
    const s = Store.open(fresh());
    expect(() => s.append({ ...evt("A"), type: "tool.result", data: {} }, "A")).toThrow();
    expect(readdirSync(join(s.dir, "trajectories"))).toHaveLength(0);
    s.close();
  });
  it("is safe across concurrent store handles (separate hook processes)", () => {
    const dir = fresh();
    const handles = [Store.open(dir), Store.open(dir), Store.open(dir)];
    for (let i = 0; i < 30; i++) handles[i % 3]!.append(evt("C"), "C");
    const seqs = handles[0]!.events(sessionIdFor("test", "C")).map((e) => e.seq);
    expect(seqs).toEqual([...Array(30).keys()]);
    handles.forEach((h) => h.close());
  });
  it("rebuilds the index from JSONL, the source of truth", () => {
    const dir = fresh();
    const s = Store.open(dir);
    for (let i = 0; i < 5; i++) s.append(evt("R"), "R");
    expect(s.rebuildIndex()).toBe(5);
    expect(s.counts().events).toBe(5);
    appendFileSync(s.trajectoryPath(sessionIdFor("test", "R")), "{not json}\n");
    expect(s.readJsonl().invalid).toHaveLength(1);
    s.close();
  });
  it("reinforces duplicate lessons instead of duplicating them", () => {
    const s = Store.open(fresh());
    const now = new Date().toISOString();
    const l = {
      schemaVersion: "0.1" as const,
      kind: "lesson" as const,
      id: "les_x1",
      fingerprint: "ffffffffffffffff",
      title: "t",
      body: "b",
      tier: "learned" as const,
      scope: { level: "project" as const },
      provenance: { source: "s", generator: "g", sessionIds: ["ses_a"], evidence: ["evt_a"], createdAt: now },
      confidence: 0.5,
      trust: "untrusted" as const,
      privacy: "private" as const,
      validation: { status: "candidate" as const },
      decay: { halfLifeDays: 30, lastReinforcedAt: now, reinforcements: 0 },
    };
    expect(s.upsertLesson(l).created).toBe(true);
    expect(s.upsertLesson(l).lesson.confidence).toBe(0.5); // same evidence: no inflation
    const r = s.upsertLesson({ ...l, id: "les_x2", provenance: { ...l.provenance, evidence: ["evt_b"] } });
    expect(r.created).toBe(false);
    expect(r.lesson.id).toBe("les_x1");
    expect(r.lesson.confidence).toBeCloseTo(0.6);
    expect(r.lesson.decay.reinforcements).toBe(1);
    expect(s.lessons()).toHaveLength(1);
    expect(existsSync(join(s.dir, "lessons/les_x1.json"))).toBe(true);
    s.close();
  });
  it("a newer miner re-derives a lesson's text; citing an earlier event is not a reinforcement", () => {
    const s = Store.open(fresh());
    const now = new Date().toISOString();
    const l = {
      schemaVersion: "0.1" as const,
      kind: "lesson" as const,
      id: "les_y1",
      fingerprint: "eeeeeeeeeeeeeeee",
      title: "t",
      body: "old body",
      tier: "learned" as const,
      scope: { level: "project" as const },
      provenance: { source: "s", generator: "miner@1", sessionIds: ["ses_a"], evidence: ["evt_b"], createdAt: now },
      confidence: 0.5,
      trust: "untrusted" as const,
      privacy: "private" as const,
      validation: { status: "candidate" as const },
      decay: { halfLifeDays: 30, lastReinforcedAt: now, reinforcements: 0 },
    };
    s.upsertLesson(l);
    const r = s.upsertLesson({
      ...l,
      body: "new body",
      trigger: "Bash:npm install",
      scope: { level: "project", paths: ["src/a.ts"] },
      provenance: { ...l.provenance, generator: "miner@2", evidence: ["evt_a", "evt_b"] },
    });
    expect(r.lesson).toMatchObject({ body: "new body", trigger: "Bash:npm install", confidence: 0.5 });
    expect(r.lesson.scope.paths).toEqual(["src/a.ts"]);
    expect(r.lesson.provenance.generator).toBe("miner@2");
    expect(r.lesson.decay.reinforcements).toBe(0);
    // the same miner never rewrites a stored lesson's text
    expect(
      s.upsertLesson({ ...l, body: "other", provenance: { ...l.provenance, generator: "miner@2" } }).lesson.body,
    ).toBe("new body");
    s.close();
  });
});
