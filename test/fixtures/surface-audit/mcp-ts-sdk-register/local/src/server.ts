// @ts-nocheck
// Synthetic fixture written for Lockstep after the README pattern of @modelcontextprotocol/sdk (MIT). No vendor text.
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

export function build() {
  const server = new McpServer({ name: "calc", version: "0.1.0" });
  server.registerTool("add", { description: "Add two numbers", inputSchema: { a: z.number(), b: z.number() } }, async ({ a, b }) => ({
    content: [{ type: "text", text: String(a + b) }],
  }));
  server.registerTool("missing_handler", { description: "Handler lives elsewhere" }, handlers.missing);
  return server;
}
