import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { compactMessages, runReview, withPrDefaults, type AgentEvent } from "../src/agent/agent.js";
import type { Message } from "../src/llm/model.js";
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

  it("puts the PR description, head commit and annotated diff in the first message", async () => {
    stubGitHub();
    const model = scriptedModel([{ tool_calls: [call("1", "submit_review", { summary: "ok", verdict: "approve", score: 90, findings: [] })] }]);
    await runReview({ prUrl: "https://github.com/acme/shop/pull/7" }, { model });
    const first = String(model.seen[0].messages[1].content);
    expect(first).toContain("Head commit: abc123");
    expect(first).toContain("# Add user lookup");
    expect(first).toContain("    3 +   db.query(");
  });

  it("redirects repository reads from the base branch to the PR head commit", () => {
    const pr = { ref: { owner: "acme", repo: "shop", number: 7 }, headSha: "abc123", baseRef: "develop" };
    expect(withPrDefaults("get_file", { path: "a.ts", ref: "main" }, pr)).toMatchObject({ owner: "acme", repo: "shop", ref: "abc123" });
    expect(withPrDefaults("list_directory", { path: "" }, pr).ref).toBe("abc123");
    expect(withPrDefaults("get_file", { path: "a.ts", ref: "develop" }, pr).ref).toBe("abc123");
    expect(withPrDefaults("get_file", { path: "a.ts", ref: "f00d" }, pr).ref).toBe("f00d");
    expect(withPrDefaults("get_review_guidelines", { focus: "security" }, pr)).toEqual({ focus: "security" });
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

  it("when out of steps, forces submit_review with only that tool offered, and retries invalid output", async () => {
    const model = scriptedModel([
      { tool_calls: [call("1", "get_review_guidelines", { focus: "security" })] },
      { tool_calls: [call("2", "get_review_guidelines", { focus: "testing" })] },     // budget used, call left open
      { tool_calls: [call("3", "submit_review", { summary: "x", verdict: "nope", score: 1, findings: [] })] },
      { tool_calls: [call("4", "submit_review", { summary: "Fine.", verdict: "comment", score: 80, findings: [] })] },
    ]);
    const review = await runReview({ code: "x = 1", language: "py" }, { model, maxSteps: 2 });
    expect(review.score).toBe(80);
    expect(model.seen[0].messages.at(-1)!.content).toMatch(/almost out of steps/);
    expect(model.seen[2].tools).toEqual(["submit_review"]);
    expect(model.seen[3].messages.at(-1)!.content).toMatch(/Invalid review: verdict/);
  });

  it("gives up with a clear error after 3 invalid final attempts", async () => {
    const bad = { tool_calls: [call("x", "submit_review", { verdict: "nope" })] };
    const model = scriptedModel([{ content: "hmm" }, bad, bad, bad]);
    await expect(runReview({ code: "x" }, { model, maxSteps: 1 })).rejects.toThrow(/3 final attempts/);
  });

  it("recovers when the model calls a tool it wasn't given (provider 400)", async () => {
    let n = 0;
    const base = scriptedModel([{ tool_calls: [call("1", "submit_review", { summary: "ok", verdict: "approve", score: 90, findings: [] })] }]);
    const model = { ...base, async complete(...args: Parameters<typeof base.complete>) {
      if (n++ === 0) throw Object.assign(new Error("400 Tool call validation failed: tool call validation failed: attempted to call tool 'repo_browser.search' which was not in request.tools"), { status: 400 });
      return base.complete(...args);
    } };
    const events: AgentEvent[] = [];
    const review = await runReview({ code: "x = 1" }, { model, onEvent: (e) => events.push(e) });
    expect(review.score).toBe(90);
    expect(base.seen[0].messages.at(-1)!.content).toMatch(/"repo_browser.search" does not exist.*submit_review/);
    expect(events.some((e) => e.type === "status" && /repo_browser.search/.test(e.message))).toBe(true);
  });

  it("compacts the context and retries when the provider says the request is too large", async () => {
    let n = 0;
    const base = scriptedModel([{ tool_calls: [call("1", "submit_review", { summary: "ok", verdict: "approve", score: 88, findings: [] })] }]);
    const model = { ...base, async complete(...args: Parameters<typeof base.complete>) {
      const size = JSON.stringify(args[0]).length;
      if (size > 20000) { n++; throw Object.assign(new Error("413 Request too large for model"), { status: 413 }); }
      return base.complete(...args);
    } };
    const events: AgentEvent[] = [];
    const review = await runReview({ code: "x = 1;\n".repeat(4000) }, { model, onEvent: (e) => events.push(e) });
    expect(review.score).toBe(88);
    expect(n).toBeGreaterThan(0);
    expect(events.some((e) => e.type === "status" && /compacting context/.test(e.message))).toBe(true);
  });

  it("compactMessages keeps the start and end of long messages and never touches the system prompt", () => {
    const long = "A".repeat(500) + "MIDDLE" + "Z".repeat(500);
    const msgs: Message[] = [{ role: "system", content: long }, { role: "user", content: long }, { role: "user", content: "short" }];
    compactMessages(msgs, 200);
    expect(msgs[0].content).toBe(long);
    expect(String(msgs[1].content)).toMatch(/^A{150}\n… \[\d+ characters removed/);
    expect(String(msgs[1].content)).toMatch(/Z{50}$/);
    expect(String(msgs[1].content)).not.toContain("MIDDLE");
    expect(msgs[2].content).toBe("short");
  });

  it("does not swallow other 400 errors", async () => {
    const model = { name: "m", async complete(): Promise<never> { throw Object.assign(new Error("400 context length exceeded"), { status: 400 }); } };
    await expect(runReview({ code: "x" }, { model })).rejects.toThrow(/context length/);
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
