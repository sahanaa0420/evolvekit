import { fileURLToPath } from "node:url";
import {
  DEFAULT_TEMPLATES,
  OrgError,
  assertHumanName,
  createOrg,
  deleteOrg,
  dockerStatus,
  bwrapStatus,
  isolationReport,
  isolationSelfTest,
  addTasks,
  loadBoard,
  planBoard,
  readBoardLog,
  resetBoard,
  runBoard,
  collectBranch,
  guardDecision,
  getAgent,
  resumeInfo,
  resumeRun,
  killOrg,
  learnOrg,
  listAgents,
  listApprovals,
  listOrgs,
  loadOrg,
  readAudit,
  removeSandbox,
  listOrgBranches,
  cleanOrgBranches,
  resolveApproval,
  resumeOrg,
  spendOf,
  startAgent,
  stopOrg,
  summarizeOrg,
  superviseAgent,
  validateOrg,
  type ApprovalStatus,
  type CliRef,
  APPROVAL_CLASS_TEAM,
  describeChange,
  configureOrg,
  readCuration,
  readEvolution,
  readMetrics,
  readReviews,
  recordMetric,
  runMetricCommand,
  supervise,
} from "@evolvekit/org";
import { readFileSync } from "node:fs";
import { ORG_TYPES, ROLE_TEMPLATES, type OrgType } from "@evolvekit/policy";
import type { IO } from "./main.js";
import type { Values } from "./commands.js";

const str = (v: Values[string]): string | undefined => (typeof v === "string" ? v : undefined);
const list = (v: Values[string]): string[] | undefined =>
  str(v) !== undefined
    ? str(v)!
        .split(",")
        .map((x) => x.trim())
        .filter(Boolean)
    : undefined;
const numOpt = (v: Values[string], name: string): number | undefined => {
  if (str(v) === undefined) return undefined;
  const n = Number(str(v));
  if (!Number.isFinite(n) || n <= 0) throw new OrgError(`--${name} must be a positive number`);
  return n;
};

export interface OrgCtx {
  positionals: string[];
  values: Values;
  io: IO;
  root: () => string;
}

const USAGE = `Usage: evolve org <command>
  templates [--type T]                     list role templates (25 from agent-org plus marketing roles)
  create <name> --type engineering|marketing|testing|custom [--goal TEXT] [--id ID] [--roles a,b,c]
         [--budget-org USD] [--budget-agent USD] [--network host,host] [--sandbox auto|worktree|copy|empty] [--isolation auto|required|bwrap|seatbelt|none] [--host claude|codex]
         [--approval-wait SECONDS]               hold an approval-needing call this long for a human (default 300; 0 = fail at once)
  list | show <id> | validate <id> | agents <id> | audit <id> [--effect deny|needs-approval|allow] [--limit N]
  start <id> --role ROLE --task TEXT [--wait] [--model M] [--max-budget-usd N]
  stop <id>                                no new agents; running agents finish
  kill <id>                                kill switch: deny every action now and stop all agents
  resume <id>                              clear stop/kill flags
  approvals <id> [--status pending]        the human approval queue
  approve|reject <id> <approval> --by NAME [--note TEXT] [--resume]   --resume also relaunches the agent if it already ended
  resume-run <id> <agent> [--note TEXT] [--wait]   relaunch an ended agent in its sandbox with its context and your decisions
  learn <id> [--role R]                    reflect and forge from this org's sessions only
  clean <id> [--agent A] [--branches [--include-unmerged]] [--dry-run]   remove sandboxes; --branches also deletes merged leftover branches (unmerged only with --include-unmerged) | delete <id> removes the org
  collect <id> --agent A                   bring an isolated agent's git branch home (a fetch; review before merging)
  board <id> [show]                        the task board: tasks, owners, status, handoffs
  board <id> plan "GOAL" [--lead ROLE]     the lead role proposes tasks (validated, then applied)
  board <id> add --file plan.json | JSON   add tasks yourself ({"tasks":[{title,role,instructions,dependsOn}]})
  board <id> run [--concurrency N] [--max-budget-usd N] [--model M]   run ready tasks in dependency order
  board <id> run ... [--task-budget USD]  one TOTAL cap per task across the author, revisions and critic calls
  config <id> [KEY=VALUE ...]              verify.critic.enabled=true verify.critic.rounds=2 curation.enabled=true
                                           supervisor.enabled=true supervisor.metric.name=pass supervisor.metric.source=task_pass_rate
  reviews <id> [--task T] | curation <id> [--class C] | evolution <id>    what the critic, curation and supervisor did
  metric <id> [record VALUE [--task T]]    the supervisor's metric points (record: for source "recorded")
  supervise <id>                           one supervisor pass: detect a plateau, queue a team-change proposal (needs approve)
  board <id> log | clear                   the assignment/handoff log | empty the board
  doctor [--probe]                         bubblewrap / docker / claude availability; --probe attacks a throwaway sandbox`;

const money = (n: number) => `$${n.toFixed(4)}`;

/** What the default sandbox gives the agents, said at creation time (marketing orgs start in an EMPTY directory). */
function sandboxHint(org: { sandbox: { mode: string }; type: string }): string {
  if (org.sandbox.mode === "empty" || (org.sandbox.mode === "auto" && org.type === "marketing"))
    return `\n  note: agents start in an EMPTY working directory (they will not see your project files). Use --sandbox copy to give them a copy of the project.`;
  return "";
}

export async function orgCommand(ctx: OrgCtx): Promise<number> {
  const { io, values } = ctx;
  const [sub, ...rest] = ctx.positionals;
  const json = values["json"] === true;
  const out = io.out;
  const need = (i: number, what: string): string => {
    const v = rest[i];
    if (!v) throw new OrgError(`Missing ${what}.\n\n${USAGE}`);
    return v;
  };
  const cli = (): CliRef => ({
    node: process.execPath,
    bin: io.binPath ?? fileURLToPath(new URL("./bin.js", import.meta.url)),
  });
  switch (sub) {
    case undefined:
    case "help":
      out(USAGE);
      return 0;
    case "templates": {
      const type = str(values["type"]);
      const ts = ROLE_TEMPLATES.filter((t) => !type || t.types.includes(type as OrgType));
      if (json) out(JSON.stringify(ts));
      else {
        for (const t of ts) out(`${t.id.padEnd(28)} ${t.archetype.padEnd(12)} ${t.title}`);
        out(`\nDefaults per type: ${ORG_TYPES.map((x) => `${x}=[${DEFAULT_TEMPLATES[x].join(", ")}]`).join("  ")}`);
      }
      return 0;
    }
    case "guard": {
      // PreToolUse hook: exit 2 blocks. Anything unexpected must also block (fail closed).
      let raw: string;
      try {
        raw = await (io.stdin ?? readAll)();
      } catch {
        io.err("EvolveKit policy denied this action: could not read the hook payload (failing closed)");
        return 2;
      }
      const r = await guardDecision(raw, process.env);
      if (r.message) io.err(r.message);
      return r.exit;
    }
    case "_worker": {
      const root = ctx.root();
      const rec = await superviseAgent(root, need(0, "org"), need(1, "agent"));
      return rec.status === "failed" ? 1 : 0;
    }
    case "doctor": {
      if (values["probe"] === true) {
        const rs = await isolationSelfTest();
        if (json) out(JSON.stringify(rs));
        else for (const r of rs) out(`${r.ok ? "PASS" : "FAIL"}  ${r.name}\n      ${r.detail}`);
        return rs.every((r) => r.ok) ? 0 : 1;
      }
      const d = dockerStatus();
      const bw = bwrapStatus(true);
      const iso = isolationReport(true);
      const claude = (await import("node:child_process")).spawnSync("claude", ["--version"], {
        encoding: "utf8",
        timeout: 15_000,
      });
      const info = {
        docker: d,
        bwrap: bw,
        claude: { available: claude.status === 0, detail: claude.status === 0 ? claude.stdout.trim() : "not found" },
        sandboxes: {
          worktree: "available (needs git)",
          copy: "available",
          empty: "available",
          container: "not implemented (docker/podman); use isolation bwrap",
        },
        isolation: {
          platform: iso.platform,
          selected: iso.best,
          ...(iso.warning ? { warning: iso.warning } : {}),
          seatbelt: iso.seatbelt.available
            ? "available (UNTESTED on real macOS: run `evolve org doctor --probe` to check it holds on this Mac)"
            : `unavailable: ${iso.seatbelt.detail}`,
          bwrap: bw.available
            ? "available: private fs, no network except an allowlisting proxy, hooks served from outside"
            : `unavailable: ${bw.detail}`,
        },
      };
      if (json) out(JSON.stringify(info));
      else {
        out(`bwrap:   ${bw.available ? "yes" : "no"} (${bw.detail})`);
        out(
          `seatbelt: ${iso.seatbelt.available ? "yes" : "no"} (${iso.seatbelt.detail})${iso.seatbelt.available ? " [untested on real macOS: run doctor --probe]" : ""}`,
        );
        out(`isolation \`auto\` would use: ${iso.best}  (platform ${iso.platform})`);
        if (iso.warning) out(`WARNING: ${iso.warning}`);
        out(`docker:  ${d.available ? "yes" : "no"} (${d.detail}) [not used: container mode is not implemented]`);
        out(`claude:  ${info.claude.available ? "yes" : "no"} (${info.claude.detail})`);
        for (const [k, v] of Object.entries(info.sandboxes)) out(`sandbox ${k.padEnd(10)} ${v}`);
      }
      return 0;
    }
    default:
      break;
  }

  const root = ctx.root();
  switch (sub) {
    case "create": {
      const name = need(0, "name");
      const type = str(values["type"]);
      if (!type || !(ORG_TYPES as readonly string[]).includes(type))
        throw new OrgError(`--type must be one of ${ORG_TYPES.join(", ")}`);
      const bo = numOpt(values["budget-org"], "budget-org");
      const ba = numOpt(values["budget-agent"], "budget-agent");
      const net = list(values["network"]);
      const sandbox = str(values["sandbox"]);
      const isolation = str(values["isolation"]) ?? "auto";
      if (!["auto", "required", "bwrap", "seatbelt", "none"].includes(isolation))
        throw new OrgError("--isolation must be auto, required, bwrap, seatbelt or none");
      const aw = str(values["approval-wait"]);
      if (aw !== undefined && (!/^\d+$/.test(aw) || Number(aw) > 900))
        throw new OrgError("--approval-wait must be a whole number of seconds from 0 to 900");
      const host = str(values["host"]) ?? "claude";
      if (host !== "claude" && host !== "codex") throw new OrgError("--host must be claude or codex");
      const roles = list(values["roles"]);
      const org = createOrg(root, {
        name,
        goal: str(values["goal"]) ?? name,
        type: type as OrgType,
        ...(str(values["id"]) ? { id: str(values["id"])! } : {}),
        ...(roles ? { templates: roles } : {}),
        ...(bo || ba ? { budget: { ...(bo ? { orgUsd: bo } : {}), ...(ba ? { agentUsd: ba } : {}) } } : {}),
        ...(net ? { scope: { network: net } } : {}),
        sandbox: { mode: (sandbox ?? "auto") as "auto", isolation: (host === "codex" ? "none" : isolation) as "auto" },
        host,
        ...(aw !== undefined ? { approvals: { waitSeconds: Number(aw) } } : {}),
        ...(str(values["model"]) ? { model: str(values["model"])! } : {}),
      });
      out(
        `Created org ${org.id} (${org.type}) with roles: ${org.roles.map((r) => r.id).join(", ")}\n  .agentlearn/orgs/${org.id}/org.yaml` +
          sandboxHint(org) +
          `\nNext: evolve org start ${org.id} --role ${org.roles[0]?.id ?? "ROLE"} --task "…" --wait   (then: evolve org approvals ${org.id})`,
      );
      return 0;
    }
    case "list": {
      const os = listOrgs(root);
      if (json) out(JSON.stringify(os));
      else if (!os.length) out("No orgs yet. Create one: evolve org create <name> --type engineering");
      for (const o of os)
        out(
          `${o.id.padEnd(24)} ${o.type.padEnd(12)} ${o.state.padEnd(8)} roles=${o.roles} agents=${o.agents.running}/${o.agents.total} spend=${money(o.spend.actualUsd)}/$${o.spend.orgUsd} pending=${o.pendingApprovals}`,
        );
      return 0;
    }
    case "show": {
      const id = need(0, "org id");
      const org = loadOrg(root, id);
      const s = summarizeOrg(root, id);
      if (json) {
        out(JSON.stringify({ summary: s, org }));
        return 0;
      }
      out(
        `${org.name} (${org.id})  type=${org.type}  state=${s.state}  host=${org.host}  model=${org.model}  sandbox=${org.sandbox.mode}  isolation=${org.sandbox.isolation}`,
      );
      out(`goal: ${org.goal}`);
      out(
        `budget: org $${org.budget.orgUsd}, per agent $${org.budget.agentUsd}, max turns ${org.budget.maxTurns}; spent ${money(s.spend.actualUsd)}, reserved ${money(s.spend.reservedUsd)}`,
      );
      out(
        `scope: repos=${org.scope.repos.join(",")} tools=${org.scope.tools.join(",") || "(any the role allows)"} connectors=${org.scope.connectors.join(",") || "-"} network=${org.scope.network.join(",") || "(none)"}`,
      );
      for (const r of org.roles)
        out(
          `role ${r.id.padEnd(26)} tools=${r.policy.tools.allow.join(",") || "-"} write=${r.policy.files.write.allow.join(",") || "-"} approval=${r.policy.approval.join(",") || "-"}`,
        );
      for (const a of listAgents(root, id))
        out(
          `agent ${a.id.padEnd(24)} ${a.status.padEnd(8)} ${a.costUsd !== undefined ? money(a.costUsd) : "-"}  ${a.task.slice(0, 60)}`,
        );
      return 0;
    }
    case "validate": {
      const v = validateOrg(root, need(0, "org id"));
      if (json) out(JSON.stringify({ ok: v.ok, errors: v.errors, warnings: v.warnings }));
      else {
        for (const e of v.errors) out(`✗ ${e}`);
        for (const w of v.warnings) out(`! [${w.role}] ${w.message}`);
        out(v.ok ? `✓ valid${v.warnings.length ? ` (${v.warnings.length} warning(s))` : ""}` : "✗ invalid");
      }
      return v.ok ? 0 : 1;
    }
    case "agents": {
      const as = listAgents(root, need(0, "org id"));
      if (json) out(JSON.stringify(as));
      else
        for (const a of as)
          out(
            `${a.id.padEnd(24)} ${a.role.padEnd(22)} ${a.status.padEnd(8)} ${a.costUsd !== undefined ? money(a.costUsd) : "-"}  ${a.sandbox.mode}  ${a.sandbox.dir}`,
          );
      return 0;
    }
    case "audit": {
      const rows = readAudit(root, need(0, "org id"), {
        limit: Number(str(values["limit"]) ?? 50),
        ...(str(values["effect"]) ? { effect: str(values["effect"])! } : {}),
        ...(str(values["agent"]) ? { agent: str(values["agent"])! } : {}),
      });
      if (json) out(rows.map((r) => JSON.stringify(r)).join("\n"));
      else
        for (const r of rows)
          out(
            `${r.ts.slice(11, 19)} ${r.effect.padEnd(14)} ${r.agent.padEnd(18)} ${r.tool.padEnd(10)} ${r.resource.slice(0, 70)}  — ${r.reason.slice(0, 90)}`,
          );
      return 0;
    }
    case "start": {
      const id = need(0, "org id");
      const role = str(values["role"]);
      const task = str(values["task"]);
      if (!role || !task) throw new OrgError('Usage: evolve org start <id> --role ROLE --task "…" [--wait]');
      const model = str(values["model"]);
      const budget = numOpt(values["max-budget-usd"], "max-budget-usd");
      const rec = await startAgent(root, id, {
        role,
        task,
        cli: cli(),
        wait: values["wait"] === true,
        ...(model ? { model } : {}),
        ...(budget ? { maxBudgetUsd: budget } : {}),
      });
      if (json) out(JSON.stringify(rec));
      else
        out(
          values["wait"] === true
            ? `agent ${rec.id} ${rec.status}  cost ${money(rec.costUsd ?? 0)}  turns ${rec.turns ?? "?"}${rec.isolationWarning ? "\n!! WARNING: " + rec.isolationWarning : ""}\n${rec.summary ?? ""}`
            : `Started agent ${rec.id} (role ${rec.role}, cap ${money(rec.reservedUsd)}, sandbox ${rec.sandbox.mode}${rec.isolation ? " + " + rec.isolation.kind : ""}).${rec.isolationWarning ? "\n!! WARNING: " + rec.isolationWarning : ""}\nWatch: evolve org audit ${id}   Kill: evolve org kill ${id}`,
        );
      return 0;
    }
    case "board": {
      const id = need(0, "org id");
      const act = rest[1] ?? "show";
      const model = str(values["model"]);
      const budget = numOpt(values["max-budget-usd"], "max-budget-usd");
      const hostOpts = { cli: cli(), ...(model ? { model } : {}) };
      if (act === "plan") {
        const goal = rest.slice(2).join(" ").trim();
        if (!goal) throw new OrgError('Usage: evolve org board <id> plan "what to get done" [--lead ROLE]');
        const r = await planBoard(root, id, goal, {
          ...hostOpts,
          ...(str(values["lead"]) ? { lead: str(values["lead"])! } : {}),
          ...(budget ? { maxBudgetUsd: budget } : {}),
        });
        out(
          `Lead ${r.agent.id} (${r.agent.role}) planned ${r.tasks.length} task(s), cost ${money(r.agent.costUsd ?? 0)}:\n` +
            r.tasks
              .map(
                (t) =>
                  `  ${t.id}  ${t.role.padEnd(22)} ${t.title}${t.dependsOn.length ? `  (after ${t.dependsOn.join(", ")})` : ""}`,
              )
              .join("\n") +
            `\nRun them: evolve org board ${id} run`,
        );
        return 0;
      }
      if (act === "add") {
        const f = str(values["file"]);
        const raw = f ? readFileSync(f, "utf8") : rest.slice(2).join(" ");
        let parsed: unknown;
        try {
          parsed = JSON.parse(raw);
        } catch {
          throw new OrgError("board add needs JSON: --file plan.json or inline");
        }
        const made = addTasks(root, id, parsed, "human");
        out(`Added ${made.length} task(s): ${made.map((t) => t.id).join(", ")}`);
        return 0;
      }
      if (act === "run") {
        const r = await runBoard(root, id, {
          ...hostOpts,
          ...(str(values["concurrency"]) ? { concurrency: Number(str(values["concurrency"])) } : {}),
          ...(budget ? { maxBudgetUsd: budget } : {}),
          ...(numOpt(values["task-budget"], "task-budget")
            ? { taskBudgetUsd: numOpt(values["task-budget"], "task-budget")! }
            : {}),
        });
        out(
          `Board run finished: done ${r.done.join(",") || "-"}  failed ${r.failed.join(",") || "-"}  blocked ${r.blocked.join(",") || "-"}${r.halted ? `  (halted: ${r.halted})` : ""}`,
        );
        return r.failed.length || r.blocked.length ? 1 : 0;
      }
      if (act === "clear") {
        resetBoard(root, id);
        out("Board cleared.");
        return 0;
      }
      if (act === "log") {
        for (const e of readBoardLog(root, id))
          out(`${e.ts.slice(11, 19)} ${e.kind.padEnd(8)} ${(e.task ?? "-").padEnd(3)} ${e.by.padEnd(18)} ${e.detail}`);
        return 0;
      }
      if (act !== "show") throw new OrgError(`Unknown board action "${act}".\n\n${USAGE}`);
      const b = loadBoard(root, id);
      if (json) out(JSON.stringify(b));
      else if (!b.tasks.length) out(`The board is empty. Plan it: evolve org board ${id} plan "…"`);
      for (const t of b.tasks)
        out(
          `${t.id}  ${t.status.padEnd(8)} ${t.role.padEnd(22)} ${t.title}${t.dependsOn.length ? `  (after ${t.dependsOn.join(", ")})` : ""}${t.agent ? `  [${t.agent}${t.costUsd !== undefined ? ` ${money(t.costUsd)} ${t.costKind ?? ""}` : ""}]` : ""}${t.branch ? `  branch ${t.branch}` : ""}${t.error ? `  ! ${t.error}` : ""}`,
        );
      return 0;
    }
    case "config": {
      const id = need(0, "org id");
      const sets = rest.slice(1);
      const org = sets.length ? configureOrg(root, id, sets) : loadOrg(root, id);
      if (json) out(JSON.stringify({ verify: org.verify, curation: org.curation, supervisor: org.supervisor }));
      else
        out(
          `critic: ${org.verify.critic.enabled ? `on (${org.verify.critic.rounds} round(s), max ${money(org.verify.critic.maxUsd)}/review${org.verify.critic.model ? `, ${org.verify.critic.model}` : ""})` : "off"}\n` +
            `curation: ${org.curation.enabled ? `on (retrieve ${org.curation.retrieve})` : "off"}\n` +
            `supervisor: ${org.supervisor.enabled ? `on, metric ${org.supervisor.metric ? `${org.supervisor.metric.name} (${org.supervisor.metric.source}, ${org.supervisor.metric.direction})` : "NOT SET"}, window ${org.supervisor.window}, epsilon ${org.supervisor.epsilon}` : "off"}`,
        );
      return 0;
    }
    case "reviews": {
      const id = need(0, "org id");
      const rows = readReviews(root, id).filter((r) => !str(values["task"]) || r.task === str(values["task"]));
      if (json) out(JSON.stringify(rows));
      else if (!rows.length)
        out("No critic reviews yet (enable: evolve org config " + id + " verify.critic.enabled=true).");
      for (const r of rows)
        out(
          `${r.ts.slice(11, 19)} ${r.task} ${r.agent} round ${r.round} ${r.verdict.padEnd(6)} ${money(r.costUsd)}  ${r.issues
            .map((i) => `[${i.severity}] ${i.text}`)
            .join(" | ")
            .slice(0, 200)}${r.error ? `  (${r.error})` : ""}`,
        );
      return 0;
    }
    case "curation": {
      const id = need(0, "org id");
      const rows = readCuration(root, id).filter((r) => !str(values["class"]) || r.class === str(values["class"]));
      if (json) out(JSON.stringify(rows));
      else if (!rows.length) out("Nothing curated yet (enable: evolve org config " + id + " curation.enabled=true).");
      for (const r of rows)
        out(
          `${r.ts.slice(11, 19)} ${r.agent} ${(r.task ?? "-").padEnd(3)} ${r.class.padEnd(11)} ${r.confidence.padEnd(6)} ${r.actionable ? "agent's own" : "not the agent's fault"}  ${r.evidence.join("; ").slice(0, 160)}`,
        );
      return 0;
    }
    case "evolution": {
      const id = need(0, "org id");
      const rows = readEvolution(root, id);
      if (json) out(JSON.stringify(rows));
      else if (!rows.length) out("No supervisor events yet.");
      for (const e of rows) out(`${e.ts.slice(11, 19)} ${e.kind.padEnd(10)} ${e.detail.slice(0, 220)}`);
      return 0;
    }
    case "metric": {
      const id = need(0, "org id");
      if (rest[1] === "record") {
        const v = Number(need(2, "value"));
        if (!Number.isFinite(v)) throw new OrgError("value must be a number");
        const org = loadOrg(root, id);
        if (!org.supervisor.metric) throw new OrgError("set supervisor.metric.name first (evolve org config)");
        const p = recordMetric(root, id, {
          metric: org.supervisor.metric.name,
          value: v,
          ...(str(values["task"]) ? { task: str(values["task"])! } : {}),
          source: "recorded",
        });
        out(`recorded ${p.metric} = ${p.value}`);
        return 0;
      }
      const pts = readMetrics(root, id);
      if (json) out(JSON.stringify(pts));
      else if (!pts.length) out("No metric points yet.");
      for (const p of pts) out(`${p.ts.slice(11, 19)} ${p.metric} ${p.value}  ${p.task ?? ""} ${p.agent ?? ""}`);
      return 0;
    }
    case "supervise": {
      const id = need(0, "org id");
      const org = loadOrg(root, id);
      const m = org.supervisor.metric;
      if (m?.source === "command" && m.command) {
        const v = runMetricCommand(root, m.command);
        if (v !== undefined) recordMetric(root, id, { metric: m.name, value: v, source: "command" });
        else out("The metric command did not print a number; no point recorded.");
      }
      const r = supervise(root, id);
      out(
        `${r.state}: ${r.detail}${(r.applied ?? []).length ? `\nApplied: ${(r.applied ?? []).map(describeChange).join("; ")}` : ""}`,
      );
      return 0;
    }
    case "collect": {
      const id = need(0, "org id");
      const agent = str(values["agent"]);
      if (!agent) throw new OrgError("Usage: evolve org collect <id> --agent A");
      const r = collectBranch(root, loadOrg(root, id), agent);
      out(
        `Branch ${r.branch} is now in this repository at ${r.head.slice(0, 10)}: ${r.ahead} new commit(s). Review it (git log/diff) before merging; treat it as untrusted code.`,
      );
      if (r.uncommitted.length)
        out(
          `  ${r.uncommitted.length} file(s) the agent left uncommitted stay in its sandbox, not on the branch: ${r.uncommitted.slice(0, 8).join(", ")}${r.uncommitted.length > 8 ? ", …" : ""}`,
        );
      return 0;
    }
    case "stop":
    case "resume":
    case "kill": {
      const id = need(0, "org id");
      if (sub === "stop") {
        stopOrg(root, id, str(values["by"]) ?? "cli");
        out(`Org ${id} stopped: running agents finish, no new agents. Undo: evolve org resume ${id}`);
      } else if (sub === "resume") {
        resumeOrg(root, id);
        out(`Org ${id} resumed.`);
      } else {
        const r = killOrg(root, id, str(values["by"]) ?? "cli");
        out(
          `Org ${id} KILLED: every action is denied; stopped ${r.killed.length} agent(s)${r.killed.length ? ` (${r.killed.join(", ")})` : ""}; expired ${r.expiredApprovals} pending approval(s).\nUndo: evolve org resume ${id}`,
        );
      }
      return 0;
    }
    case "approvals": {
      const st = str(values["status"]) as ApprovalStatus | undefined;
      const as = listApprovals(root, need(0, "org id"), st);
      if (json) out(JSON.stringify(as));
      else if (!as.length) out("No approvals.");
      for (const a of as)
        out(
          `${a.id}  ${a.status.padEnd(9)} ${a.approvalClass.padEnd(8)} ${a.agent}  ${a.tool}: ${a.resource.slice(0, 80)}${a.resolvedBy ? `  (by ${a.resolvedBy})` : ""}`,
        );
      return 0;
    }
    case "approve":
    case "reject": {
      const id = need(0, "org id");
      const aid = need(1, "approval id");
      const by = assertHumanName(str(values["by"]));
      const a = resolveApproval(root, id, aid, sub, by, str(values["note"]));
      if (a.approvalClass === APPROVAL_CLASS_TEAM) {
        const r = supervise(root, id);
        out(
          `${a.id}: ${a.status} by ${by}\n` +
            (sub === "approve"
              ? (r.applied ?? []).length
                ? `Applied: ${(r.applied ?? []).map(describeChange).join("; ")}`
                : "The proposal was approved but not applied (it failed re-verification; see: evolve org evolution " +
                  id +
                  ")."
              : "The proposal was rejected and will not be proposed again."),
        );
        return 0;
      }
      const ag = getAgent(root, id, a.agent);
      const live = ag && (ag.status === "running" || ag.status === "starting");
      out(
        `${a.id}: ${a.status} by ${by}` +
          (sub === "approve"
            ? live
              ? `\n${a.agent} is still running: a call it is holding is released now; otherwise its next matching action is allowed once.`
              : `\n${a.agent} has ended (${ag?.status ?? "unknown"}). The action is allowed once for the role, but nothing runs it until the agent is resumed:\n  evolve org resume-run ${id} ${a.agent}`
            : ""),
      );
      if (sub === "approve" && values["resume"] === true && ag && !live) {
        const rec = await resumeRun(root, id, a.agent, {
          cli: cli(),
          ...(str(values["note"]) ? { note: str(values["note"])! } : {}),
        });
        out(`Resumed as ${rec.id} (cap ${money(rec.reservedUsd)}). Watch: evolve org audit ${id}`);
      }
      return 0;
    }
    case "resume-run": {
      const id = need(0, "org id");
      const agent = need(1, "agent id");
      const wait = values["wait"] === true;
      const model = str(values["model"]);
      const budget = numOpt(values["max-budget-usd"], "max-budget-usd");
      const info = resumeInfo(root, id, agent);
      if (!info.canResume) throw new OrgError(`Cannot resume ${agent}: ${info.reason}`);
      const rec = await resumeRun(root, id, agent, {
        cli: cli(),
        wait,
        ...(str(values["note"]) ? { note: str(values["note"])! } : {}),
        ...(model ? { model } : {}),
        ...(budget ? { maxBudgetUsd: budget } : {}),
      });
      if (json) out(JSON.stringify(rec));
      else
        out(
          wait
            ? `agent ${rec.id} (resumes ${agent}) ${rec.status}  cost ${money(rec.costUsd ?? 0)}  turns ${rec.turns ?? "?"}\n${rec.summary ?? ""}`
            : `Resumed ${agent} as ${rec.id} (cap ${money(rec.reservedUsd)}). ${info.reason}\nWatch: evolve org audit ${id}   Trace: evolve ui → Traces`,
        );
      return 0;
    }
    case "learn": {
      const r = await learnOrg(root, need(0, "org id"), str(values["role"]));
      if (json) out(JSON.stringify(r));
      else {
        out(
          `org learning: ${r.sessions} session(s), ${r.events} event(s) → ${r.lessonsTotal} lesson(s) (${r.lessonsCreated} new)`,
        );
        for (const e of r.skills) out(`  ${e.action.padEnd(16)} ${e.name}`);
        out(
          "Artifacts are tagged with this org and never reach project-level reflect, forge, reuse or export (except `export --org`).",
        );
      }
      return 0;
    }
    case "clean": {
      const id = need(0, "org id");
      const org = loadOrg(root, id);
      const only = str(values["agent"]);
      const busy = listAgents(root, id).filter((a) => a.status === "running" || a.status === "starting");
      const targets = listAgents(root, id).filter(
        (a) => (!only || a.id === only) && a.status !== "running" && a.status !== "starting",
      );
      for (const a of targets) removeSandbox(root, org, a.id);
      if (!values["branches"]) {
        const left = listOrgBranches(root, org);
        out(
          `Removed ${targets.length} sandbox(es). ${left.length ? `${left.length} branch(es) evolvekit/org/${id}/* are kept for review; add --branches to delete the merged ones (and --include-unmerged for the rest).` : "No leftover branches."}`,
        );
        return 0;
      }
      const r = cleanOrgBranches(root, org, {
        includeUnmerged: values["include-unmerged"] === true,
        busyAgents: busy.map((a) => a.id),
        dryRun: values["dry-run"] === true,
      });
      out(
        `Removed ${targets.length} sandbox(es). ${values["dry-run"] ? "Would delete" : "Deleted"} ${r.deleted.length} branch(es)${r.deleted.length ? ": " + r.deleted.join(", ") : ""}.`,
      );
      for (const k of r.kept) out(`  kept ${k.name}: ${k.reason}`);
      return 0;
    }
    case "delete": {
      deleteOrg(root, need(0, "org id"));
      out("Org deleted (its sandboxes and audit log are gone; git branches were not touched).");
      return 0;
    }
    case "spend": {
      out(JSON.stringify(spendOf(root, need(0, "org id"))));
      return 0;
    }
    default:
      throw new OrgError(`Unknown org command "${sub}".\n\n${USAGE}`);
  }
}

async function readAll(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const c of process.stdin) chunks.push(c as Buffer);
  return Buffer.concat(chunks).toString("utf8");
}

export { OrgError };
