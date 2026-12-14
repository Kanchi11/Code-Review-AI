# Evaluation

## Dataset
[Martian's Code Review Bench](https://github.com/withmartian/code-review-benchmark), offline set
(MIT licence, vendored in `bench/data`): 50 pull requests from Sentry, Grafana, Cal.com, Discourse
and Keycloak, with 173 human-verified golden comments labelled by severity (Low → Critical) and
category. The default **core** profile counts 158 of them (bug, security, concurrency, data, api,
perf, test gap, doc defect).

## Metrics
- **Recall:** share of golden comments caught by at least one finding.
- **Precision:** share of findings that match some golden comment. Findings that only match an
  excluded category (style, speculative) are neutral.
- **F1** (precision = recall weight) and **F2** (recall weighted 4×, since a missed bug usually
  costs more than a false alarm).
- **Strict 1:1 F1:** each finding can be credited with at most one golden comment (maximum
  bipartite matching, Hopcroft–Karp). A lower bound.
- **95 % confidence intervals** by bootstrap over PRs (2,000 resamples, seeded).
- **Cost:** tokens per PR, LLM calls per PR, p50/p95 latency.

The scorer is tested to reproduce Martian's published leaderboard numbers exactly
(`test/bench.test.ts`), so differences come from the reviews and the judge, not from the arithmetic.

## Judge
An LLM decides whether a finding and a golden comment describe the same issue.

- `batched` (default): one call per PR with all golden comments and findings. Cheap.
- `pairwise`: Martian's exact prompt, one call per pair. Faithful but ~10–30× more calls.

Set `JUDGE_MODEL` / `JUDGE_BASE_URL` / `JUDGE_API_KEY` to use a different (ideally stronger and
independent) model than the reviewer. **Calibrate before trusting it:**

```bash
npm run bench:calibrate -- --tool cubic-v2 --limit 15
```

This replays real reviews from two commercial tools with Martian's own judge labels (Claude
Sonnet 4.5) and reports agreement and Cohen's kappa. κ > 0.6 is substantial agreement.

## Running

```bash
export GITHUB_TOKEN=...   # required in practice: 60 requests/hour without it
npm run bench -- --mode fast --name fast-gpt-oss-120b --limit 5    # smoke test
npm run bench -- --mode standard --name standard-gpt-oss-120b      # all 50 PRs
npm run bench -- --mode thorough --name thorough-gpt-oss-120b
npm run bench:report                                                # → bench/RESULTS.md
```

Runs are resumable: every review and judgement is written atomically as soon as it finishes, and
re-running the same command skips completed PRs and retries failed ones. GitHub responses are
cached on disk (`bench/.cache`), so reruns don't spend rate limit. `--rejudge` re-scores existing
reviews with a new judge without re-reviewing.

On Groq's free tier the tokens-per-minute limit, not compute, sets the pace: plan for a few hours
for a full standard run and use `--concurrency 1`. The GitHub Actions workflow
`Benchmark` runs the same thing in the cloud.

## Ablation plan
Run the three modes with the same reviewer and judge:

| Question | Compare |
|---|---|
| Does the verifier improve precision without losing recall? | fast vs standard |
| Does voting across 3 reviewers help further? | standard vs thorough |
| How much does the judge matter? | same run, `--rejudge` with another judge |

## Threats to validity
- The judge differs from the one used for the published commercial numbers (see calibration).
- 50 PRs is a small sample; overlapping confidence intervals mean "no detectable difference".
- The PRs are public and older than current models (possible training-data leakage).
- Commercial tools were run by Martian on forked PRs with their production configuration; we call
  our pipeline directly on the same diffs through the API.
