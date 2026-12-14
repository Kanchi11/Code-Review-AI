/**
 * LLM judge: decides which review findings describe the same underlying issue as which golden
 * comments. Two strategies:
 *
 * - "batched" (default): one call per PR sees all golden comments and all candidates and returns
 *   the matching pairs. ~|golden|×|candidates| times cheaper than pairwise, which matters on
 *   rate-limited free tiers.
 * - "pairwise": Martian's exact protocol and prompt, one call per (golden, candidate) pair.
 *
 * Use `npm run bench:calibrate` to measure agreement with Martian's own judge before trusting
 * either one.
 */
import { z } from "zod";
import { mapWithConcurrency } from "../lib/semaphore.js";
import type { ChatModel, Tool } from "../llm/model.js";
import { invalidToolName } from "../agent/agent.js";

export interface JudgeMatch { golden: number; candidate: number; confidence: number; reasoning?: string }
export type JudgeStrategy = "batched" | "pairwise";

const MatchesSchema = z.object({
  matches: z.array(z.object({
    golden: z.number().int().nonnegative(),
    candidate: z.number().int().nonnegative(),
    confidence: z.number().min(0).max(1),
    reasoning: z.string(),
  })),
});

const SUBMIT: Tool = {
  type: "function",
  function: { name: "submit_matches", description: "Submit every matching (golden, candidate) pair.", parameters: z.toJSONSchema(MatchesSchema) as Record<string, unknown> },
};

const BATCH_SYSTEM = `You are evaluating AI code review tools.
You get the golden (expected) review comments for a pull request and the candidate issues one tool reported.
Find every pair where the candidate identifies the SAME underlying issue as the golden comment.
- Accept semantic matches: different wording is fine if it is the same problem.
- Focus on whether they point to the same bug, concern or code issue; a generic remark that merely
  touches the same file is not a match.
- A candidate may match more than one golden comment only if it genuinely describes each of them.
Report each match with a confidence from 0 to 1 and a brief reasoning. Report nothing for non-matches.
Answer by calling submit_matches.`;

export async function judgeBatched(model: ChatModel, golden: string[], candidates: string[], signal?: AbortSignal): Promise<JudgeMatch[]> {
  if (!golden.length || !candidates.length) return [];
  const out: JudgeMatch[] = [];
  const CHUNK = 25;                                     // keep prompts small for long reviews
  for (let start = 0; start < candidates.length; start += CHUNK) {
    const chunk = candidates.slice(start, start + CHUNK);
    const user = `## Golden comments\n${golden.map((g, i) => `G${i}: ${g}`).join("\n\n")}\n\n## Candidate issues\n${chunk.map((c, i) => `C${i}: ${c}`).join("\n\n")}`;
    let parsed: z.infer<typeof MatchesSchema> | undefined;
    for (let attempt = 0; attempt < 3 && !parsed; attempt++) {
      let message;
      try {
        ({ message } = await model.complete(
          [{ role: "system", content: BATCH_SYSTEM }, { role: "user", content: user }],
          [SUBMIT], { type: "function", function: { name: "submit_matches" } }, { signal, temperature: 0 },
        ));
      } catch (e) {
        if (invalidToolName(e) === undefined) throw e;   // model called a tool it wasn't given: retry
        continue;
      }
      const call = message.tool_calls?.find((c) => c.type === "function");
      try {
        const r = MatchesSchema.safeParse(JSON.parse(call && call.type === "function" ? call.function.arguments : "{}"));
        if (r.success) parsed = r.data;
      } catch { /* retry */ }
    }
    if (!parsed) throw new Error("judge returned invalid output three times");
    for (const m of parsed.matches) {
      if (m.golden < golden.length && m.candidate < chunk.length) out.push({ ...m, candidate: m.candidate + start });
    }
  }
  return out;
}

/** Martian's judge prompt, verbatim (offline/code_review_benchmark/step3_judge_comments.py). */
const PAIRWISE_PROMPT = (golden: string, candidate: string) => `You are evaluating AI code review tools.
Determine if the candidate issue matches the golden (expected) comment.

Golden Comment (the issue we're looking for):
${golden}

Candidate Issue (from the tool's review):
${candidate}

Instructions:
- Determine if the candidate identifies the SAME underlying issue as the golden comment
- Accept semantic matches - different wording is fine if it's the same problem
- Focus on whether they point to the same bug, concern, or code issue

Respond with ONLY a JSON object:
{"reasoning": "brief explanation", "match": true/false, "confidence": 0.0-1.0}`;

export function parseJsonObject(text: string): any {
  const m = text.match(/\{[\s\S]*\}/);
  if (!m) throw new Error("no JSON object in judge reply");
  return JSON.parse(m[0]);
}

export async function judgePairwise(model: ChatModel, golden: string[], candidates: string[], { concurrency = 4, signal }: { concurrency?: number; signal?: AbortSignal } = {}): Promise<JudgeMatch[]> {
  const pairs = golden.flatMap((_, g) => candidates.map((_, c) => ({ g, c })));
  const results = await mapWithConcurrency(pairs, concurrency, async ({ g, c }) => {
    const { message } = await model.complete([{ role: "user", content: PAIRWISE_PROMPT(golden[g], candidates[c]) }], [], undefined, { signal, temperature: 0 });
    const r = parseJsonObject(message.content ?? "");
    return r.match === true ? { golden: g, candidate: c, confidence: Number(r.confidence ?? 1), reasoning: r.reasoning } : null;
  });
  return results.filter((m): m is NonNullable<typeof m> => m !== null);
}

export function judge(strategy: JudgeStrategy, model: ChatModel, golden: string[], candidates: string[], signal?: AbortSignal) {
  return strategy === "pairwise" ? judgePairwise(model, golden, candidates, { signal }) : judgeBatched(model, golden, candidates, signal);
}
