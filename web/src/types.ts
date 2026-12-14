export type Severity = "critical" | "major" | "minor" | "nit";
export const FOCUS = ["security", "correctness", "performance", "maintainability", "testing"] as const;
export type Focus = (typeof FOCUS)[number];

export interface Finding {
  file: string; line: number; severity: Severity; category: Focus;
  title: string; explanation: string; suggestion?: string;
  /** Share of reviewers that raised it (thorough mode). */ support?: number;
  verified?: boolean;
}
export interface Review { summary: string; verdict: "approve" | "comment" | "request_changes"; score: number; findings: Finding[] }

export type AgentEvent =
  | { type: "status"; message: string }
  | { type: "thought"; text: string }
  | { type: "tool_call"; id: string; name: string; args: Record<string, unknown> }
  | { type: "tool_result"; id: string; name: string; preview: string; isError: boolean }
  | { type: "review"; review: Review }
  | { type: "verification"; kept: number; dropped: number; reasons: { title: string; reason: string }[] }
  | { type: "done"; cached?: boolean; meta: { mode: string; reviewersSucceeded: number; candidates: number; dropped: number; timingsMs: { total: number } } }
  | { type: "error"; message: string };

export type Depth = "fast" | "standard" | "thorough";
export const DEPTHS: Record<Depth, string> = {
  fast: "Fast · 1 reviewer",
  standard: "Standard · reviewer + verifier",
  thorough: "Thorough · 3 reviewers vote + verifier",
};

/** POSTs a review request and yields Server-Sent Events as they arrive. */
export async function* streamReview(body: object, signal: AbortSignal): AsyncGenerator<AgentEvent> {
  const res = await fetch("/api/review", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal,
  });
  if (!res.ok || !res.body) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.error ?? `Request failed (${res.status})`);
  }
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += value;
    const chunks = buffer.split("\n\n");
    buffer = chunks.pop() ?? "";
    for (const c of chunks) if (c.startsWith("data: ")) yield JSON.parse(c.slice(6));
  }
}
