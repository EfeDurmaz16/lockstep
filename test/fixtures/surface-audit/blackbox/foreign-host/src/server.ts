// @ts-nocheck
// Synthetic fixture written for Lockstep after the shape of netlify/netlify-mcp@8b733c65 (fix-review): a tool that
// calls another service through a constant base URL (extension-utils.ts sdkBaseUrl), a tool on the API, a PUT on a
// template the spec has with other verbs, and a readOnly tool that POSTs a query. No vendor text.
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

const sdkBaseUrl = "https://api.othersvc.example.test";
const API_BASE_URL = process.env.SITES_API_URL ?? "https://api.sites.example.test";
const server = new McpServer({ name: "sites", version: "1.0.0" });

server.tool("get_extensions", "List extensions", {}, { readOnlyHint: true }, async () => {
  const res = await fetch(`${sdkBaseUrl}/integrations`);
  return { content: [{ type: "text", text: await res.text() }] };
});

server.tool("get_site", "Get a site", { id: z.string() }, { readOnlyHint: true }, async ({ id }) => {
  const res = await fetch(`${API_BASE_URL}/api/v1/sites/${id}`);
  return { content: [{ type: "text", text: await res.text() }] };
});

server.tool("update_site", "Rename a site", { id: z.string(), name: z.string() }, async ({ id, name }) => {
  const res = await fetch(`${API_BASE_URL}/api/v1/sites/${id}`, { method: "PUT", body: JSON.stringify({ name }) });
  return { content: [{ type: "text", text: await res.text() }] };
});

server.tool("get_counts", "Count requests", { id: z.string() }, { readOnlyHint: true }, async ({ id }) => {
  const res = await fetch(`${API_BASE_URL}/api/v1/sites/${id}/observability/query/counts`, { method: "POST", body: "{}" });
  return { content: [{ type: "text", text: await res.text() }] };
});
