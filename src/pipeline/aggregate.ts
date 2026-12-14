/**
 * Merging findings from several independent reviews ("self-consistency" / multi-review
 * aggregation; SWR-Bench reports this raises F1 substantially).
 *
 * 1. Build a similarity graph: two findings are the same issue when they are in the same file,
 *    on nearby lines and describe similar problems (Jaccard over words).
 * 2. Connected components of that graph (union-find) are the distinct issues.
 * 3. Keep an issue only if at least `quorum` different reviewers raised it. Random one-off
 *    hallucinations rarely repeat across samples; real bugs usually do.
 *
 * Pairwise comparison is O(n²) in the number of findings, fine for the tens we see per PR.
 */
import { jaccard } from "../lib/similarity.js";
import { UnionFind } from "../lib/unionFind.js";
import type { Finding, Review } from "../core/review.js";

export interface ScoredFinding extends Finding {
  /** Fraction of reviewers that raised this issue (1 = all of them). */
  support?: number;
  verified?: boolean;
}

export const SEVERITY_RANK: Record<Finding["severity"], number> = { critical: 3, major: 2, minor: 1, nit: 0 };

export interface SimilarityOptions { lineWindow?: number; minSimilarity?: number }

export function sameIssue(a: Finding, b: Finding, { lineWindow = 3, minSimilarity = 0.25 }: SimilarityOptions = {}): boolean {
  if (a.file !== b.file) return false;
  const sim = jaccard(`${a.title} ${a.explanation}`, `${b.title} ${b.explanation}`);
  if (a.line === b.line) return sim >= minSimilarity / 2;
  if (Math.abs(a.line - b.line) <= lineWindow) return sim >= minSimilarity;
  return sim >= 0.6;                                      // same problem cited on a different line
}

export interface Cluster { members: { finding: Finding; sample: number }[]; samples: Set<number>; representative: ScoredFinding }

export function clusterFindings(sets: Finding[][], opts?: SimilarityOptions): Cluster[] {
  const flat = sets.flatMap((findings, sample) => findings.map((finding) => ({ finding, sample })));
  const uf = new UnionFind(flat.length);
  for (let i = 0; i < flat.length; i++)
    for (let j = i + 1; j < flat.length; j++)
      if (sameIssue(flat[i].finding, flat[j].finding, opts)) uf.union(i, j);

  return uf.groups().map((idx) => {
    const members = idx.map((i) => flat[i]);
    const samples = new Set(members.map((m) => m.sample));
    // Representative: most severe, then most detailed explanation.
    const best = [...members].sort((x, y) =>
      SEVERITY_RANK[y.finding.severity] - SEVERITY_RANK[x.finding.severity] ||
      y.finding.explanation.length - x.finding.explanation.length)[0].finding;
    return { members, samples, representative: { ...best, support: samples.size / Math.max(1, sets.length) } };
  });
}

function median(xs: number[]) {
  const s = [...xs].sort((a, b) => a - b);
  return s.length % 2 ? s[(s.length - 1) / 2] : Math.round((s[s.length / 2 - 1] + s[s.length / 2]) / 2);
}

export function verdictFor(findings: Finding[]): Review["verdict"] {
  if (findings.some((f) => f.severity === "critical" || f.severity === "major")) return "request_changes";
  return findings.length ? "comment" : "approve";
}

/** Merges reviews into one; with a single review this just removes duplicate findings. */
export function aggregateReviews(reviews: Review[], quorum = 1, opts?: SimilarityOptions): { review: Review & { findings: ScoredFinding[] }; clusters: number } {
  if (!reviews.length) throw new Error("nothing to aggregate");
  const clusters = clusterFindings(reviews.map((r) => r.findings), opts);
  const q = Math.min(quorum, reviews.length);
  const findings = clusters
    .filter((c) => c.samples.size >= q)
    .map((c) => c.representative)
    .sort((a, b) => SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity] || a.file.localeCompare(b.file) || a.line - b.line);
  return {
    review: {
      summary: reviews[0].summary,
      verdict: reviews.length > 1 ? verdictFor(findings) : reviews[0].verdict,
      score: median(reviews.map((r) => r.score)),
      findings,
    },
    clusters: clusters.length,
  };
}
