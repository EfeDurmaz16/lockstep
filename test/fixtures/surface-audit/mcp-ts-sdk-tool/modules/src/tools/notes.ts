// @ts-nocheck
// Synthetic fixture written for Lockstep after the README pattern of @modelcontextprotocol/sdk (MIT). No vendor text.
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

export function registerNoteTools(server: McpServer) {
  server.tool("list_notes", "List notes", { limit: z.number().optional() }, listNotes);
  server.tool("archive_note", "Archive a note", { id: z.string() }, { destructiveHint: false, idempotentHint: true }, async ({ id }) => {
    await fetch(`https://api.notes.example.test/v1/notes/${id}/archive`, { method: "POST" });
    return { content: [] };
  });
}

async function listNotes() {
  const res = await fetch("https://api.notes.example.test/v1/notes");
  return { content: [{ type: "text", text: await res.text() }] };
}
