import { z } from "zod";

export const FOCUS_AREAS = ["security", "correctness", "performance", "maintainability", "testing"] as const;
export type Focus = (typeof FOCUS_AREAS)[number];

export const FindingSchema = z.object({
  file: z.string().describe("File path as shown in the diff, or 'snippet' for pasted code"),
  line: z.number().int().positive().describe("Line number in the NEW version of the file"),
  severity: z.enum(["critical", "major", "minor", "nit"]),
  category: z.enum(FOCUS_AREAS),
  title: z.string().describe("One-line summary of the problem"),
  explanation: z.string().describe("Why this is a problem and what could go wrong"),
  suggestion: z.string().describe("Concrete fix, ideally as replacement code").optional(),
});

export const ReviewSchema = z.object({
  summary: z.string().describe("2-4 sentence overall assessment of the change"),
  verdict: z.enum(["approve", "comment", "request_changes"]),
  score: z.number().int().min(0).max(100).describe("Overall quality score, 100 = flawless"),
  findings: z.array(FindingSchema),
});

export type Finding = z.infer<typeof FindingSchema>;
export type Review = z.infer<typeof ReviewSchema>;

export const GUIDELINES: Record<Focus, string[]> = {
  security: [
    "Injection: SQL/NoSQL/command/template built from untrusted input",
    "XSS: untrusted data rendered as HTML (dangerouslySetInnerHTML, innerHTML)",
    "Secrets or credentials committed in code or logged",
    "Missing authentication/authorization checks on new endpoints",
    "Unsafe deserialization, path traversal, SSRF, open redirects",
    "Weak crypto (MD5/SHA1 for passwords, Math.random for tokens)",
  ],
  correctness: [
    "Off-by-one errors, wrong boundary conditions, null/undefined handling",
    "Unhandled promise rejections, missing await, race conditions",
    "Error paths that swallow exceptions or return inconsistent state",
    "Logic that contradicts the PR description",
  ],
  performance: [
    "N+1 queries or network calls inside loops",
    "Accidental O(n^2) work on large inputs",
    "Blocking/synchronous I/O on hot paths, missing pagination",
    "Unbounded caches or memory growth, unnecessary re-renders in React",
  ],
  maintainability: [
    "Duplicated logic that should be shared",
    "Functions doing too many things, unclear names, magic numbers",
    "Dead code, commented-out code, leftover debug logging",
    "Inconsistent with the surrounding code style",
  ],
  testing: [
    "New behaviour without tests, especially edge cases and error paths",
    "Tests that assert nothing meaningful or depend on timing/network",
    "Hard-to-test code that could take dependencies as parameters",
  ],
};

export function formatFindingComment(f: Finding): string {
  const icon = { critical: "🔴", major: "🟠", minor: "🟡", nit: "⚪" }[f.severity];
  const fix = f.suggestion ? `\n\n**Suggested fix**\n\n${formatSuggestion(f.suggestion)}` : "";
  return `${icon} **${f.title}** · _${f.severity} · ${f.category}_\n\n${f.explanation}${fix}`;
}

/** Wrap a suggested fix in a code block unless the model already formatted it as markdown with fences. */
export function formatSuggestion(s: string): string {
  const t = s.trim();
  if (t.includes("```")) return t;
  return "```\n" + t + "\n```";
}
