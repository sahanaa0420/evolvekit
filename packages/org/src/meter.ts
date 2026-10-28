/**
 * Live cost metering from the host's stream-json. The host reports an exact cost only in its final result,
 * so mid-run we compute one from per-message token usage and the published list prices (checked on
 * 2026-10-27 against https://platform.claude.com/docs/en/about-claude/pricing).
 *
 * Accuracy, measured on four real haiku runs that ended with a result (estimate vs the host's final cost, with the
 * safety margin below): +6%, +3%, -3.2% and -0.4%. Input-side tokens (input, cache read, cache write) are exact per
 * message; output tokens in mid-stream usage are not final (they are the count when the message started), so
 * output is estimated from the visible content length. It is an estimate and can run a few percent either way:
 * the host's own `--max-budget-usd` still applies as the exact, turn-granular limit, the final result always wins
 * when it arrives, and a cost that has to stand in for a missing result is labelled `estimated`.
 */

/** USD per million tokens. */
export interface Rates {
  in: number;
  out: number;
  w5m: number;
  w1h: number;
  read: number;
}

const R = (i: number, o: number, w5: number, w1: number, r: number): Rates => ({
  in: i,
  out: o,
  w5m: w5,
  w1h: w1,
  read: r,
});

interface PriceRow {
  /** Matches the normalised model id (lowercase, dots→dashes, no date suffix). */
  match: RegExp;
  short: Rates;
  /** Rates for requests with more than 100K prompt tokens, where the model has a long-context tier. */
  long?: Rates;
}

const TABLE: PriceRow[] = [
  { match: /haiku-5-5/, short: R(0.1, 0.5, 0.125, 0.2, 0.01), long: R(0.5, 2.5, 0.625, 1, 0.05) },
  { match: /haiku-4-5/, short: R(1, 5, 1.25, 2, 0.1) },
  { match: /haiku-3-5/, short: R(0.8, 4, 1, 1.6, 0.08) },
  { match: /sonnet-5-5/, short: R(2, 10, 2.5, 4, 0.1) },
  { match: /sonnet-5(?!-5)/, short: R(2, 10, 2.5, 4, 0.2) },
  { match: /sonnet-4/, short: R(3, 15, 3.75, 6, 0.3) },
  { match: /opus-5-5/, short: R(4, 20, 5, 8, 0.2) },
  { match: /opus-(5|4-[5-9])/, short: R(5, 25, 6.25, 10, 0.5) },
  { match: /opus-4/, short: R(15, 75, 18.75, 30, 1.5) },
  { match: /(fable|mythos)-5-1/, short: R(10, 50, 12.5, 20, 0.25) },
  { match: /(fable|mythos)-5/, short: R(10, 50, 12.5, 20, 1) },
];

/** Unknown model: the most expensive known rates, so a budget stop errs early rather than late. */
const CONSERVATIVE = R(10, 50, 12.5, 20, 1);

export const ESTIMATE_MARGIN = 1.1;
const CHARS_PER_OUTPUT_TOKEN = 2;

export function ratesFor(model: string, promptTokens: number): { rates: Rates; known: boolean } {
  const m = model
    .toLowerCase()
    .replace(/\./g, "-")
    .replace(/-\d{8}$/, "");
  const row = TABLE.find((r) => r.match.test(m));
  if (!row) return { rates: CONSERVATIVE, known: false };
  return { rates: row.long && promptTokens > 100_000 ? row.long : row.short, known: true };
}

interface Usage {
  input_tokens?: number;
  output_tokens?: number;
  cache_read_input_tokens?: number;
  cache_creation_input_tokens?: number;
  cache_creation?: { ephemeral_5m_input_tokens?: number; ephemeral_1h_input_tokens?: number };
}

interface Seen {
  model: string;
  usage: Usage;
  chars: number;
}

export class Meter {
  private readonly msgs = new Map<string, Seen>();
  /** Model ids whose rates were not in the table. */
  readonly unknownModels = new Set<string>();

  /** Feed one parsed stream-json event. Returns true if it changed the estimate. */
  add(ev: Record<string, unknown>): boolean {
    if (ev["type"] !== "assistant") return false;
    const m = ev["message"] as
      { id?: string; model?: string; usage?: Usage; content?: Record<string, unknown>[] } | undefined;
    if (!m?.id || !m.usage) return false;
    const cur = this.msgs.get(m.id) ?? { model: m.model ?? "unknown", usage: {}, chars: 0 };
    cur.usage = m.usage;
    if (m.model) cur.model = m.model;
    for (const c of m.content ?? []) {
      const v = c["text"] ?? c["thinking"] ?? c["input"];
      cur.chars += typeof v === "string" ? v.length : v === undefined ? 0 : JSON.stringify(v).length;
    }
    this.msgs.set(m.id, cur);
    return true;
  }

  get messages(): number {
    return this.msgs.size;
  }

  /** Token totals so far (output is the larger of the reported count and the length-based estimate). */
  get tokens(): { input: number; output: number; cacheRead: number; cacheWrite: number } {
    const t = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
    for (const s of this.msgs.values()) {
      const u = s.usage;
      t.input += u.input_tokens ?? 0;
      t.output += Math.max(u.output_tokens ?? 0, Math.ceil(s.chars / CHARS_PER_OUTPUT_TOKEN));
      t.cacheRead += u.cache_read_input_tokens ?? 0;
      t.cacheWrite +=
        (u.cache_creation_input_tokens ?? 0) ||
        (u.cache_creation?.ephemeral_5m_input_tokens ?? 0) + (u.cache_creation?.ephemeral_1h_input_tokens ?? 0);
    }
    return t;
  }

  /** Estimated cost so far, in USD (rounded to 6 places). */
  get usd(): number {
    let total = 0;
    for (const s of this.msgs.values()) {
      const u = s.usage;
      const cc = u.cache_creation;
      const w1h = cc?.ephemeral_1h_input_tokens ?? 0;
      const w5m = cc ? (cc.ephemeral_5m_input_tokens ?? 0) : (u.cache_creation_input_tokens ?? 0);
      const read = u.cache_read_input_tokens ?? 0;
      const inp = u.input_tokens ?? 0;
      const out = Math.max(u.output_tokens ?? 0, Math.ceil(s.chars / CHARS_PER_OUTPUT_TOKEN));
      const { rates, known } = ratesFor(s.model, inp + read + w1h + w5m);
      if (!known) this.unknownModels.add(s.model);
      total += (inp * rates.in + out * rates.out + w5m * rates.w5m + w1h * rates.w1h + read * rates.read) / 1e6;
    }
    return Math.round(total * ESTIMATE_MARGIN * 1e6) / 1e6;
  }
}
