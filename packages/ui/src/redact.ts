import { Redactor } from "@evolvekit/trajectory";

const redactor = new Redactor({ maxFieldChars: 20_000 });

/** Redacts every string inside a JSON-like value (display layer; the same rules used when recording). */
export function redactDeep<T>(value: T): T {
  const rec = (v: unknown): unknown => {
    if (typeof v === "string") return redactor.redactString(v, new Map());
    if (Array.isArray(v)) return v.map(rec);
    if (v && typeof v === "object") {
      const o: Record<string, unknown> = {};
      for (const [k, x] of Object.entries(v)) o[k] = rec(x);
      return o;
    }
    return v;
  };
  return rec(value) as T;
}

export const redactText = (s: string): string => redactor.redactString(s, new Map());
