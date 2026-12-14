/** Small statistics helpers for the benchmark report. */

export function percentile(values: number[], p: number): number {
  if (!values.length) return NaN;
  const s = [...values].sort((a, b) => a - b);
  const idx = (p / 100) * (s.length - 1);              // linear interpolation between closest ranks
  const lo = Math.floor(idx), hi = Math.ceil(idx);
  return s[lo] + (s[hi] - s[lo]) * (idx - lo);
}

export function fBeta(precision: number, recall: number, beta = 1): number {
  const b2 = beta * beta;
  const d = b2 * precision + recall;
  return d > 0 ? ((1 + b2) * precision * recall) / d : 0;
}

/** Seeded PRNG (mulberry32) so bootstrap intervals are reproducible run to run. */
export function seededRandom(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Percentile bootstrap confidence interval. PRs are the unit of resampling (bugs inside one PR
 * are correlated), so we resample PRs with replacement and recompute the statistic.
 */
export function bootstrapCI<T>(
  items: T[], statistic: (sample: T[]) => number,
  { iterations = 2000, alpha = 0.05, seed = 42 } = {},
): [number, number] {
  if (!items.length) return [NaN, NaN];
  const rand = seededRandom(seed);
  const stats: number[] = [];
  for (let i = 0; i < iterations; i++) {
    const sample = Array.from({ length: items.length }, () => items[Math.floor(rand() * items.length)]);
    stats.push(statistic(sample));
  }
  return [percentile(stats, (alpha / 2) * 100), percentile(stats, (1 - alpha / 2) * 100)];
}

/** Cohen's kappa for two raters' binary labels: agreement corrected for chance. */
export function cohensKappa(a: boolean[], b: boolean[]): number {
  if (a.length !== b.length || !a.length) throw new Error("need two equal, non-empty label arrays");
  const n = a.length;
  let agree = 0, aYes = 0, bYes = 0;
  for (let i = 0; i < n; i++) {
    if (a[i] === b[i]) agree++;
    if (a[i]) aYes++;
    if (b[i]) bYes++;
  }
  const po = agree / n;
  const pe = (aYes / n) * (bYes / n) + (1 - aYes / n) * (1 - bYes / n);
  return pe === 1 ? 1 : (po - pe) / (1 - pe);
}
