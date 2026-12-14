/** Text similarity for deduplicating review findings. */

const STOP = new Set("the a an and or of to in on for is are be this that it with as by at from can could may might should will would not no into its if when than then there their".split(" "));

export function tokenize(text: string): string[] {
  return text.toLowerCase()
    .replace(/[^a-z0-9_\s]/g, " ")
    .split(/\s+/)
    .filter((w) => w.length > 2 && !STOP.has(w));
}

/** Jaccard index |A∩B| / |A∪B| over word sets: 1 = same words, 0 = nothing in common. */
export function jaccard(a: string, b: string): number {
  const A = new Set(tokenize(a)), B = new Set(tokenize(b));
  if (!A.size && !B.size) return 1;
  let inter = 0;
  for (const w of A) if (B.has(w)) inter++;
  return inter / (A.size + B.size - inter);
}
