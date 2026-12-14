import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { findFiles, getFileContent, getPullRequest, listDirectory, listPrFiles } from "../github/client.js";
import { annotatePatch, numberLines, truncate } from "../core/diff.js";
import { FOCUS_AREAS, FindingSchema, GUIDELINES } from "../core/review.js";
import { publishReview } from "../core/publish.js";

const text = (t: string) => ({ content: [{ type: "text" as const, text: t }] });
const fail = (e: unknown) => ({
  content: [{ type: "text" as const, text: `Error: ${e instanceof Error ? e.message : String(e)}` }],
  isError: true,
});

const prArgs = {
  owner: z.string().describe("Repository owner, e.g. 'facebook'"),
  repo: z.string().describe("Repository name, e.g. 'react'"),
  number: z.number().int().describe("Pull request number"),
};

/** Builds the CodeReview AI MCP server: GitHub pull-request tools + review guidelines. */
export function createReviewServer() {
  const server = new McpServer({ name: "codereview-ai", version: "3.0.0" });

  server.registerTool("get_pull_request", {
    title: "Get pull request",
    description: "Title, description, author, branches and the list of changed files (with +/- counts) for a GitHub pull request. Call this first.",
    inputSchema: prArgs,
    annotations: { readOnlyHint: true },
  }, async (ref) => {
    try {
      const [pr, files] = await Promise.all([getPullRequest(ref), listPrFiles(ref)]);
      const list = files.map((f) => `- ${f.filename} (${f.status}, +${f.additions}/-${f.deletions})`).join("\n");
      return text(truncate(
        `# ${pr.title}\nAuthor: ${pr.author} · ${pr.headRef} → ${pr.baseRef} · head ${pr.headSha}\n` +
        `+${pr.additions}/-${pr.deletions} across ${pr.changedFiles} files\n\n## Description\n${pr.body || "(none)"}\n\n## Changed files\n${list}`,
      ));
    } catch (e) { return fail(e); }
  });

  server.registerTool("get_pr_diff", {
    title: "Get pull request diff",
    description: "Unified diff of a pull request, annotated with NEW-file line numbers (use these numbers in findings). Optionally limit to one file.",
    inputSchema: { ...prArgs, file: z.string().optional().describe("Only return the diff for this path") },
    annotations: { readOnlyHint: true },
  }, async ({ file, ...ref }) => {
    try {
      const files = (await listPrFiles(ref)).filter((f) => !file || f.filename === file);
      if (!files.length) return text(file ? `No changes to ${file} in this PR.` : "This PR has no file changes.");
      const parts = files.map((f) =>
        `### ${f.filename} (${f.status})\n` + (f.patch ? annotatePatch(f.patch) : "(binary or too large to diff)"));
      return text(truncate(parts.join("\n\n"), 20000));
    } catch (e) { return fail(e); }
  });

  server.registerTool("get_file", {
    title: "Read a file",
    description: "Read a file from the repository at a git ref (branch or commit SHA), with line numbers. Use it to see code around a change.",
    inputSchema: {
      owner: z.string(), repo: z.string(),
      path: z.string().describe("File path in the repository"),
      ref: z.string().describe("Branch name or commit SHA, e.g. the PR head SHA"),
      startLine: z.number().int().positive().optional(),
      endLine: z.number().int().positive().optional(),
    },
    annotations: { readOnlyHint: true },
  }, async ({ owner, repo, path, ref, startLine, endLine }) => {
    try {
      const lines = (await getFileContent(owner, repo, path, ref)).split("\n");
      const from = startLine ?? 1;
      const to = Math.min(endLine ?? lines.length, lines.length);
      return text(truncate(`${path} (lines ${from}-${to} of ${lines.length})\n` + numberLines(lines.slice(from - 1, to).join("\n"), from)));
    } catch (e) { return fail(e); }
  });

  server.registerTool("list_directory", {
    title: "List a directory",
    description: "List files and folders at a path in the repository (use '' for the root).",
    inputSchema: { owner: z.string(), repo: z.string(), path: z.string(), ref: z.string() },
    annotations: { readOnlyHint: true },
  }, async ({ owner, repo, path, ref }) => {
    try {
      const items = await listDirectory(owner, repo, path, ref);
      return text(items.map((i) => `${i.type === "dir" ? "📁" : "📄"} ${i.name}`).join("\n") || "(empty)");
    } catch (e) { return fail(e); }
  });

  server.registerTool("find_files", {
    title: "Find files by name",
    description: "Find files in the repository whose path contains the query (case-insensitive), e.g. a class or module name. Returns up to 50 paths.",
    inputSchema: { owner: z.string(), repo: z.string(), ref: z.string().describe("Branch or commit SHA"), query: z.string().min(2) },
    annotations: { readOnlyHint: true },
  }, async ({ owner, repo, ref, query }) => {
    try {
      const paths = await findFiles(owner, repo, ref, query);
      return text(paths.length ? paths.join("\n") : `No files matching "${query}".`);
    } catch (e) { return fail(e); }
  });

  server.registerTool("get_review_guidelines", {
    title: "Get review guidelines",
    description: "Checklist of what to look for in a focus area (security, correctness, performance, maintainability, testing).",
    inputSchema: { focus: z.enum(FOCUS_AREAS) },
    annotations: { readOnlyHint: true },
  }, async ({ focus }) => text(`${focus} checklist:\n` + GUIDELINES[focus].map((g) => `- ${g}`).join("\n")));

  server.registerTool("post_review", {
    title: "Post review to GitHub",
    description: "Publish findings as an inline-comment review on the pull request. Requires GITHUB_TOKEN. Findings on lines outside the diff are folded into the summary.",
    inputSchema: { ...prArgs, summary: z.string(), findings: z.array(FindingSchema) },
    annotations: { destructiveHint: false, idempotentHint: false, openWorldHint: true },
  }, async ({ summary, findings, ...ref }) => {
    try {
      const res = await publishReview(ref, summary, findings);
      return text(`Posted review with ${res.inline} inline comments (${res.other} more in the summary): ${res.url}`);
    } catch (e) { return fail(e); }
  });

  server.registerPrompt("review_pull_request", {
    title: "Review a pull request",
    description: "Ask the model to do a full code review of a GitHub pull request using this server's tools.",
    argsSchema: { url: z.string().describe("Pull request URL") },
  }, ({ url }) => ({
    messages: [{
      role: "user",
      content: {
        type: "text",
        text: `Review the pull request ${url}. Start with get_pull_request, read the diff with get_pr_diff, open files with get_file when you need context, and check get_review_guidelines for each relevant area. Report concrete findings with file, line, severity and a suggested fix.`,
      },
    }],
  }));

  return server;
}
