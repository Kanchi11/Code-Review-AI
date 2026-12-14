import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Finding, Review } from "../src/core/review.js";
import { clearGitHubCache } from "../src/github/client.js";
import { aggregateReviews, clusterFindings, sameIssue } from "../src/pipeline/aggregate.js";
import { reviewPipeline } from "../src/pipeline/pipeline.js";
import { verifyFindings } from "../src/pipeline/verify.js";
import { call, scriptedModel, sqlFinding, stubGitHub } from "./helpers.js";

beforeEach(() => clearGitHubCache());
afterEach(() => vi.unstubAllGlobals());

const f = (over: Partial<Finding>): Finding => ({
  file: "a.ts", line: 10, severity: "major", category: "correctness",
  title: "Null dereference of user", explanation: "user can be null when the session expired", ...over,
});
const review = (findings: Finding[], score = 70): Review => ({ summary: "s", verdict: "comment", score, findings });

describe("aggregation", () => {
  it("treats nearby, similar findings in the same file as one issue", () => {
    expect(sameIssue(f({}), f({ line: 12, title: "user may be null", explanation: "null user after session expired" }))).toBe(true);
    expect(sameIssue(f({}), f({ file: "b.ts" }))).toBe(false);
    expect(sameIssue(f({}), f({ line: 11, title: "SQL injection", explanation: "query concatenates input" }))).toBe(false);
  });

  it("clusters across reviewers and keeps the most severe representative", () => {
    const clusters = clusterFindings([
      [f({ severity: "minor" })],
      [f({ line: 11, severity: "critical", explanation: "user can be null when the session expired, crashing checkout" })],
      [f({ file: "z.ts", title: "Unrelated", explanation: "something else entirely" })],
    ]);
    expect(clusters).toHaveLength(2);
    const big = clusters.find((c) => c.members.length === 2)!;
    expect(big.representative.severity).toBe("critical");
    expect(big.representative.support).toBeCloseTo(2 / 3);
  });

  it("applies the quorum: one-off findings are dropped when 3 reviewers vote with quorum 2", () => {
    const real = f({});
    const hallucination = f({ file: "x.ts", title: "Imaginary leak", explanation: "invented" });
    const { review: out } = aggregateReviews([review([real, hallucination], 60), review([real], 70), review([f({ line: 9 })], 80)], 2);
    expect(out.findings.map((x) => x.file)).toEqual(["a.ts"]);
    expect(out.score).toBe(70);                     // median
    expect(out.verdict).toBe("request_changes");    // a major finding survived
  });

  it("with one review it only removes duplicates", () => {
    const { review: out } = aggregateReviews([review([f({}), f({ line: 10 })])], 1);
    expect(out.findings).toHaveLength(1);
  });
});

describe("verifier", () => {
  it("drops rejected findings and keeps confirmed ones", async () => {
    const model = scriptedModel([{ tool_calls: [call("v", "submit_verdicts", { verdicts: [
      { index: 0, verdict: "confirmed", reason: "real" },
      { index: 1, verdict: "rejected", reason: "speculative" },
    ] })] }]);
    const res = await verifyFindings(model, { code: "line1\nline2" }, [f({}), f({ title: "Maybe consider renaming", line: 2 })]);
    expect(res.kept.map((k) => k.title)).toEqual(["Null dereference of user"]);
    expect(res.dropped[0].reason).toBe("speculative");
    expect(model.seen[0].tools).toEqual(["submit_verdicts"]);
    expect(model.seen[0].messages[1].content).toContain("line2");
  });

  it("fails open when the verifier returns garbage", async () => {
    const model = scriptedModel([{ tool_calls: [call("v", "submit_verdicts", { nope: true })] }]);
    const res = await verifyFindings(model, { code: "x" }, [f({})]);
    expect(res.kept).toHaveLength(1);
    expect(res.failedOpen).toBe(true);
  });

  it("gives the verifier the PR diff for the files in question", async () => {
    stubGitHub();
    const model = scriptedModel([{ tool_calls: [call("v", "submit_verdicts", { verdicts: [{ index: 0, verdict: "confirmed", reason: "yes" }] })] }]);
    await verifyFindings(model, { prUrl: "https://github.com/acme/shop/pull/7" }, [{ ...sqlFinding }]);
    expect(model.seen[0].messages[1].content).toContain("### src/user.js (diff");
  });
});

describe("pipeline", () => {
  /** Answers like a reviewer or a verifier depending on which tool it is offered. */
  const roleModel = (findingsPerReview: Finding[][], reject: string[] = []) => {
    let n = 0;
    return scriptedModel((messages, tools) => {
      if (tools.includes("submit_verdicts")) {
        const text = String(messages[1].content);
        const idx = [...text.matchAll(/^\[(\d+)\] .*$/gm)].map((m) => ({ i: Number(m[1]), line: m[0] }));
        return { tool_calls: [call("v", "submit_verdicts", { verdicts: idx.map(({ i, line }) => ({
          index: i, verdict: reject.some((r) => line.includes(r)) ? "rejected" : "confirmed", reason: "checked" })) })] };
      }
      return { tool_calls: [call(`r${n}`, "submit_review", { summary: "s", verdict: "comment", score: 70, findings: findingsPerReview[n++ % findingsPerReview.length] })] };
    });
  };

  it("standard mode: one reviewer then the verifier", async () => {
    const model = roleModel([[f({}), f({ file: "b.ts", title: "Possibly confusing name", explanation: "consider renaming" })]], ["confusing"]);
    const events: string[] = [];
    const { review: out, meta } = await reviewPipeline({ code: "x" }, { model, onEvent: (e) => events.push(e.type) });
    expect(out.findings.map((x) => x.file)).toEqual(["a.ts"]);
    expect(meta).toMatchObject({ reviewersSucceeded: 1, candidates: 2, dropped: 1 });
    expect(events.at(-1)).toBe("review");
    expect(events).toContain("verification");
  });

  it("thorough mode: 3 reviewers vote, survives one failing reviewer", async () => {
    let n = 0;
    const model = scriptedModel((_m, tools) => {
      if (tools.includes("submit_verdicts")) return { tool_calls: [call("v", "submit_verdicts", { verdicts: [{ index: 0, verdict: "confirmed", reason: "ok" }] })] };
      n++;
      if (n === 2) throw new Error("rate limited");
      return { tool_calls: [call(`r${n}`, "submit_review", { summary: "s", verdict: "comment", score: 70,
        findings: n === 1 ? [f({}), f({ file: "only-once.ts", title: "One-off", explanation: "only one reviewer saw it" })] : [f({ line: 11 })] })] };
    });
    const { review: out, meta } = await reviewPipeline({ code: "x" }, { model, mode: "thorough" });
    expect(meta.reviewersSucceeded).toBe(2);
    expect(out.findings.map((x) => x.file)).toEqual(["a.ts"]);
  });

  it("fast mode skips verification", async () => {
    const model = roleModel([[f({})]]);
    const { meta } = await reviewPipeline({ code: "x" }, { model, mode: "fast" });
    expect(model.seen.every((s) => !s.tools.includes("submit_verdicts"))).toBe(true);
    expect(meta.dropped).toBe(0);
  });
});
