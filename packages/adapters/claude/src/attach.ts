import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { AGENTLEARN_DIR } from "@evolvekit/protocol";

export const MARKER = "# evolvekit-managed";

/** Events EvolveKit records, and whether they take a tool matcher. */
export const ATTACH_EVENTS: { event: string; matcher?: string }[] = [
  { event: "SessionStart" },
  { event: "SessionEnd" },
  { event: "UserPromptSubmit" },
  { event: "PreToolUse", matcher: "*" },
  { event: "PostToolUse", matcher: "*" },
  { event: "PostToolUseFailure", matcher: "*" },
  { event: "Stop" },
  { event: "SubagentStop" },
  { event: "PreCompact" },
];

interface HookCmd {
  type: string;
  command?: string;
  timeout?: number;
}
interface HookGroup {
  matcher?: string;
  hooks?: HookCmd[];
}
type Settings = { hooks?: Record<string, HookGroup[]> } & Record<string, unknown>;

export interface AttachState {
  settingsPath: string;
  createdFile: boolean;
  /** True if attach also created the `.claude/` directory. */
  createdDir?: boolean;
  backup?: string;
  attachedAt: string;
  command: string;
}

const statePath = (root: string) => join(root, AGENTLEARN_DIR, "attach-claude.json");
export const settingsPathFor = (root: string) => join(root, ".claude", "settings.local.json");

const isOurs = (h: HookCmd) => typeof h.command === "string" && h.command.includes(MARKER);

function writeAtomic(path: string, s: Settings): void {
  writeFileSync(path + ".evolvekit.tmp", JSON.stringify(s, null, 2) + "\n");
  renameSync(path + ".evolvekit.tmp", path);
}

function read(path: string): Settings {
  return existsSync(path) ? (JSON.parse(readFileSync(path, "utf8")) as Settings) : {};
}

export function hookCommand(nodePath: string, cliBin: string): string {
  const q = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
  return `${q(nodePath)} ${q(cliBin)} hook claude ${MARKER}`;
}

/** Removes every EvolveKit-managed hook; leaves user hooks untouched. Pure. */
export function withoutOurHooks(s: Settings): Settings {
  if (!s.hooks) return s;
  const hooks: Record<string, HookGroup[]> = {};
  for (const [ev, groups] of Object.entries(s.hooks)) {
    // Drop only groups that become empty because we removed our hooks; leave user groups as they were.
    const kept = groups.flatMap((g) => {
      const hs = g.hooks ?? [];
      if (!hs.some(isOurs)) return [g];
      const left = hs.filter((h) => !isOurs(h));
      return left.length ? [{ ...g, hooks: left }] : [];
    });
    if (kept.length) hooks[ev] = kept;
  }
  const { hooks: _drop, ...rest } = s;
  return Object.keys(hooks).length ? { ...rest, hooks } : rest;
}

/** Adds EvolveKit hooks idempotently. Pure. */
export function withOurHooks(s: Settings, command: string): Settings {
  const base = withoutOurHooks(s);
  const hooks: Record<string, HookGroup[]> = { ...(base.hooks ?? {}) };
  for (const { event, matcher } of ATTACH_EVENTS) {
    const g: HookGroup = { ...(matcher ? { matcher } : {}), hooks: [{ type: "command", command, timeout: 10 }] };
    hooks[event] = [...(hooks[event] ?? []), g];
  }
  return { ...base, hooks };
}

export function attachClaude(root: string, command: string): AttachState {
  const path = settingsPathFor(root);
  const prior = existsSync(statePath(root))
    ? (JSON.parse(readFileSync(statePath(root), "utf8")) as AttachState)
    : undefined;
  const existed = existsSync(path);
  const dirExisted = existsSync(dirname(path));
  let backup: string | undefined;
  if (existed && !prior) {
    backup = join(root, AGENTLEARN_DIR, "backups", `claude-settings.local.json.${Date.now()}`);
    mkdirSync(dirname(backup), { recursive: true });
    copyFileSync(path, backup);
  }
  mkdirSync(dirname(path), { recursive: true });
  writeAtomic(path, withOurHooks(read(path), command));
  const state: AttachState = {
    settingsPath: path,
    createdFile: prior ? prior.createdFile : !existed,
    createdDir: prior ? !!prior.createdDir : !dirExisted,
    ...(prior?.backup ? { backup: prior.backup } : backup ? { backup } : {}),
    attachedAt: new Date().toISOString(),
    command,
  };
  writeFileSync(statePath(root), JSON.stringify(state, null, 2) + "\n");
  return state;
}

export function detachClaude(root: string): { removedFile: boolean; wasAttached: boolean } {
  const path = settingsPathFor(root);
  const sp = statePath(root);
  const state = existsSync(sp) ? (JSON.parse(readFileSync(sp, "utf8")) as AttachState) : undefined;
  let removedFile = false;
  if (existsSync(path)) {
    const next = withoutOurHooks(read(path));
    if (state?.createdFile && Object.keys(next).length === 0) {
      rmSync(path);
      removedFile = true;
      if (state.createdDir && readdirSync(dirname(path)).length === 0) rmSync(dirname(path), { recursive: true });
    } else {
      writeAtomic(path, next);
    }
  }
  if (state) rmSync(sp);
  return { removedFile, wasAttached: !!state };
}

export function claudeAttachStatus(root: string): { attached: boolean; hookCount: number } {
  const s = read(settingsPathFor(root));
  const n = Object.values(s.hooks ?? {})
    .flatMap((g) => g.flatMap((x) => x.hooks ?? []))
    .filter(isOurs).length;
  return { attached: n > 0, hookCount: n };
}
