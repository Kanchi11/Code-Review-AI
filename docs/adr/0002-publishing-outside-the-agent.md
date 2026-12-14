# 2. The agent cannot publish; the caller does

**Status:** accepted

## Context
The agent reads untrusted text (PR descriptions, code, comments). Prompt injection can't be fully
prevented by prompting. The MCP server does offer `post_review` for human-driven MCP clients.

## Decision
`post_review` is not in the agent's tool allow-list. The agent's only "action" is returning a
schema-validated review. Posting happens in the CLI (`--post`) or the GitHub Action, outside the
LLM loop. Writes to GitHub are never retried automatically.

## Consequences
- A successful injection can at most change the text of one review; it cannot post, approve or
  touch other PRs.
- Posting is idempotent from the user's point of view (no double reviews on retries).
- An interactive MCP client can still post when a human asks it to.
