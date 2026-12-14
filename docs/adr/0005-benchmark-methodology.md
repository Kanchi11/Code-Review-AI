# 5. Measure on Martian's Code Review Bench and replicate its scorer

**Status:** accepted

## Context
"The reviews look good" is not evidence. We need a public, independent dataset with numbers
published for commercial tools.

## Decision
Use Martian's offline Code Review Bench (50 PRs, 173 human-verified golden comments, MIT). Re-implement
its scoring (any-match TP, unmatched candidates are FP, category profiles, micro-averaging) and
prove parity with a test against its published per-PR results. Add 95 % bootstrap confidence
intervals, a strict 1:1 matching score, and a judge-calibration step (Cohen's kappa against
Martian's judge on real commercial reviews).

## Consequences
- Our numbers are comparable to the leaderboard *up to the judge*; the README states the judge
  used and the calibration result next to every number.
- Benchmark runs are resumable and cached, so they fit free-tier rate limits.
- Risk: training-data leakage (public, older PRs) may inflate all models' scores, ours included.
