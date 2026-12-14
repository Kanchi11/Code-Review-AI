import type OpenAI from "openai";
import { vi } from "vitest";
import type { ChatModel, Message } from "../src/llm/model.js";

type Turn = Partial<OpenAI.Chat.ChatCompletionMessage>;

/** A scripted "LLM": either a fixed list of turns, or a function of the conversation. */
export function scriptedModel(script: Turn[] | ((messages: Message[], tools: string[]) => Turn)): ChatModel & { seen: { messages: Message[]; tools: string[] }[] } {
  const seen: { messages: Message[]; tools: string[] }[] = [];
  let i = 0;
  return {
    name: "scripted",
    seen,
    async complete(messages, tools) {
      const names = tools.map((t: any) => t.function.name);
      seen.push({ messages: structuredClone(messages), tools: names });
      const turn = typeof script === "function" ? script(messages, names) : script[i++];
      if (!turn) throw new Error("script exhausted");
      return { message: { role: "assistant", content: null, refusal: null, ...turn } as OpenAI.Chat.ChatCompletionMessage, usage: { prompt_tokens: 100, completion_tokens: 20 } };
    },
  };
}

export const call = (id: string, name: string, args: object) =>
  ({ id, type: "function" as const, function: { name, arguments: JSON.stringify(args) } });

export const PATCH = "@@ -1,2 +1,5 @@\n const db = require('./db');\n+app.get('/user', (req, res) => {\n+  db.query(\"SELECT * FROM users WHERE id = '\" + req.query.id + \"'\");\n+});\n module.exports = app;";

export const fakeGitHub: Record<string, unknown> = {
  "/repos/acme/shop/pulls/7": { title: "Add user lookup", body: "Adds /user endpoint", user: { login: "dev" }, state: "open",
    base: { ref: "main" }, head: { ref: "feat", sha: "abc123", repo: { full_name: "acme/shop" } }, additions: 3, deletions: 0, changed_files: 1 },
  "/repos/acme/shop/pulls/7/files?per_page=100&page=1": [{ filename: "src/user.js", status: "modified", additions: 3, deletions: 0, patch: PATCH }],
};

/** Stubs global fetch with the fake GitHub API; returns the mock to inspect calls. */
const realFetch = globalThis.fetch;

export function stubGitHub(routes: Record<string, unknown> = fakeGitHub) {
  const fn = vi.fn(async (url: string, init?: RequestInit) => {
    const u = new URL(url);
    if (u.hostname === "127.0.0.1") return realFetch(url, init);   // our own test server
    const body = routes[u.pathname + u.search];
    return new Response(JSON.stringify(body ?? { message: "Not Found" }), {
      status: body ? 200 : 404, headers: { "content-type": "application/json" },
    });
  });
  vi.stubGlobal("fetch", fn);
  return fn;
}

export const sqlFinding = {
  file: "src/user.js", line: 3, severity: "critical", category: "security",
  title: "SQL injection in /user", explanation: "req.query.id is concatenated into the SQL query string.",
  suggestion: "db.query('SELECT * FROM users WHERE id = ?', [req.query.id])",
} as const;
