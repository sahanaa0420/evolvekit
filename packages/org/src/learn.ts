import { copyFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import type { Lesson, Skill } from "@evolvekit/protocol";
import { Store, listSkills } from "@evolvekit/store";
import { fingerprint, type TrajectoryEvent } from "@evolvekit/trajectory";
import { reflect } from "@evolvekit/reflex";
import { forgeSkills, type ForgeEntry } from "@evolvekit/skillforge";
import type { Org } from "@evolvekit/policy";
import { getAgent } from "./agents.js";
import { listDir, orgsDir, paths, readJsonl } from "./layout.js";
import { excludedFromLearning } from "./curation.js";

export interface SessionOwner {
  org: string;
  role?: string;
  agent?: string;
}

interface SessionRow {
  hostSessionId: string;
  agent?: string;
  role?: string;
}

const SANDBOX_CWD = /\/\.agentlearn\/orgs\/([a-z0-9][a-z0-9-]*)\/sandboxes\/([a-z0-9][a-z0-9-]*)(?:\/|$)/;

/**
 * Which recorded sessions belong to an org. The runner's `sessions.jsonl` is authoritative; a session whose
 * working directory is inside an org sandbox also counts (covers a worker that died before writing the map).
 */
export function classifySessions(root: string, store: Store): Map<string, SessionOwner> {
  const byHost = new Map<string, SessionOwner>();
  for (const org of listDir(orgsDir(root)))
    for (const r of readJsonl<SessionRow>(paths(root, org).sessions))
      byHost.set(r.hostSessionId, { org, ...(r.role ? { role: r.role } : {}), ...(r.agent ? { agent: r.agent } : {}) });
  const out = new Map<string, SessionOwner>();
  for (const s of store.sessions(1_000_000)) {
    const mapped = byHost.get(s.host_session_id);
    if (mapped) {
      out.set(s.id, mapped);
      continue;
    }
    const m = s.cwd ? SANDBOX_CWD.exec(s.cwd) : null;
    if (m) {
      const agent = getAgent(root, m[1]!, m[2]!);
      out.set(s.id, { org: m[1]!, ...(agent ? { role: agent.role } : {}), agent: m[2]! });
    }
  }
  return out;
}

/** Events that project-level learning may use: everything except sessions run by an org. */
export function projectEvents(root: string, store: Store): TrajectoryEvent[] {
  const owned = classifySessions(root, store);
  return store.allEvents().filter((e) => !owned.has(e.sessionId));
}

export interface LearnReport {
  sessions: number;
  events: number;
  lessonsCreated: number;
  lessonsTotal: number;
  skills: ForgeEntry[];
}

/** Reflect + forge over ONE org's sessions. Every artifact is tagged `{org, role}` and namespaced to the org. */
export async function learnOrg(root: string, orgId: string, role?: string): Promise<LearnReport> {
  const store = Store.open(root);
  try {
    const owners = classifySessions(root, store);
    // Curate before reflecting (ADR-0015): runs that failed for a reason that is not the agent's own (environment,
    // harness, flaky test, infeasible task, noisy judge) are not evidence about how the agent behaves.
    const skip = excludedFromLearning(root, orgId);
    const mine = new Map(
      [...owners].filter(
        ([, o]) => o.org === orgId && (!role || o.role === role) && !(o.agent !== undefined && skip.has(o.agent)),
      ),
    );
    const events = store.allEvents().filter((e) => mine.has(e.sessionId));
    const lessons = reflect(events).lessons;
    let created = 0;
    const roles = new Set<string>();
    for (const l of lessons) {
      const owner = l.provenance.sessionIds.map((s) => mine.get(s)).find((o) => o?.role);
      const r = owner?.role;
      if (r) roles.add(r);
      // A distinct fingerprint/id keeps an org lesson from merging with (or reinforcing) a project lesson.
      const fp = fingerprint(l.fingerprint, "org", orgId, r ?? "");
      const tagged: Lesson = {
        ...l,
        id: `les_${fp}`,
        fingerprint: fp,
        org: { id: orgId, ...(r ? { role: r } : {}) },
      };
      if (store.upsertLesson(tagged).created) created++;
    }
    const skills: ForgeEntry[] = [];
    for (const r of roles) skills.push(...(await forgeSkills(store, { org: { id: orgId, role: r } })));
    return {
      sessions: mine.size,
      events: events.length,
      lessonsCreated: created,
      lessonsTotal: lessons.length,
      skills,
    };
  } finally {
    store.close();
  }
}

export interface OrgLearning {
  lessons: { id: string; title: string; role?: string; status: string; confidence: number }[];
  skills: { name: string; role?: string; status: string; trust: string }[];
}

export function orgLearning(root: string, orgId: string): OrgLearning {
  const store = Store.open(root);
  try {
    return {
      lessons: store
        .lessons()
        .filter((l) => l.org?.id === orgId)
        .map((l) => ({
          id: l.id,
          title: l.title,
          ...(l.org?.role ? { role: l.org.role } : {}),
          status: l.validation.status,
          confidence: l.confidence,
        })),
      skills: listSkills(root)
        .map((s) => s.skill)
        .filter((s: Skill) => s.org?.id === orgId)
        .map((s: Skill) => ({
          name: s.name,
          ...(s.org?.role ? { role: s.org.role } : {}),
          status: s.validation.status,
          trust: s.trust,
        })),
    };
  } finally {
    store.close();
  }
}

/** Copies this org+role's validated skills into the agent's sandbox. Nothing from other orgs or roles. */
export function installOrgSkills(
  root: string,
  org: Org,
  roleId: string,
  sandboxDir: string,
  includeCandidates = false,
): string[] {
  const names: string[] = [];
  for (const s of listSkills(root)) {
    if (s.skill.org?.id !== org.id || s.skill.org.role !== roleId) continue;
    const st = s.skill.validation.status;
    if (st === "rejected" || st === "deprecated" || (st === "candidate" && !includeCandidates)) continue;
    const dir = join(sandboxDir, ".claude", "skills", s.skill.name);
    mkdirSync(dir, { recursive: true });
    copyFileSync(join(s.dir, "SKILL.md"), join(dir, "SKILL.md"));
    names.push(s.skill.name);
  }
  return names;
}
