import { SCHEMA_VERSION } from "@evolvekit/protocol";
import {
  Redactor,
  pathsIn,
  sessionIdFor,
  sortableId,
  type RawObservation,
  type TrajectoryEvent,
} from "@evolvekit/trajectory";
import type { Store } from "@evolvekit/store";

export interface ObserverOptions {
  redactor?: Redactor;
  now?: () => Date;
}

/**
 * The Observer only records. It never blocks, mutates or advises the host.
 * Pipeline: normalize → ignore-path filter → redact → id/seq → validate → persist.
 */
export class Observer {
  private readonly redactor: Redactor;
  private readonly now: () => Date;

  constructor(
    private readonly store: Store,
    opts: ObserverOptions = {},
  ) {
    this.redactor =
      opts.redactor ?? new Redactor({ root: store.root, maxFieldChars: store.manifest.privacy.maxFieldBytes });
    this.now = opts.now ?? (() => new Date());
  }

  observe(raw: RawObservation): TrajectoryEvent {
    const report = new Map<string, number>();
    let data: Record<string, unknown> = raw.data;

    if (raw.type === "tool.call" || raw.type === "tool.result") {
      const ignored = [...pathsIn(data), ...pathsIn(raw.filterContext?.input ?? {})].filter((p) =>
        this.redactor.isIgnoredPath(p),
      );
      const cmd = ((data["input"] ?? raw.filterContext?.input) as { command?: unknown } | undefined)?.command;
      if (typeof cmd === "string" && this.redactor.commandTouchesIgnored(cmd)) ignored.push("<shell command>");
      if (ignored.length > 0) {
        report.set("agentlearnignore", ignored.length);
        data = {
          ...data,
          input: data["input"] === undefined ? undefined : { ignoredPaths: ignored },
          output: data["output"] === undefined ? undefined : "[omitted: .agentlearnignore]",
          error: data["error"] === undefined ? undefined : "[omitted: .agentlearnignore]",
        };
      }
    }
    data = this.redactor.redactValue(stripUndefined(data), report);

    const ts = raw.ts && !Number.isNaN(Date.parse(raw.ts)) ? new Date(raw.ts).toISOString() : this.now().toISOString();
    const evt: Omit<TrajectoryEvent, "seq"> = {
      schemaVersion: SCHEMA_VERSION,
      id: sortableId("evt", Date.parse(ts)),
      sessionId: sessionIdFor(raw.host.name, raw.hostSessionId),
      ts,
      host: raw.host,
      source: stripUndefined({
        hostSessionId: raw.hostSessionId,
        hostEvent: raw.hostEvent,
        turnId: raw.turnId,
      }) as TrajectoryEvent["source"],
      ...(raw.cwd ? { cwd: raw.cwd } : {}),
      type: raw.type,
      data,
      redactions: Redactor.toReport(report),
    };
    return this.store.append(evt, raw.hostSessionId);
  }
}

function stripUndefined<T extends Record<string, unknown>>(o: T): T {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as T;
}

export * from "./ingest.js";
