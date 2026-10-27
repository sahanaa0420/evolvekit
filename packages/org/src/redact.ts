import { Redactor } from "@evolvekit/trajectory";

const redactor = new Redactor({ maxFieldChars: 2_000 });

/** Secret-redacts (and bounds) any text before it is persisted to an org log. */
export function redactText(s: string, max = 600): string {
  const out = redactor.redactString(s, new Map());
  return out.length > max ? out.slice(0, max) + "…" : out;
}

export function redactValue<T>(v: T): T {
  return redactor.redactValue(v);
}
