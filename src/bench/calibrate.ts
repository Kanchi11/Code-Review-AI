#!/usr/bin/env node
/**
 * Judge calibration: how often does OUR judge agree with Martian's published judge
 * (Claude Sonnet 4.5) on the same candidates? Uses real reviews from two commercial tools
 * (vendored in bench/data/calibration.json) and reports raw agreement and Cohen's kappa,
 * at the level of candidates (is it a real issue?) and golden comments (was it caught?).
 *
 *   npm run bench:calibrate -- [--tool cubic-v2|coderabbit] [--limit 15] [--judge batched|pairwise]
 */
import "dotenv/config";
import { BENCH_DIR } from "./dataset.js";
import { argParser, createJudgeModel, readJson, slug, writeJson } from "./common.js";
import { judge, type JudgeStrategy } from "./judge.js";
import { mapWithConcurrency } from "../lib/semaphore.js";
import { cohensKappa } from "../lib/stats.js";

interface CalItem { url: string; candidates: string[]; candidateMatched: boolean[]; golden: string[]; goldenCaught: boolean[] }

const { opt } = argParser();
const tool = opt("tool") ?? "cubic-v2";
const strategy = (opt("judge") ?? "batched") as JudgeStrategy;
const data = await readJson<{ judge: string; tools: Record<string, CalItem[]> }>(`${BENCH_DIR}data/calibration.json`);
const items = (data?.tools[tool] ?? []).filter((i) => i.candidates.length && i.golden.length).slice(0, Number(opt("limit") ?? 15));
if (!items.length) throw new Error(`no calibration data for tool ${tool}`);

const model = createJudgeModel();
console.error(`Calibrating judge ${model.name} (${strategy}) against ${data!.judge} on ${items.length} PRs reviewed by ${tool}…`);

const ours = { cand: [] as boolean[], gold: [] as boolean[] };
const theirs = { cand: [] as boolean[], gold: [] as boolean[] };
let done = 0;
await mapWithConcurrency(items, 2, async (it) => {
  const matches = await judge(strategy, model, it.golden, it.candidates);
  const mc = new Set(matches.map((m) => m.candidate)), mg = new Set(matches.map((m) => m.golden));
  it.candidates.forEach((_, i) => { ours.cand.push(mc.has(i)); theirs.cand.push(it.candidateMatched[i]); });
  it.golden.forEach((_, i) => { ours.gold.push(mg.has(i)); theirs.gold.push(it.goldenCaught[i]); });
  console.error(`[${++done}/${items.length}] ${it.url}`);
});

const agree = (a: boolean[], b: boolean[]) => a.filter((x, i) => x === b[i]).length / a.length;
const result = {
  judge: model.name, strategy, reference: data!.judge, tool, prs: items.length,
  candidates: { n: ours.cand.length, agreement: agree(ours.cand, theirs.cand), kappa: cohensKappa(ours.cand, theirs.cand) },
  golden: { n: ours.gold.length, agreement: agree(ours.gold, theirs.gold), kappa: cohensKappa(ours.gold, theirs.gold) },
  date: new Date().toISOString(),
};
await writeJson(`${BENCH_DIR}results/calibration-${slug(model.name)}-${strategy}-${tool}.json`, result);
const pct = (x: number) => `${(x * 100).toFixed(1)}%`;
console.log(`candidate labels: agreement ${pct(result.candidates.agreement)}, κ = ${result.candidates.kappa.toFixed(2)} (n=${result.candidates.n})`);
console.log(`golden labels:    agreement ${pct(result.golden.agreement)}, κ = ${result.golden.kappa.toFixed(2)} (n=${result.golden.n})`);
console.log("κ > 0.6 is usually read as substantial agreement, > 0.8 as almost perfect.");
