#!/usr/bin/env node
/**
 * codereview-ai <pull-request-url | file> [--mode fast|standard|thorough] [--focus a,b]
 *               [--post] [--json] [--fail-on-critical]
 * Progress goes to stderr; the review (markdown or JSON) goes to stdout, so it can be piped.
 * Exit codes: 0 ok, 1 critical finding with --fail-on-critical, 2 usage error, 3 review failed.
 */
import "dotenv/config";
import { readFile } from "node:fs/promises";
import { basename, extname } from "node:path";
import type { AgentEvent } from "./agent/agent.js";
import { publishReview, reviewToMarkdown } from "./core/publish.js";
import { FOCUS_AREAS, type Focus } from "./core/review.js";
import { parsePrUrl } from "./github/client.js";
import { createModel, withUsage } from "./llm/model.js";
import { reviewPipeline, MODES, type ReviewMode } from "./pipeline/pipeline.js";

const USAGE = "Usage: codereview-ai <pull-request-url | file> [--mode fast|standard|thorough] [--focus security,performance] [--post] [--json] [--fail-on-critical]";
const args = process.argv.slice(2);
const valueFlags = new Set(["--focus", "--mode"]);
const flag = (n: string) => args.includes(`--${n}`);
const opt = (n: string) => { const i = args.indexOf(`--${n}`); return i >= 0 ? args[i + 1] : undefined; };
const target = args.find((a, i) => !a.startsWith("--") && !valueFlags.has(args[i - 1]));

if (!target || flag("help")) { console.error(USAGE); process.exit(target ? 0 : 2); }

const mode = (opt("mode") ?? process.env.REVIEW_MODE ?? "standard") as ReviewMode;
if (!(mode in MODES)) { console.error(`Unknown mode "${mode}". ${USAGE}`); process.exit(2); }
const focus = opt("focus")?.split(",").filter((f): f is Focus => (FOCUS_AREAS as readonly string[]).includes(f));
const pr = parsePrUrl(target);

const log = (e: AgentEvent) => {
  if (e.type === "status") console.error(`… ${e.message}`);
  if (e.type === "tool_call") console.error(`→ ${e.name}(${JSON.stringify(e.args).slice(0, 110)})`);
  if (e.type === "tool_result" && e.isError) console.error(`  ✗ ${e.preview}`);
  if (e.type === "verification") {
    console.error(`✓ verifier kept ${e.kept}, dropped ${e.dropped}`);
    for (const r of e.reasons) console.error(`  ✗ ${r.title}: ${r.reason}`);
  }
};

const model = withUsage(createModel());
try {
  const { review, meta } = await reviewPipeline(
    pr ? { prUrl: target, focus } : { code: await readFile(target, "utf8"), language: extname(target).slice(1), filename: basename(target), focus },
    { model, mode, onEvent: log },
  );
  console.log(flag("json") ? JSON.stringify({ ...review, meta, usage: model.usage }, null, 2) : reviewToMarkdown(review));
  console.error(`\n${mode} · ${(meta.timingsMs.total / 1000).toFixed(1)}s · ${model.usage.calls} LLM calls · ${model.usage.promptTokens + model.usage.completionTokens} tokens`);

  if (flag("post")) {
    if (!pr) { console.error("--post only works with a pull request URL"); process.exit(2); }
    const res = await publishReview(pr, review.summary, review.findings, review.verdict);
    console.error(`✓ Posted review (${res.inline} inline comments): ${res.url}`);
  }
  if (flag("fail-on-critical") && review.findings.some((f) => f.severity === "critical")) process.exit(1);
} catch (e) {
  console.error(`✗ ${(e as Error).message}`);
  process.exit(3);
}
