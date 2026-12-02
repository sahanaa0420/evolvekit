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

// ── gate/v3: stratified analysis (trials are exchangeable within a task, not across tasks) ───────────────

/** One task's 2×2 table: treatment and baseline passes out of completed trials. */
export interface Stratum {
  tPass: number;
  tN: number;
  bPass: number;
  bN: number;
}

const usable = (s: Stratum[]) => s.filter((x) => x.tN > 0 && x.bN > 0);

/**
 * Exact conditional test for a common effect across tasks (the exact Cochran–Mantel–Haenszel test).
 * Within each task the treatment pass count is hypergeometric given the task's margins; the per-task
 * distributions are convolved and the observed total is compared against them. With one task this is
 * Fisher's exact test. `greater`: the skill helps; `less`: the skill hurts. Null when no task has both arms.
 */
export function exactStratifiedP(strata: Stratum[], tail: "greater" | "less"): number | null {
  const s = usable(strata);
  if (!s.length) return null;
  let dist = [1];
  let offset = 0;
  let observed = 0;
  for (const x of s) {
    const N = x.tN + x.bN;
    const K = x.tPass + x.bPass;
    const lo = Math.max(0, x.tN - (N - K));
    const hi = Math.min(x.tN, K);
    const pmf: number[] = [];
    for (let k = lo; k <= hi; k++)
      pmf.push(Math.exp(logChoose(K, k) + logChoose(N - K, x.tN - k) - logChoose(N, x.tN)));
    const next = new Array<number>(dist.length + pmf.length - 1).fill(0);
    for (let i = 0; i < dist.length; i++) for (let j = 0; j < pmf.length; j++) next[i + j]! += dist[i]! * pmf[j]!;
    dist = next;
    offset += lo;
    observed += x.tPass;
  }
  const at = observed - offset;
  let p = 0;
  for (let i = 0; i < dist.length; i++) if (tail === "greater" ? i >= at : i <= at) p += dist[i]!;
  return Math.min(1, p);
}

/** Mantel–Haenszel pooled risk difference (pass rate with skill − without), weights tN·bN/(tN+bN). */
export function mhRiskDifference(strata: Stratum[]): number | null {
  const s = usable(strata);
  let num = 0;
  let den = 0;
  for (const x of s) {
    const w = (x.tN * x.bN) / (x.tN + x.bN);
    num += w * (x.tPass / x.tN - x.bPass / x.bN);
    den += w;
  }
  return den > 0 ? num / den : null;
}

function wilson(x: number, n: number, z: number): [number, number] {
  const p = x / n;
  const d = 1 + (z * z) / n;
  const c = (p + (z * z) / (2 * n)) / d;
  const h = (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / d;
  return [c - h, c + h];
}

/**
 * 95% interval for the difference of two proportions: Newcombe's hybrid score method (method 10 in
 * Newcombe 1998), built from Wilson intervals. Unlike a Wald interval it is not degenerate at 0/n or n/n.
 */
export function newcombeInterval(
  tPass: number,
  tN: number,
  bPass: number,
  bN: number,
  z = 1.959964,
): [number, number] | null {
  if (tN <= 0 || bN <= 0) return null;
  const p1 = tPass / tN;
  const p2 = bPass / bN;
  const [l1, u1] = wilson(tPass, tN, z);
  const [l2, u2] = wilson(bPass, bN, z);
  const d = p1 - p2;
  return [d - Math.sqrt((p1 - l1) ** 2 + (u2 - p2) ** 2), d + Math.sqrt((u1 - p1) ** 2 + (p2 - l2) ** 2)];
}

/**
 * One-sided permutation test that the treatment mean is lower, permuting arm labels only WITHIN each task
 * (so a hard task with many turns cannot masquerade as an arm effect). Null when no task has both arms.
 */
export function permutationLowerStratified(
  groups: { t: number[]; b: number[] }[],
  iterations = 20_000,
  seed = 1,
): number | null {
  const g = groups.filter((x) => x.t.length && x.b.length);
  if (!g.length) return null;
  const stat = (parts: { t: number[]; b: number[] }[]) =>
    mean(parts.flatMap((x) => x.t))! - mean(parts.flatMap((x) => x.b))!;
  const obs = stat(g);
  const rnd = prng(seed);
  let le = 0;
  for (let i = 0; i < iterations; i++) {
    const perm = g.map((x) => {
      const s = shuffle([...x.t, ...x.b], rnd);
      return { t: s.slice(0, x.t.length), b: s.slice(x.t.length) };
    });
    if (stat(perm) <= obs + 1e-12) le++;
  }
  return (le + 1) / (iterations + 1);
}
