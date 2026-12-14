/**
 * LLM access through any OpenAI-compatible Chat Completions API (Groq by default).
 *
 * - `ChatModel` is the seam the rest of the system depends on, so tests swap in a scripted model
 *   and the agent never imports a vendor SDK directly.
 * - Retries: the SDK retries 429/5xx/timeouts with exponential backoff and honours Retry-After
 *   (LLM_MAX_RETRIES, default 6), which matters on free tiers with tokens-per-minute limits.
 * - Fallback: if the configured model doesn't exist for this key, pick the best available one.
 * - `withUsage` decorates any model to count calls and tokens for cost and latency reporting.
 */
import OpenAI from "openai";
import { log } from "../lib/logger.js";
import { metrics } from "../lib/metrics.js";

export type Message = OpenAI.Chat.ChatCompletionMessageParam;
export type Tool = OpenAI.Chat.ChatCompletionTool;
export type ToolChoice = OpenAI.Chat.ChatCompletionToolChoiceOption;
export type AssistantMessage = OpenAI.Chat.ChatCompletionMessage;

export interface Usage { calls: number; promptTokens: number; completionTokens: number; latencyMs: number }
export interface CompletionResult { message: AssistantMessage; usage?: { prompt_tokens?: number; completion_tokens?: number } }

/** Anything that can do one chat-completion turn with tools. */
export interface ChatModel {
  name: string;
  complete(messages: Message[], tools: Tool[], toolChoice?: ToolChoice, opts?: { signal?: AbortSignal; temperature?: number }): Promise<CompletionResult>;
}

export const DEFAULT_GROQ_MODEL = "openai/gpt-oss-120b";

/** Preferred models, best first, used if the configured one isn't available on the account. */
const FALLBACK_MODELS = [
  "openai/gpt-oss-120b", "llama-3.3-70b-versatile", "moonshotai/kimi-k2-instruct-0905",
  "qwen/qwen3-32b", "openai/gpt-oss-20b", "llama-3.1-8b-instant",
];

export function defaultModelName(env = process.env): string {
  if (env.LLM_MODEL) return env.LLM_MODEL;
  return env.LLM_BASE_URL ? "gpt-4.1-mini" : DEFAULT_GROQ_MODEL;
}

function isModelNotFound(err: unknown): boolean {
  const e = err as { status?: number; code?: string };
  return e?.code === "model_not_found" || e?.status === 404;
}

export interface ModelConfig { apiKey?: string; baseURL?: string; model?: string; maxRetries?: number; timeoutMs?: number }

export function createModel(cfg: ModelConfig = {}): ChatModel {
  const apiKey = cfg.apiKey ?? process.env.LLM_API_KEY ?? process.env.GROQ_API_KEY;
  if (!apiKey) throw new Error("Set GROQ_API_KEY (or LLM_API_KEY + LLM_BASE_URL for another provider)");
  const baseURL = cfg.baseURL ?? process.env.LLM_BASE_URL ?? "https://api.groq.com/openai/v1";
  const client = new OpenAI({
    apiKey, baseURL,
    maxRetries: cfg.maxRetries ?? Number(process.env.LLM_MAX_RETRIES ?? 6),
    timeout: cfg.timeoutMs ?? Number(process.env.LLM_TIMEOUT_MS ?? 120_000),
  });
  let model = cfg.model ?? defaultModelName();
  let resolved = false;

  async function pickAvailableModel(): Promise<string | undefined> {
    const ids: string[] = [];
    for await (const m of client.models.list()) ids.push(m.id);
    const chat = ids.filter((id) => !/whisper|tts|orpheus|guard|safeguard|embed/i.test(id));
    return FALLBACK_MODELS.find((m) => chat.includes(m)) ?? chat[0];
  }

  const chatModel: ChatModel = {
    name: model,
    async complete(messages, tools, toolChoice = "auto", opts = {}) {
      const call = () => client.chat.completions.create({
        model, messages,
        ...(tools.length ? { tools, tool_choice: toolChoice } : {}),
        temperature: opts.temperature ?? 0.2,
      }, { signal: opts.signal });
      try {
        const res = await call();
        resolved = true;
        metrics.llmRequests.inc({ model, outcome: "ok" });
        return { message: res.choices[0].message, usage: res.usage ?? undefined };
      } catch (err) {
        metrics.llmRequests.inc({ model, outcome: "error" });
        if (resolved || !isModelNotFound(err)) throw err;
        const fallback = await pickAvailableModel();
        if (!fallback || fallback === model) throw err;
        log.warn("model unavailable, falling back", { requested: model, using: fallback });
        model = fallback;
        chatModel.name = fallback;
        resolved = true;
        const res = await call();
        return { message: res.choices[0].message, usage: res.usage ?? undefined };
      }
    },
  };
  return chatModel;
}

/** Back-compat name used by the CLI and server. */
export const createModelFromEnv = () => createModel();

/** Decorator: counts calls, tokens and time spent in the model. */
export function withUsage(model: ChatModel): ChatModel & { usage: Usage } {
  const usage: Usage = { calls: 0, promptTokens: 0, completionTokens: 0, latencyMs: 0 };
  return {
    get name() { return model.name; },
    usage,
    async complete(messages, tools, toolChoice, opts) {
      const start = performance.now();
      try {
        const res = await model.complete(messages, tools, toolChoice, opts);
        usage.promptTokens += res.usage?.prompt_tokens ?? 0;
        usage.completionTokens += res.usage?.completion_tokens ?? 0;
        metrics.llmTokens.inc({ kind: "prompt" }, res.usage?.prompt_tokens ?? 0);
        metrics.llmTokens.inc({ kind: "completion" }, res.usage?.completion_tokens ?? 0);
        return res;
      } finally {
        usage.calls++;
        usage.latencyMs += performance.now() - start;
      }
    },
  };
}
