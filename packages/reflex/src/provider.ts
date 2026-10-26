import type { Lesson } from "@evolvekit/protocol";

/** Minimal, host-agnostic model interface. Implementations must be side-effect free. */
export interface ModelProvider {
  readonly name: string;
  complete(req: { system: string; prompt: string; maxTokens?: number }): Promise<{ text: string }>;
}

/** Deterministic provider for tests and offline use. */
export class MockProvider implements ModelProvider {
  readonly name = "mock";
  readonly calls: { system: string; prompt: string }[] = [];
  constructor(private readonly respond: (prompt: string) => string = (p) => `[mock] ${p.split("\n")[0] ?? ""}`) {}
  async complete(req: { system: string; prompt: string }): Promise<{ text: string }> {
    this.calls.push(req);
    return { text: this.respond(req.prompt) };
  }
}

const SYSTEM =
  "Rewrite the lesson as one imperative sentence a coding agent can follow. Do not add facts not present in the evidence.";

/**
 * Optional model pass: proposes a clearer phrasing as `trigger`-independent body note.
 * Heuristic evidence/ids are preserved; provenance records the model.
 */
export async function refineWithModel(lessons: Lesson[], provider: ModelProvider): Promise<Lesson[]> {
  const out: Lesson[] = [];
  for (const l of lessons) {
    const { text } = await provider.complete({ system: SYSTEM, prompt: `${l.title}\n${l.body}` });
    out.push({
      ...l,
      body: `${l.body}\n\nSuggested rule (${provider.name}): ${text.trim()}`,
      provenance: { ...l.provenance, source: `${l.provenance.source}+model:${provider.name}` },
    });
  }
  return out;
}
