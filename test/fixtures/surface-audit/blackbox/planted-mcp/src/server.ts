// @ts-nocheck
// Synthetic fixture written for Lockstep after the README pattern of @modelcontextprotocol/sdk (MIT): a hand-built MCP server with planted drift for the PR 9 surface audit rules.
// archive_note: readOnlyHint true and POST (hint-contradicts-method). update_note: PUT where notes.yaml has PATCH
// and get_note sends GET: a verb difference (entry-verb-differs, since fix-review). rename_tags: PUT /v1/tags where only
// GET exists and no tool sends it (entry-verb-differs). purge_note: a deprecated operation. tag_note: no such route.
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

const API_BASE_URL = process.env.NOTES_API_URL ?? "https://api.notes.example.test";
const server = new McpServer({ name: "notes", version: "1.0.0" });

server.tool("list_notes", "List notes", {}, { readOnlyHint: true }, async () => {
  const res = await fetch(`${API_BASE_URL}/v1/notes`);
  return { content: [{ type: "text", text: await res.text() }] };
});

server.tool("get_note", "Get one note by id", { id: z.string() }, { readOnlyHint: true }, async ({ id }) => {
  const res = await fetch(`${API_BASE_URL}/v1/notes/${id}`);
  return { content: [{ type: "text", text: await res.text() }] };
});

server.tool("archive_note", "Archive a note", { id: z.string() }, { readOnlyHint: true }, async ({ id }) => {
  const res = await fetch(`${API_BASE_URL}/v1/notes/${id}/archive`, { method: "POST" });
  return { content: [{ type: "text", text: await res.text() }] };
});

server.tool("update_note", "Rename a note", { id: z.string(), title: z.string() }, async ({ id, title }) => {
  const res = await fetch(`${API_BASE_URL}/v1/notes/${id}`, { method: "PUT", body: JSON.stringify({ title }) });
  return { content: [{ type: "text", text: await res.text() }] };
});

server.tool("purge_note", "Delete a note", { id: z.string() }, { destructiveHint: true }, async ({ id }) => {
  await fetch(`${API_BASE_URL}/v1/notes/${id}`, { method: "DELETE" });
  return { content: [] };
});

server.tool("tag_note", "Tag a note", { id: z.string(), tag: z.string() }, async ({ id, tag }) => {
  await fetch(`${API_BASE_URL}/v1/notes/${id}/labels`, { method: "POST", body: JSON.stringify({ tag }) });
  return { content: [] };
});

server.tool("rename_tags", "Rename tags", { tags: z.array(z.string()) }, async ({ tags }) => {
  await fetch(`${API_BASE_URL}/v1/tags`, { method: "PUT", body: JSON.stringify({ tags }) });
  return { content: [] };
});

server.tool("server_version", async () => ({ content: [{ type: "text", text: "1.0.0" }] }));
