<div align="center">

# CodeReview AI

**An AI code reviewer that checks its own work.**
Agents investigate the pull request, vote on what they found, and a verifier confirms every finding against the code before you see it.

[![CI](https://github.com/Kanchi11/Code-Review-AI/actions/workflows/ci.yml/badge.svg)](https://github.com/Kanchi11/Code-Review-AI/actions/workflows/ci.yml)
![License: MIT](https://img.shields.io/badge/license-MIT-blue)
![Node 22+](https://img.shields.io/badge/node-22%2B-green)
![MCP](https://img.shields.io/badge/MCP-server-purple)
![Tests](https://img.shields.io/badge/tests-65%20passing-brightgreen)

[Quick start](#quick-start) · [How it works](#how-it-works) · [Benchmark](#benchmark) · [Architecture](docs/ARCHITECTURE.md) · [Roadmap](#roadmap)

</div>

---

## Why

AI review bots have two problems: they **miss most real bugs**, and they **bury the ones they catch in noise**.
On Martian's public Code Review Bench (50 real PRs with human-verified bugs), the best commercial reviewer
catches about 60% of known bugs, and several popular tools have precision around 30–35%: two out of three
comments are not real issues. Developers learn to ignore them.

CodeReview AI is built around the opposite priority: **say less, be right, and prove it with numbers.**

## What makes it different

- **Verify, then speak.** Every finding passes a second, skeptical model pass that checks it against the actual diff and drops what it can't confirm.
- **Vote across reviewers.** In thorough mode three independent agents review the change; an issue survives only if at least two of them found it.
- **An agent, not a prompt.** The reviewer reads the PR, opens related files, finds definitions, and checks guidelines through real tools, served by its own **MCP server**, which also works in Claude Desktop, Cursor and any MCP client.
- **Measured.** A built-in harness scores it on Martian's benchmark with the same rules used for the public leaderboard, next to CodeRabbit, Copilot, Cursor Bugbot, Greptile and others.
- **Runs anywhere, on any model.** Any OpenAI-compatible API: Groq, OpenAI, Gemini, Cerebras, or a fully local open-source model through Ollama. Your code doesn't have to leave your machine.

## Example

From a real CLI run on a 6-line Express handler with two planted vulnerabilities (output condensed):

```text
$ codereview-ai bad.js

# CodeReview AI · score 30/100 · request changes

The change introduces two critical security flaws: a classic SQL injection and an unrestricted
`eval` that enables remote code execution. Both must be fixed before merging.

## 🔴 SQL injection vulnerability in /user route
bad.js:4 · critical · security
`req.query.id` is concatenated directly into the SQL string. An attacker can read, modify or delete data.
  Fix: db.query('SELECT * FROM users WHERE id = ?', [req.query.id], ...)

## 🔴 Remote code execution via eval in /run route
bad.js:6 · critical · security
`eval(req.query.code)` runs any JavaScript the client sends, giving full control of the server.
  Fix: remove the endpoint, or replace it with a whitelisted operation.
```

## How it works

```mermaid
flowchart LR
    IN[PR URL / code] --> R1[Reviewer agent]
    IN --> R2[Reviewer agent]
    IN --> R3[Reviewer agent]
    R1 & R2 & R3 <-->|MCP tools| MCP[MCP server] <--> GH[(GitHub)]
    R1 & R2 & R3 --> AGG[Aggregate<br/>dedupe + vote]
    AGG --> VER[Verifier<br/>confirm or reject<br/>against the code]
    VER --> OUT[Review<br/>web · CLI · PR comments]
```

| Mode | Pipeline | Relative cost | Use it for |
|---|---|---|---|
| `fast` | 1 reviewer | 1× | every push, quick feedback |
| `standard` (default) | 1 reviewer → verifier | ~1.2× | normal PRs |
| `thorough` | 3 reviewers → vote (2 of 3) → verifier | ~3.5× | risky or important changes |

1. The agent starts with the PR description and the diff annotated with exact line numbers, then uses tools for anything else it needs (`get_file`, `find_files`, `get_pr_diff`, `get_review_guidelines`).
2. Its output must match a strict schema (file, line, severity, category, explanation, fix); invalid output is sent back to the model to correct.
3. Findings from several reviewers are clustered (union-find over a similarity graph) and kept only with enough votes.
4. The verifier sees the real code around each finding and rejects anything wrong, speculative or style-only.

## Quick start

Requires Node.js 22+.

```bash
git clone https://github.com/Kanchi11/Code-Review-AI.git && cd Code-Review-AI
npm install
cp .env.example .env      # add a free Groq key from https://console.groq.com/keys
npm run dev               # web app on http://localhost:5173
```

<details>
<summary><b>Other providers, fully local models, Docker</b></summary>

**Any OpenAI-compatible provider** (in `.env`):

```bash
LLM_API_KEY=...
LLM_BASE_URL=https://api.openai.com/v1     # or Cerebras, Gemini, OpenRouter...
LLM_MODEL=gpt-4.1-mini
```

**Fully local and open source** with [Ollama](https://ollama.com) (16 GB+ RAM):

```bash
ollama pull gpt-oss:20b
OLLAMA_CONTEXT_LENGTH=32768 ollama serve
# .env
LLM_API_KEY=ollama
LLM_BASE_URL=http://localhost:11434/v1
LLM_MODEL=gpt-oss:20b
```

**Docker:**

```bash
docker compose up --build                            # http://localhost:3002
docker compose --profile observability up --build    # + Prometheus with alert rules
```

</details>

## Use it

**Web app**: paste a PR link or code and watch the agents work live.

**CLI**

```bash
npx tsx src/cli.ts https://github.com/owner/repo/pull/123                  # review a PR
npx tsx src/cli.ts https://github.com/owner/repo/pull/123 --mode thorough  # 3 reviewers + verifier
npx tsx src/cli.ts src/server/app.ts --focus security,performance          # review a local file
npx tsx src/cli.ts <pr-url> --post                                         # post inline comments to the PR
npx tsx src/cli.ts <pr-url> --json --fail-on-critical                      # for CI pipelines
```

**GitHub Action**: add a `GROQ_API_KEY` repository secret, then create `.github/workflows/codereview.yml`:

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
          mode: standard          # fast | standard | thorough
```

**MCP server** (Claude Desktop, Cursor, VS Code): run `npm run build:server`, then add to your MCP config:

```json
{
  "mcpServers": {
    "codereview-ai": {
      "command": "node",
      "args": ["/absolute/path/to/Code-Review-AI/dist/mcp/stdio.js"],
      "env": { "GITHUB_TOKEN": "optional: private repos and posting reviews" }
    }
  }
}
```

Then ask: *"Review https://github.com/owner/repo/pull/123"*.

## Benchmark

Quality is measured on [Martian's Code Review Bench](https://github.com/withmartian/code-review-benchmark):
50 real pull requests from Sentry, Grafana, Cal.com, Discourse and Keycloak, with 173 human-verified
golden comments. The scorer reproduces Martian's published leaderboard numbers exactly (tested), and adds
95% bootstrap confidence intervals, a strict one-to-one matching score, and a judge-calibration step that
measures agreement with Martian's own judge.

> **Status:** baseline runs in progress. Results, alongside the published numbers for 21 commercial tools,
> will appear in **[bench/RESULTS.md](bench/RESULTS.md)**.

Reproduce it yourself:

```bash
npm run bench -- --mode standard --limit 5   # resumable; saves after every PR
npm run bench:calibrate                      # how well our judge agrees with Martian's
npm run bench:report                         # writes bench/RESULTS.md
```

No API budget? [`bench/kaggle/codereview-ai-benchmark.ipynb`](bench/kaggle/codereview-ai-benchmark.ipynb)
runs the whole benchmark for free on Kaggle GPUs with an open-source model. Methodology and caveats:
[docs/EVALUATION.md](docs/EVALUATION.md).

## Engineering

Built to be run as a service, not just demoed.

| | |
|---|---|
| **Admission control** | Validated input → per-client token bucket (429) → concurrency limit with bounded queue (503 + Retry-After) |
| **Caching** | Results keyed by the PR's head commit, so they are never stale; GitHub responses in an LRU + optional disk cache; identical in-flight requests coalesced |
| **Resilience** | Retries with jittered backoff honouring Retry-After; model fallback; context compaction when a request is too large; recovery when the model calls a tool that doesn't exist; partial reviewer failure tolerated; verifier fails open |
| **Cancellation** | A closed browser tab aborts LLM and tool calls |
| **Lifecycle** | Config validated at startup; on SIGTERM: not-ready → drain running reviews → clean exit (checked in CI against the container) |
| **Observability** | JSON logs with request ids, Prometheus `/metrics`, alert rules in `ops/` |
| **Security** | The agent only has read-only tools; publishing happens outside the LLM loop, so a prompt injection in a PR can't post or approve anything; schema-validated output; non-root container |
| **Delivery** | CI on Node 22 and 24, Docker build and smoke test; tagged releases publish multi-arch images to GHCR; Dependabot; Render blueprint |

Design write-ups: [architecture](docs/ARCHITECTURE.md) (request lifecycle, failure modes, scaling, threat model) and
[decision records](docs/adr) (why MCP, why publishing is outside the agent, why the verifier, how we evaluate).

<details>
<summary><b>Configuration</b></summary>

| Variable | Default | |
|---|---|---|
| `GROQ_API_KEY` / `LLM_API_KEY` | — | LLM key (Groq, or any OpenAI-compatible provider) |
| `LLM_BASE_URL`, `LLM_MODEL` | Groq, `openai/gpt-oss-120b` | Provider and model |
| `GITHUB_TOKEN` | — | Private repos, 5,000 requests/hour, posting reviews |
| `REVIEW_MODE` | `standard` | Default pipeline mode |
| `RATE_LIMIT_PER_HOUR`, `RATE_LIMIT_BURST` | 20, 5 | Per-client token bucket |
| `MAX_CONCURRENT_REVIEWS`, `MAX_QUEUED_REVIEWS` | 4, 16 | Backpressure |
| `SHUTDOWN_GRACE_MS` | 25000 | Drain time on SIGTERM |
| `LOG_LEVEL`, `LOG_FORMAT` | `info`, JSON | `LOG_FORMAT=pretty` for local reading |
| `JUDGE_MODEL`, `JUDGE_BASE_URL`, `JUDGE_API_KEY` | reviewer's | Benchmark judge |

</details>

<details>
<summary><b>Project structure</b></summary>

```
src/
  agent/      tool-calling review agent
  pipeline/   reviewers → aggregate → verify
  mcp/        MCP server (+ stdio entry for external clients)
  github/     GitHub client: cache, request coalescing, retries, rate limits
  llm/        OpenAI-compatible model client, fallback, usage tracking
  core/       review schema, diff parsing, publishing
  server/     HTTP API: SSE streaming, admission control, metrics, graceful shutdown
  bench/      dataset, LLM judge, scorer, runner, calibration, report
  lib/        LRU cache, token bucket, semaphore, single flight, union-find,
              Hopcroft–Karp matching, bootstrap statistics, logger, metrics
  cli.ts
web/          React + Vite + Tailwind app
bench/        benchmark data (MIT), Kaggle notebook, results
docs/         architecture, decision records, evaluation method
ops/          Prometheus config and alert rules
test/         65 tests: unit, agent, pipeline, API, scorer parity
```

</details>

## Roadmap

- [x] MCP-native review agent with web app, CLI, GitHub Action
- [x] Verify-and-vote pipeline, production server, Docker and CI
- [x] Benchmark harness with leaderboard-parity scoring
- [ ] Baseline results on Martian's benchmark (running)
- [ ] **C/C++ and systems code**: clang-tidy and cppcheck as agent tools; memory-safety, concurrency and embedded checklists; a C/C++ evaluation set from real open-source bug fixes
- [ ] GitHub App with per-repo `.codereview.yml` configuration
- [ ] Feedback loop: learn from which comments developers fix or dismiss

## Development

```bash
npm test            # 65 tests, no network or API key needed
npm run typecheck
npm run build
```

## License

MIT. Benchmark data in `bench/data` comes from Martian's Code Review Bench (MIT, see `bench/data/LICENSE-martian`).
