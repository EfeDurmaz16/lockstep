// @ts-nocheck
// Synthetic fixture written for Lockstep after the shape of a Stainless MCP server (writer/writer-node
// packages/mcp-server, 2026-12-01): tools whose handlers live in a package the source does not include, so no
// entry links, and a code-tool fallback host. No vendor text.
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { handlers } from "vendor-sdk/tools";

const server = new McpServer({ name: "dead", version: "1.0.0" });

server.tool("list_things", handlers.listThings);
server.tool("get_thing", handlers.getThing);
server.tool("run_code", handlers.runCode);

export async function codeTool(code) {
  const baseURL = readEnv("STAINLESS_API_URL") ?? "https://api.deadhost.example.test/api/ai/code-tool";
  return baseURL + code;
}
