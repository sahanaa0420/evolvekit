import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { homedir } from "node:os";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import {
  AGENTLEARN_DIR,
  Manifest,
  SCHEMA_VERSION,
  decayedConfidence,
  isCompatibleSchemaVersion,
} from "@evolvekit/protocol";
import { sessionIdFor, type TrajectoryEvent } from "@evolvekit/trajectory";
import { Store, findRoot, initAgentLearn } from "@evolvekit/store";
import { Observer, parseConversations, toObservations } from "@evolvekit/observer";
import {
  attachClaude,
  claudeAttachStatus,
  detachClaude,
  hookCommand,
  isClaudeHookPayload,
  mapClaudeHook,
} from "@evolvekit/adapter-claude";
import {
  attachCodex,
  codexAttachStatus,
  detachCodex,
  hookCommand as codexHookCommand,
  isCodexHookPayload,
  mapCodexHook,
} from "@evolvekit/adapter-codex";
import { reflect, refineWithModel, verifyCorrections } from "@evolvekit/reflex";
import { createProvider } from "@evolvekit/providers";
import { buildInjection, sessionStartOutput } from "@evolvekit/reuse";
import { learnCommand } from "./commands.js";
import { serveMcp } from "./mcp.js";
import { DemoError, buildDemo, demoReport } from "./demo.js";
import { OrgError, orgCommand } from "./org.js";
import { projectEvents } from "@evolvekit/org";

export const VERSION = "0.3.3";

export interface IO {
  out: (s: string) => void;
  err: (s: string) => void;
  cwd: string;
  stdin?: () => Promise<string>;
  /** Absolute path of the CLI entrypoint used when installing hooks. */
  binPath?: string;
}

const HELP = `evolve ${VERSION} — EvolveKit: portable, local-first agent learning

Usage: evolve <command> [options]

  demo [--dir D] [--no-ui]  a ready-made project with a real promoted skill, then the dashboard (no model, no cost)
  init                     create .agentlearn/ in the current project
  status                   counts, attachment state
  trajectories [--limit N] list recorded sessions
  inspect <session|last>   show a session timeline (--json for raw events)
  doctor                   check installation and data integrity
  attach claude|codex      install project-local host hooks (reversible)
  detach claude|codex      remove EvolveKit hooks, restore prior state
  reflect [--provider mock|claude|openai] [--verify]
                           derive candidate lessons from trajectories
  lessons [--json]         list lessons
  forge [--provider P]     lessons → candidate skills (safety-linted)
  skills [--json]          list skills with status/trust
  eval <skill> --suite F   A/B evaluate a skill with real agent runs (gate/v3); refuses to spend without --yes
                           [--trials N] [--model M] [--max-budget-usd B per session] [--concurrency N] [--seed S]
                           --plan [--baseline-rate P] [--effect D]: statistical power and cost, runs nothing
                           --check-suite: run each task's check on the untouched files (must fail; no agent, no model)
  evaluations [--json]     list evaluations with their verdicts
  promote <skill>          apply the latest evaluation verdict (candidate → validated)
  review|trust <skill> --by NAME   human-only: validated → reviewed → trusted
  demote <skill> | decay   demote a skill / demote decayed skills
  history                  promotion audit log
  reuse install|uninstall|status [--host claude|agents]   validated skills → .claude/skills and .agents/skills
  reuse inject on|off      one-line reminder of validated skills at Claude Code session start
  share <id|skill> --privacy private|team|public
  export [--audience self|team|public] [--org ID] [--out F]   write a .agentlearn bundle (org-tagged items only with --org)
  import <bundle> [--from NAME] [--dry-run]        import as untrusted candidates
  org <command>            governed agent orgs: roles as default-deny policies, sandboxes, budgets, approvals
                           (templates|create|list|show|validate|start|stop|kill|resume|resume-run|approvals|approve|reject|audit|learn|collect|clean|board|doctor; see: evolve org)
  trace list [--json] | export <org/agent|session-id> [--format json|html] [--out F]   per-run traces, redacted
  ui [--port 8770] [--project DIR]...   local web dashboard on 127.0.0.1 (auto-detects .agentlearn from here)
  mcp [--project DIR]      MCP server (stdio): any MCP client can recall this project's validated skills
  ingest <file>… [--host N] import transcripts from any agent framework (OpenAI chat/responses, Anthropic messages)
  reindex                  rebuild SQLite index from JSONL
  hook claude|codex        (internal) read one hook payload from stdin
`;

function requireRoot(io: IO): string {
  const r = findRoot(io.cwd);
  if (!r) throw new UsageError(`No ${AGENTLEARN_DIR}/ found from ${io.cwd}. Run \`evolve init\`.`);
  return r;
}

/** Starts the local dashboard and blocks until Ctrl-C. */
async function dashboard(io: IO, port: unknown, projects: string[], cwd: string | undefined): Promise<void> {
  const portArg = typeof port === "string" ? Number(port) : 8770;
  if (!Number.isInteger(portArg) || portArg < 0 || portArg > 65535) throw new UsageError("--port must be 0-65535.");
  const { startUi } = await import("@evolvekit/ui");
  let ui;
  try {
    ui = await startUi({
      cliPath: io.binPath ?? fileURLToPath(new URL("./bin.js", import.meta.url)),
      port: portArg,
      projects,
      ...(cwd ? { cwd } : {}),
    });
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    throw new UsageError(
      code === "EADDRINUSE"
        ? `Port ${portArg} is in use. Try --port ${portArg + 1}`
        : `Could not start the UI: ${(e as Error).message}`,
    );
  }
  io.out(`EvolveKit UI → ${ui.url}  (local only, 127.0.0.1; Ctrl-C to stop)`);
  for (const p of ui.projects.list())
    io.out(`  project: ${p.root}${p.initialized ? "" : "  (not set up yet — onboarding in the UI)"}`);
  await new Promise<void>((done) => {
    process.once("SIGINT", done);
    process.once("SIGTERM", done);
  });
  await ui.close();
}

class UsageError extends Error {}

function summarize(e: TrajectoryEvent): string {
  const d = e.data as Record<string, unknown>;
  const one = (s: unknown, n = 90) => {
    const t = (typeof s === "string" ? s : (JSON.stringify(s) ?? "")).replace(/\s+/g, " ");
    return t.length > n ? t.slice(0, n - 1) + "…" : t;
  };
  switch (e.type) {
    case "user.prompt":
      return one(d["text"]);
    case "tool.call": {
      const input = d["input"] as Record<string, unknown> | undefined;
      return `${String(d["toolName"])} ${one(input?.["command"] ?? input?.["file_path"] ?? input?.["pattern"] ?? input ?? "", 80)}`;
    }
    case "tool.result":
      return `${String(d["toolName"])} ${d["ok"] ? "ok" : "FAILED"}${d["exitCode"] !== undefined ? ` exit=${String(d["exitCode"])}` : ""}${d["ok"] ? "" : " " + one(d["error"], 70)}`;
    case "agent.stop":
    case "subagent.stop":
      return one(d["lastMessage"] ?? "");
    case "session.start":
    case "session.end":
      return String(d["reason"] ?? "");
    default:
      return one(d["message"] ?? d["raw"] ?? "");
  }
}

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const c of process.stdin) chunks.push(c as Buffer);
  return Buffer.concat(chunks).toString("utf8");
}

/** Hook entrypoint. Prints nothing to stdout (the host may inject it into context) except the opt-in SessionStart injection; never fails the host. */
async function hookHost(
  io: IO,
  isPayload: (x: unknown) => x is { cwd?: string },
  map: (p: never) => ReturnType<typeof mapClaudeHook>,
  /** Claude only: on SessionStart, add validated learned guidance to the agent's context (opt-in, see `evolve reuse inject`). */
  inject = false,
): Promise<number> {
  let root: string | undefined;
  try {
    const raw = await (io.stdin ?? readStdin)();
    const payload: unknown = JSON.parse(raw);
    if (!isPayload(payload)) return 0;
    // Org agents run in a sandbox below .agentlearn/; the runner names the project root explicitly.
    const pinned = process.env["EVOLVEKIT_ROOT"];
    root =
      pinned && existsSync(join(pinned, AGENTLEARN_DIR, "manifest.json")) ? pinned : findRoot(payload.cwd ?? io.cwd);
    if (!root) return 0;
    const obs = map(payload as never);
    if (!obs) return 0;
    const store = Store.open(root);
    try {
      new Observer(store).observe(obs);
    } finally {
      store.close();
    }
    if (inject && obs.hostEvent === "SessionStart") {
      const text = buildInjection(root);
      if (text) io.out(sessionStartOutput(text));
    }
  } catch (err) {
    if (root) {
      try {
        const s = Store.open(root);
        s.log("hook-errors", String(err));
        s.close();
      } catch {
        /* ignore */
      }
    }
  }
  return 0;
}

export async function main(argv: string[], io: IO): Promise<number> {
  const [cmd, ...rest] = argv;
  const { values, positionals } = parseArgs({
    args: rest,
    allowPositionals: true,
    strict: false,
    options: {
      json: { type: "boolean" },
      limit: { type: "string" },
      provider: { type: "string" },
      name: { type: "string" },
      suite: { type: "string" },
      trials: { type: "string" },
      runner: { type: "string" },
      model: { type: "string" },
      concurrency: { type: "string" },
      seed: { type: "string" },
      "max-budget-usd": { type: "string" },
      "task-budget": { type: "string" },
      class: { type: "string" },
      by: { type: "string" },
      note: { type: "string" },
      reason: { type: "string" },
      out: { type: "string" },
      format: { type: "string" },
      audience: { type: "string" },
      from: { type: "string" },
      privacy: { type: "string" },
      evaluation: { type: "string" },
      "min-weight": { type: "string" },
      "dry-run": { type: "boolean" },
      "include-candidates": { type: "boolean" },
      verify: { type: "boolean" },
      branches: { type: "boolean" },
      "include-unmerged": { type: "boolean" },
      port: { type: "string" },
      dir: { type: "string" },
      "no-ui": { type: "boolean" },
      project: { type: "string", multiple: true },
      org: { type: "string" },
      type: { type: "string" },
      goal: { type: "string" },
      id: { type: "string" },
      roles: { type: "string" },
      role: { type: "string" },
      task: { type: "string" },
      agent: { type: "string" },
      status: { type: "string" },
      effect: { type: "string" },
      plan: { type: "boolean" },
      "check-suite": { type: "boolean" },
      yes: { type: "boolean" },
      "baseline-rate": { type: "string" },
      "cost-per-run": { type: "string" },
      network: { type: "string" },
      sandbox: { type: "string" },
      isolation: { type: "string" },
      "approval-wait": { type: "string" },
      resume: { type: "boolean" },
      host: { type: "string" },
      lead: { type: "string" },
      file: { type: "string" },
      probe: { type: "boolean" },
      "budget-org": { type: "string" },
      "budget-agent": { type: "string" },
      wait: { type: "boolean" },
    },
  });
  const json = values.json === true;
  if (values.help === true || values.h === true) {
    io.out(HELP);
    return 0;
  }
  try {
    switch (cmd) {
      case undefined:
      case "help":
      case "--help":
      case "-h":
        io.out(HELP);
        return 0;
      case "--version":
      case "version":
        io.out(VERSION);
        return 0;
      case "init": {
        const r = initAgentLearn(io.cwd, typeof values.name === "string" ? values.name : undefined);
        io.out(
          r.created
            ? `Initialized ${join(r.root, AGENTLEARN_DIR)} (schema ${SCHEMA_VERSION})`
            : `Already initialized: ${join(r.root, AGENTLEARN_DIR)}`,
        );
        return 0;
      }
      case "status": {
        const root = requireRoot(io);
        const s = Store.open(root);
        const c = s.counts();
        const a = claudeAttachStatus(root);
        const cx = codexAttachStatus(root);
        s.close();
        if (json) io.out(JSON.stringify({ root, schemaVersion: SCHEMA_VERSION, ...c, claude: a, codex: cx }));
        else
          io.out(
            [
              `root:        ${root}`,
              `schema:      ${SCHEMA_VERSION}`,
              `sessions:    ${c.sessions}`,
              `events:      ${c.events}`,
              `lessons:     ${c.lessons}`,
              `claude:      ${a.attached ? `attached (${a.hookCount} hooks)` : "not attached"}`,
              `codex:       ${cx.attached ? `attached (${cx.hookCount} hooks)` : "not attached"}`,
            ].join("\n"),
          );
        return 0;
      }
      case "trajectories": {
        const s = Store.open(requireRoot(io));
        const rows = s.sessions(Number(values.limit ?? 20));
        s.close();
        if (json) {
          io.out(JSON.stringify(rows));
          return 0;
        }
        if (!rows.length) io.out("No trajectories recorded yet.");
        for (const r of rows)
          io.out(
            `${r.id}  ${r.host}  ${r.started_at}  events=${r.event_count} failures=${r.failures}${r.ended_at ? "" : "  (open)"}`,
          );
        return 0;
      }
      case "inspect": {
        const s = Store.open(requireRoot(io));
        const ref = positionals[0] ?? "last";
        const id = s.resolveSession(ref);
        if (!id) {
          const none = s.sessions(1).length === 0;
          s.close();
          if (none) {
            io.out(
              "No sessions recorded yet. Run `evolve attach claude`, then use `claude` in this project (or `evolve ingest <transcript>`).",
            );
            return 0;
          }
          throw new UsageError(`No unique session matches "${ref}".`);
        }
        const evs = s.events(id);
        s.close();
        if (json) {
          io.out(evs.map((e) => JSON.stringify(e)).join("\n"));
          return 0;
        }
        io.out(`session ${id}  host=${evs[0]?.host.name ?? "?"}  events=${evs.length}`);
        for (const e of evs) {
          const red = e.redactions.length
            ? `  [redacted: ${e.redactions.map((r) => `${r.rule}×${r.count}`).join(",")}]`
            : "";
          io.out(`${String(e.seq).padStart(4)}  ${e.ts.slice(11, 23)}  ${e.type.padEnd(14)} ${summarize(e)}${red}`);
        }
        return 0;
      }
      case "doctor":
        return doctor(io, json);
      case "attach":
      case "detach": {
        const host = positionals[0];
        if (host !== "claude" && host !== "codex")
          throw new UsageError(`Supported hosts: claude, codex. Usage: evolve ${cmd} <claude|codex>`);
        const root = requireRoot(io);
        if (cmd === "detach") {
          const r = host === "claude" ? detachClaude(root) : detachCodex(root);
          io.out(
            r.wasAttached
              ? `Detached ${host} hooks${r.removedFile ? " (removed the config file we created)" : ""}.`
              : "Nothing to detach (hooks removed if any were found).",
          );
          return 0;
        }
        const bin = io.binPath ?? fileURLToPath(new URL("./bin.js", import.meta.url));
        if (host === "claude") {
          const st = attachClaude(root, hookCommand(process.execPath, bin));
          io.out(`Attached Claude Code hooks → ${st.settingsPath}\nUndo with: evolve detach claude`);
        } else {
          const st = attachCodex(root, codexHookCommand(process.execPath, bin));
          io.out(
            `Attached Codex hooks → ${st.settingsPath}\nCodex only runs project hooks you have trusted: review and trust them in Codex (/hooks).\nUndo with: evolve detach codex`,
          );
        }
        return 0;
      }
      case "hook":
        if (positionals[0] === "claude") return hookHost(io, isClaudeHookPayload, mapClaudeHook, true);
        if (positionals[0] === "codex") return hookHost(io, isCodexHookPayload, mapCodexHook);
        return 0;
      case "reflect": {
        const s = Store.open(requireRoot(io));
        try {
          const evs = projectEvents(requireRoot(io), s);
          const r = reflect(evs); // org sessions are excluded: org learning stays in the org
          let lessons = r.lessons;
          /** Corrections the model said are not corrections: stored as rejected so they are never sent again. */
          let rejected: typeof lessons = [];
          const pname = typeof values.provider === "string" ? values.provider : undefined;
          if (pname || values.verify === true) {
            let provider;
            try {
              provider = createProvider(pname ?? "claude");
            } catch (e) {
              throw new UsageError(e instanceof Error ? e.message : String(e));
            }
            // Only lessons not seen before go to the model (rejected ones are stored too), once per fingerprint:
            // re-running reflect never pays twice.
            const say = json ? io.err : io.out;
            const known = new Set(s.lessons().map((l) => l.fingerprint));
            let fresh = lessons.filter((l) => !known.has(l.fingerprint));
            const old = lessons.filter((l) => known.has(l.fingerprint));
            const once = (ls: typeof fresh) => [...new Map(ls.map((l) => [l.fingerprint, l])).values()];
            const corrections = once(fresh).filter((l) => l.provenance.source.includes("user-correction")).length;
            const calls = (values.verify === true ? corrections : 0) + (pname ? once(fresh).length : 0);
            say(`Model calls planned: ${calls} (${provider.name}); only lessons not seen before are sent.`);
            const failed = (errors: string[], what: string) => {
              if (errors.length)
                say(`  ${errors.length} ${what} call(s) failed (${errors[0]}); those lessons were kept unchanged.`);
            };
            if (values.verify === true) {
              const v = await verifyCorrections(once(fresh), provider);
              const no = new Set(v.dropped.map((l) => l.fingerprint));
              const source = new Map(v.kept.map((l) => [l.fingerprint, l.provenance.source]));
              rejected = fresh
                .filter((l) => no.has(l.fingerprint))
                .map((l) => ({
                  ...l,
                  validation: {
                    ...l.validation,
                    status: "rejected" as const,
                    notes: `not a correction (${provider.name})`,
                  },
                }));
              fresh = fresh
                .filter((l) => !no.has(l.fingerprint))
                .map((l) => ({
                  ...l,
                  provenance: { ...l.provenance, source: source.get(l.fingerprint) ?? l.provenance.source },
                }));
              say(`Correction verification (${provider.name}): kept ${v.kept.length}, dropped ${v.dropped.length}`);
              failed(v.errors, "verification");
            }
            if (pname) {
              const r = await refineWithModel(once(fresh), provider);
              // The refined copy (suggestion + provenance tag) applies to every lesson with that fingerprint.
              const refined = new Map(r.lessons.map((l) => [l.fingerprint, l]));
              fresh = fresh.map((l) => {
                const x = refined.get(l.fingerprint);
                return x
                  ? {
                      ...l,
                      ...(x.suggestion ? { suggestion: x.suggestion } : {}),
                      provenance: { ...l.provenance, source: x.provenance.source },
                    }
                  : l;
              });
              failed(r.errors, "refinement");
            }
            lessons = [...old, ...fresh];
          }
          let created = 0;
          for (const l of lessons) if (s.upsertLesson(l).created) created++;
          for (const l of rejected) s.upsertLesson(l);
          if (json) io.out(JSON.stringify({ ...r.byHeuristic, created, total: lessons.length }));
          else
            io.out(
              `Reflected over ${evs.length} events: ${lessons.length} candidate lesson(s), ${created} new.\n` +
                Object.entries(r.byHeuristic)
                  .map(([k, v]) => `  ${k}: ${v}`)
                  .join("\n"),
            );
          return 0;
        } finally {
          s.close();
        }
      }
      case "lessons": {
        const s = Store.open(requireRoot(io));
        const ls = s.lessons();
        s.close();
        if (json) {
          io.out(JSON.stringify(ls, null, 2));
          return 0;
        }
        if (!ls.length) io.out("No lessons yet. Run `evolve reflect`.");
        for (const l of ls)
          io.out(
            `${l.id}  [${l.validation.status}] conf=${l.confidence.toFixed(2)} (eff ${decayedConfidence(l).toFixed(2)})  ${l.title}\n    source=${l.provenance.source} scope=${l.scope.level}${l.org ? ` org=${l.org.id}/${l.org.role}` : ""} evidence=${l.provenance.evidence.join(",")}`,
          );
        return 0;
      }
      case "demo": {
        // Default: a per-user folder (not the shared /tmp, where another local user could plant the path).
        const home = process.env["EVOLVEKIT_HOME"] ?? join(homedir(), ".evolvekit");
        const dir = resolve(io.cwd, typeof values.dir === "string" ? values.dir : join(home, "demo"));
        let d;
        try {
          d = await buildDemo(dir, home);
        } catch (e) {
          if (e instanceof DemoError) throw new UsageError(e.message);
          throw e;
        }
        for (const l of demoReport(d)) io.out(l);
        io.out("Try next:");
        io.out(`  cd ${dir} && evolve skills && evolve evaluations`);
        io.out(`  evolve mcp --project ${dir}      # serve the validated skill to any MCP client`);
        io.out("  cd <your project> && evolve init && evolve attach claude   # start learning for real");
        if (values["no-ui"] === true) return 0;
        await dashboard(io, values.port, [dir], dir);
        return 0;
      }
      case "mcp": {
        // stdout carries only JSON-RPC: every message here goes to stderr.
        const p0 = Array.isArray(values.project) ? values.project[0] : undefined;
        const proj = typeof p0 === "string" ? p0 : undefined;
        const root = findRoot(proj ? resolve(io.cwd, proj) : io.cwd);
        if (!root)
          throw new UsageError(`No ${AGENTLEARN_DIR}/ found from ${proj ?? io.cwd}. Run \`evolve init\` there.`);
        io.err(`evolvekit MCP server for ${root} (stdio)`);
        await serveMcp({ root, version: VERSION }, process.stdin, process.stdout);
        return 0;
      }
      case "ingest": {
        if (!positionals.length) throw new UsageError("Usage: evolve ingest <file.json|file.jsonl>… [--host NAME]");
        const host = typeof values.host === "string" ? values.host : "agent";
        const s = Store.open(requireRoot(io));
        let convs = 0;
        let events = 0;
        let dup = 0;
        try {
          for (const f of positionals) {
            const path = resolve(io.cwd, f);
            if (!existsSync(path)) throw new UsageError(`No such file: ${f}`);
            let list;
            try {
              list = parseConversations(readFileSync(path, "utf8"));
            } catch (e) {
              throw new UsageError(`${f}: ${e instanceof Error ? e.message : String(e)}`);
            }
            const observer = new Observer(s);
            // Without a conversation id, the file's full path (hashed) tells same-named files apart.
            const source = `${basename(path)}@${createHash("sha256").update(path).digest("hex").slice(0, 8)}`;
            list.forEach((c, index) => {
              const obs = toObservations(c, { host, source, index });
              // A transcript that grew since the last ingest adds only its new turns. Every ingest ends with a
              // session.end, so stored events are compared without those.
              const body = obs.slice(0, -1);
              const have = s
                .events(sessionIdFor(host, obs[0]!.hostSessionId))
                .filter((e) => e.type !== "session.end").length;
              if (have >= body.length) {
                dup++;
                return;
              }
              for (const o of [...body.slice(have), obs[obs.length - 1]!]) observer.observe(o);
              convs++;
              events += body.length - have;
            });
          }
        } finally {
          s.close();
        }
        io.out(
          `Ingested ${convs} conversation(s), ${events} events (host "${host}")${dup ? `; ${dup} already ingested, skipped` : ""}. Next: evolve reflect`,
        );
        return 0;
      }
      case "reindex": {
        const s = Store.open(requireRoot(io));
        const n = s.rebuildIndex();
        s.close();
        io.out(`Rebuilt index from JSONL: ${n} events.`);
        return 0;
      }
      case "org":
        try {
          return await orgCommand({ positionals, values, io, root: () => requireRoot(io) });
        } catch (e) {
          if (e instanceof OrgError) throw new UsageError(e.message);
          throw e;
        }
      case "trace": {
        const root = requireRoot(io);
        const t = await import("@evolvekit/ui");
        const sub = positionals[0] ?? "list";
        if (sub === "list") {
          const { runs } = t.traceList(root);
          if (values.json) io.out(JSON.stringify(runs, null, 2));
          else if (!runs.length) io.out("No traces yet. Start an org agent or use a hooked session.");
          else
            for (const r of runs)
              io.out(
                `${r.kind === "org" ? "org    " : "session"}  ${r.ref}  [${r.status}${r.live ? ", live" : ""}]  ${r.costUsd != null ? `$${r.costUsd.toFixed(4)}${r.costKind && r.costKind !== "actual" ? ` (${r.costKind})` : ""}` : "-"}  ${r.startedAt}`,
              );
          return 0;
        }
        if (sub === "export") {
          const ref = positionals[1];
          if (!ref)
            throw new UsageError(
              "Usage: evolve trace export <org/agent | session-id> [--format json|html] [--out FILE]",
            );
          const fmt = typeof values.format === "string" ? values.format : "json";
          if (fmt !== "json" && fmt !== "html") throw new UsageError("--format must be json or html.");
          let loaded;
          try {
            const [a, b] = ref.split("/");
            loaded = ref.includes("/") ? t.loadTrace(root, "org", a ?? "", b) : t.loadTrace(root, "session", ref);
          } catch (e) {
            if (e instanceof t.TraceNotFound) throw new UsageError(e.message);
            throw e;
          }
          const body = fmt === "html" ? t.exportHtml(loaded) : JSON.stringify(t.exportJson(loaded), null, 2) + "\n";
          if (typeof values.out === "string") {
            writeFileSync(resolve(io.cwd, values.out), body);
            io.out(`Wrote ${fmt} trace of ${ref} (${loaded.events.length} events, secrets redacted) to ${values.out}`);
          } else io.out(body.trimEnd());
          return 0;
        }
        throw new UsageError(
          "Usage: evolve trace list [--json] | evolve trace export <ref> [--format json|html] [--out FILE]",
        );
      }
      case "ui": {
        const projects = Array.isArray(values.project)
          ? values.project.filter((x): x is string => typeof x === "string").map((p) => resolve(io.cwd, p))
          : [];
        // With --project, the current folder is only added when it is itself a set-up project.
        await dashboard(io, values.port, projects, projects.length && !findRoot(io.cwd) ? undefined : io.cwd);
        return 0;
      }
      default: {
        const handled = await learnCommand({
          cmd,
          positionals,
          values,
          out: io.out,
          err: io.err,
          cwd: io.cwd,
          root: () => requireRoot(io),
        });
        if (handled !== undefined) return handled;
        if (cmd === "claude" || cmd === "codex")
          throw new UsageError(
            `"${cmd}" is the agent itself, not an evolve command: run \`${cmd}\` on its own in your project.\n` +
              `EvolveKit records it in the background through the hooks that \`evolve attach ${cmd}\` installed ` +
              `(check with \`evolve status\`).`,
          );
        throw new UsageError(`Unknown command "${cmd}". Run \`evolve --help\` for the list of commands.`);
      }
    }
  } catch (err) {
    io.err(
      err instanceof UsageError
        ? err.message
        : `error: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}`,
    );
    return err instanceof UsageError ? 2 : 1;
  }
}

function doctor(io: IO, json: boolean): number {
  const checks: { name: string; ok: boolean; detail: string; required: boolean }[] = [];
  const add = (name: string, ok: boolean, detail: string, required = true) =>
    checks.push({ name, ok, detail, required });
  const [maj = 0, min = 0] = process.versions.node.split(".").map(Number);
  add("node>=22.13", maj > 22 || (maj === 22 && min >= 13), process.versions.node);
  const root = findRoot(io.cwd);
  add(".agentlearn found", !!root, root ?? `none above ${io.cwd}`);
  if (root) {
    try {
      const m = Manifest.parse(JSON.parse(readFileSync(join(root, AGENTLEARN_DIR, "manifest.json"), "utf8")));
      add("manifest valid", isCompatibleSchemaVersion(m.schemaVersion), `schemaVersion ${m.schemaVersion}`);
      const s = Store.open(root);
      const { events, invalid } = s.readJsonl();
      const c = s.counts();
      add(
        "jsonl valid",
        invalid.length === 0,
        invalid.length
          ? `${invalid.length} invalid line(s), first: ${invalid[0]!.file}:${invalid[0]!.line}`
          : `${events.length} events`,
      );
      add(
        "index in sync",
        c.events === events.length,
        `index=${c.events} jsonl=${events.length}${c.events !== events.length ? " (run evolve reindex)" : ""}`,
      );
      s.close();
      const a = claudeAttachStatus(root);
      add("claude hooks", a.attached, a.attached ? `${a.hookCount} hooks` : "not attached (optional)", false);
      if (a.attached) {
        const st = JSON.parse(readFileSync(join(root, AGENTLEARN_DIR, "attach-claude.json"), "utf8")) as {
          command: string;
        };
        const paths = [...st.command.matchAll(/'([^']+)'/g)].map((m) => m[1]!);
        const ok = paths.every((p) => existsSync(p));
        add(
          "hook command paths exist",
          ok,
          ok
            ? paths.join(" ")
            : `missing: ${paths.filter((p) => !existsSync(p)).join(" ")} (Node or this checkout moved?) — re-run \`evolve attach claude\``,
        );
      }
    } catch (err) {
      add("store opens", false, String(err).slice(0, 200));
    }
  }
  const claude = spawnSync("claude", ["--version"], { encoding: "utf8", timeout: 15_000 });
  add("claude CLI", claude.status === 0, claude.status === 0 ? claude.stdout.trim() : "not found (optional)", false);
  const ok = checks.every((c) => c.ok || !c.required);
  if (json) io.out(JSON.stringify({ ok, checks }));
  else {
    for (const c of checks) io.out(`${c.ok ? "✓" : c.required ? "✗" : "-"} ${c.name.padEnd(26)} ${c.detail}`);
    io.out(ok ? "\nAll required checks passed." : "\nSome required checks failed.");
  }
  return ok ? 0 : 1;
}

export const resolveCwd = (p?: string) => resolve(p ?? process.cwd());
