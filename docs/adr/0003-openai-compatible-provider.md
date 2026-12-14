# 3. Depend on one small LLM interface and the OpenAI-compatible API

**Status:** accepted

## Context
Free and cheap providers (Groq, Gemini, OpenRouter, local servers) all expose the OpenAI Chat
Completions API with tool calling. Models get deprecated frequently (our first default model
disappeared from the account during development).

## Decision
The system depends on `ChatModel.complete(messages, tools, toolChoice, {signal, temperature})`.
The production implementation uses the OpenAI SDK with a configurable base URL (Groq by default).
If the configured model is not available, the client lists the account's models and falls back to
the best known one. Usage tracking is a decorator (`withUsage`).

## Consequences
- Switching provider is three environment variables; the benchmark judge can use a different
  provider from the reviewer.
- Tests use a scripted `ChatModel`; no network, deterministic.
- Provider-specific features (prompt caching, reasoning effort) are not used yet.
