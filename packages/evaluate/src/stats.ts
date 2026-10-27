/** Small, dependency-free statistics. Deterministic (seeded) so evaluations are reproducible. */

const lf: number[] = [0];
function logFact(n: number): number {
  for (let i = lf.length; i <= n; i++) lf[i] = lf[i - 1]! + Math.log(i);
  return lf[n]!;
}
const logChoose = (n: number, k: number) => logFact(n) - logFact(k) - logFact(n - k);

/**
 * One-sided Fisher exact test: P(treatment passes ≥ observed | margins fixed), i.e. the chance a
 * pass-rate advantage this large arises if the skill made no difference. Returns null when undefined.
 */
export function fisherOneSided(tPass: number, tN: number, bPass: number, bN: number): number | null {
  if (tN <= 0 || bN <= 0) return null;
  const k = tPass + bPass;
  const n = tN + bN;
  let p = 0;
  for (let x = tPass; x <= Math.min(tN, k); x++) {
    if (k - x > bN) continue;
    p += Math.exp(logChoose(tN, x) + logChoose(bN, k - x) - logChoose(n, k));
  }
  return Math.min(1, p);
}

/** mulberry32: tiny seeded PRNG. */
export function prng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function shuffle<T>(xs: T[], rnd: () => number): T[] {
  const a = [...xs];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [a[i], a[j]] = [a[j]!, a[i]!];
  }
  return a;
}

export const mean = (xs: number[]): number | null => (xs.length ? xs.reduce((s, x) => s + x, 0) / xs.length : null);

/**
 * One-sided permutation test that the treatment mean is LOWER than the baseline mean
 * (used for turns/cost). Monte-Carlo with a fixed seed; returns null when either side is empty.
 */
export function permutationLower(
  treatment: number[],
  baseline: number[],
  iterations = 20_000,
  seed = 1,
): number | null {
  if (!treatment.length || !baseline.length) return null;
  const obs = mean(treatment)! - mean(baseline)!;
  const all = [...treatment, ...baseline];
  const rnd = prng(seed);
  let le = 0;
  for (let i = 0; i < iterations; i++) {
    const s = shuffle(all, rnd);
    const t = s.slice(0, treatment.length);
    const b = s.slice(treatment.length);
    if (mean(t)! - mean(b)! <= obs + 1e-12) le++;
  }
  return (le + 1) / (iterations + 1);
}

export function median(xs: number[]): number | null {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
}
