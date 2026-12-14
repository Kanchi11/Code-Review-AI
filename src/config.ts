import { z } from "zod";

/**
 * All configuration comes from environment variables, validated once at startup
 * (12-factor). A typo such as PORT=abc fails fast with a clear message instead of
 * misbehaving later.
 */
const num = (def: number) => z.coerce.number().finite().default(def);
const bool = (def: boolean) => z.enum(["true", "false", "1", "0"]).default(def ? "true" : "false").transform((v) => v === "true" || v === "1");

export const ConfigSchema = z.object({
  // LLM
  LLM_API_KEY: z.string().optional(),
  GROQ_API_KEY: z.string().optional(),
  LLM_BASE_URL: z.string().url().optional(),
  LLM_MODEL: z.string().optional(),
  LLM_MAX_RETRIES: num(6),
  LLM_TIMEOUT_MS: num(120_000),
  // GitHub
  GITHUB_TOKEN: z.string().optional(),
  GITHUB_API_URL: z.string().url().default("https://api.github.com"),
  GITHUB_CACHE_DIR: z.string().optional(),
  // Server
  PORT: num(3002),
  RATE_LIMIT_PER_HOUR: num(20),
  RATE_LIMIT_BURST: num(5),
  MAX_CONCURRENT_REVIEWS: num(4),
  MAX_QUEUED_REVIEWS: num(16),
  SHUTDOWN_GRACE_MS: num(25_000),
  TRUST_PROXY: bool(true),
  // Pipeline defaults
  REVIEW_MODE: z.enum(["fast", "standard", "thorough"]).default("standard"),
});

export type Config = z.infer<typeof ConfigSchema>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const parsed = ConfigSchema.safeParse(env);
  if (!parsed.success) {
    const problems = parsed.error.issues.map((i) => `  ${i.path.join(".")}: ${i.message}`).join("\n");
    throw new Error(`Invalid configuration:\n${problems}`);
  }
  return parsed.data;
}
