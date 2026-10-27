import { existsSync, mkdirSync, readdirSync } from "node:fs";
import { basename, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { SKILL_NAME_RE } from "@evolvekit/protocol";
import { listSkills } from "@evolvekit/store";
import { loadSuite } from "@evolvekit/evaluate";

export class ActionError extends Error {
  constructor(
    message: string,
    readonly status = 400,
  ) {
    super(message);
  }
}

type Body = Record<string, unknown>;
const s = (v: unknown): string | undefined => (typeof v === "string" ? v : undefined);

/** Names that must never be accepted as the "human" behind a review/trust decision. */
const NOT_HUMAN = new Set([
  "ui",
  "auto",
  "automatic",
  "bot",
  "system",
  "gate",
  "evolvekit",
  "evolve",
  "agent",
  "claude",
  "codex",
  "grok bot",
  "grok-bot",
]);

export const EXAMPLES_DIR = fileURLToPath(new URL("../assets/examples/", import.meta.url));

export function listSuites(root: string): { id: string; label: string; path: string; tasks: number | null }[] {
  const out: { id: string; label: string; path: string; tasks: number | null }[] = [];
  const add = (prefix: string, d: string) => {
    if (!existsSync(d)) return;
    for (const f of readdirSync(d)
      .filter((x) => x.endsWith(".json"))
      .sort()) {
      const p = join(d, f);
      let tasks: number | null = null;
      let name = f;
      try {
        const su = loadSuite(p);
        tasks = su.tasks.length;
        name = su.name;
      } catch {
        /* unreadable suite: still listed so the user sees why */
      }
      out.push({
        id: `${prefix}:${f}`,
        label: `${name} (${prefix === "example" ? "bundled example" : "this project"})`,
        path: p,
        tasks,
      });
    }
  };
  add("project", join(root, ".agentlearn", "suites"));
  add("example", EXAMPLES_DIR);
  return out;
}

export function resolveSuite(root: string, ref: string): string {
  const hit = listSuites(root).find((x) => x.id === ref);
  if (hit) return hit.path;
  const p = isAbsolute(ref) ? ref : resolve(root, ref);
  if (!existsSync(p)) throw new ActionError(`Suite not found: ${ref}`);
  return p;
}

/** Deliberately rough, and labelled as such in the UI: real spend is reported by the CLI after the run. */
export function estimateEval(root: string, suiteRef: string, trials: number, model: string) {
  const suite = loadSuite(resolveSuite(root, suiteRef));
  const runs = suite.tasks.length * trials * 2;
  const perRun = /haiku/i.test(model) ? 0.011 : 0.06;
  return {
    suite: suite.name,
    tasks: suite.tasks.length,
    trials,
    runs,
    perRunUsd: perRun,
    estimateUsd: Math.round(runs * perRun * 100) / 100,
  };
}

const int = (v: unknown, lo: number, hi: number, dflt: number): number => {
  if (v === undefined) return dflt;
  const n = Number(v);
  if (!Number.isInteger(n) || n < lo || n > hi) throw new ActionError(`Expected an integer between ${lo} and ${hi}.`);
  return n;
};

function skillName(root: string, v: unknown): string {
  const name = s(v);
  if (!name || !SKILL_NAME_RE.test(name)) throw new ActionError("Choose a skill.");
  if (!listSkills(root).some((x) => x.skill.name === name)) throw new ActionError(`No skill "${name}".`, 404);
  return name;
}
const provider = (v: unknown): string[] => {
  if (v === undefined || v === "" || v === "heuristic") return [];
  if (v !== "mock" && v !== "claude" && v !== "openai")
    throw new ActionError("provider must be mock, claude or openai.");
  return ["--provider", v];
};
const host = (v: unknown): "claude" | "codex" => {
  if (v !== "claude" && v !== "codex") throw new ActionError("host must be claude or codex.");
  return v;
};

export interface ActionPlan {
  args: string[];
}

/** Maps a validated UI action to an `evolve` argv. Anything not listed here cannot be run from the UI. */
export function planAction(root: string, name: string, b: Body, now = new Date()): ActionPlan {
  switch (name) {
    case "init":
      return { args: ["init"] };
    case "attach":
      return { args: ["attach", host(b["host"])] };
    case "detach":
      return { args: ["detach", host(b["host"])] };
    case "reflect":
      return { args: ["reflect", ...provider(b["provider"]), ...(b["verify"] === true ? ["--verify"] : [])] };
    case "forge":
      return { args: ["forge", ...provider(b["provider"])] };
    case "promote":
      return { args: ["promote", skillName(root, b["skill"])] };
    case "eval": {
      const skill = skillName(root, b["skill"]);
      const suiteRef = s(b["suite"]);
      if (!suiteRef) throw new ActionError("Choose an evaluation suite.");
      const model = s(b["model"]) || "haiku";
      if (!/^[A-Za-z0-9._:-]{1,64}$/.test(model)) throw new ActionError("Invalid model name.");
      const trials = int(b["trials"], 1, 30, 5);
      const est = estimateEval(root, suiteRef, trials, model);
      if (b["confirmCost"] !== true || b["confirmedEstimateUsd"] !== est.estimateUsd)
        throw new ActionError(
          `This runs ${est.runs} real agent trials (rough estimate $${est.estimateUsd.toFixed(2)}). Confirm the cost to proceed.`,
          428,
        );
      const budget = Number(b["maxBudgetUsd"] ?? 0.5);
      if (!(budget > 0 && budget <= 5)) throw new ActionError("maxBudgetUsd must be between 0 and 5 (per trial).");
      return {
        args: [
          "eval",
          skill,
          "--suite",
          resolveSuite(root, suiteRef),
          "--runner",
          "claude",
          "--model",
          model,
          "--trials",
          String(trials),
          "--concurrency",
          String(int(b["concurrency"], 1, 8, 2)),
          "--max-budget-usd",
          String(budget),
        ],
      };
    }
    case "review":
    case "trust": {
      const skill = skillName(root, b["skill"]);
      const by = (s(b["by"]) ?? "").trim();
      if (b["confirm"] !== true)
        throw new ActionError("Tick the confirmation: this records you as the human decision-maker.", 428);
      if (
        by.length < 2 ||
        by.length > 80 ||
        [...by].some((c) => c.charCodeAt(0) < 32) ||
        NOT_HUMAN.has(by.toLowerCase())
      )
        throw new ActionError(
          "Type your own name (at least 2 characters). Review and trust are human decisions and are never automatic.",
          422,
        );
      const note = (s(b["note"]) ?? "").trim().slice(0, 500);
      return { args: [name, skill, "--by", by, ...(note ? ["--note", note] : [])] };
    }
    case "install": {
      const names = Array.isArray(b["skills"]) ? b["skills"].map((x) => skillName(root, x)) : [];
      return { args: ["reuse", "install", ...names] };
    }
    case "uninstall":
      return { args: ["reuse", "uninstall"] };
    case "inject": {
      if (b["mode"] !== "on" && b["mode"] !== "off") throw new ActionError("mode must be on or off.");
      return { args: ["reuse", "inject", b["mode"]] };
    }
    case "export": {
      const aud = s(b["audience"]) ?? "self";
      if (aud !== "self" && aud !== "team" && aud !== "public")
        throw new ActionError("audience must be self, team or public.");
      const stamp = now.toISOString().replace(/[:.]/g, "-");
      const dir = join(root, ".agentlearn", "exports");
      mkdirSync(dir, { recursive: true });
      return { args: ["export", "--audience", aud, "--out", join(dir, `${aud}-${stamp}.agentlearn.json`)] };
    }
    default:
      throw new ActionError(`Unknown action "${name}".`, 404);
  }
}

export const safeFile = (f: string): boolean => basename(f) === f && /^[A-Za-z0-9._-]+\.agentlearn\.json$/.test(f);
