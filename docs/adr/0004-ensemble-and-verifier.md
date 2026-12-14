# 4. Improve precision with a verifier and recall/precision with voting

**Status:** accepted

## Context
Published benchmarks show AI reviewers both miss most real bugs and produce noise (precision often
30–55 %). Two techniques with published evidence: multi-review aggregation (SWR-Bench reports up
to ~44 % F1 gains) and separating candidate generation from verification (used to cut false
positives of static analysers by ~90 % in SAST studies).

## Decision
A pipeline with three stages: N reviewers → aggregation (union-find clustering + quorum) →
verifier. Exposed as modes (fast / standard / thorough) so users trade cost for quality.
Deduplication uses a cheap lexical similarity instead of embeddings or another LLM call.

## Consequences
- Each stage can be measured separately on the benchmark (ablation).
- Thorough mode costs ~3.5× standard.
- Lexical similarity can miss paraphrased duplicates; an embedding model would be the next step
  if the benchmark shows duplicate findings hurting precision.
- The verifier fails open (keeps findings on error) to never hide real bugs silently.
