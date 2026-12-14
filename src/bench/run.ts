#!/usr/bin/env node
/**
 * Runs CodeReview AI on Martian's Code Review Bench and scores it.
 *
 *   npm run bench -- --mode standard --name standard-gpt-oss-120b [--limit 5] [--only id,...]
 *                    [--project sentry] [--concurrency 2] [--judge batched|pairwise]
 *                    [--rereview] [--rejudge]
 *
 * Every review and judgement is saved under bench/results/<name>/ as soon as it finishes, so a run
 * can be interrupted (Ctrl+C, rate limits, laptop sleep) and resumed by running the same command.
 */
import "dotenv/config";
import { execSync } from "node:child_process";
import { setMaxListeners } from "node:events";
import { BENCH_DIR, loadDataset, type BenchCase } from "./dataset.js";
import { argParser, candidateText, createJudgeModel, readJson, slug, writeJson } from "./common.js";
import { judge, type JudgeMatch, type JudgeStrategy } from "./judge.js";
import { outcomeFor, score, type PrOutcome } from "./score.js";
import { mapWithConcurrency } from "../lib/semaphore.js";
import { percentile } from "../lib/stats.js";
import { createModel, withUsage, type Usage } from "../llm/model.js";
import { MODES, reviewPipeline, type PipelineResult, type ReviewMode } from "../pipeline/pipeline.js";

export interface ReviewRecord { id: string; url: string; result?: PipelineResult; usage?: Usage; latencyMs?: number; error?: string; trail?: string[] }
export interface JudgementRecord { id: string; judgeModel: string; strategy: JudgeStrategy; candidates: string[]; matches: JudgeMatch[] }

const { flag, opt } = argParser();
const mode = (opt("mode") ?? "standard") as ReviewMode;
if (!(mode in MODES)) throw new Error(`unknown mode ${mode}`);
const strategy = (opt("judge") ?? "batched") as JudgeStrategy;
const concurrency = Number(opt("concurrency") ?? 1);

process.env.GITHUB_CACHE_DIR ??= `${BENCH_DIR}.cache/github`;
if (!process.env.GITHUB_TOKEN) console.error("! GITHUB_TOKEN is not set: GitHub allows only 60 requests/hour without it. Create a token (no scopes needed) at https://github.com/settings/tokens");

const reviewerBase = createModel();
const judgeModel = createJudgeModel();
const name = slug(opt("name") ?? `${mode}-${reviewerBase.name}`);
const dir = `${BENCH_DIR}results/${name}`;

let cases: BenchCase[] = await loadDataset();
const only = opt("only")?.split(",");
if (only) cases = cases.filter((c) => only.includes(c.id));
if (opt("project")) cases = cases.filter((c) => c.project === opt("project"));
if (opt("limit")) cases = cases.slice(0, Number(opt("limit")));

let commit = "unknown";
try { commit = execSync("git rev-parse --short HEAD", { stdio: ["ignore", "pipe", "ignore"] }).toString().trim(); } catch { /* not a git checkout */ }
await writeJson(`${dir}/run.json`, { name, mode, config: MODES[mode], reviewer: reviewerBase.name, judge: judgeModel.name, strategy, commit, startedAt: new Date().toISOString() });

console.error(`▶ ${name}: ${cases.length} PRs · mode ${mode} · reviewer ${reviewerBase.name} · judge ${judgeModel.name} (${strategy})`);
let done = 0;
let quotaStop: string | undefined;        // set when the provider's daily quota runs out
const waitTime = (msg: string) => msg.match(/try again in ((?:\d+h)?(?:\d+m)?)([\d.]+)s/)?.slice(1).reduce((a, b, i) => a + (i ? `${Math.ceil(Number(b))}s` : b), "") ?? "a while";
const isDailyQuota = (msg: string) => /per day|\(TPD\)|\(RPD\)|daily/i.test(msg) && /429|rate limit/i.test(msg);

await mapWithConcurrency(cases, concurrency, async (c) => {
  const reviewPath = `${dir}/reviews/${c.id}.json`;
  const judgePath = `${dir}/judgements/${c.id}.json`;

  let rec = await readJson<ReviewRecord>(reviewPath);
  if (quotaStop && (!rec || rec.error)) { done++; return; }
  if (!rec || rec.error || flag("rereview")) {
    const model = withUsage(reviewerBase);
    const start = performance.now();
    const signal = AbortSignal.timeout(Number(process.env.BENCH_PR_TIMEOUT_MS ?? 20 * 60_000));   // raise for slow local models
    setMaxListeners(1000, signal);                      // one signal is shared by every request of the review
    const trail: string[] = [];                         // kept for failed reviews, to see what the agent did
    const onEvent = (e: any) => {
      if (e.type === "tool_call") trail.push(`${e.name}(${JSON.stringify(e.args).slice(0, 100)})`);
      else if (e.type === "tool_result" && e.isError) trail.push(`  error: ${e.preview.slice(0, 150)}`);
      else if (e.type === "status") trail.push(`# ${e.message}`);
    };
    try {
      const result = await reviewPipeline({ prUrl: c.url }, { model, mode, signal, onEvent });
      rec = { id: c.id, url: c.url, result, usage: model.usage, latencyMs: performance.now() - start };
    } catch (e) {
      rec = { id: c.id, url: c.url, error: (e as Error).message, usage: model.usage, trail: trail.slice(-40) };
      if (isDailyQuota(rec.error!)) quotaStop = waitTime(rec.error!);
    }
    await writeJson(reviewPath, rec);
  }

  let jr = await readJson<JudgementRecord>(judgePath);
  if (rec.result && (!jr || flag("rejudge") || flag("rereview"))) {
    const candidates = rec.result.review.findings.map(candidateText);
    try {
      const matches = await judge(strategy, judgeModel, c.golden.map((g) => g.comment), candidates);
      jr = { id: c.id, judgeModel: judgeModel.name, strategy, candidates, matches };
      await writeJson(judgePath, jr);
    } catch (e) {
      console.error(`  ✗ judge failed on ${c.id}: ${(e as Error).message}`);
      if (isDailyQuota((e as Error).message)) quotaStop = waitTime((e as Error).message);
    }
  }

  done++;
  const caught = jr ? new Set(jr.matches.map((m) => m.golden)).size : 0;
  console.error(`[${done}/${cases.length}] ${c.id}: ` + (rec.error ? `review failed: ${rec.error.slice(0, 120)}` :
    `${rec.result!.review.findings.length} findings, caught ${caught}/${c.golden.length} golden`));
});

// ---- Summary ----
const outcomes: PrOutcome[] = [], strict: PrOutcome[] = [];
const records: ReviewRecord[] = [];
for (const c of cases) {
  const rec = await readJson<ReviewRecord>(`${dir}/reviews/${c.id}.json`);
  const jr = await readJson<JudgementRecord>(`${dir}/judgements/${c.id}.json`);
  if (rec) records.push(rec);
  if (!rec?.result || !jr) continue;
  outcomes.push(outcomeFor(c.id, c.golden, jr.candidates.length, jr.matches));
  strict.push(outcomeFor(c.id, c.golden, jr.candidates.length, jr.matches, { oneToOne: true }));
}
const ok = records.filter((r) => r.result);
const tokens = ok.map((r) => (r.usage?.promptTokens ?? 0) + (r.usage?.completionTokens ?? 0));
const latency = ok.map((r) => (r.latencyMs ?? 0) / 1000);
const summary = {
  ...(await readJson<object>(`${dir}/run.json`)),
  finishedAt: new Date().toISOString(),
  cases: cases.length, completed: outcomes.length, failed: records.filter((r) => r.error).length,
  scores: { core: score(outcomes, "core"), strict: score(outcomes, "strict"), all: score(outcomes, "all"), core1to1: score(strict, "core") },
  cost: {
    tokensPerPr: tokens.length ? tokens.reduce((a, b) => a + b, 0) / tokens.length : 0,
    llmCallsPerPr: ok.length ? ok.reduce((n, r) => n + (r.usage?.calls ?? 0), 0) / ok.length : 0,
    latencyP50s: percentile(latency, 50), latencyP95s: percentile(latency, 95),
    findingsPerPr: ok.length ? ok.reduce((n, r) => n + r.result!.review.findings.length, 0) / ok.length : 0,
    droppedByVerifierPerPr: ok.length ? ok.reduce((n, r) => n + r.result!.meta.dropped, 0) / ok.length : 0,
  },
};
await writeJson(`${dir}/summary.json`, summary);

const s = summary.scores.core;
const pct = (x: number) => `${(x * 100).toFixed(1)}%`;
console.log(`\n${name} — ${summary.completed}/${summary.cases} PRs scored (core profile)`);
console.log(`precision ${pct(s.precision)} · recall ${pct(s.recall)} · F1 ${pct(s.f1)} [95% CI ${pct(s.f1CI[0])}–${pct(s.f1CI[1])}] · F2 ${pct(s.f2)}`);
console.log(`strict 1:1 F1 ${pct(summary.scores.core1to1.f1)} · ${summary.cost.tokensPerPr.toFixed(0)} tokens/PR · p50 ${summary.cost.latencyP50s.toFixed(0)}s · p95 ${summary.cost.latencyP95s.toFixed(0)}s`);
if (quotaStop) console.log(`\n⏸  Stopped early: the LLM provider's daily quota is used up. It resets in about ${quotaStop}; run the same command then to continue where it stopped.`);
else if (summary.failed) console.log(`${summary.failed} reviews failed; run the same command again to retry them.`);
console.log(`\nSaved to bench/results/${name}/. Run \`npm run bench:report\` to update bench/RESULTS.md.`);
