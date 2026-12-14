import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { loadDataset, type GoldenComment } from "../src/bench/dataset.js";
import { judgeBatched, judgePairwise, parseJsonObject } from "../src/bench/judge.js";
import { outcomeFor, score, type PrOutcome } from "../src/bench/score.js";
import { call, scriptedModel } from "./helpers.js";

const g = (category: string, severity: GoldenComment["severity"] = "High", comment = category): GoldenComment => ({ comment, category, severity });

describe("dataset", () => {
  it("loads Martian's 50 PRs and 173 golden comments", async () => {
    const cases = await loadDataset();
    expect(cases).toHaveLength(50);
    expect(cases.reduce((n, c) => n + c.golden.length, 0)).toBe(173);
    expect(new Set(cases.map((c) => c.id)).size).toBe(50);
  });
});

describe("scoring", () => {
  it("reproduces Martian's published leaderboard numbers exactly (parity with their scorer)", () => {
    const perPr = JSON.parse(readFileSync(new URL("./fixtures/martian-sonnet-perpr.json", import.meta.url), "utf8")) as Record<string, { url: string; tp: string[]; fn: string[]; fp: number }[]>;
    const reference = JSON.parse(readFileSync(new URL("../bench/data/reference.json", import.meta.url), "utf8")).judges["claude-sonnet-4.5"];
    let checked = 0;
    for (const [tool, prs] of Object.entries(perPr)) {
      const outcomes: PrOutcome[] = prs.map((p) => ({ id: p.url, tp: p.tp.map((c) => g(c)), fn: p.fn.map((c) => g(c)), fp: p.fp }));
      for (const profile of ["core", "strict", "all"] as const) {
        const ours = score(outcomes, profile, { ci: false });
        const theirs = reference[profile][tool];
        expect({ tool, profile, tp: ours.tp, fp: ours.fp, fn: ours.fn }).toEqual({ tool, profile, tp: theirs.tp, fp: theirs.fp, fn: theirs.fn });
        expect(ours.f1).toBeCloseTo(theirs.f1, 3);
        checked++;
      }
    }
    expect(checked).toBeGreaterThanOrEqual(60);
  });

  it("follows Martian's matching rules: any-match TP, unmatched candidates are FP, excluded categories are neutral", () => {
    const golden = [g("bug", "Critical"), g("security"), g("style")];
    // candidate 0 matches two bugs, candidate 1 matches only the style comment, candidate 2 matches nothing
    const o = outcomeFor("pr", golden, 3, [
      { golden: 0, candidate: 0, confidence: 0.9 }, { golden: 1, candidate: 0, confidence: 0.8 }, { golden: 2, candidate: 1, confidence: 0.9 },
    ]);
    const s = score([o], "core", { ci: false });
    expect([s.tp, s.fp, s.fn]).toEqual([2, 1, 0]);          // style match is matched-excluded, not FP
    expect(s.recallBySeverity.Critical).toEqual({ caught: 1, total: 1 });
  });

  it("strict 1:1 credits each finding with at most one golden comment", () => {
    const golden = [g("bug"), g("security")];
    const matches = [{ golden: 0, candidate: 0, confidence: 1 }, { golden: 1, candidate: 0, confidence: 1 }];
    expect(score([outcomeFor("pr", golden, 1, matches)], "core", { ci: false }).tp).toBe(2);
    expect(score([outcomeFor("pr", golden, 1, matches, { oneToOne: true })], "core", { ci: false }).tp).toBe(1);
  });
});

describe("judge", () => {
  it("batched: maps chunk-local indices back and drops out-of-range pairs", async () => {
    const candidates = Array.from({ length: 30 }, (_, i) => `candidate ${i}`);
    const model = scriptedModel((messages) => {
      const isSecondChunk = String(messages[1].content).includes("candidate 25");
      return { tool_calls: [call("j", "submit_matches", { matches: isSecondChunk
        ? [{ golden: 0, candidate: 2, confidence: 0.9, reasoning: "same" }]
        : [{ golden: 1, candidate: 3, confidence: 0.8, reasoning: "same" }, { golden: 9, candidate: 0, confidence: 1, reasoning: "bogus" }] })] };
    });
    const matches = await judgeBatched(model, ["bug A", "bug B"], candidates);
    expect(matches.map((m) => [m.golden, m.candidate])).toEqual([[1, 3], [0, 27]]);
  });

  it("batched: retries once on invalid output", async () => {
    const model = scriptedModel([
      { tool_calls: [call("j", "submit_matches", { wrong: true })] },
      { tool_calls: [call("j", "submit_matches", { matches: [] })] },
    ]);
    expect(await judgeBatched(model, ["a"], ["b"])).toEqual([]);
    expect(model.seen).toHaveLength(2);
  });

  it("pairwise: uses Martian's prompt and parses its JSON verdicts", async () => {
    const model = scriptedModel((messages) => ({ content: String(messages[0].content).includes("Candidate Issue (from the tool's review):\nSQL")
      ? 'Sure: {"reasoning": "same", "match": true, "confidence": 0.9}' : '{"reasoning": "different", "match": false, "confidence": 0.1}' }));
    const matches = await judgePairwise(model, ["SQL injection in login"], ["SQL injection via email", "Typo in docs"]);
    expect(matches).toEqual([{ golden: 0, candidate: 0, confidence: 0.9, reasoning: "same" }]);
    expect(() => parseJsonObject("no json")).toThrow();
  });
});
