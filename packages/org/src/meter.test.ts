import { describe, expect, it } from "vitest";
import { ESTIMATE_MARGIN, Meter, ratesFor } from "./index.js";

const msg = (
  id: string,
  usage: Record<string, unknown>,
  content: Record<string, unknown>[] = [],
  model = "claude-haiku-5-5",
) => ({
  type: "assistant",
  message: { id, model, usage, content },
});

describe("Meter", () => {
  it("reproduces the host's own cost for exact usage: haiku 5.5 short tier", () => {
    // 1M input @0.10 + 1M cache read @0.01 + 1M 5m write @0.125 + 1M output @0.50 = 0.735
    const m = new Meter();
    m.add(
      msg("m1", {
        input_tokens: 1e6,
        output_tokens: 1e6,
        cache_read_input_tokens: 1e6,
        cache_creation_input_tokens: 1e6,
        cache_creation: { ephemeral_5m_input_tokens: 1e6, ephemeral_1h_input_tokens: 0 },
      }),
    );
    // above 100K prompt tokens the long tier applies: 0.5 + 0.05 + 0.625 + 2.5 = 3.675
    expect(m.usd).toBeCloseTo(3.675 * ESTIMATE_MARGIN, 4);
    const s = new Meter();
    s.add(msg("m1", { input_tokens: 50_000, output_tokens: 20_000, cache_read_input_tokens: 10_000 }));
    expect(s.usd).toBeCloseTo(((50_000 * 0.1 + 20_000 * 0.5 + 10_000 * 0.01) / 1e6) * ESTIMATE_MARGIN, 6);
  });

  it("counts a message once even when it is streamed in several events, and takes the latest usage", () => {
    const m = new Meter();
    expect(m.add(msg("a", { input_tokens: 1000, output_tokens: 1 }, [{ type: "text", text: "x".repeat(2000) }]))).toBe(
      true,
    );
    m.add(msg("a", { input_tokens: 1000, output_tokens: 1 }, [{ type: "tool_use", input: { cmd: "y".repeat(100) } }]));
    expect(m.messages).toBe(1);
    // output estimated from content length (>= usage.output_tokens) when the mid-stream count is stale
    const out = Math.ceil((2000 + JSON.stringify({ cmd: "y".repeat(100) }).length) / 2);
    expect(m.usd).toBeCloseTo(((1000 * 0.1 + out * 0.5) / 1e6) * ESTIMATE_MARGIN, 6);
  });

  it("ignores events that carry no usage, and non-assistant events", () => {
    const m = new Meter();
    expect(m.add({ type: "system" })).toBe(false);
    expect(m.add({ type: "assistant", message: { id: "x", content: [] } })).toBe(false);
    expect(m.add({ type: "user", message: {} })).toBe(false);
    expect(m.usd).toBe(0);
  });

  it("prices an unknown model at the most expensive known rates, so a stop errs early", () => {
    const m = new Meter();
    m.add(msg("u", { input_tokens: 1e6, output_tokens: 0 }, [], "claude-future-9"));
    expect(m.usd).toBeCloseTo(10 * ESTIMATE_MARGIN, 4);
    expect([...m.unknownModels]).toEqual(["claude-future-9"]);
    expect(ratesFor("claude-haiku-4-5-20251001", 10).known).toBe(true);
    expect(ratesFor("claude-haiku-4-5-20251001", 10).rates.in).toBe(1);
  });
});
