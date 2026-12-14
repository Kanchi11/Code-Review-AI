/**
 * Process entry point: load config, start HTTP, shut down gracefully.
 * On SIGTERM (what Docker, Kubernetes and Render send) we stop accepting new reviews, report
 * not-ready, let running reviews finish for SHUTDOWN_GRACE_MS, then exit.
 */
import "dotenv/config";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { loadConfig } from "../config.js";
import { log } from "../lib/logger.js";
import { createModel } from "../llm/model.js";
import { createApp } from "./app.js";

const config = loadConfig();
const handle = createApp({
  config,
  createModel: () => createModel({ maxRetries: config.LLM_MAX_RETRIES, timeoutMs: config.LLM_TIMEOUT_MS }),
  webDist: join(dirname(fileURLToPath(import.meta.url)), "../../web/dist"),
});

const server = handle.app.listen(config.PORT, () => log.info("listening", { url: `http://localhost:${config.PORT}` }));
server.keepAliveTimeout = 65_000;               // longer than typical load balancer idle timeouts

let stopping = false;
async function shutdown(signal: string) {
  if (stopping) return;
  stopping = true;
  log.info("shutting down", { signal, inFlight: handle.inFlight() });
  server.close();                               // stop accepting new connections
  await handle.drain(config.SHUTDOWN_GRACE_MS);
  log.info("bye");
  process.exit(0);
}
process.on("SIGTERM", () => void shutdown("SIGTERM"));
process.on("SIGINT", () => void shutdown("SIGINT"));
process.on("unhandledRejection", (e) => log.error("unhandled rejection", { error: e }));
