/**
 * HTTP API, built as a factory with injected dependencies so tests can run it in-process with a
 * scripted model.
 *
 * POST /api/review  → Server-Sent Events: agent progress, then `review` (or `error`), then `done`.
 * GET  /api/health  → liveness (process is up).
 * GET  /api/ready   → readiness (config OK and not draining); load balancers route on this.
 * GET  /metrics     → Prometheus metrics.
 *
 * Admission control, in order: validate body → per-IP token bucket (429) → concurrency limit with
 * a bounded queue (503 + Retry-After). Results are cached by (PR head SHA | code hash, focus,
 * mode), so re-reviewing an unchanged PR is free; a new push changes the SHA and misses the cache.
 */
import express, { type NextFunction, type Request, type Response } from "express";
import { createHash, randomUUID } from "node:crypto";
import { setMaxListeners } from "node:events";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import type { AgentEvent } from "../agent/agent.js";
import { FOCUS_AREAS } from "../core/review.js";
import { getPullRequest, parsePrUrl } from "../github/client.js";
import type { Config } from "../config.js";
import { log as rootLog, type Logger } from "../lib/logger.js";
import { LruCache } from "../lib/lru.js";
import { metrics, registry } from "../lib/metrics.js";
import { Semaphore } from "../lib/semaphore.js";
import { KeyedRateLimiter } from "../lib/tokenBucket.js";
import type { ChatModel } from "../llm/model.js";
import { reviewPipeline, type PipelineResult } from "../pipeline/pipeline.js";

export const ReviewBodySchema = z.object({
  prUrl: z.string().url().refine((u) => parsePrUrl(u) !== null, "must be a GitHub pull request URL").optional(),
  code: z.string().min(1).max(60_000, "code is too long (60k characters max)").optional(),
  language: z.string().max(40).optional(),
  focus: z.array(z.enum(FOCUS_AREAS)).optional(),
  mode: z.enum(["fast", "standard", "thorough"]).optional(),
}).refine((b) => Boolean(b.prUrl) !== Boolean(b.code), "send exactly one of prUrl or code");

export interface AppDeps {
  config: Config;
  createModel: () => ChatModel;
  log?: Logger;
  webDist?: string;
}

export interface AppHandle {
  app: express.Express;
  /** Stop admitting reviews and wait (up to `graceMs`) for running ones; then abort the rest. */
  drain(graceMs: number): Promise<void>;
  inFlight(): number;
}

export function createApp({ config, createModel, log = rootLog, webDist }: AppDeps): AppHandle {
  const app = express();
  app.disable("x-powered-by");
  if (config.TRUST_PROXY) app.set("trust proxy", 1);      // correct client IPs behind Render/Fly/nginx
  app.use(express.json({ limit: "200kb" }));

  const limiter = new KeyedRateLimiter(config.RATE_LIMIT_BURST, config.RATE_LIMIT_PER_HOUR / 3600);
  const slots = new Semaphore(config.MAX_CONCURRENT_REVIEWS, config.MAX_QUEUED_REVIEWS);
  const results = new LruCache<string, PipelineResult>(200, 60 * 60_000);
  const running = new Set<AbortController>();
  let draining = false;

  // Request id + access log + HTTP metrics.
  app.use((req: Request, res: Response, next: NextFunction) => {
    const id = (req.header("x-request-id") ?? randomUUID()).slice(0, 64);
    res.setHeader("x-request-id", id);
    (req as any).log = log.child({ requestId: id });
    const start = performance.now();
    res.on("finish", () => {
      const route = req.route?.path ?? (req.path.startsWith("/api") ? req.path : "static");
      metrics.httpRequests.inc({ route, method: req.method, status: String(res.statusCode) });
      if (route !== "/api/health" && route !== "/metrics")
        (req as any).log.info("http", { method: req.method, path: req.path, status: res.statusCode, ms: Math.round(performance.now() - start) });
    });
    next();
  });

  const llmConfigured = Boolean(config.LLM_API_KEY ?? config.GROQ_API_KEY);

  app.get("/api/health", (_req, res) => {
    res.json({ ok: true, llmConfigured, model: config.LLM_MODEL ?? null, mode: config.REVIEW_MODE });
  });

  app.get("/api/ready", (_req, res) => {
    const ready = llmConfigured && !draining;
    res.status(ready ? 200 : 503).json({ ready, draining, inFlight: slots.inFlight, queued: slots.waiting });
  });

  app.get("/metrics", (_req, res) => {
    metrics.reviewsInFlight.set(slots.inFlight);
    res.type("text/plain; version=0.0.4").send(registry.render());
  });

  app.post("/api/review", async (req, res) => {
    const reqLog: Logger = (req as any).log;
    if (draining) return res.status(503).setHeader("Retry-After", "5").json({ error: "Server is restarting, retry shortly" });

    const parsed = ReviewBodySchema.safeParse(req.body ?? {});
    if (!parsed.success) return res.status(400).json({ error: parsed.error.issues.map((i) => i.message).join("; ") });
    const body = parsed.data;

    const ip = req.ip ?? "unknown";
    const rate = limiter.check(ip);
    if (!rate.allowed) {
      metrics.reviews.inc({ outcome: "rate_limited" });
      res.setHeader("Retry-After", String(Math.ceil(rate.retryAfterMs / 1000)));
      return res.status(429).json({ error: "Rate limit reached, try again later" });
    }

    // Cache key: what actually determines the output.
    let headSha = "";
    if (body.prUrl) {
      try { headSha = (await getPullRequest(parsePrUrl(body.prUrl)!)).headSha; }
      catch (e) { return res.status(422).json({ error: (e as Error).message }); }
    }
    const mode = body.mode ?? config.REVIEW_MODE;
    const cacheKey = createHash("sha256").update(JSON.stringify([body.prUrl ?? "", headSha, body.code ?? "", body.language ?? "", [...(body.focus ?? [])].sort(), mode])).digest("hex");

    res.writeHead(200, {
      "Content-Type": "text/event-stream", "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive", "X-Accel-Buffering": "no",
    });
    const send = (e: AgentEvent | { type: string; [k: string]: unknown }) => { if (!res.writableEnded) res.write(`data: ${JSON.stringify(e)}\n\n`); };

    const cached = results.get(cacheKey);
    if (cached) {
      metrics.cache.inc({ cache: "review_result", result: "hit" });
      send({ type: "status", message: "Served from cache (this exact change was reviewed recently)" });
      send({ type: "review", review: cached.review });
      send({ type: "done", meta: cached.meta, cached: true });
      metrics.reviews.inc({ outcome: "cached" });
      return res.end();
    }
    metrics.cache.inc({ cache: "review_result", result: "miss" });

    const release = await slots.tryAcquire();
    if (!release) {
      send({ type: "error", message: "Server is busy, please retry in a minute" });
      metrics.reviews.inc({ outcome: "rejected_busy" });
      return res.end();
    }

    // Cancel the LLM work if the browser goes away; keep proxies from timing out idle streams.
    const abort = new AbortController();
    setMaxListeners(1000, abort.signal);          // shared by every LLM and tool call of the review
    running.add(abort);
    res.on("close", () => { if (!res.writableFinished) abort.abort(new Error("client disconnected")); });
    const heartbeat = setInterval(() => res.write(": ping\n\n"), 15_000);
    const start = performance.now();
    metrics.reviewsInFlight.set(slots.inFlight);

    try {
      const result = await reviewPipeline(
        { prUrl: body.prUrl, code: body.code, language: body.language, focus: body.focus },
        { model: createModel(), mode, onEvent: send, signal: abort.signal },
      );
      results.set(cacheKey, result);
      send({ type: "done", meta: result.meta });
      metrics.reviews.inc({ outcome: "ok", mode });
      reqLog.info("review complete", { mode, findings: result.review.findings.length, ...result.meta.timingsMs });
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      metrics.reviews.inc({ outcome: abort.signal.aborted ? "cancelled" : "error", mode });
      if (!abort.signal.aborted) { reqLog.error("review failed", { error: message }); send({ type: "error", message }); }
    } finally {
      metrics.reviewDuration.observe((performance.now() - start) / 1000, { mode });
      clearInterval(heartbeat);
      running.delete(abort);
      release();
      metrics.reviewsInFlight.set(slots.inFlight);
      res.end();
    }
  });

  if (webDist && existsSync(webDist)) {
    app.use(express.static(webDist, { maxAge: "1h", index: false }));
    app.get(/^(?!\/api|\/metrics).*/, (_req, res) => res.sendFile(join(webDist, "index.html")));
  }

  return {
    app,
    inFlight: () => running.size,
    async drain(graceMs: number) {
      draining = true;
      const deadline = Date.now() + graceMs;
      while (running.size && Date.now() < deadline) await new Promise((r) => setTimeout(r, 200));
      for (const a of running) a.abort(new Error("server shutting down"));
    },
  };
}
