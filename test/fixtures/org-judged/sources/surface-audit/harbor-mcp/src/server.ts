// @ts-nocheck
// Synthetic hand-built MCP server for test/org-judged-sources-surface-audit.test.ts, written after the README pattern
// of @modelcontextprotocol/sdk (MIT). get_order matches harbor.yaml; refund_order calls a route harbor.yaml lacks;
// delete_order calls an operation harbor.yaml marks deprecated.
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

const API_BASE_URL = process.env.HARBOR_API_URL ?? "https://api.harbor.test";
const server = new McpServer({ name: "harbor", version: "1.0.0" });

server.tool("list_orders", "List orders", {}, { readOnlyHint: true }, async () => {
  const res = await fetch(`${API_BASE_URL}/v1/orders`);
  return { content: [{ type: "text", text: await res.text() }] };
});

server.tool("get_order", "Get one order by id", { id: z.string() }, { readOnlyHint: true }, async ({ id }) => {
  const res = await fetch(`${API_BASE_URL}/v1/orders/${id}`);
  return { content: [{ type: "text", text: await res.text() }] };
});

server.tool("refund_order", "Refund an order", { id: z.string() }, async ({ id }) => {
  const res = await fetch(`${API_BASE_URL}/v1/orders/${id}/refund`, { method: "POST" });
  return { content: [{ type: "text", text: await res.text() }] };
});

server.tool("delete_order", "Delete an order", { id: z.string() }, { destructiveHint: true }, async ({ id }) => {
  await fetch(`${API_BASE_URL}/v1/orders/${id}`, { method: "DELETE" });
  return { content: [] };
});
