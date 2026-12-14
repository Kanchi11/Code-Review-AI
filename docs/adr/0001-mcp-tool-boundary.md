# 1. Expose capabilities through an MCP server, even to our own agent

**Status:** accepted

## Context
The agent needs GitHub access (PR metadata, diffs, files). We could call the GitHub client directly
from the agent loop. We also want Claude Desktop, Cursor and other MCP clients to use the same
capabilities.

## Decision
All agent capabilities live in one MCP server (`mcp/server.ts`). Our own agent talks to it through
the MCP client over an in-memory transport; external clients use stdio.

## Consequences
- One implementation of each tool, with one input schema, serves both our agent and third-party agents.
- Tool schemas come from the server (`listTools`) instead of being duplicated in the prompt code.
- Small overhead per call (in-memory, negligible next to an LLM call).
- The agent's capability set is an explicit allow-list (`AGENT_TOOLS`), which matters for security (ADR 2).
