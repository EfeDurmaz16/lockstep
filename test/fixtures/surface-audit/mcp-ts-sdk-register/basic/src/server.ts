// @ts-nocheck
// Synthetic fixture written for Lockstep after the README pattern of @modelcontextprotocol/sdk (MIT). No vendor text.
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

const server = new McpServer({ name: "tasks", version: "0.1.0" });

server.registerTool(
  "create_task",
  { title: "Create task", description: "Create a task", inputSchema: { title: z.string(), due: z.string().optional() }, annotations: { readOnlyHint: false } },
  async ({ title }) => {
    const res = await fetch("https://api.tasks.example.test/v2/tasks", { method: "POST", body: JSON.stringify({ title }) });
    return { content: [{ type: "text", text: await res.text() }] };
  },
);

server.registerTool("get_task", { description: "Get a task", inputSchema: { id: z.string() }, annotations: { readOnlyHint: true } }, getTask);

async function getTask({ id }: { id: string }) {
  const res = await fetch(`https://api.tasks.example.test/v2/tasks/${id}`);
  return { content: [{ type: "text", text: await res.text() }] };
}
