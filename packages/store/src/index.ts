import { createRequire } from "node:module";
import type { DatabaseSync } from "node:sqlite";
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync, renameSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { AGENTLEARN_DIR, Lesson, Manifest, SCHEMA_VERSION, type Lesson as LessonT } from "@evolvekit/protocol";
import { TrajectoryEvent, type TrajectoryEvent as EventT } from "@evolvekit/trajectory";

export const LAYOUT = {
  manifest: "manifest.json",
  trajectories: "trajectories",
  lessons: "lessons",
  skills: "skills",
  index: "index.sqlite",
  logs: "logs",
  backups: "backups",
} as const;

/** Walks up from `start` to find a directory containing `.agentlearn/manifest.json`. */
export function findRoot(start: string): string | undefined {
  let dir = resolve(start);
  for (;;) {
    if (existsSync(join(dir, AGENTLEARN_DIR, LAYOUT.manifest))) return dir;
    const up = dirname(dir);
    if (up === dir) return undefined;
    dir = up;
  }
}

export interface InitResult {
  root: string;
  created: boolean;
}

/** The data folders under .agentlearn/. git does not keep empty folders, so a fresh clone has none of them. */
const DATA_DIRS = [LAYOUT.trajectories, LAYOUT.lessons, LAYOUT.skills, LAYOUT.logs, LAYOUT.backups];
const ensureDataDirs = (dir: string) => {
  for (const d of DATA_DIRS) mkdirSync(join(dir, d), { recursive: true, mode: 0o700 });
};

export function initAgentLearn(root: string, projectName = basename(resolve(root))): InitResult {
  const dir = join(root, AGENTLEARN_DIR);
  const manifestPath = join(dir, LAYOUT.manifest);
  if (existsSync(manifestPath)) {
    ensureDataDirs(dir);
    return { root, created: false };
  }
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  ensureDataDirs(dir);
  const manifest: Manifest = {
    schemaVersion: SCHEMA_VERSION,
    kind: "agentlearn-manifest",
    createdAt: new Date().toISOString(),
    project: { name: projectName },
    privacy: { recordReasoning: false, maxFieldBytes: 8000 },
  };
  writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + "\n");
  // Trajectories are private by default; lessons/skills are shareable artifacts.
  writeFileSync(
    join(dir, ".gitignore"),
    [
      "# EvolveKit: raw data stays local",
      "trajectories/",
      "index.sqlite*",
      "logs/",
      "backups/",
      "attach-*.json",
      "reuse-*.json",
      "evaluations/",
      "promotions.jsonl",
      "",
    ].join("\n"),
  );
  return { root, created: true };
}

export interface SessionRow {
  id: string;
  host: string;
  host_session_id: string;
  started_at: string;
  last_ts: string;
  ended_at: string | null;
  cwd: string | null;
  event_count: number;
  failures: number;
}

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY, host TEXT NOT NULL, host_session_id TEXT NOT NULL,
  started_at TEXT NOT NULL, last_ts TEXT NOT NULL, ended_at TEXT, cwd TEXT,
  event_count INTEGER NOT NULL DEFAULT 0, failures INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS events (
  id TEXT PRIMARY KEY, session_id TEXT NOT NULL, seq INTEGER NOT NULL, ts TEXT NOT NULL,
  type TEXT NOT NULL, tool_name TEXT, ok INTEGER, json TEXT NOT NULL,
  UNIQUE(session_id, seq)
);
CREATE INDEX IF NOT EXISTS events_session ON events(session_id, seq);
CREATE TABLE IF NOT EXISTS lessons (
  id TEXT PRIMARY KEY, fingerprint TEXT NOT NULL UNIQUE, status TEXT NOT NULL,
  confidence REAL NOT NULL, json TEXT NOT NULL, updated_at TEXT NOT NULL
);
`;

export type NewEvent = Omit<EventT, "seq">;

const nodeRequire = createRequire(import.meta.url);
let sqlite: typeof import("node:sqlite") | undefined;

/**
 * Opens the index with Node's built-in SQLite (no native dependency to install). Node 22 prints an "experimental
 * feature" warning when `node:sqlite` loads; hooks must write nothing to stderr (hosts can show it), so that one
 * warning is dropped. The module is loaded on first use, after the filter is in place.
 */
function openDatabase(path: string): DatabaseSync {
  if (!sqlite) {
    const emit = process.emitWarning;
    process.emitWarning = ((warning: string | Error, ...rest: unknown[]) => {
      const text = typeof warning === "string" ? warning : warning.message;
      if (/SQLite is an experimental feature/i.test(text)) return;
      (emit as (...a: unknown[]) => void).call(process, warning, ...rest);
    }) as typeof process.emitWarning;
    try {
      sqlite = nodeRequire("node:sqlite") as typeof import("node:sqlite");
    } finally {
      process.emitWarning = emit;
    }
  }
  return new sqlite.DatabaseSync(path);
}

export class Store {
  readonly root: string;
  readonly dir: string;
  readonly manifest: Manifest;
  private db: DatabaseSync;

  private constructor(root: string, manifest: Manifest) {
    this.root = root;
    this.manifest = manifest;
    this.dir = join(root, AGENTLEARN_DIR);
    // A clone has the committed manifest but not the (empty, so untracked) data folders: recreate them, or the
    // first hook would fail to write its session and its own error log.
    ensureDataDirs(this.dir);
    this.db = openDatabase(join(this.dir, LAYOUT.index));
    // The wait comes first: switching to WAL takes a lock, and concurrent hook processes open the index together.
    this.db.exec("PRAGMA busy_timeout = 5000");
    this.db.exec("PRAGMA journal_mode = WAL");
    this.db.exec(SCHEMA_SQL);
    this.db.prepare("INSERT OR IGNORE INTO meta(k,v) VALUES('schemaVersion',?)").run(SCHEMA_VERSION);
  }

  static open(root: string): Store {
    const m = join(root, AGENTLEARN_DIR, LAYOUT.manifest);
    if (!existsSync(m)) throw new Error(`No ${AGENTLEARN_DIR}/ at ${root}. Run \`evolve init\` first.`);
    return new Store(root, Manifest.parse(JSON.parse(readFileSync(m, "utf8"))));
  }

  close(): void {
    this.db.close();
  }

  trajectoryPath(sessionId: string): string {
    return join(this.dir, LAYOUT.trajectories, `${sessionId}.jsonl`);
  }

  /**
   * Assigns the next seq atomically, validates, appends to JSONL (source of truth)
   * and updates the index. Safe for concurrent hook processes.
   */
  append(e: NewEvent, hostSessionId: string): EventT {
    return this.immediate((): EventT => {
      const row = this.db
        .prepare("SELECT COALESCE(MAX(seq)+1,0) AS n FROM events WHERE session_id=?")
        .get(e.sessionId) as { n: number };
      const full = TrajectoryEvent.parse({ ...e, seq: row.n }) as EventT;
      // Index first: if it fails nothing is written; if the append fails the transaction rolls back.
      this.index(full, hostSessionId, "strict");
      appendFileSync(this.trajectoryPath(full.sessionId), JSON.stringify(full) + "\n", { mode: 0o600 });
      return full;
    });
  }

  /** Runs `fn` in a BEGIN IMMEDIATE transaction (writers wait for each other); any throw rolls it back. */
  private immediate<T>(fn: () => T): T {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const out = fn();
      this.db.exec("COMMIT");
      return out;
    } catch (err) {
      this.db.exec("ROLLBACK");
      throw err;
    }
  }

  private index(e: EventT, hostSessionId: string, mode: "strict" | "rebuild"): void {
    const d = e.data as { toolName?: string; ok?: boolean };
    const res = this.db
      .prepare(
        `INSERT ${mode === "rebuild" ? "OR IGNORE " : ""}INTO events(id,session_id,seq,ts,type,tool_name,ok,json) VALUES(?,?,?,?,?,?,?,?)`,
      )
      .run(
        e.id,
        e.sessionId,
        e.seq,
        e.ts,
        e.type,
        d.toolName ?? null,
        d.ok === undefined ? null : d.ok ? 1 : 0,
        JSON.stringify(e),
      );
    if (res.changes === 0) return; // duplicate during rebuild: don't double-count
    const failed = e.type === "tool.result" && d.ok === false ? 1 : 0;
    this.db
      .prepare(
        `INSERT INTO sessions(id,host,host_session_id,started_at,last_ts,cwd,event_count,failures)
         VALUES(@id,@host,@hsid,@ts,@ts,@cwd,1,@failed)
         ON CONFLICT(id) DO UPDATE SET last_ts=MAX(last_ts,@ts), event_count=event_count+1, failures=failures+@failed`,
      )
      .run({ id: e.sessionId, host: e.host.name, hsid: hostSessionId, ts: e.ts, cwd: e.cwd ?? null, failed });
    if (e.type === "session.end") this.db.prepare("UPDATE sessions SET ended_at=? WHERE id=?").run(e.ts, e.sessionId);
  }

  sessions(limit = 50): SessionRow[] {
    return this.db
      .prepare("SELECT * FROM sessions ORDER BY last_ts DESC LIMIT ?")
      .all(limit) as unknown as SessionRow[]; // columns of the sessions table
  }

  /** Resolve "last", a full id, or a unique id prefix. */
  resolveSession(ref: string): string | undefined {
    if (ref === "last") return this.sessions(1)[0]?.id;
    const rows = this.db.prepare("SELECT id FROM sessions WHERE id LIKE ?").all(`${ref}%`) as { id: string }[];
    return rows.length === 1 ? rows[0]!.id : undefined;
  }

  events(sessionId: string): EventT[] {
    const rows = this.db.prepare("SELECT json FROM events WHERE session_id=? ORDER BY seq").all(sessionId) as {
      json: string;
    }[];
    return rows.map((r) => JSON.parse(r.json) as EventT);
  }

  allEvents(): EventT[] {
    const rows = this.db.prepare("SELECT json FROM events ORDER BY ts, session_id, seq").all() as { json: string }[];
    return rows.map((r) => JSON.parse(r.json) as EventT);
  }

  counts(): { sessions: number; events: number; lessons: number } {
    const one = (sql: string) => (this.db.prepare(sql).get() as { n: number }).n;
    return {
      sessions: one("SELECT COUNT(*) n FROM sessions"),
      events: one("SELECT COUNT(*) n FROM events"),
      lessons: one("SELECT COUNT(*) n FROM lessons"),
    };
  }

  /** Reads every JSONL file and validates each line. Used by doctor/rebuild. */
  readJsonl(): { events: EventT[]; invalid: { file: string; line: number; error: string }[] } {
    const dir = join(this.dir, LAYOUT.trajectories);
    const events: EventT[] = [];
    const invalid: { file: string; line: number; error: string }[] = [];
    if (!existsSync(dir)) return { events, invalid };
    for (const f of readdirSync(dir)
      .filter((x) => x.endsWith(".jsonl"))
      .sort()) {
      readFileSync(join(dir, f), "utf8")
        .split("\n")
        .forEach((line, i) => {
          if (!line.trim()) return;
          try {
            events.push(TrajectoryEvent.parse(JSON.parse(line)) as EventT);
          } catch (err) {
            invalid.push({ file: f, line: i + 1, error: String(err).slice(0, 200) });
          }
        });
    }
    return { events, invalid };
  }

  /** Drops and rebuilds the SQLite index from JSONL. JSONL is never modified. */
  rebuildIndex(): number {
    // Read inside an IMMEDIATE transaction so concurrent hook appends wait for us.
    return this.immediate(() => {
      const { events } = this.readJsonl();
      this.db.exec("DELETE FROM events; DELETE FROM sessions;");
      for (const e of events) this.index(e, e.source.hostSessionId, "rebuild");
      return events.length;
    });
  }

  /** Insert or reinforce a lesson by fingerprint. Returns the stored lesson and whether it was new. */
  upsertLesson(l: LessonT): { lesson: LessonT; created: boolean } {
    const parsed = Lesson.parse(l);
    const existing = this.db.prepare("SELECT json FROM lessons WHERE fingerprint=?").get(parsed.fingerprint) as
      { json: string } | undefined;
    let out: LessonT = parsed;
    let created = true;
    if (existing) {
      created = false;
      const prev = Lesson.parse(JSON.parse(existing.json));
      const evidence = [...new Set([...prev.provenance.evidence, ...parsed.provenance.evidence])];
      const sessionIds = [...new Set([...prev.provenance.sessionIds, ...parsed.provenance.sessionIds])];
      // Reinforced only by a LATER observation (event ids sort by time). A newer miner citing an earlier event
      // of the same occurrence is not the lesson happening again.
      const latest = prev.provenance.evidence.reduce((a, b) => (b > a ? b : a), "");
      const grew = parsed.provenance.evidence.some((id) => id > latest);
      const suggestion = prev.suggestion ?? parsed.suggestion;
      // A newer miner re-derives the text and scope; status, trust and confidence history stay.
      const newer = parsed.provenance.generator !== prev.provenance.generator;
      const { trigger: _t, ...rest } = prev;
      const base: LessonT = newer
        ? {
            ...rest,
            title: parsed.title,
            body: parsed.body,
            scope: parsed.scope,
            ...(parsed.trigger ? { trigger: parsed.trigger } : {}),
          }
        : prev;
      out = {
        ...base,
        ...(suggestion ? { suggestion } : {}),
        provenance: {
          ...prev.provenance,
          generator: parsed.provenance.generator,
          evidence,
          sessionIds,
        },
        confidence: grew ? Math.min(0.95, prev.confidence + 0.1) : prev.confidence,
        decay: grew
          ? {
              ...prev.decay,
              lastReinforcedAt: parsed.decay.lastReinforcedAt,
              reinforcements: prev.decay.reinforcements + 1,
            }
          : prev.decay,
      };
    }
    this.db
      .prepare(
        `INSERT INTO lessons(id,fingerprint,status,confidence,json,updated_at) VALUES(?,?,?,?,?,?)
         ON CONFLICT(fingerprint) DO UPDATE SET status=excluded.status, confidence=excluded.confidence, json=excluded.json, updated_at=excluded.updated_at`,
      )
      .run(
        out.id,
        out.fingerprint,
        out.validation.status,
        out.confidence,
        JSON.stringify(out),
        new Date().toISOString(),
      );
    // Portable, git-friendly artifact: one file per lesson (atomic write).
    const file = join(this.dir, LAYOUT.lessons, `${out.id}.json`);
    writeFileSync(file + ".tmp", JSON.stringify(out, null, 2) + "\n");
    renameSync(file + ".tmp", file);
    return { lesson: out, created };
  }

  getLesson(id: string): LessonT | undefined {
    const row = this.db.prepare("SELECT json FROM lessons WHERE id=?").get(id) as { json: string } | undefined;
    return row ? Lesson.parse(JSON.parse(row.json)) : undefined;
  }

  /** Replaces a stored lesson as-is (no reinforcement). Used by promotion, review and import. */
  putLesson(l: LessonT): LessonT {
    const out = Lesson.parse(l);
    this.db
      .prepare(
        `INSERT INTO lessons(id,fingerprint,status,confidence,json,updated_at) VALUES(?,?,?,?,?,?)
         ON CONFLICT(fingerprint) DO UPDATE SET status=excluded.status, confidence=excluded.confidence, json=excluded.json, updated_at=excluded.updated_at`,
      )
      .run(
        out.id,
        out.fingerprint,
        out.validation.status,
        out.confidence,
        JSON.stringify(out),
        new Date().toISOString(),
      );
    const file = join(this.dir, LAYOUT.lessons, `${out.id}.json`);
    writeFileSync(file + ".tmp", JSON.stringify(out, null, 2) + "\n");
    renameSync(file + ".tmp", file);
    return out;
  }

  /** Rebuilds the lessons table from `lessons/*.json` (files are the source of truth for lessons). */
  reindexLessons(): number {
    const dir = join(this.dir, LAYOUT.lessons);
    let n = 0;
    if (!existsSync(dir)) return 0;
    for (const f of readdirSync(dir).filter((x) => x.endsWith(".json"))) {
      this.putLesson(Lesson.parse(JSON.parse(readFileSync(join(dir, f), "utf8"))));
      n++;
    }
    return n;
  }

  lessons(): LessonT[] {
    const rows = this.db.prepare("SELECT json FROM lessons ORDER BY confidence DESC, id").all() as { json: string }[];
    return rows.map((r) => JSON.parse(r.json) as LessonT);
  }

  log(kind: string, message: string): void {
    try {
      appendFileSync(join(this.dir, LAYOUT.logs, `${kind}.log`), `${new Date().toISOString()} ${message}\n`);
    } catch {
      /* logging must never throw */
    }
  }
}
export * from "./artifacts.js";
