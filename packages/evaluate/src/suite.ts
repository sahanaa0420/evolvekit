import { readFileSync } from "node:fs";
import { z } from "zod";

/**
 * An evaluation suite: fixture tasks, each with a mechanical verifier.
 * Primary tasks are where the skill is expected to help (held out from the lessons' source sessions);
 * guard tasks are unrelated and must not get worse when the skill is present.
 */
export const Task = z.object({
  id: z.string().regex(/^[a-z0-9][a-z0-9-]*$/),
  kind: z.enum(["primary", "guard"]),
  prompt: z.string().min(1),
  /** Files written into a fresh temp project before the agent runs (relative POSIX paths). */
  files: z.record(z.string(), z.string()),
  /** Shell command run in the project after the agent finishes; exit 0 = pass. */
  verify: z.object({ command: z.string().min(1), timeoutMs: z.number().int().positive().default(60_000) }),
  maxTurns: z.number().int().positive().default(25),
  /** Files (keys of `files`) rewritten from the suite before `verify` runs, so the agent cannot rig the check. */
  protect: z.array(z.string()).default([]),
  /**
   * Optional reference solution: files written over `files` that must make `verify` pass. Checked before any paid
   * run (with protected files restored), so a task that no correct answer can pass is caught early.
   */
  solution: z.record(z.string(), z.string()).optional(),
});
export type Task = z.infer<typeof Task>;

export const Suite = z.object({
  name: z.string().min(1),
  description: z.string().optional(),
  tasks: z.array(Task).min(1),
});
export type Suite = z.infer<typeof Suite>;

export function parseSuite(raw: unknown): Suite {
  const s = Suite.parse(raw);
  const ids = new Set<string>();
  for (const t of s.tasks) {
    if (ids.has(t.id)) throw new Error(`duplicate task id "${t.id}"`);
    ids.add(t.id);
    for (const p of [...Object.keys(t.files), ...Object.keys(t.solution ?? {})])
      if (p.startsWith("/") || p.split("/").includes("..")) throw new Error(`task ${t.id}: unsafe file path "${p}"`);
    for (const p of t.protect)
      if (!(p in t.files)) throw new Error(`task ${t.id}: protect lists "${p}", which is not one of the task's files`);
  }
  if (!s.tasks.some((t) => t.kind === "primary")) throw new Error("suite needs at least one primary task");
  return s;
}

export const loadSuite = (path: string): Suite => parseSuite(JSON.parse(readFileSync(path, "utf8")));
