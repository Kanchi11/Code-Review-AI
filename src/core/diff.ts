/** Helpers for unified diffs (the `patch` field GitHub returns per file). */

export interface DiffLine { kind: "add" | "del" | "ctx"; text: string; newLine?: number; oldLine?: number }

export function parsePatch(patch: string): DiffLine[] {
  const out: DiffLine[] = [];
  let oldLine = 0, newLine = 0;
  for (const raw of patch.split("\n")) {
    const hunk = raw.match(/^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/);
    if (hunk) { oldLine = Number(hunk[1]); newLine = Number(hunk[2]); continue; }
    if (raw.startsWith("\\")) continue;                       // "\ No newline at end of file"
    if (raw.startsWith("+")) out.push({ kind: "add", text: raw.slice(1), newLine: newLine++ });
    else if (raw.startsWith("-")) out.push({ kind: "del", text: raw.slice(1), oldLine: oldLine++ });
    else out.push({ kind: "ctx", text: raw.slice(1), newLine: newLine++, oldLine: oldLine++ });
  }
  return out;
}

/** Renders a patch with new-file line numbers so the model can cite exact lines. */
export function annotatePatch(patch: string): string {
  return parsePatch(patch)
    .map((l) => {
      const n = l.newLine !== undefined ? String(l.newLine).padStart(5) : "     ";
      const mark = l.kind === "add" ? "+" : l.kind === "del" ? "-" : " ";
      return `${n} ${mark} ${l.text}`;
    })
    .join("\n");
}

/** Lines of the new file that a PR review comment may attach to (added or context lines). */
export function commentableLines(patch: string): Set<number> {
  return new Set(parsePatch(patch).filter((l) => l.newLine !== undefined).map((l) => l.newLine!));
}

export function numberLines(code: string, start = 1): string {
  return code.split("\n").map((t, i) => `${String(i + start).padStart(5)} | ${t}`).join("\n");
}

export function truncate(text: string, max = 12000): string {
  return text.length <= max ? text : `${text.slice(0, max)}\n… [truncated ${text.length - max} characters]`;
}
