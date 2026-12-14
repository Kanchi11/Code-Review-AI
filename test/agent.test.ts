import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runReview, type AgentEvent } from "../src/agent/agent.js";
import { clearGitHubCache } from "../src/github/client.js";
import { call, scriptedModel, sqlFinding, stubGitHub } from "./helpers.js";

beforeEach(() => clearGitHubCache());
afterEach(() => vi.unstubAllGlobals());

describe("review agent", () => {
  it("investigates a PR through the MCP tools and returns a validated review", async () => {
    stubGitHub();
    const model = scriptedModel([
      { content: "Let me look at the PR.", tool_calls: [call("1", "get_pull_request", { owner: "acme", repo: "shop", number: 7 })] },
      { tool_calls: [call("2", "get_pr_diff", { owner: "acme", repo: "shop", number: 7 })] },
      { tool_calls: [call("3", "submit_review", { summary: "Adds an endpoint with a SQL injection.", verdict: "request_changes", score: 35, findings: [sqlFinding] })] },
    ]);

    const events: AgentEvent[] = [];
    const review = await runReview({ prUrl: "https://github.com/acme/shop/pull/7", focus: ["security"] },
      { model, onEvent: (e) => events.push(e) });

    expect(review.verdict).toBe("request_changes");
    expect(review.findings[0]).toMatchObject({ file: "src/user.js", line: 3, severity: "critical" });
    // read-only tools plus submit_review; never post_review
    expect(model.seen[0].tools).toEqual(["get_pull_request", "get_pr_diff", "get_file", "list_directory", "find_files", "get_review_guidelines", "submit_review"]);
    // the diff the model saw is annotated with new-file line numbers
    expect(model.seen[2].messages.at(-1)!.content as string).toContain("    3 +   db.query(");
    expect(events.map((e) => e.type)).toEqual(["status", "thought", "tool_call", "tool_result", "tool_call", "tool_result", "tool_call"]);
  });

  it("rejects an invalid review and lets the model correct it", async () => {
    const model = scriptedModel([
      { tool_calls: [call("1", "submit_review", { summary: "ok", verdict: "maybe", score: 500, findings: [] })] },
      { tool_calls: [call("2", "submit_review", { summary: "Looks good.", verdict: "approve", score: 92, findings: [] })] },
    ]);
    const review = await runReview({ code: "const a = 1;", language: "js" }, { model });
    expect(review).toMatchObject({ verdict: "approve", score: 92 });
    expect(model.seen[1].messages.at(-1)!.content).toMatch(/Invalid review/);
  });

  it("forces a submission on the last step", async () => {
    const model = scriptedModel([
      { content: "thinking…" },
      { tool_calls: [call("1", "submit_review", { summary: "Fine.", verdict: "comment", score: 80, findings: [] })] },
    ]);
    const review = await runReview({ code: "x = 1", language: "py" }, { model, maxSteps: 2 });
    expect(review.score).toBe(80);
  });

  it("stops when cancelled", async () => {
    const ctrl = new AbortController();
    ctrl.abort(new Error("client disconnected"));
    const model = scriptedModel([{ content: "never" }]);
    await expect(runReview({ code: "x = 1" }, { model, signal: ctrl.signal })).rejects.toThrow(/client disconnected/);
    expect(model.seen).toHaveLength(0);
  });

  it("strips non-standard fields (e.g. reasoning) before sending history back", async () => {
    const model = scriptedModel([
      { content: "", tool_calls: [call("1", "get_review_guidelines", { focus: "security" })], ...({ reasoning: "secret chain of thought" } as object) },
      { tool_calls: [call("2", "submit_review", { summary: "ok", verdict: "approve", score: 90, findings: [] })] },
    ]);
    await runReview({ code: "x = 1" }, { model });
    expect(JSON.stringify(model.seen[1].messages)).not.toContain("secret chain of thought");
  });
});
