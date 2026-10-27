import type { Lesson } from "@evolvekit/protocol";
import type { ModelProvider } from "@evolvekit/providers";

export { MockProvider, type ModelProvider } from "@evolvekit/providers";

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

const VERIFY_SYSTEM =
  "You classify one message a user sent to a coding agent. Answer with exactly one word: YES if the message corrects, rejects or redirects what the agent just did or how it works (a preference or rule the agent should remember), otherwise NO.";

/**
 * Second pass for the regex correction detector (Q2): keeps a `user-correction` lesson only if the
 * model agrees it is a real correction. Any provider failure keeps the lesson (fail open: never silently drops data)
 * and is reported in `errors`. Non-correction lessons pass through untouched.
 */
export async function verifyCorrections(
  lessons: Lesson[],
  provider: ModelProvider,
): Promise<{ kept: Lesson[]; dropped: Lesson[]; errors: string[] }> {
  const kept: Lesson[] = [];
  const dropped: Lesson[] = [];
  const errors: string[] = [];
  for (const l of lessons) {
    if (!l.provenance.source.startsWith("reflex.heuristic:user-correction")) {
      kept.push(l);
      continue;
    }
    try {
      const { text } = await provider.complete({ system: VERIFY_SYSTEM, prompt: l.body, maxTokens: 5 });
      const yes = /^\s*yes\b/i.test(text);
      const no = /^\s*no\b/i.test(text);
      if (no && !yes) dropped.push(l);
      else
        kept.push({
          ...l,
          provenance: { ...l.provenance, source: `${l.provenance.source}+verified:${provider.name}` },
        });
    } catch (err) {
      errors.push(String(err).slice(0, 200));
      kept.push(l);
    }
  }
  return { kept, dropped, errors };
}
