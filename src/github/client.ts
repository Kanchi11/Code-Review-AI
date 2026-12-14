/**
 * GitHub REST client (no SDK).
 *
 * Read path:  memory LRU (5 min TTL) → optional disk cache → single-flight → fetch with retry.
 *  - LRU: the agent and the verifier ask for the same diff within one review.
 *  - Disk cache (GITHUB_CACHE_DIR): benchmark runs are reproducible and don't spend rate limit.
 *  - Single flight: concurrent identical GETs share one request.
 *  - Retry: 5xx, network errors and rate limiting (429, or 403 with x-ratelimit-remaining: 0),
 *    honouring Retry-After / x-ratelimit-reset; other 4xx fail immediately.
 * Works unauthenticated for public repos (60 requests/hour); GITHUB_TOKEN raises that to 5,000.
 */
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { LruCache } from "../lib/lru.js";
import { log } from "../lib/logger.js";
import { metrics } from "../lib/metrics.js";
import { parseRetryAfter, RetryableError, withRetry } from "../lib/retry.js";
import { SingleFlight } from "../lib/singleFlight.js";

export interface PrRef { owner: string; repo: string; number: number }
export interface PrFile { filename: string; status: string; additions: number; deletions: number; patch?: string }
export interface InlineComment { path: string; line: number; body: string }

export class GitHubError extends Error {
  constructor(message: string, readonly status: number) { super(message); this.name = "GitHubError"; }
}

export function parsePrUrl(url: string): PrRef | null {
  const m = url.trim().match(/github\.com\/([^/\s]+)\/([^/\s]+)\/pull\/(\d+)/);
  return m ? { owner: m[1], repo: m[2], number: Number(m[3]) } : null;
}

const memory = new LruCache<string, unknown>(500, 5 * 60_000);
const flights = new SingleFlight<unknown>();

/** For tests: forget cached responses. */
export function clearGitHubCache() { memory.clear(); }

function diskPath(dir: string, key: string) {
  return join(dir, createHash("sha256").update(key).digest("hex").slice(0, 40) + ".json");
}

async function request<T>(path: string, init: RequestInit & { accept?: string; signal?: AbortSignal; retries?: number } = {}): Promise<T> {
  const api = process.env.GITHUB_API_URL ?? "https://api.github.com";
  const token = process.env.GITHUB_TOKEN;
  return withRetry(async () => {
    let res: Response;
    try {
      res = await fetch(`${api}${path}`, {
        ...init,
        headers: {
          Accept: init.accept ?? "application/vnd.github+json",
          "User-Agent": "codereview-ai",
          "X-GitHub-Api-Version": "2022-11-28",
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
          ...(init.body ? { "Content-Type": "application/json" } : {}),
        },
      });
    } catch (e) {
      metrics.githubRequests.inc({ status: "network_error" });
      throw new RetryableError(`GitHub network error on ${path}: ${(e as Error).message}`);
    }
    metrics.githubRequests.inc({ status: String(res.status) });
    if (res.ok) {
      // Raw file content is served as "application/vnd.github.raw+json" but is plain text.
      const raw = (init.accept ?? "").includes(".raw");
      const type = res.headers.get("content-type") ?? "";
      return (!raw && type.includes("json") ? await res.json() : await res.text()) as T;
    }
    const body = (await res.text()).slice(0, 300);
    const rateLimited = res.status === 429 || (res.status === 403 && res.headers.get("x-ratelimit-remaining") === "0");
    if (rateLimited || res.status >= 500) {
      const reset = Number(res.headers.get("x-ratelimit-reset"));
      const wait = parseRetryAfter(res.headers.get("retry-after")) ?? (reset ? reset * 1000 - Date.now() : undefined);
      if (rateLimited && wait !== undefined && wait > 90_000) {
        throw new GitHubError(
          `GitHub rate limit exhausted (resets in ${Math.ceil(wait / 60_000)} min).` + (token ? "" : " Set GITHUB_TOKEN for 5,000 requests/hour."),
          res.status);
      }
      throw new RetryableError(`GitHub ${res.status} on ${path}: ${body}`, res.status, wait);
    }
    throw new GitHubError(`GitHub ${res.status} on ${path}: ${body}`, res.status);
  }, {
    retries: init.retries ?? 4,
    signal: init.signal,
    shouldRetry: (e) => e instanceof RetryableError,
    retryAfterMs: (e) => (e instanceof RetryableError ? e.retryAfterMs : undefined),
    onRetry: (e, attempt, delay) => log.warn("github retry", { path, attempt, delayMs: delay, error: (e as Error).message }),
  });
}

/** Cached, coalesced GET. */
async function get<T>(path: string, accept?: string, signal?: AbortSignal): Promise<T> {
  const key = `${accept ?? "json"} ${path}`;
  const hit = memory.get(key);
  if (hit !== undefined) { metrics.cache.inc({ cache: "github_memory", result: "hit" }); return hit as T; }
  metrics.cache.inc({ cache: "github_memory", result: "miss" });

  return flights.do(key, async () => {
    const dir = process.env.GITHUB_CACHE_DIR;
    if (dir) {
      try {
        const value = JSON.parse(await readFile(diskPath(dir, key), "utf8")) as T;
        metrics.cache.inc({ cache: "github_disk", result: "hit" });
        memory.set(key, value);
        return value;
      } catch { metrics.cache.inc({ cache: "github_disk", result: "miss" }); }
    }
    const value = await request<T>(path, { accept, signal });
    memory.set(key, value);
    if (dir) {
      await mkdir(dir, { recursive: true });
      await writeFile(diskPath(dir, key), JSON.stringify(value));
    }
    return value;
  }) as Promise<T>;
}

export async function getPullRequest({ owner, repo, number }: PrRef, signal?: AbortSignal) {
  const pr = await get<any>(`/repos/${owner}/${repo}/pulls/${number}`, undefined, signal);
  return {
    title: pr.title as string,
    body: (pr.body ?? "") as string,
    author: pr.user?.login as string,
    state: pr.state as string,
    baseRef: pr.base?.ref as string,
    headRef: pr.head?.ref as string,
    headSha: pr.head?.sha as string,
    headRepo: (pr.head?.repo?.full_name ?? `${owner}/${repo}`) as string,
    additions: pr.additions as number,
    deletions: pr.deletions as number,
    changedFiles: pr.changed_files as number,
  };
}

export async function listPrFiles({ owner, repo, number }: PrRef, signal?: AbortSignal): Promise<PrFile[]> {
  const files: PrFile[] = [];
  for (let page = 1; page <= 10; page++) {
    const batch = await get<PrFile[]>(`/repos/${owner}/${repo}/pulls/${number}/files?per_page=100&page=${page}`, undefined, signal);
    files.push(...batch);
    if (batch.length < 100) break;
  }
  return files;
}

export async function getFileContent(owner: string, repo: string, path: string, ref: string, signal?: AbortSignal): Promise<string> {
  const enc = path.split("/").map(encodeURIComponent).join("/");
  return get<string>(`/repos/${owner}/${repo}/contents/${enc}?ref=${encodeURIComponent(ref)}`, "application/vnd.github.raw+json", signal);
}

export async function listDirectory(owner: string, repo: string, path: string, ref: string, signal?: AbortSignal) {
  const enc = path.split("/").filter(Boolean).map(encodeURIComponent).join("/");
  const items = await get<any[]>(`/repos/${owner}/${repo}/contents/${enc}?ref=${encodeURIComponent(ref)}`, undefined, signal);
  return items.map((i) => ({ name: i.name as string, type: i.type as string, size: i.size as number }));
}

/** Search for a text in files of the repository tree at a ref (path-name search; content search
 *  needs the authenticated code-search API, which doesn't index forks). */
export async function findFiles(owner: string, repo: string, ref: string, query: string, signal?: AbortSignal) {
  const tree = await get<any>(`/repos/${owner}/${repo}/git/trees/${encodeURIComponent(ref)}?recursive=1`, undefined, signal);
  const q = query.toLowerCase();
  return (tree.tree as any[]).filter((t) => t.type === "blob" && String(t.path).toLowerCase().includes(q)).map((t) => String(t.path)).slice(0, 50);
}

export async function createReview(ref: PrRef, commitId: string, body: string, comments: InlineComment[]) {
  if (!process.env.GITHUB_TOKEN) throw new Error("GITHUB_TOKEN is required to post a review");
  // Writes are never cached or retried automatically: a retried POST could post the review twice.
  return request<any>(`/repos/${ref.owner}/${ref.repo}/pulls/${ref.number}/reviews`, {
    method: "POST",
    retries: 0,
    body: JSON.stringify({
      commit_id: commitId,
      event: "COMMENT",
      body,
      comments: comments.map((c) => ({ path: c.path, line: c.line, side: "RIGHT", body: c.body })),
    }),
  });
}
