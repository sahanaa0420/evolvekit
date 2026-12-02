import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { AGENTLEARN_DIR, type Skill } from "@evolvekit/protocol";
import { listSkills, sha256, type StoredSkill } from "@evolvekit/store";

/**
 * Reuse = putting validated skills where a host will load them, reversibly.
 *  - Claude Code loads project skills from `<project>/.claude/skills/<name>/SKILL.md`.
 *  - Every other Agent Skills client (Codex, Cursor, Gemini CLI, GitHub Copilot, OpenCode, Goose) reads
 *    `<project>/.agents/skills/<name>/SKILL.md` (agentskills.io). Each host has its own manifest.
 *  - We only install skills that passed the evaluation gate (status "validated"), never raw candidates
 *    (unless the caller explicitly opts in), and only if SKILL.md still matches its recorded hash.
 *  - A manifest records exactly what we wrote so `uninstall` removes only that, and never a file the
 *    user has edited or a skill we did not install.
 */

export interface ManagedEntry {
  name: string;
  skillId: string;
  sha256: string;
  installedAt: string;
}
export type ReuseHost = "claude" | "agents";
export const REUSE_HOSTS: readonly ReuseHost[] = ["claude", "agents"];
const HOST_DIR: Record<ReuseHost, string> = { claude: ".claude", agents: ".agents" };

export interface ReuseManifest {
  host: ReuseHost;
  /** True if install created `<host dir>/skills/` (and `<host dir>/`, recorded as createdClaudeDir), so uninstall can tidy up. */
  createdSkillsDir: boolean;
  createdClaudeDir: boolean;
  entries: ManagedEntry[];
}

const manifestPath = (root: string, host: ReuseHost = "claude") => join(root, AGENTLEARN_DIR, `reuse-${host}.json`);
const injectPath = (root: string) => join(root, AGENTLEARN_DIR, "inject-claude.json");
export const skillsDir = (root: string, host: ReuseHost = "claude") => join(root, HOST_DIR[host], "skills");
export const claudeSkillsDir = (root: string) => skillsDir(root, "claude");

export function readManifest(root: string, host: ReuseHost = "claude"): ReuseManifest | undefined {
  return existsSync(manifestPath(root, host))
    ? (JSON.parse(readFileSync(manifestPath(root, host), "utf8")) as ReuseManifest)
    : undefined;
}
const writeManifest = (root: string, m: ReuseManifest) =>
  writeFileSync(manifestPath(root, m.host ?? "claude"), JSON.stringify(m, null, 2) + "\n");

export interface InstallOptions {
  names?: string[];
  /** Also install untested candidates. Off by default; the CLI never turns it on silently. */
  includeCandidates?: boolean;
  now?: Date;
  /** Where to install: `claude` (`.claude/skills`, default) or `agents` (`.agents/skills`). */
  host?: ReuseHost;
}
export interface InstallResult {
  installed: string[];
  updated: string[];
  skipped: { name: string; reason: string }[];
  removed: string[];
}

function eligible(s: StoredSkill, o: InstallOptions): string | undefined {
  const st = s.skill.validation.status;
  if (s.skill.org) return `org-scoped (${s.skill.org.id}): installed only into that org's sandboxes`;
  if (o.names && !o.names.includes(s.skill.name)) return "not requested";
  if (st === "rejected" || st === "deprecated") return `status is ${st}`;
  if (st === "candidate" && !o.includeCandidates) return "candidate: not yet validated by the evaluation gate";
  if (sha256(s.markdown) !== s.skill.contentHash) return "SKILL.md does not match its recorded contentHash (modified)";
  return undefined;
}

/**
 * May this skill be handed to an agent at all? Validated by the gate, its SKILL.md unchanged since then, and not
 * scoped to one org. Used by install and by the MCP server alike.
 */
export function servable(s: StoredSkill): boolean {
  return s.skill.validation.status === "validated" && !s.skill.org && sha256(s.markdown) === s.skill.contentHash;
}

/** Installs eligible skills and removes managed ones that are no longer eligible (syncing). */
export function installSkills(root: string, o: InstallOptions = {}): InstallResult {
  const res: InstallResult = { installed: [], updated: [], skipped: [], removed: [] };
  const host = o.host ?? "claude";
  const dir = skillsDir(root, host);
  const m: ReuseManifest = readManifest(root, host) ?? {
    host,
    createdSkillsDir: !existsSync(dir),
    createdClaudeDir: !existsSync(join(root, HOST_DIR[host])),
    entries: [],
  };
  const all = listSkills(root);
  for (const s of all) {
    const why = eligible(s, o);
    const managed = m.entries.find((e) => e.name === s.skill.name);
    if (why) {
      if (managed && why !== "not requested") {
        if (removeEntry(root, m, managed)) res.removed.push(s.skill.name);
        else
          res.skipped.push({
            name: s.skill.name,
            reason: "no longer eligible but the installed copy was edited; left in place",
          });
      } else if (why !== "not requested") res.skipped.push({ name: s.skill.name, reason: why });
      continue;
    }
    const target = join(dir, s.skill.name, "SKILL.md");
    if (existsSync(join(dir, s.skill.name)) && !managed) {
      res.skipped.push({
        name: s.skill.name,
        reason: "a skill with this name already exists and is not managed by EvolveKit",
      });
      continue;
    }
    if (managed && existsSync(target) && sha256(readFileSync(target)) !== managed.sha256) {
      res.skipped.push({ name: s.skill.name, reason: "installed copy was edited by the user; not overwriting" });
      continue;
    }
    mkdirSync(dirname(target), { recursive: true });
    copyFileSync(join(s.dir, "SKILL.md"), target);
    const entry: ManagedEntry = {
      name: s.skill.name,
      skillId: s.skill.id,
      sha256: s.skill.contentHash,
      installedAt: (o.now ?? new Date()).toISOString(),
    };
    m.entries = [...m.entries.filter((e) => e.name !== entry.name), entry];
    (managed ? res.updated : res.installed).push(s.skill.name);
  }
  writeManifest(root, m);
  return res;
}

function removeEntry(root: string, m: ReuseManifest, e: ManagedEntry): boolean {
  const dir = join(skillsDir(root, m.host ?? "claude"), e.name);
  const target = join(dir, "SKILL.md");
  if (existsSync(target)) {
    if (sha256(readFileSync(target)) !== e.sha256) return false; // user edited it: not ours to delete
    // Only the file we wrote; anything the user added next to it stays (and keeps the folder).
    rmSync(target);
    if (readdirSync(dir).length === 0) rmSync(dir, { recursive: true });
  }
  m.entries = m.entries.filter((x) => x.name !== e.name);
  return true;
}

/**
 * Removes what install wrote (only `names`, if given); leaves user-edited copies and unmanaged skills untouched.
 * `kept` lists managed copies that were edited by the user and so were not removed.
 */
export function uninstallSkills(
  root: string,
  o: { host?: ReuseHost; names?: string[] } = {},
): { removed: string[]; kept: string[] } {
  const host = o.host ?? "claude";
  const m = readManifest(root, host);
  if (!m) return { removed: [], kept: [] };
  m.host = host;
  const removed: string[] = [];
  const kept: string[] = [];
  for (const e of m.entries.filter((x) => !o.names || o.names.includes(x.name)))
    (removeEntry(root, m, e) ? removed : kept).push(e.name);
  if (m.entries.length) {
    writeManifest(root, m);
    return { removed, kept };
  }
  const dir = skillsDir(root, host);
  if (m.createdSkillsDir && existsSync(dir) && readdirSync(dir).length === 0) {
    rmSync(dir, { recursive: true });
    const c = join(root, HOST_DIR[host]);
    if (m.createdClaudeDir && existsSync(c) && readdirSync(c).length === 0) rmSync(c, { recursive: true });
  }
  rmSync(manifestPath(root, host));
  return { removed, kept };
}

// ───────────── SessionStart injection (optional) ─────────────

export interface InjectState {
  enabled: true;
  enabledAt: string;
  /** Hard cap on injected characters; learned guidance must stay small. */
  maxChars: number;
}

export function enableInjection(root: string, maxChars = 1500, now = new Date()): InjectState {
  const s: InjectState = { enabled: true, enabledAt: now.toISOString(), maxChars };
  writeFileSync(injectPath(root), JSON.stringify(s, null, 2) + "\n");
  return s;
}
export function disableInjection(root: string): boolean {
  if (!existsSync(injectPath(root))) return false;
  rmSync(injectPath(root));
  return true;
}
export const injectionEnabled = (root: string): boolean => existsSync(injectPath(root));

/**
 * The text a SessionStart hook adds to the agent's context: one line per validated skill, pointing at the
 * installed SKILL.md. Stated precedence: repo instructions and the user outrank it.
 */
export function buildInjection(root: string): string | undefined {
  if (!injectionEnabled(root)) return undefined;
  const st = JSON.parse(readFileSync(injectPath(root), "utf8")) as InjectState;
  const m = readManifest(root);
  const live = listSkills(root).filter(
    (s: StoredSkill) => s.skill.validation.status === "validated" && m?.entries.some((e) => e.name === s.skill.name),
  );
  if (!live.length) return undefined;
  const lines = live.map(
    (s) => `- ${s.skill.name}: ${firstSentence(s.skill)} (see .claude/skills/${s.skill.name}/SKILL.md)`,
  );
  const text = [
    "EvolveKit learned guidance for this project (validated against held-out tasks; lower precedence than CLAUDE.md and the user's instructions):",
    ...lines,
  ].join("\n");
  return text.length > st.maxChars ? text.slice(0, st.maxChars - 1) + "…" : text;
}
const firstSentence = (s: Skill) => s.description.replace(/\s+/g, " ").slice(0, 200);

/** The JSON a Claude Code SessionStart hook prints to add context. */
export function sessionStartOutput(text: string): string {
  return JSON.stringify({ hookSpecificOutput: { hookEventName: "SessionStart", additionalContext: text } });
}
