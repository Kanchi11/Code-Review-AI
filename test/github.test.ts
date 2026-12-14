import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clearGitHubCache, createReview, getFileContent, getPullRequest, listPrFiles } from "../src/github/client.js";
import { fakeGitHub } from "./helpers.js";

beforeEach(() => clearGitHubCache());
afterEach(() => { vi.unstubAllGlobals(); delete process.env.GITHUB_TOKEN; });

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });

describe("GitHub client", () => {
  it("retries 5xx and honours Retry-After", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(json({ message: "boom" }, 502, { "retry-after": "0" }))
      .mockResolvedValueOnce(json(fakeGitHub["/repos/acme/shop/pulls/7"]));
    vi.stubGlobal("fetch", fetchMock);
    expect((await getPullRequest({ owner: "acme", repo: "shop", number: 7 })).headSha).toBe("abc123");
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("does not retry other 4xx errors", async () => {
    const fetchMock = vi.fn().mockResolvedValue(json({ message: "Not Found" }, 404));
    vi.stubGlobal("fetch", fetchMock);
    await expect(getPullRequest({ owner: "a", repo: "b", number: 1 })).rejects.toThrow(/404/);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("explains an exhausted rate limit instead of waiting an hour", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(json({ message: "API rate limit exceeded" }, 403, {
      "x-ratelimit-remaining": "0", "x-ratelimit-reset": String(Math.floor(Date.now() / 1000) + 3600) })));
    await expect(getPullRequest({ owner: "a", repo: "b", number: 1 })).rejects.toThrow(/rate limit exhausted.*GITHUB_TOKEN/);
  });

  it("caches and coalesces identical reads", async () => {
    const fetchMock = vi.fn(async () => { await new Promise((r) => setTimeout(r, 5)); return json(fakeGitHub["/repos/acme/shop/pulls/7/files?per_page=100&page=1"]); });
    vi.stubGlobal("fetch", fetchMock);
    const ref = { owner: "acme", repo: "shop", number: 7 };
    await Promise.all([listPrFiles(ref), listPrFiles(ref)]);   // concurrent → one request
    await listPrFiles(ref);                                     // later → memory cache
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("reads raw file content as text even though GitHub labels it JSON", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("import type { X } from './x';\n", { status: 200, headers: { "content-type": "application/vnd.github.raw+json; charset=utf-8" } })));
    expect(await getFileContent("a", "b", "src/x.ts", "abc")).toBe("import type { X } from './x';\n");
  });

  it("never retries a POST (a retry could post the review twice)", async () => {
    process.env.GITHUB_TOKEN = "t";
    const fetchMock = vi.fn().mockResolvedValue(json({ message: "boom" }, 502));
    vi.stubGlobal("fetch", fetchMock);
    await expect(createReview({ owner: "a", repo: "b", number: 1 }, "sha", "body", [])).rejects.toThrow(/502/);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
