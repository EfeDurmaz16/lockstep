// Pinned exemplar clones the MCP criteria cite: the commits rubric-mcp.md section 8 was read from.
import type { ExemplarRef } from "../../core/criterion.js";

const at =
  (repo: string, sha: string) =>
  (path: string, line?: number, note?: string): ExemplarRef => ({ repo, sha, path, ...(line ? { line } : {}), ...(note ? { note } : {}) });

export const ref = {
  github: at("github/github-mcp-server", "67d4dc4"),
  sentry: at("getsentry/sentry-mcp", "a3c2bb1"),
  cloudflare: at("cloudflare/mcp", "40d5c63"),
  spec: at("modelcontextprotocol/modelcontextprotocol", "de3550c"),
  sdk: at("modelcontextprotocol/typescript-sdk", "919bb8e"),
  conformance: at("modelcontextprotocol/conformance", "96a6f94"),
  inspector: at("modelcontextprotocol/inspector", "488c30d"),
  vercel: at("vercel/mcp-handler", "5718155"),
  stripe: at("stripe/ai", "a3196df"),
};
