# CodeReview AI

[![CI](https://github.com/Kanchi11/Code-Review-AI/actions/workflows/ci.yml/badge.svg)](https://github.com/Kanchi11/Code-Review-AI/actions/workflows/ci.yml)
![License: MIT](https://img.shields.io/badge/license-MIT-blue)
![Node 22+](https://img.shields.io/badge/node-22%2B-green)

**An AI code-review agent with its own MCP server, a verify-and-vote pipeline, and a benchmark
harness that measures it against commercial reviewers on real bugs.**

Give it a GitHub pull request and an LLM agent investigates the change with real tools: it reads
the PR and the annotated diff, opens related files, and reports specific findings (file, line,
severity, fix). In thorough mode, three independent reviewers vote; a skeptical verifier then
checks every finding against the code before anything is shown or posted.

| | |
|---|---|
| 🌐 **Web app** | Paste a PR link or code, watch the agent work live (Server-Sent Events) |
| 🔌 **MCP server** | The same tools in Claude Desktop, Cursor or any MCP client |
| 🤖 **GitHub Action** | Reviews every PR and posts inline comments |
| ⌨️ **CLI** | `codereview-ai <pr-url> --mode thorough --post` |
| 📊 **Benchmark** | Precision / recall / F1 on [Martian's Code Review Bench](https://github.com/withmartian/code-review-benchmark), next to 21 commercial tools |

## How it works

```mermaid
flowchart LR
    IN[PR URL / code] --> R1[Reviewer agent]
    IN --> R2[Reviewer agent]
    IN --> R3[Reviewer agent]
    R1 & R2 & R3 <-->|MCP tools| MCP[MCP server] <--> GH[(GitHub)]
    R1 & R2 & R3 --> AGG[Aggregate<br/>union-find dedupe<br/>+ quorum vote]
    AGG --> VER[Verifier<br/>confirm / reject<br/>against the code]
    VER --> OUT[Review<br/>web · CLI · PR comments]
```

| Mode | Pipeline | Cost |
|---|---|---|
| `fast` | 1 reviewer | 1× |
| `standard` (default) | 1 reviewer → verifier | ~1.2× |
| `thorough` | 3 reviewers → vote (2 of 3) → verifier | ~3.5× |

Details: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) (components, request lifecycle, failure
modes, caching, backpressure, security, scaling) and [docs/adr](docs/adr) (design decisions).

## Results

See **[bench/RESULTS.md](bench/RESULTS.md)**: our runs per mode, recall by severity, judge
calibration, and Martian's published numbers for CodeRabbit, Copilot, Cursor Bugbot, Greptile,
Qodo and others on the same 50 PRs. Methodology and caveats: [docs/EVALUATION.md](docs/EVALUATION.md).

## Quick start

Requires Node.js 22+.

```bash
git clone https://github.com/Kanchi11/Code-Review-AI.git && cd Code-Review-AI
npm install
cp .env.example .env      # add a free Groq key: https://console.groq.com/keys
npm run dev               # web app http://localhost:5173 · API http://localhost:3002
```

Or with Docker:

```bash
docker compose up --build                            # http://localhost:3002
docker compose --profile observability up --build    # + Prometheus on :9090 with alert rules
```

Any OpenAI-compatible provider works (`LLM_API_KEY`, `LLM_BASE_URL`, `LLM_MODEL`). If a model
isn't available on your key, the client picks the best one it can use.

## CLI

```bash
npx tsx src/cli.ts https://github.com/owner/repo/pull/123                  # markdown review
npx tsx src/cli.ts https://github.com/owner/repo/pull/123 --mode thorough  # 3 reviewers + verifier
npx tsx src/cli.ts src/server/app.ts --focus security,performance          # a local file
npx tsx src/cli.ts <pr-url> --post                                         # post inline comments
npx tsx src/cli.ts <pr-url> --json --fail-on-critical                      # for CI
```

## MCP server

```bash
npm run build:server
```

```json
{
  "mcpServers": {
    "codereview-ai": {
      "command": "node",
      "args": ["/absolute/path/to/Code-Review-AI/dist/mcp/stdio.js"],
      "env": { "GITHUB_TOKEN": "optional: private repos, higher rate limit, posting reviews" }
    }
  }
}
```

Tools: `get_pull_request`, `get_pr_diff` (diff annotated with new-file line numbers), `get_file`,
`list_directory`, `find_files`, `get_review_guidelines`, `post_review`; prompt: `review_pull_request`.

## GitHub Action

Add a `GROQ_API_KEY` repository secret, then:

```yaml
name: CodeReview AI
on:
  pull_request:
    types: [opened, synchronize, reopened]
permissions:
  contents: read
  pull-requests: write
jobs:
  review:
    runs-on: ubuntu-latest
    steps:
      - uses: Kanchi11/Code-Review-AI@main
        with:
          groq-api-key: ${{ secrets.GROQ_API_KEY }}
          mode: standard             # fast | standard | thorough
          # fail-on-critical: "true"
```

## Benchmark

```bash
export GITHUB_TOKEN=...                      # any token, no scopes needed (raises the rate limit)
npm run bench -- --mode standard --limit 5   # smoke test; resumable
npm run bench -- --mode thorough             # all 50 PRs
npm run bench:calibrate                      # how well our judge agrees with Martian's
npm run bench:report                         # writes bench/RESULTS.md
```

## Production notes

| Concern | How |
|---|---|
| Admission control | Zod-validated input → per-IP token bucket (429) → semaphore with bounded queue (503 + Retry-After) |
| Caching | Results keyed by PR head SHA (never stale); GitHub responses in an LRU + optional disk cache; request coalescing |
| Resilience | Retries with full-jitter backoff, Retry-After honoured, model fallback, verifier fails open, partial reviewer failure tolerated |
| Cancellation | Client disconnect aborts LLM and tool calls via AbortSignal |
| Lifecycle | Config validated at startup; SIGTERM → not-ready → drain → exit 0 (tested in CI on the container) |
| Observability | JSON logs with request ids, Prometheus `/metrics`, alert rules in `ops/` |
| Security | Agent has read-only tools; publishing happens outside the LLM loop; schema-validated output; non-root container |
| Delivery | CI on Node 22/24 + Docker smoke test; tagged releases push multi-arch images to GHCR; Dependabot; Render blueprint |

### Configuration

| Variable | Default | |
|---|---|---|
| `GROQ_API_KEY` / `LLM_API_KEY` | — | LLM key (Groq, or any OpenAI-compatible provider) |
| `LLM_BASE_URL`, `LLM_MODEL` | Groq, `openai/gpt-oss-120b` | Provider and model |
| `GITHUB_TOKEN` | — | Private repos, 5,000 req/h, posting reviews |
| `REVIEW_MODE` | `standard` | Default pipeline mode |
| `RATE_LIMIT_PER_HOUR`, `RATE_LIMIT_BURST` | 20, 5 | Per-IP token bucket |
| `MAX_CONCURRENT_REVIEWS`, `MAX_QUEUED_REVIEWS` | 4, 16 | Backpressure |
| `SHUTDOWN_GRACE_MS` | 25000 | Drain time on SIGTERM |
| `LOG_LEVEL`, `LOG_FORMAT` | `info`, json | `LOG_FORMAT=pretty` for local reading |
| `JUDGE_MODEL`, `JUDGE_BASE_URL`, `JUDGE_API_KEY` | reviewer's | Benchmark judge |

## Project structure

```
src/
  lib/        retry, LRU, token bucket, semaphore, single flight, union-find,
              Hopcroft–Karp, statistics, logger, metrics
  core/       review schema, diff parsing, publishing
  github/     GitHub client (cache, coalescing, retries, rate limits)
  llm/        OpenAI-compatible model, fallback, usage tracking
  mcp/        MCP server + stdio entry
  agent/      tool-calling review agent
  pipeline/   reviewers → aggregate → verify
  server/     HTTP API (SSE, admission control, metrics, graceful shutdown)
  bench/      dataset, judge, scorer, runner, calibration, report
  cli.ts
web/          React + Vite + Tailwind app
bench/        Martian data (MIT), results, RESULTS.md
docs/         architecture, ADRs, evaluation
ops/          Prometheus config and alert rules
test/         57 tests: unit, component, API, scorer parity
```

## Tests

```bash
npm test           # 57 tests, no network
npm run typecheck
```

## License

MIT. Benchmark data in `bench/data` is from Martian's Code Review Bench (MIT, see `bench/data/LICENSE-martian`).
