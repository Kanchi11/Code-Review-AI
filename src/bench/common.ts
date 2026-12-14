import { existsSync } from "node:fs";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { createModel, type ChatModel } from "../llm/model.js";
import type { ScoredFinding } from "../pipeline/aggregate.js";

export function argParser(argv = process.argv.slice(2)) {
  return {
    flag: (n: string) => argv.includes(`--${n}`),
    opt: (n: string) => { const i = argv.indexOf(`--${n}`); return i >= 0 ? argv[i + 1] : undefined; },
  };
}

/** Atomic write (temp file + rename) so an interrupted run never leaves a half-written result. */
export async function writeJson(path: string, value: unknown) {
  await mkdir(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.tmp`;
  await writeFile(tmp, JSON.stringify(value, null, 2));
  await rename(tmp, path);
}

export async function readJson<T>(path: string): Promise<T | undefined> {
  if (!existsSync(path)) return undefined;
  return JSON.parse(await readFile(path, "utf8")) as T;
}

/** The judge can use a different (ideally stronger, independent) model than the reviewer. */
export function createJudgeModel(): ChatModel {
  return createModel({
    apiKey: process.env.JUDGE_API_KEY,
    baseURL: process.env.JUDGE_BASE_URL,
    model: process.env.JUDGE_MODEL,
  });
}

export const slug = (s: string) => s.replace(/[^\w.-]+/g, "_");

/** How a finding is shown to the judge: like an inline review comment. */
export const candidateText = (f: ScoredFinding) => `${f.file}:${f.line} — ${f.title}. ${f.explanation}`;
