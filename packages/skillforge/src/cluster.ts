import { decayedConfidence, type Lesson } from "@evolvekit/protocol";

export interface Cluster {
  /** Stable key: drives the skill id so re-forging updates the same skill. */
  key: string;
  label: string;
  lessons: Lesson[];
}

export interface ClusterOptions {
  /** Minimum decayed confidence for a lesson to participate. */
  minWeight?: number;
  now?: Date;
  /**
   * Org mode: consider ONLY lessons tagged with this org (and role, if given). Without it, org-tagged
   * lessons are never used, so an org's learning cannot leak into project-level skills.
   */
  org?: { id: string; role?: string };
}

/** `Bash:npm install` / `Bash:pnpm install` → `Bash:pm install` so runner swaps cluster together. */
export function triggerIntent(trigger: string | undefined): string | undefined {
  if (!trigger) return undefined;
  const m = /^(\w+):(npm|pnpm|yarn|bun) (.+)$/.exec(trigger);
  if (m) return `${m[1]}:pm ${m[3]!.replace(/^run /, "")}`;
  return trigger;
}

export const isCorrection = (l: Lesson): boolean => l.provenance.source.startsWith("reflex.heuristic:user-correction");
/** What the user said, from a user-correction lesson's title. */
export const correctionText = (l: Lesson): string => l.title.replace(/^User correction:\s*/, "");

/** Only live, non-rejected lessons whose decayed weight is meaningful are eligible. */
export function eligible(l: Lesson, o: ClusterOptions = {}): boolean {
  if (o.org) {
    if (!l.org || l.org.id !== o.org.id || (o.org.role !== undefined && l.org.role !== o.org.role)) return false;
  } else if (l.org) return false;
  if (l.validation.status === "rejected" || l.validation.status === "deprecated") return false;
  return decayedConfidence(l, o.now) >= (o.minWeight ?? 0.25);
}

/**
 * Groups lessons that are about the same action (same trigger intent), keys user corrections by what they
 * corrected, and leaves hotspot lessons keyed by their path.
 */
export function clusterLessons(lessons: Lesson[], o: ClusterOptions = {}): Cluster[] {
  const groups = new Map<string, Cluster>();
  for (const l of lessons.filter((x) => eligible(x, o))) {
    const intent = triggerIntent(l.trigger);
    let key: string;
    let label: string;
    if (isCorrection(l)) {
      // One skill per thing the user corrected (a command, or files in one folder), not one bucket for all.
      // A new correction elsewhere then leaves validated preference skills alone.
      const dir = l.scope.paths?.[0]?.split("/").slice(0, -1).join("/");
      if (intent) {
        key = `pref:trigger:${intent}`;
        label = intent.replace(/^\w+:/, "");
      } else if (dir) {
        key = `pref:path:${dir}`;
        label = dir;
      } else {
        key = `pref:${l.fingerprint}`;
        label = correctionText(l);
      }
    } else if (intent) {
      key = `trigger:${intent}`;
      label = intent.replace(/^\w+:/, "");
    } else if (l.scope.paths?.[0]) {
      key = `path:${l.scope.paths[0]}`;
      label = l.scope.paths[0];
    } else {
      key = `misc:${l.fingerprint}`;
      label = l.title;
    }
    const g = groups.get(key) ?? { key, label, lessons: [] };
    g.lessons.push(l);
    groups.set(key, g);
  }
  return [...groups.values()]
    .map((g) => ({ ...g, lessons: g.lessons.sort((a, b) => b.confidence - a.confidence || a.id.localeCompare(b.id)) }))
    .sort((a, b) => a.key.localeCompare(b.key));
}
