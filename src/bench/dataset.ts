/**
 * Martian Code Review Bench (offline set, MIT): 50 real pull requests from Sentry, Grafana,
 * Cal.com, Discourse and Keycloak, each with human-verified "golden comments" — the bugs a good
 * reviewer should catch — labelled with severity and category.
 * Source: https://github.com/withmartian/code-review-benchmark (data vendored in bench/data).
 */
import { readdir, readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { parsePrUrl } from "../github/client.js";

export type Severity = "Low" | "Medium" | "High" | "Critical";
export interface GoldenComment { comment: string; severity: Severity; category: string }
export interface BenchCase { id: string; url: string; title: string; project: string; golden: GoldenComment[] }

/** Martian's scoring profiles: which golden-comment categories count. Core is the default. */
export const PROFILES = {
  strict: new Set(["bug", "security", "concurrency", "data", "api"]),
  core: new Set(["bug", "security", "concurrency", "data", "api", "perf", "test_gap", "doc_defect"]),
  all: new Set(["bug", "security", "concurrency", "data", "api", "perf", "test_gap", "doc_defect", "style", "speculative"]),
} as const;
export type Profile = keyof typeof PROFILES;

export const BENCH_DIR = fileURLToPath(new URL("../../bench/", import.meta.url));

export function caseId(url: string): string {
  const ref = parsePrUrl(url);
  if (!ref) throw new Error(`bad PR url in dataset: ${url}`);
  return `${ref.owner}__${ref.repo}__${ref.number}`.replace(/[^\w.-]/g, "_");
}

export async function loadDataset(dir = `${BENCH_DIR}data/golden`): Promise<BenchCase[]> {
  const files = (await readdir(dir)).filter((f) => f.endsWith(".json")).sort();
  const cases: BenchCase[] = [];
  for (const file of files) {
    const project = file.replace(/\.json$/, "");
    for (const pr of JSON.parse(await readFile(`${dir}/${file}`, "utf8")) as any[]) {
      cases.push({ id: caseId(pr.url), url: pr.url, title: pr.pr_title, project, golden: pr.comments });
    }
  }
  return cases;
}
