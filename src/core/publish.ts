import { createReview, getPullRequest, listPrFiles, type PrRef } from "../github/client.js";
import { commentableLines } from "./diff.js";
import { formatFindingComment, type Finding, type Review, formatSuggestion } from "./review.js";

/** Posts findings as a GitHub review: inline comments where the line is in the diff,
 *  everything else listed in the review body. Returns the review URL. */
export async function publishReview(ref: PrRef, summary: string, findings: Finding[], verdict?: Review["verdict"]) {
  const [pr, files] = await Promise.all([getPullRequest(ref), listPrFiles(ref)]);
  const allowed = new Map(files.map((f) => [f.filename, f.patch ? commentableLines(f.patch) : new Set<number>()]));
  const inline = findings.filter((f) => allowed.get(f.file)?.has(f.line));
  const other = findings.filter((f) => !inline.includes(f));
  const verdictLine = verdict ? `\n\n**Verdict:** ${verdict.replace("_", " ")}` : "";
  const body = `## 🤖 CodeReview AI\n\n${summary}${verdictLine}` +
    (other.length
      ? `\n\n### Other findings\n` + other.map((f) => `- \`${f.file}:${f.line}\` ${formatFindingComment(f).split("\n")[0]}`).join("\n")
      : "");
  const res = await createReview(ref, pr.headSha, body,
    inline.map((f) => ({ path: f.file, line: f.line, body: formatFindingComment(f) })));
  return { url: res.html_url as string, inline: inline.length, other: other.length };
}

export function reviewToMarkdown(r: Review): string {
  const icon = { critical: "🔴", major: "🟠", minor: "🟡", nit: "⚪" };
  const lines = [`# CodeReview AI · score ${r.score}/100 · ${r.verdict.replace("_", " ")}`, "", r.summary, ""];
  for (const f of r.findings) {
    lines.push(`## ${icon[f.severity]} ${f.title}`, `\`${f.file}:${f.line}\` · ${f.severity} · ${f.category}`, "", f.explanation);
    if (f.suggestion) lines.push("", formatSuggestion(f.suggestion));
    lines.push("");
  }
  if (!r.findings.length) lines.push("No issues found. 🎉");
  return lines.join("\n");
}
