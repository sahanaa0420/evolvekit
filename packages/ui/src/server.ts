import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { randomBytes } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { AGENTLEARN_DIR } from "@evolvekit/protocol";
import { OrgError, readAudit } from "@evolvekit/org";
import * as data from "./data.js";
import { ActionError, estimateEval, listSuites, planAction, safeFile } from "./actions.js";
import * as orgs from "./orgs.js";
import * as traces from "./traces.js";
import { JobRunner, type Job } from "./jobs.js";
import { ProjectSet, browseDir, createProjectFolder } from "./projects.js";
import { redactDeep } from "./redact.js";

export interface UiOptions {
  /** Absolute path of the `evolve` CLI entry (bin.js). Actions run this, so the UI and CLI behave identically. */
  cliPath: string;
  port?: number;
  /** Explicit projects (`--project`, repeatable). */
  projects?: string[];
  /** Working directory used to auto-detect a project (walks up to find `.agentlearn/`). */
  cwd?: string;
  /** Override for the local project list file (tests). */
  registryFile?: string;
}

export interface RunningUi {
  server: Server;
  port: number;
  url: string;
  token: string;
  projects: ProjectSet;
  jobs: JobRunner;
  close(): Promise<void>;
}

const HOST = "127.0.0.1";
const MAX_BODY = 64 * 1024;
const INDEX = fileURLToPath(new URL("../assets/index.html", import.meta.url));
const UX_CSS = fileURLToPath(new URL("../assets/ux.css", import.meta.url));
const UX_JS = fileURLToPath(new URL("../assets/ux.js", import.meta.url));

class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

const SECURITY_HEADERS = {
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
  "content-security-policy":
    "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; font-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
};

function send(res: ServerResponse, status: number, body: unknown, type = "application/json; charset=utf-8"): void {
  const payload = typeof body === "string" || Buffer.isBuffer(body) ? body : JSON.stringify(body);
  res.writeHead(status, { "content-type": type, "cache-control": "no-store", ...SECURITY_HEADERS });
  res.end(payload);
}

async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let n = 0;
  for await (const c of req) {
    n += (c as Buffer).length;
    if (n > MAX_BODY) throw new HttpError(413, "Request too large.");
    chunks.push(c as Buffer);
  }
  if (!n) return {};
  try {
    const j = JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
    if (!j || typeof j !== "object" || Array.isArray(j)) throw new Error("not an object");
    return j as Record<string, unknown>;
  } catch {
    throw new HttpError(400, "Body must be a JSON object.");
  }
}

export function startUi(opts: UiOptions): Promise<RunningUi> {
  const token = randomBytes(24).toString("hex");
  const projects = new ProjectSet(opts.projects ?? [], opts.cwd, opts.registryFile);
  const jobs = new JobRunner(opts.cliPath, (job, root) => {
    try {
      const d = join(root, AGENTLEARN_DIR, "logs");
      if (existsSync(join(root, AGENTLEARN_DIR))) {
        mkdirSync(d, { recursive: true });
        appendFileSync(
          join(d, "ui.log"),
          JSON.stringify({ ts: job.endedAt, action: job.action, command: job.command, exitCode: job.exitCode }) + "\n",
        );
      }
    } catch {
      /* the audit log is best-effort and must never break an action */
    }
  });

  /** Open SSE streams, so closing the server ends them instead of waiting on them. */
  const streams = new Set<() => void>();

  const handler = async (req: IncomingMessage, res: ServerResponse, port: number): Promise<void> => {
    // DNS-rebinding guard: only answer to loopback host names on our port.
    const hostHdr = (req.headers.host ?? "").toLowerCase();
    if (hostHdr !== `127.0.0.1:${port}` && hostHdr !== `localhost:${port}`) throw new HttpError(403, "Forbidden host.");
    const url = new URL(req.url ?? "/", `http://${hostHdr}`);
    const method = req.method ?? "GET";
    if (method !== "GET" && method !== "POST") throw new HttpError(405, "Method not allowed.");

    if (method === "POST") {
      const origin = req.headers.origin;
      if (origin !== undefined && origin !== `http://127.0.0.1:${port}` && origin !== `http://localhost:${port}`)
        throw new HttpError(403, "Cross-origin request refused.");
      if (req.headers["x-evolvekit-token"] !== token) throw new HttpError(403, "Missing or wrong session token.");
      if (!String(req.headers["content-type"] ?? "").startsWith("application/json"))
        throw new HttpError(415, "Use application/json.");
    }

    const path = url.pathname;
    if (method === "GET" && (path === "/" || path === "/index.html")) {
      const page = readFileSync(INDEX, "utf8")
        .replace("__EVOLVEKIT_UX_CSS__", () => readFileSync(UX_CSS, "utf8"))
        .replace("__EVOLVEKIT_UX_JS__", () => readFileSync(UX_JS, "utf8").replace(/<\/script/gi, "<\\/script"))
        .replace("__EVOLVEKIT_TRACE_VIEW__", () => traces.viewerSource())
        .replace("__EVOLVEKIT_TOKEN__", token);
      send(res, 200, page, "text/html; charset=utf-8");
      return;
    }
    if (!path.startsWith("/api/")) throw new HttpError(404, "Not found.");

    const seg = path.split("/").slice(2).map(decodeURIComponent);
    const json = (v: unknown, status = 200) => send(res, status, redactDeep(v));

    if (method === "GET" && seg[0] === "health") return json({ ok: true, version: "0.3.3" });
    if (seg[0] === "fs") {
      // Folder names are private to this machine: the picker needs the session token even for reads.
      if (req.headers["x-evolvekit-token"] !== token) throw new HttpError(403, "Missing or wrong session token.");
      if (method === "GET" && seg[1] === "list") {
        try {
          return json(browseDir(url.searchParams.get("path") ?? undefined));
        } catch (e) {
          throw new HttpError(400, (e as Error).message);
        }
      }
      if (method === "POST" && seg[1] === "new-project") {
        const b = await readJson(req);
        try {
          const dir = createProjectFolder(String(b["parent"] ?? ""), String(b["name"] ?? ""));
          return json({ project: projects.add(dir) }, 201);
        } catch (e) {
          throw new HttpError(400, (e as Error).message);
        }
      }
      throw new HttpError(404, "Not found.");
    }
    if (method === "GET" && seg[0] === "inbox") return json(orgs.inbox(projects.list()));
    if (seg[0] === "projects") {
      if (method === "GET" && seg.length === 1) return json({ projects: projects.list() });
      if (method === "POST" && seg[1] === "add") {
        const b = await readJson(req);
        try {
          return json({ project: projects.add(String(b["path"] ?? "")) });
        } catch (e) {
          throw new HttpError(400, (e as Error).message);
        }
      }
      if (method === "POST" && seg[1] === "remove") {
        const b = await readJson(req);
        return json({ removed: projects.remove(String(b["id"] ?? "")) });
      }
      throw new HttpError(404, "Not found.");
    }
    if (seg[0] === "jobs") {
      if (seg[1]) {
        const j = jobs.get(seg[1]);
        if (!j) throw new HttpError(404, "No such job.");
        return json({ job: j });
      }
      return json({ jobs: jobs.list(url.searchParams.get("project") ?? undefined) });
    }

    if (seg[0] === "p" && seg[1]) {
      const proj = projects.get(seg[1]);
      if (!proj) throw new HttpError(404, "Unknown project.");
      const root = proj.root;
      const kind = seg[2];
      if (method === "GET" && kind === "status") {
        if (!proj.initialized) return json({ project: proj, initialized: false });
        return json({ project: proj, initialized: true, ...data.status(root) });
      }
      if (method === "POST" && kind === "actions") {
        const name = seg[3] ?? "";
        if (!proj.initialized && name !== "init")
          throw new HttpError(409, "Initialise this project first (action: init).");
        const body = await readJson(req);
        let plan;
        try {
          plan = planAction(root, name, body);
        } catch (e) {
          if (e instanceof ActionError) throw new HttpError(e.status, e.message);
          throw e;
        }
        const job: Job = jobs.start(proj.id, name, root, plan.args);
        return json({ job }, 202);
      }
      if (!proj.initialized) throw new HttpError(409, "Project is not initialised.");
      if (kind === "org-templates" && method === "GET") return json(orgs.templatesView());
      if (kind === "start-info" && method === "GET") return json(orgs.startInfo(root));
      if (kind === "quickstart" && method === "POST") {
        try {
          return json(orgs.quickCreate(root, await readJson(req)), 201);
        } catch (e) {
          if (e instanceof ActionError) throw new HttpError(e.status, e.message);
          if (e instanceof OrgError) throw new HttpError(400, e.message);
          throw e;
        }
      }
      if (kind === "orgs") {
        const orgRoute = async (): Promise<unknown> => {
          const orgId = seg[3];
          if (method === "GET") {
            if (!orgId) return orgs.orgList(root);
            if (seg[4] === "vce-preview") return orgs.vcePreview(root, orgId);
            if (seg[4] === "audit")
              return {
                rows: readAudit(root, orgId, {
                  limit: Math.max(1, Math.min(2000, Number(url.searchParams.get("limit") ?? 200) || 200)),
                  ...(url.searchParams.get("effect") ? { effect: url.searchParams.get("effect")! } : {}),
                }),
              };
            return orgs.orgDetail(
              root,
              orgId,
              Math.max(1, Math.min(500, Number(url.searchParams.get("audit") ?? 80) || 80)),
            );
          }
          const body = await readJson(req);
          if (!orgId) return orgs.createOrgFromBody(root, body);
          if (seg[4] === "settings") return orgs.updateOrgFromBody(root, orgId, body);
          if (seg[4] === "vce-switch") return orgs.vceSwitch(root, orgId, body["on"] === true);
          if (seg[4] === "roles" && seg[5] === "remove") return orgs.removeRoleFromBody(root, orgId, body);
          if (seg[4] === "roles") return orgs.upsertRoleFromBody(root, orgId, body);
          if (seg[4] === "actions" && seg[5]) {
            const plan = orgs.planOrgAction(root, orgId, seg[5], body);
            const job: Job = jobs.start(proj.id, `org.${seg[5]}`, root, plan.args);
            return { job };
          }
          throw new HttpError(404, "Not found.");
        };
        try {
          const out = await orgRoute();
          if (method === "POST" && seg[4] === "actions") return json(out, 202);
          return json(out, method === "POST" && !seg[3] ? 201 : 200);
        } catch (e) {
          if (e instanceof ActionError) throw new HttpError(e.status, e.message);
          if (e instanceof OrgError) throw new HttpError(/No org|not found/i.test(e.message) ? 404 : 400, e.message);
          throw e;
        }
      }
      if (method === "GET" && kind === "traces") {
        if (!seg[3]) return json(traces.traceList(root));
        const tk = seg[3];
        const [a, b, action] = tk === "org" ? [seg[4] ?? "", seg[5], seg[6]] : [seg[4] ?? "", undefined, seg[5]];
        try {
          if (action === "stream") {
            const stop = traces.streamTrace(req, res, root, tk, a, b, SECURITY_HEADERS);
            streams.add(stop);
            res.once("close", () => streams.delete(stop));
            return;
          }
          const t = traces.loadTrace(root, tk, a, b);
          if (action === "export") {
            const name = `evolvekit-trace-${t.run.ref.replace(/[^A-Za-z0-9_.-]+/g, "_")}`;
            const fmt = url.searchParams.get("format") ?? "json";
            const f = traces.filtered(t, traces.parseFilter(url.searchParams));
            if (fmt === "html") {
              res.setHeader("content-disposition", `attachment; filename="${name}.html"`);
              return send(res, 200, traces.exportHtml(f), "text/html; charset=utf-8");
            }
            if (fmt !== "json") throw new HttpError(400, "format must be json or html.");
            res.setHeader("content-disposition", `attachment; filename="${name}.json"`);
            return send(res, 200, JSON.stringify(traces.exportJson(f), null, 2), "application/json; charset=utf-8");
          }
          if (action) throw new HttpError(404, "Not found.");
          const f = traces.filtered(t, traces.parseFilter(url.searchParams));
          return json({ run: f.run, notes: f.notes, summary: f.summary, events: f.events });
        } catch (e) {
          if (e instanceof traces.TraceNotFound) throw new HttpError(404, e.message);
          throw e;
        }
      }
      if (method === "GET") {
        switch (kind) {
          case "sessions":
            if (seg[3]) {
              const r = data.session(root, seg[3]);
              if (!r) throw new HttpError(404, "No such session.");
              return json(r);
            }
            return json({ sessions: data.sessions(root) });
          case "lessons":
            return json({ lessons: data.lessons(root) });
          case "skills":
            return json({ skills: data.skills(root) });
          case "evaluations":
            if (seg[3]) {
              const e = data.evaluations(root, true).find((x) => x.id === seg[3]);
              if (!e) throw new HttpError(404, "No such evaluation.");
              return json({ evaluation: e });
            }
            return json({ evaluations: data.evaluations(root) });
          case "audit":
            return json({ rows: data.audit(root) });
          case "suites":
            return json({ suites: listSuites(root).map(({ path: _p, ...x }) => x) });
          case "eval-estimate": {
            try {
              return json(
                estimateEval(
                  root,
                  url.searchParams.get("suite") ?? "",
                  Math.max(1, Math.min(30, Number(url.searchParams.get("trials") ?? 5) || 5)),
                  url.searchParams.get("model") || "haiku",
                ),
              );
            } catch (e) {
              throw new HttpError(400, (e as Error).message);
            }
          }
          case "exports":
            if (seg[3]) {
              if (!safeFile(seg[3])) throw new HttpError(400, "Bad file name.");
              const f = join(root, AGENTLEARN_DIR, "exports", seg[3]);
              if (!existsSync(f)) throw new HttpError(404, "No such export.");
              res.setHeader("content-disposition", `attachment; filename="${seg[3]}"`);
              return send(res, 200, readFileSync(f), "application/json");
            }
            return json({ exports: data.exportsList(root) });
        }
      }
    }
    throw new HttpError(404, "Not found.");
  };

  return new Promise((resolveStart, reject) => {
    const server = createServer((req, res) => {
      const port = (server.address() as { port: number } | null)?.port ?? 0;
      handler(req, res, port).catch((e: unknown) => {
        const status = e instanceof HttpError ? e.status : 500;
        const message = e instanceof HttpError ? e.message : "Internal error.";
        if (!(e instanceof HttpError)) process.stderr.write(`evolve ui: ${(e as Error).stack ?? String(e)}\n`);
        if (!res.headersSent) send(res, status, { error: message });
        else res.end();
      });
    });
    server.once("error", reject);
    server.listen(opts.port ?? 8770, HOST, () => {
      const port = (server.address() as { port: number }).port;
      resolveStart({
        server,
        port,
        url: `http://127.0.0.1:${port}/`,
        token,
        projects,
        jobs,
        close: () =>
          new Promise<void>((r) => {
            for (const stop of [...streams]) stop();
            server.close(() => r());
          }),
      });
    });
  });
}
