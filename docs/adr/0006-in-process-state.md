# 6. Keep state in process for now

**Status:** accepted

## Context
Rate limiting, result caching and GitHub caching need state. Redis would make them global across
replicas but adds a service to deploy and operate.

## Decision
Use in-memory, bounded data structures (LRU caches, token buckets inside an LRU, semaphore) behind
small interfaces. One instance on a free tier handles the expected load.

## Consequences
- Zero extra infrastructure; the service runs anywhere a container runs.
- With several replicas, limits and caches are per instance (documented in ARCHITECTURE.md, with
  the Redis/queue design for when it is needed).
