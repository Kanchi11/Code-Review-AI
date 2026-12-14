#!/usr/bin/env node
/** Runs the CodeReview AI MCP server over stdio, for Claude Desktop, Cursor, VS Code, etc. */
import "dotenv/config";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { createReviewServer } from "./server.js";

const server = createReviewServer();
await server.connect(new StdioServerTransport());
console.error("codereview-ai MCP server running on stdio");
