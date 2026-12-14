/**
 * Disjoint-set union with path compression and union by rank:
 * near-constant amortized time per operation, O(α(n)).
 * Used to cluster duplicate findings: if A≈B and B≈C then A, B and C are one issue.
 */
export class UnionFind {
  private parent: number[];
  private rank: number[];

  constructor(n: number) {
    this.parent = Array.from({ length: n }, (_, i) => i);
    this.rank = new Array(n).fill(0);
  }

  find(x: number): number {
    let root = x;
    while (this.parent[root] !== root) root = this.parent[root];
    while (this.parent[x] !== root) { const next = this.parent[x]; this.parent[x] = root; x = next; }
    return root;
  }

  union(a: number, b: number): boolean {
    let ra = this.find(a), rb = this.find(b);
    if (ra === rb) return false;
    if (this.rank[ra] < this.rank[rb]) [ra, rb] = [rb, ra];
    this.parent[rb] = ra;
    if (this.rank[ra] === this.rank[rb]) this.rank[ra]++;
    return true;
  }

  /** Groups of element indices, one array per set. */
  groups(): number[][] {
    const byRoot = new Map<number, number[]>();
    this.parent.forEach((_, i) => {
      const r = this.find(i);
      (byRoot.get(r) ?? byRoot.set(r, []).get(r)!).push(i);
    });
    return [...byRoot.values()];
  }
}
