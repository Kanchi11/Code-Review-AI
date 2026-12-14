import { useEffect, useRef, useState } from "react";
import { DEPTHS, FOCUS, streamReview, type AgentEvent, type Depth, type Finding, type Focus, type Review } from "./types";

const EXAMPLE_CODE = `import express from "express";
import { db } from "./db";

const app = express();

app.get("/user", async (req, res) => {
  const rows = await db.query("SELECT * FROM users WHERE id = '" + req.query.id + "'");
  res.send("<h1>Hello " + rows[0].name + "</h1>");
});

app.get("/report", async (req, res) => {
  const users = await db.query("SELECT id FROM users");
  const out = [];
  for (const u of users) out.push(await db.query("SELECT * FROM orders WHERE user_id = " + u.id));
  res.json(out);
});`;

const SEVERITY: Record<Finding["severity"], string> = {
  critical: "bg-red-500/15 text-red-300 ring-red-500/40",
  major: "bg-orange-500/15 text-orange-300 ring-orange-500/40",
  minor: "bg-yellow-500/15 text-yellow-200 ring-yellow-500/40",
  nit: "bg-slate-500/15 text-slate-300 ring-slate-500/40",
};
const VERDICT: Record<Review["verdict"], [string, string]> = {
  approve: ["Approve", "bg-emerald-500/15 text-emerald-300"],
  comment: ["Comments", "bg-sky-500/15 text-sky-300"],
  request_changes: ["Request changes", "bg-red-500/15 text-red-300"],
};
const TOOL_LABEL: Record<string, string> = {
  get_pull_request: "Reading pull request",
  get_pr_diff: "Reading diff",
  get_file: "Opening file",
  list_directory: "Listing directory",
  get_review_guidelines: "Checking guidelines",
  find_files: "Searching files",
  submit_review: "Submitting review",
};

export default function App() {
  const [mode, setMode] = useState<"pr" | "code">("pr");
  const [prUrl, setPrUrl] = useState("");
  const [code, setCode] = useState(EXAMPLE_CODE);
  const [language, setLanguage] = useState("typescript");
  const [focus, setFocus] = useState<Focus[]>([...FOCUS]);
  const [depth, setDepth] = useState<Depth>("standard");
  const [events, setEvents] = useState<AgentEvent[]>([]);
  const [review, setReview] = useState<Review | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [running, setRunning] = useState(false);
  const [health, setHealth] = useState<{ llmConfigured: boolean; model: string } | null>(null);
  const abort = useRef<AbortController | null>(null);

  useEffect(() => { fetch("/api/health").then((r) => r.json()).then(setHealth).catch(() => setHealth(null)); }, []);

  async function start() {
    abort.current?.abort();
    const ctrl = new AbortController();
    abort.current = ctrl;
    setEvents([]); setReview(null); setError(null); setRunning(true);
    try {
      const body = mode === "pr" ? { prUrl, focus, mode: depth } : { code, language, focus, mode: depth };
      for await (const e of streamReview(body, ctrl.signal)) {
        setEvents((prev) => [...prev, e]);
        if (e.type === "review") setReview(e.review);
        if (e.type === "error") setError(e.message);
      }
    } catch (e) {
      if (!ctrl.signal.aborted) setError(e instanceof Error ? e.message : String(e));
    } finally {
      setRunning(false);
    }
  }

  const canRun = !running && (mode === "pr" ? /github\.com\/.+\/pull\/\d+/.test(prUrl) : code.trim().length > 0);

  return (
    <div className="mx-auto max-w-7xl px-4 py-8">
      <header className="mb-8 flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-3xl font-semibold tracking-tight text-white">CodeReview <span className="text-indigo-400">AI</span></h1>
          <p className="mt-1 text-slate-400">An AI agent that reviews pull requests through its own MCP server.</p>
        </div>
        {health && (
          <span className={`rounded-full px-3 py-1 text-xs ring-1 ${health.llmConfigured ? "text-emerald-300 ring-emerald-500/40" : "text-amber-300 ring-amber-500/40"}`}>
            {health.llmConfigured ? `Model: ${health.model}` : "No LLM key configured on the server"}
          </span>
        )}
      </header>

      <section className="rounded-2xl border border-slate-800 bg-slate-900/60 p-5">
        <div className="mb-4 inline-flex rounded-lg bg-slate-800 p-1 text-sm">
          {(["pr", "code"] as const).map((m) => (
            <button key={m} onClick={() => setMode(m)}
              className={`rounded-md px-4 py-1.5 ${mode === m ? "bg-indigo-500 text-white" : "text-slate-300 hover:text-white"}`}>
              {m === "pr" ? "Pull request" : "Paste code"}
            </button>
          ))}
        </div>

        {mode === "pr" ? (
          <div className="space-y-2">
            <input value={prUrl} onChange={(e) => setPrUrl(e.target.value)} placeholder="https://github.com/owner/repo/pull/123"
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-4 py-3 font-mono text-sm outline-none focus:border-indigo-500" />
            <p className="text-xs text-slate-500">Public repositories work out of the box. The agent reads the PR, its diff and any files it needs.</p>
          </div>
        ) : (
          <div className="space-y-2">
            <select value={language} onChange={(e) => setLanguage(e.target.value)}
              className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm">
              {["typescript", "javascript", "python", "java", "go", "c", "cpp", "rust", "sql"].map((l) => <option key={l}>{l}</option>)}
            </select>
            <textarea value={code} onChange={(e) => setCode(e.target.value)} rows={12} spellCheck={false}
              className="w-full rounded-lg border border-slate-700 bg-slate-950 p-4 font-mono text-sm outline-none focus:border-indigo-500" />
          </div>
        )}

        <div className="mt-4 flex flex-wrap items-center gap-2">
          {FOCUS.map((f) => (
            <button key={f}
              onClick={() => setFocus((cur) => (cur.includes(f) ? cur.filter((x) => x !== f) : [...cur, f]))}
              className={`rounded-full px-3 py-1 text-xs capitalize ring-1 ${focus.includes(f) ? "bg-indigo-500/20 text-indigo-200 ring-indigo-500/50" : "text-slate-400 ring-slate-700"}`}>
              {f}
            </button>
          ))}
          <div className="flex-1" />
          <select value={depth} onChange={(e) => setDepth(e.target.value as Depth)} title="Review depth"
            className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-300">
            {(Object.keys(DEPTHS) as Depth[]).map((d) => <option key={d} value={d}>{DEPTHS[d]}</option>)}
          </select>
          {running && <button onClick={() => abort.current?.abort()} className="rounded-lg px-4 py-2 text-sm text-slate-300 hover:text-white">Stop</button>}
          <button onClick={start} disabled={!canRun}
            className="rounded-lg bg-indigo-500 px-5 py-2 text-sm font-medium text-white hover:bg-indigo-400 disabled:cursor-not-allowed disabled:opacity-40">
            {running ? "Reviewing…" : "Run review"}
          </button>
        </div>
      </section>

      {(events.length > 0 || error) && (
        <div className="mt-6 grid gap-6 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
          <AgentTimeline events={events} running={running} />
          <div>
            {error && <div className="mb-4 rounded-xl border border-red-500/40 bg-red-500/10 p-4 text-sm text-red-200">{error}</div>}
            {review ? <ReviewPanel review={review} /> : running && <Skeleton />}
          </div>
        </div>
      )}
    </div>
  );
}

function AgentTimeline({ events, running }: { events: AgentEvent[]; running: boolean }) {
  const results = new Map(events.filter((e) => e.type === "tool_result").map((e) => [(e as any).id, e as Extract<AgentEvent, { type: "tool_result" }>]));
  return (
    <section className="rounded-2xl border border-slate-800 bg-slate-900/60 p-5">
      <h2 className="mb-4 text-sm font-medium uppercase tracking-wider text-slate-400">Agent activity</h2>
      <ol className="space-y-3">
        {events.map((e, i) => {
          if (e.type === "status") return <li key={i} className="text-xs text-slate-500">{e.message}</li>;
          if (e.type === "verification") return (
            <li key={i} className="rounded-lg border border-slate-800 p-3 text-sm text-slate-300">
              <span className="text-emerald-300">Verifier</span> kept {e.kept}, dropped {e.dropped}
              {e.reasons.map((r, j) => <div key={j} className="mt-1 text-xs text-slate-500">✗ {r.title}: {r.reason}</div>)}
            </li>
          );
          if (e.type === "done") return (
            <li key={i} className="text-xs text-slate-500">
              {e.cached ? "Served from cache" : `Done in ${(e.meta.timingsMs.total / 1000).toFixed(1)}s · ${e.meta.mode} mode`}
            </li>
          );
          if (e.type === "thought") return <li key={i} className="rounded-lg bg-slate-800/60 p-3 text-sm italic text-slate-300">{e.text}</li>;
          if (e.type === "tool_call") {
            const r = results.get(e.id);
            const target = [e.args.path, e.args.file, e.args.focus].filter(Boolean).join(" ");
            return (
              <li key={i} className="text-sm">
                <details className="group">
                  <summary className="flex cursor-pointer list-none items-center gap-2">
                    <span className={`h-2 w-2 rounded-full ${!r && e.name !== "submit_review" ? "animate-pulse bg-indigo-400" : r?.isError ? "bg-red-400" : "bg-emerald-400"}`} />
                    <span className="text-slate-200">{TOOL_LABEL[e.name] ?? e.name}</span>
                    {target && <code className="truncate text-xs text-slate-500">{String(target)}</code>}
                  </summary>
                  {r && <pre className="mt-2 max-h-48 overflow-auto rounded-lg bg-slate-950 p-3 text-xs text-slate-400">{r.preview}</pre>}
                </details>
              </li>
            );
          }
          return null;
        })}
        {running && <li className="text-xs text-indigo-300">Thinking…</li>}
      </ol>
    </section>
  );
}

function ReviewPanel({ review }: { review: Review }) {
  const [label, cls] = VERDICT[review.verdict];
  const order = { critical: 0, major: 1, minor: 2, nit: 3 };
  const findings = [...review.findings].sort((a, b) => order[a.severity] - order[b.severity]);
  return (
    <section className="space-y-4">
      <div className="flex items-start gap-5 rounded-2xl border border-slate-800 bg-slate-900/60 p-5">
        <ScoreRing score={review.score} />
        <div className="flex-1">
          <span className={`rounded-full px-3 py-1 text-xs font-medium ${cls}`}>{label}</span>
          <p className="mt-3 text-sm leading-relaxed text-slate-300">{review.summary}</p>
        </div>
      </div>
      {findings.length === 0 && <p className="rounded-2xl border border-slate-800 p-5 text-sm text-slate-400">No issues found. 🎉</p>}
      {findings.map((f, i) => <FindingCard key={i} f={f} />)}
    </section>
  );
}

function FindingCard({ f }: { f: Finding }) {
  const [copied, setCopied] = useState(false);
  return (
    <article className="rounded-2xl border border-slate-800 bg-slate-900/60 p-5">
      <div className="flex flex-wrap items-center gap-2">
        <span className={`rounded-full px-2.5 py-0.5 text-xs font-medium capitalize ring-1 ${SEVERITY[f.severity]}`}>{f.severity}</span>
        <span className="text-xs capitalize text-slate-500">{f.category}</span>
        {f.verified && <span className="rounded-full px-2 py-0.5 text-[10px] text-emerald-300 ring-1 ring-emerald-500/40">verified</span>}
        {f.support !== undefined && f.support < 1 && <span className="text-[10px] text-slate-500">{Math.round(f.support * 100)}% of reviewers</span>}
        <code className="ml-auto text-xs text-slate-400">{f.file}:{f.line}</code>
      </div>
      <h3 className="mt-3 font-medium text-white">{f.title}</h3>
      <p className="mt-1 text-sm leading-relaxed text-slate-300">{f.explanation}</p>
      {f.suggestion && (
        <div className="relative mt-3">
          <pre className="overflow-auto rounded-lg bg-slate-950 p-4 text-xs text-emerald-200">{stripFences(f.suggestion)}</pre>
          <button onClick={() => { navigator.clipboard.writeText(stripFences(f.suggestion!)); setCopied(true); setTimeout(() => setCopied(false), 1200); }}
            className="absolute right-2 top-2 rounded-md bg-slate-800 px-2 py-1 text-xs text-slate-300 hover:text-white">
            {copied ? "Copied" : "Copy fix"}
          </button>
        </div>
      )}
    </article>
  );
}

function ScoreRing({ score }: { score: number }) {
  const r = 28, c = 2 * Math.PI * r;
  const color = score >= 80 ? "#34d399" : score >= 50 ? "#fbbf24" : "#f87171";
  return (
    <svg width="72" height="72" viewBox="0 0 72 72" className="shrink-0">
      <circle cx="36" cy="36" r={r} stroke="#1e293b" strokeWidth="7" fill="none" />
      <circle cx="36" cy="36" r={r} stroke={color} strokeWidth="7" fill="none" strokeLinecap="round"
        strokeDasharray={c} strokeDashoffset={c * (1 - score / 100)} transform="rotate(-90 36 36)" />
      <text x="36" y="41" textAnchor="middle" fontSize="16" fontWeight="600" fill="white">{score}</text>
    </svg>
  );
}

function Skeleton() {
  return <div className="h-40 animate-pulse rounded-2xl border border-slate-800 bg-slate-900/60" />;
}

/** Show suggested fixes as plain code: drop markdown fence lines the model may add. */
function stripFences(s: string): string {
  return s.split("\n").filter((l) => !/^\s*```/.test(l)).join("\n").trim();
}
