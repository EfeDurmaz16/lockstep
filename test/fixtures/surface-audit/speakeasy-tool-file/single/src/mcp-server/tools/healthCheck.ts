// @ts-nocheck
// Synthetic fixture written for Lockstep after the file layout of Speakeasy generated MCP servers (MIT). No vendor text.
import { ToolDefinition } from "../tools.js";

export const tool$healthCheck: ToolDefinition = {
  name: "health-check",
  description: `Check the API answers`,
  args: {},
  tool: async (client, _args, _ctx) => {
    const res = await fetch("https://api.acme.example.test/health");
    return { content: [{ type: "text", text: String(res.status) }] };
  },
};
