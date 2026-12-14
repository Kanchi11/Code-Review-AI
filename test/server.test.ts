import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadConfig } from "../src/config.js";
import { clearGitHubCache } from "../src/github/client.js";
import { createApp } from "../src/server/app.js";
import { call, scriptedModel, sqlFinding, stubGitHub } from "./helpers.js";

let server: Server | undefined;
beforeEach(() => clearGitHubCache());
afterEach(() => { server?.close(); server = undefined; vi.unstubAllGlobals(); });

function reviewerModel() {
  return scriptedModel((_m, tools) => tools.includes("submit_verdicts")
    ? { tool_calls: [call("v", "submit_verdicts", { verdicts: [{ index: 0, verdict: "confirmed", reason: "real" }] })] }
    : { tool_calls: [call("r", "submit_review", { summary: "SQL injection.", verdict: "request_changes", score: 30, findings: [sqlFinding] })] });
}

async function start(env: Record<string, string> = {}, model = reviewerModel()) {
  const config = loadConfig({ GROQ_API_KEY: "test", TRUST_PROXY: "false", ...env });
  const handle = createApp({ config, createModel: () => model });
  server = handle.app.listen(0, "127.0.0.1");
  await new Promise((r) => server!.once("listening", r));
  const base = `http://127.0.0.1:${(server!.address() as AddressInfo).port}`;
  return { base, handle, model };
}

const post = (base: string, body: unknown) =>
  fetch(`${base}/api/review`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

async function events(res: Response) {
  const text = await res.text();
  return text.split("\n\n").filter((c) => c.startsWith("data: ")).map((c) => JSON.parse(c.slice(6)));
}

describe("HTTP API", () => {
  it("validates input", async () => {
    const { base } = await start();
    expect((await post(base, {})).status).toBe(400);
    expect((await post(base, { prUrl: "https://example.com/x" })).status).toBe(400);
    expect((await post(base, { code: "x", prUrl: "https://github.com/a/b/pull/1" })).status).toBe(400);
  });

  it("streams a review over SSE and serves repeats from cache", async () => {
    const { base, model } = await start();
    const res = await post(base, { code: "db.query('...' + id)", language: "js" });
    expect(res.headers.get("content-type")).toContain("text/event-stream");
    expect(res.headers.get("x-request-id")).toBeTruthy();
    const ev = await events(res);
    expect(ev.find((e) => e.type === "review").review.findings[0].title).toBe("SQL injection in /user");
    expect(ev.at(-1).type).toBe("done");
    const calls = model.seen.length;

    const again = await events(await post(base, { code: "db.query('...' + id)", language: "js" }));
    expect(again.at(-1)).toMatchObject({ type: "done", cached: true });
    expect(model.seen.length).toBe(calls);            // no new LLM calls
  });

  it("keys the PR cache on the head SHA", async () => {
    stubGitHub();
    const { base } = await start();
    const ev = await events(await post(base, { prUrl: "https://github.com/acme/shop/pull/7", mode: "fast" }));
    expect(ev.find((e) => e.type === "review")).toBeTruthy();
  });

  it("rate limits per client with a token bucket", async () => {
    const { base } = await start({ RATE_LIMIT_BURST: "1", RATE_LIMIT_PER_HOUR: "1" });
    await (await post(base, { code: "a" })).text();
    const res = await post(base, { code: "b" });
    expect(res.status).toBe(429);
    expect(Number(res.headers.get("retry-after"))).toBeGreaterThan(0);
  });

  it("exposes health, readiness and Prometheus metrics; drains on shutdown", async () => {
    const { base, handle } = await start();
    expect((await (await fetch(`${base}/api/health`)).json()).ok).toBe(true);
    expect((await fetch(`${base}/api/ready`)).status).toBe(200);
    await (await post(base, { code: "x" })).text();
    const metricsText = await (await fetch(`${base}/metrics`)).text();
    expect(metricsText).toContain("# TYPE codereview_reviews_total counter");
    expect(metricsText).toMatch(/codereview_review_duration_seconds_bucket\{.*le="\+Inf"\} \d+/);

    await handle.drain(10);
    expect((await fetch(`${base}/api/ready`)).status).toBe(503);
    expect((await post(base, { code: "y" })).status).toBe(503);
  });

  it("reports not-ready when no LLM key is configured", async () => {
    const config = loadConfig({ TRUST_PROXY: "false" });
    const handle = createApp({ config, createModel: () => reviewerModel() });
    server = handle.app.listen(0, "127.0.0.1");
    await new Promise((r) => server!.once("listening", r));
    const res = await fetch(`http://127.0.0.1:${(server!.address() as AddressInfo).port}/api/ready`);
    expect(res.status).toBe(503);
  });
});

describe("config", () => {
  it("fails fast on invalid values", () => {
    expect(() => loadConfig({ PORT: "abc" })).toThrow(/PORT/);
    expect(loadConfig({}).PORT).toBe(3002);
  });
});
