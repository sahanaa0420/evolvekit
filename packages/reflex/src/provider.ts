import type { Lesson } from "@evolvekit/protocol";
import type { ModelProvider } from "@evolvekit/providers";

export { MockProvider, type ModelProvider } from "@evolvekit/providers";

const SYSTEM =
  "Rewrite the lesson as one imperative sentence a coding agent can follow. Do not add facts not present in the evidence.";

/**
 * Optional model pass: a clearer one-sentence phrasing, stored as `suggestion` and never mixed into `body`
 * (the body is the evidence that skill synthesis grounds against, so model text must not ground itself).
 * A provider failure keeps the lesson as it was and is reported in `errors`.
 */
export async function refineWithModel(
  lessons: Lesson[],
  provider: ModelProvider,
): Promise<{ lessons: Lesson[]; errors: string[] }> {
  const out: Lesson[] = [];
  const errors: string[] = [];
  for (const l of lessons) {
    try {
      const { text } = await provider.complete({ system: SYSTEM, prompt: `${l.title}\n${l.body}` });
      out.push({
        ...l,
        suggestion: text.trim().slice(0, 2000),
        provenance: { ...l.provenance, source: `${l.provenance.source}+model:${provider.name}` },
      });
    } catch (err) {
      errors.push(String(err instanceof Error ? err.message : err).slice(0, 200));
      out.push(l);
    }
  }
  return { lessons: out, errors };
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
      else {
        // Neither YES nor NO: keep it (never silently drop data) but do not call it verified.
        if (!yes) errors.push(`ambiguous answer from ${provider.name}: ${text.trim().slice(0, 60)}`);
        const tag = yes ? "verified" : "ambiguous";
        kept.push({ ...l, provenance: { ...l.provenance, source: `${l.provenance.source}+${tag}:${provider.name}` } });
      }
    } catch (err) {
      errors.push(String(err).slice(0, 200));
      kept.push(l);
    }
  }
  return { kept, dropped, errors };
}
