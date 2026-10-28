import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { randomBytes } from "node:crypto";
import { AGENTLEARN_DIR } from "@evolvekit/protocol";
import { SLUG_RE } from "@evolvekit/policy";

/** Everything an org owns lives under `<project>/.agentlearn/orgs/<id>/`. */
export const orgsDir = (root: string): string => join(root, AGENTLEARN_DIR, "orgs");

export function assertOrgId(id: string): string {
  if (!SLUG_RE.test(id)) throw new OrgError(`invalid org id "${id}" (lowercase letters, digits, dashes; max 48)`);
  return id;
}

export const orgDir = (root: string, id: string): string => join(orgsDir(root), assertOrgId(id));

export const paths = (root: string, id: string) => {
  const d = orgDir(root, id);
  return {
    dir: d,
    org: join(d, "org.yaml"),
    audit: join(d, "audit.jsonl"),
    spend: join(d, "spend.jsonl"),
    sessions: join(d, "sessions.jsonl"),
    agents: join(d, "agents"),
    approvals: join(d, "approvals"),
    runs: join(d, "runs"),
    board: join(d, "board.json"),
    boardLog: join(d, "board.jsonl"),
    boardRun: join(d, "board.run.json"),
    sandboxes: join(d, "sandboxes"),
    /** Verify / Curate / Evolve (ADR-0015). */
    reviews: join(d, "reviews.jsonl"),
    curation: join(d, "curation.jsonl"),
    metrics: join(d, "metrics.jsonl"),
    evolution: join(d, "evolution.jsonl"),
    learningDoc: join(d, "learning.md"),
    proposals: join(d, "proposals"),
    kill: join(d, "KILL"),
    stop: join(d, "STOP"),
    ui: join(d, "ui.log"),
  };
};

export class OrgError extends Error {}

export function ensureDir(p: string): void {
  mkdirSync(p, { recursive: true });
}

/** Write via temp + rename so readers (the guard runs on every tool call) never see a torn file. */
export function writeAtomic(path: string, data: string): void {
  ensureDir(dirname(path));
  const tmp = `${path}.${process.pid}.${randomBytes(3).toString("hex")}.tmp`;
  writeFileSync(tmp, data, { mode: 0o600 });
  renameSync(tmp, path);
}

export function readJson<T>(path: string): T | undefined {
  try {
    return JSON.parse(readFileSync(path, "utf8")) as T;
  } catch {
    return undefined;
  }
}

export function appendJsonl(path: string, row: unknown): void {
  ensureDir(dirname(path));
  appendFileSync(path, JSON.stringify(row) + "\n", { mode: 0o600 });
}

export function readJsonl<T>(path: string): T[] {
  if (!existsSync(path)) return [];
  const out: T[] = [];
  for (const line of readFileSync(path, "utf8").split("\n")) {
    if (!line.trim()) continue;
    try {
      out.push(JSON.parse(line) as T);
    } catch {
      /* a torn/corrupt line must not hide the rest of the log */
    }
  }
  return out;
}

export function listDir(p: string): string[] {
  try {
    return readdirSync(p);
  } catch {
    return [];
  }
}

export const now = (): string => new Date().toISOString();
