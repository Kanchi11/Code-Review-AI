/**
 * Scoring, following Martian's offline methodology so numbers are comparable with its leaderboard:
 *
 * - A golden comment is caught (TP) if any candidate matches it.
 * - A candidate is a false positive if it matches no golden comment at all.
 * - Profiles restrict which golden categories count (core = default). A candidate that only
 *   matches an excluded category is "matched-excluded": neither rewarded nor penalised.
 * - Precision/recall are micro-averaged over all PRs (sum TP/FP/FN, then divide).
 *
 * We add two things Martian doesn't report:
 * - A strict 1:1 variant using maximum bipartite matching (Hopcroft–Karp), so one vague finding
 *   can't be credited with several bugs.
 * - 95% bootstrap confidence intervals over PRs, because 50 PRs is a small sample and a
 *   2-point F1 difference is often noise.
 */
import { maxBipartiteMatching } from "../lib/matching.js";
import { bootstrapCI, fBeta } from "../lib/stats.js";
import { PROFILES, type GoldenComment, type Profile } from "./dataset.js";
import type { JudgeMatch } from "./judge.js";

/** Per-PR outcome in the same shape Martian's evaluations reduce to. */
export interface PrOutcome { id: string; tp: GoldenComment[]; fn: GoldenComment[]; fp: number }

export function outcomeFor(id: string, golden: GoldenComment[], candidateCount: number, matches: JudgeMatch[], { oneToOne = false, minConfidence = 0 } = {}): PrOutcome {
  const valid = matches.filter((m) => m.confidence >= minConfidence && m.golden < golden.length && m.candidate < candidateCount);
  let matchedGolden: Set<number>, matchedCandidates: Set<number>;
  if (oneToOne) {
    const edges = golden.map((_, g) => valid.filter((m) => m.golden === g).map((m) => m.candidate));
    const pairing = maxBipartiteMatching(golden.length, candidateCount, edges);
    matchedGolden = new Set(pairing.flatMap((c, g) => (c >= 0 ? [g] : [])));
    matchedCandidates = new Set(pairing.filter((c) => c >= 0));
  } else {
    matchedGolden = new Set(valid.map((m) => m.golden));
    matchedCandidates = new Set(valid.map((m) => m.candidate));
  }
  return {
    id,
    tp: golden.filter((_, g) => matchedGolden.has(g)),
    fn: golden.filter((_, g) => !matchedGolden.has(g)),
    fp: candidateCount - matchedCandidates.size,
  };
}

export interface Score {
  prs: number; tp: number; fp: number; fn: number;
  precision: number; recall: number; f1: number; f2: number;
  f1CI: [number, number];
  recallBySeverity: Record<string, { caught: number; total: number }>;
  recallByCategory: Record<string, { caught: number; total: number }>;
}

function totals(outcomes: PrOutcome[], cats: ReadonlySet<string>) {
  let tp = 0, fp = 0, fn = 0;
  for (const o of outcomes) {
    tp += o.tp.filter((g) => cats.has(g.category)).length;
    fn += o.fn.filter((g) => cats.has(g.category)).length;
    fp += o.fp;
  }
  const precision = tp + fp ? tp / (tp + fp) : 0;
  const recall = tp + fn ? tp / (tp + fn) : 0;
  return { tp, fp, fn, precision, recall };
}

export function score(outcomes: PrOutcome[], profile: Profile = "core", { ci = true } = {}): Score {
  const cats = PROFILES[profile];
  const t = totals(outcomes, cats);
  const bucket = (key: (g: GoldenComment) => string) => {
    const out: Record<string, { caught: number; total: number }> = {};
    for (const o of outcomes) {
      for (const g of o.tp) if (cats.has(g.category)) { (out[key(g)] ??= { caught: 0, total: 0 }).caught++; out[key(g)].total++; }
      for (const g of o.fn) if (cats.has(g.category)) (out[key(g)] ??= { caught: 0, total: 0 }).total++;
    }
    return out;
  };
  return {
    prs: outcomes.length, ...t,
    f1: fBeta(t.precision, t.recall, 1),
    f2: fBeta(t.precision, t.recall, 2),
    f1CI: ci ? bootstrapCI(outcomes, (s) => { const x = totals(s, cats); return fBeta(x.precision, x.recall, 1); }) : [NaN, NaN],
    recallBySeverity: bucket((g) => g.severity),
    recallByCategory: bucket((g) => g.category),
  };
}
