// @ts-nocheck
// Synthetic fixture written for Lockstep after the README pattern of @modelcontextprotocol/sdk (MIT). No vendor text.
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

const API_BASE_URL = process.env.NOTES_API_URL ?? "https://api.notes.example.test";
const server = new McpServer({ name: "notes", version: "1.0.0" });

server.tool("get_note", "Get one note by id", { id: z.string() }, { readOnlyHint: true }, async ({ id }) => {
  const res = await fetch(`${API_BASE_URL}/v1/notes/${id}`);
  return { content: [{ type: "text", text: await res.text() }] };
});

server.tool("delete_note", { id: z.string() }, async ({ id }) => {
  await fetch(`${API_BASE_URL}/v1/notes/${id}`, { method: "DELETE" });
  return { content: [] };
});

server.tool("server_version", async () => ({ content: [{ type: "text", text: "1.0.0" }] }));
