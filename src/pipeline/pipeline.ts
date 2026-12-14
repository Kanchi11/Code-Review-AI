/**
 * The review pipeline:
 *
 *   request ─▶ N reviewer agents (parallel, bounded) ─▶ aggregate (dedupe + quorum) ─▶ verifier ─▶ review
 *
 * Modes trade cost for quality:
 *   fast      1 reviewer, no verification          (~1× cost)
 *   standard  1 reviewer + verifier                (~1.2× cost)  default
 *   thorough  3 reviewers, quorum 2, + verifier    (~3.5× cost)
 *
 * Partial failure is tolerated: if one of three reviewers fails, the other two still produce a
 * review (the quorum shrinks to what is reachable).
 */
import { runReview, type AgentEvent, type ReviewRequest } from "../agent/agent.js";
import { mapWithConcurrency } from "../lib/semaphore.js";
import type { ChatModel } from "../llm/model.js";
import type { Review } from "../core/review.js";
import { aggregateReviews, verdictFor, type ScoredFinding } from "./aggregate.js";
import { verifyFindings } from "./verify.js";

export type ReviewMode = "fast" | "standard" | "thorough";
export interface PipelineConfig { samples: number; quorum: number; verify: boolean }

export const MODES: Record<ReviewMode, PipelineConfig> = {
  fast: { samples: 1, quorum: 1, verify: false },
  standard: { samples: 1, quorum: 1, verify: true },
  thorough: { samples: 3, quorum: 2, verify: true },
};

export interface PipelineOptions {
  model: ChatModel;
  /** Model for the verifier; defaults to `model`. */
  verifierModel?: ChatModel;
  mode?: ReviewMode;
  config?: Partial<PipelineConfig>;
  onEvent?: (e: AgentEvent) => void;
  signal?: AbortSignal;
  maxSteps?: number;
}

export interface PipelineResult {
  review: Review & { findings: ScoredFinding[] };
  meta: {
    mode: ReviewMode | "custom";
    config: PipelineConfig;
    reviewersSucceeded: number;
    candidates: number;            // findings before aggregation (all reviewers)
    clusters: number;              // distinct issues after deduplication
    afterQuorum: number;
    dropped: number;               // removed by the verifier
    verifierFailedOpen: boolean;
    timingsMs: { review: number; aggregate: number; verify: number; total: number };
  };
}

export async function reviewPipeline(req: ReviewRequest, opts: PipelineOptions): Promise<PipelineResult> {
  const mode = opts.mode ?? "standard";
  const config: PipelineConfig = { ...MODES[mode], ...opts.config };
  const emit = opts.onEvent ?? (() => {});
  const t0 = performance.now();

  // 1. Independent reviewers. Diversity comes from sampling temperature.
  const settled = await mapWithConcurrency(Array.from({ length: config.samples }, (_, i) => i), config.samples, async (i) => {
    try {
      return await runReview(req, {
        model: opts.model, onEvent: emit, signal: opts.signal, maxSteps: opts.maxSteps,
        temperature: config.samples > 1 ? 0.7 : 0.2,
        label: config.samples > 1 ? `reviewer ${i + 1}/${config.samples}` : undefined,
      });
    } catch (e) {
      if (opts.signal?.aborted || config.samples === 1) throw e;
      emit({ type: "status", message: `reviewer ${i + 1} failed: ${(e as Error).message}` });
      return null;
    }
  });
  const reviews = settled.filter((r): r is Review => r !== null);
  if (!reviews.length) throw new Error("All reviewers failed");
  const t1 = performance.now();

  // 2. Deduplicate and vote.
  const { review: merged, clusters } = aggregateReviews(reviews, config.quorum);
  if (config.samples > 1)
    emit({ type: "status", message: `merged ${reviews.reduce((n, r) => n + r.findings.length, 0)} findings from ${reviews.length} reviewers into ${clusters} issues; ${merged.findings.length} raised by at least ${Math.min(config.quorum, reviews.length)}` });
  const t2 = performance.now();

  // 3. Verify.
  let findings = merged.findings, dropped = 0, failedOpen = false;
  if (config.verify && findings.length) {
    emit({ type: "status", message: `verifying ${findings.length} finding${findings.length === 1 ? "" : "s"} against the code…` });
    const v = await verifyFindings(opts.verifierModel ?? opts.model, req, findings, { signal: opts.signal });
    findings = v.kept; dropped = v.dropped.length; failedOpen = v.failedOpen;
    emit({ type: "verification", kept: v.kept.length, dropped: v.dropped.length, reasons: v.dropped.map((d) => ({ title: d.finding.title, reason: d.reason })) });
  }
  const t3 = performance.now();

  const review = {
    ...merged,
    findings,
    verdict: dropped ? verdictFor(findings) : merged.verdict,
  };
  emit({ type: "review", review });
  return {
    review,
    meta: {
      mode: opts.config ? "custom" : mode,
      config,
      reviewersSucceeded: reviews.length,
      candidates: reviews.reduce((n, r) => n + r.findings.length, 0),
      clusters,
      afterQuorum: merged.findings.length,
      dropped,
      verifierFailedOpen: failedOpen,
      timingsMs: { review: t1 - t0, aggregate: t2 - t1, verify: t3 - t2, total: t3 - t0 },
    },
  };
}
