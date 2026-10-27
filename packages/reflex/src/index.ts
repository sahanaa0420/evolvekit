import type { Lesson } from "@evolvekit/protocol";
import type { TrajectoryEvent } from "@evolvekit/trajectory";
import { editChurn, failureThenSuccess, fixProcedures, repeatedFailures, userCorrections } from "./heuristics.js";

export * from "./heuristics.js";
export * from "./provider.js";
export * from "./semantic.js";

export interface ReflectResult {
  lessons: Lesson[];
  byHeuristic: Record<string, number>;
}

/** Runs all deterministic heuristics. `events` must be ordered by (session, seq) or time. */
export function reflect(events: TrajectoryEvent[], now = new Date()): ReflectResult {
  const bySession = new Map<string, TrajectoryEvent[]>();
  for (const e of events) bySession.set(e.sessionId, [...(bySession.get(e.sessionId) ?? []), e]);
  const ordered = [...bySession.values()].flatMap((es) => es.sort((a, b) => a.seq - b.seq));
  const groups = {
    "failure-success": failureThenSuccess(ordered, now),
    "user-correction": userCorrections(ordered, now),
    "repeated-failure": repeatedFailures(ordered, now),
    "fix-procedure": fixProcedures(ordered, now),
    "edit-churn": editChurn(ordered, now),
  };
  return {
    lessons: Object.values(groups).flat(),
    byHeuristic: Object.fromEntries(Object.entries(groups).map(([k, v]) => [k, v.length])),
  };
}
