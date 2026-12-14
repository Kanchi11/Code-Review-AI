/**
 * Minimal Prometheus metrics (counters, gauges, histograms) rendered in the text exposition
 * format at GET /metrics. No dependency; enough for dashboards on latency, error rate,
 * token usage and cache hit ratio.
 */
type Labels = Record<string, string>;
const key = (l: Labels) => Object.keys(l).sort().map((k) => `${k}="${String(l[k]).replace(/["\\\n]/g, "_")}"`).join(",");

abstract class Metric {
  constructor(readonly name: string, readonly help: string, readonly type: string) {}
  abstract render(): string[];
}

export class Counter extends Metric {
  private values = new Map<string, number>();
  constructor(name: string, help: string) { super(name, help, "counter"); }
  inc(labels: Labels = {}, by = 1) { const k = key(labels); this.values.set(k, (this.values.get(k) ?? 0) + by); }
  get(labels: Labels = {}) { return this.values.get(key(labels)) ?? 0; }
  render() { return [...this.values].map(([k, v]) => `${this.name}${k ? `{${k}}` : ""} ${v}`); }
}

export class Gauge extends Metric {
  private values = new Map<string, number>();
  constructor(name: string, help: string) { super(name, help, "gauge"); }
  set(v: number, labels: Labels = {}) { this.values.set(key(labels), v); }
  inc(labels: Labels = {}, by = 1) { const k = key(labels); this.values.set(k, (this.values.get(k) ?? 0) + by); }
  dec(labels: Labels = {}, by = 1) { this.inc(labels, -by); }
  render() { return [...this.values].map(([k, v]) => `${this.name}${k ? `{${k}}` : ""} ${v}`); }
}

export class Histogram extends Metric {
  private series = new Map<string, { counts: number[]; sum: number; count: number }>();
  constructor(name: string, help: string, readonly buckets: number[]) { super(name, help, "histogram"); }
  observe(v: number, labels: Labels = {}) {
    const k = key(labels);
    const s = this.series.get(k) ?? { counts: new Array(this.buckets.length).fill(0), sum: 0, count: 0 };
    this.buckets.forEach((b, i) => { if (v <= b) s.counts[i]++; });
    s.sum += v; s.count++;
    this.series.set(k, s);
  }
  render() {
    const out: string[] = [];
    for (const [k, s] of this.series) {
      const sep = k ? "," : "";
      this.buckets.forEach((b, i) => out.push(`${this.name}_bucket{${k}${sep}le="${b}"} ${s.counts[i]}`));
      out.push(`${this.name}_bucket{${k}${sep}le="+Inf"} ${s.count}`);
      out.push(`${this.name}_sum${k ? `{${k}}` : ""} ${s.sum}`);
      out.push(`${this.name}_count${k ? `{${k}}` : ""} ${s.count}`);
    }
    return out;
  }
}

export class Registry {
  private metrics: Metric[] = [];
  register<M extends Metric>(m: M): M { this.metrics.push(m); return m; }
  render(): string {
    return this.metrics.flatMap((m) => [`# HELP ${m.name} ${m.help}`, `# TYPE ${m.name} ${m.type}`, ...m.render()]).join("\n") + "\n";
  }
}

export const registry = new Registry();
export const metrics = {
  reviews: registry.register(new Counter("codereview_reviews_total", "Reviews by outcome")),
  reviewDuration: registry.register(new Histogram("codereview_review_duration_seconds", "End-to-end review latency", [5, 10, 20, 30, 60, 120, 300])),
  reviewsInFlight: registry.register(new Gauge("codereview_reviews_in_flight", "Reviews currently running")),
  llmRequests: registry.register(new Counter("codereview_llm_requests_total", "LLM calls by outcome")),
  llmTokens: registry.register(new Counter("codereview_llm_tokens_total", "LLM tokens by kind (prompt/completion)")),
  githubRequests: registry.register(new Counter("codereview_github_requests_total", "GitHub API calls by status")),
  cache: registry.register(new Counter("codereview_cache_events_total", "Cache hits/misses by cache")),
  httpRequests: registry.register(new Counter("codereview_http_requests_total", "HTTP requests by route and status")),
};
