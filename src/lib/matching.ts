/**
 * Maximum bipartite matching (Hopcroft–Karp, O(E·√V)).
 * The benchmark uses it for a strict 1:1 score: each known bug can be credited to at most one
 * finding and each finding can claim at most one bug, so one vague comment can't "catch"
 * several bugs at once.
 *
 * `edges[u]` lists the right-side vertices that left vertex u may match.
 * Returns matchLeft[u] = matched right vertex or -1.
 */
export function maxBipartiteMatching(leftCount: number, rightCount: number, edges: number[][]): number[] {
  const NIL = -1;
  const matchL = new Array<number>(leftCount).fill(NIL);
  const matchR = new Array<number>(rightCount).fill(NIL);
  const dist = new Array<number>(leftCount).fill(0);

  const bfs = (): boolean => {
    const queue: number[] = [];
    let found = false;
    for (let u = 0; u < leftCount; u++) {
      if (matchL[u] === NIL) { dist[u] = 0; queue.push(u); } else dist[u] = Infinity;
    }
    for (let qi = 0; qi < queue.length; qi++) {
      const u = queue[qi];
      for (const v of edges[u] ?? []) {
        const w = matchR[v];
        if (w === NIL) found = true;
        else if (dist[w] === Infinity) { dist[w] = dist[u] + 1; queue.push(w); }
      }
    }
    return found;
  };

  const dfs = (u: number): boolean => {
    for (const v of edges[u] ?? []) {
      const w = matchR[v];
      if (w === NIL || (dist[w] === dist[u] + 1 && dfs(w))) {
        matchL[u] = v; matchR[v] = u;
        return true;
      }
    }
    dist[u] = Infinity;
    return false;
  };

  while (bfs()) for (let u = 0; u < leftCount; u++) if (matchL[u] === NIL) dfs(u);
  return matchL;
}
