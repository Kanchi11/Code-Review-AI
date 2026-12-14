import { describe, expect, it } from "vitest";
import { annotatePatch, commentableLines, parsePatch } from "../src/core/diff.js";
import { parsePrUrl } from "../src/github/client.js";

const patch = `@@ -10,4 +10,5 @@ function a() {
 const x = 1;
-const y = 2;
+const y = 3;
+const z = 4;
 return x;
\\ No newline at end of file`;

describe("diff helpers", () => {
  it("numbers lines in the new file", () => {
    const lines = parsePatch(patch);
    expect(lines.filter((l) => l.kind === "add").map((l) => l.newLine)).toEqual([11, 12]);
    expect(lines.find((l) => l.kind === "del")?.oldLine).toBe(11);
    expect(lines.at(-1)).toMatchObject({ kind: "ctx", newLine: 13, text: "return x;" });
  });

  it("only allows comments on lines present in the new file", () => {
    expect([...commentableLines(patch)]).toEqual([10, 11, 12, 13]);
  });

  it("annotates the patch with line numbers and markers", () => {
    expect(annotatePatch(patch).split("\n")[2]).toBe("   11 + const y = 3;");
  });

  it("parses pull request URLs", () => {
    expect(parsePrUrl("https://github.com/facebook/react/pull/123/files")).toEqual({ owner: "facebook", repo: "react", number: 123 });
    expect(parsePrUrl("https://github.com/facebook/react")).toBeNull();
  });
});

import { formatSuggestion } from "../src/core/review.js";
describe("formatSuggestion", () => {
  it("wraps plain code in a fence", () => {
    expect(formatSuggestion("x = 1")).toBe("```\nx = 1\n```");
  });
  it("does not double-wrap text that already has fences", () => {
    const s = "Use params:\n```js\ndb.query(sql, [id])\n```";
    expect(formatSuggestion(s)).toBe(s);
  });
});
