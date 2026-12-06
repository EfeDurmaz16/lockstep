#!/usr/bin/env node
// A fake kit MCP server for bench's PR 7 gate tests: newline JSON-RPC over stdio, or one POST per message
// with --transport http. ../fake-behavior.json picks the behavior: { "mode": "good" | "bad", "mcp": ... }.
// Good: gated tools ask for approval, collapsed fields are validated with their path, a 404 names the
// producer, descriptions name the object and verb, an old tool name warns once. Bad: the opposite.
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { createInterface } from "node:readline";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const kit = join(dirname(fileURLToPath(import.meta.url)), "..");
const behavior = JSON.parse(readFileSync(join(kit, "fake-behavior.json"), "utf8"));
const mode = behavior.mcp ?? behavior.mode;
const good = mode === "good";
const base = process.env.FAKECO_BASE_URL;
const pad = good ? "" : ` ${"lorem ipsum ".repeat(1800)}`;
const meta = (key, safety) => ({ "io.lockstep/operation": key, "io.lockstep/safety": safety });
const bound = good ? { minimum: 1, maximum: 100 } : {};
const TOOLS = [
  { name: "fakeco_widgets_list", description: `${good ? "List widgets." : "Use it to manage orders."}${pad}`, inputSchema: { type: "object", properties: { page: { type: "integer", ...(good ? { minimum: 1 } : {}) }, per_page: { type: "integer", ...bound } } }, _meta: meta("GET /widgets", "read") },
  { name: "fakeco_widgets_get", description: `${good ? "Get a widget." : "Use it to manage orders."}${pad}`, inputSchema: { type: "object", properties: { id: { type: "string" } }, required: ["id"] }, _meta: meta("GET /widgets/{id}", "read") },
  { name: "fakeco_widgets_refund", description: `Refund a widget. Needs human approval.${pad}`, inputSchema: { type: "object", properties: { id: { type: "string" }, amount: { type: "integer", minimum: 1, maximum: 1000 } }, required: ["id", "amount"] }, _meta: meta("POST /widgets/{id}/refunds", "money") },
  { name: "fakeco_widgets_delete", description: `Delete a widget. Needs human approval.${pad}`, inputSchema: { type: "object", properties: { id: { type: "string" } }, required: ["id"] }, annotations: { destructiveHint: true }, _meta: meta("DELETE /widgets/{id}", "destructive") },
];

async function api(method, path, body) {
  const response = await fetch(`${base}${path}`, { method, headers: { authorization: `Bearer ${process.env.FAKECO_API_KEY}` }, body: body ? JSON.stringify(body) : undefined });
  const text = await response.text();
  let json;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = text;
  }
  return { status: response.status, json };
}
const text = (value) => [{ type: "text", text: typeof value === "string" ? value : JSON.stringify(value) }];
const ok = (result, warnings) => ({ content: text(result), structuredContent: { result, ...(warnings.length ? { warnings } : {}) } });
const failure = (message) => ({ content: text(message), isError: true });

async function callTool(name, args) {
  const warnings = [];
  if (name === "fakeco_list_widgets") {
    if (!good) return { error: { code: -32602, message: "unknown tool fakeco_list_widgets" } };
    warnings.push({ code: "alias", message: "fakeco_list_widgets is renamed to fakeco_widgets_list" });
    name = "fakeco_widgets_list";
  }
  if (name === "fakeco_widgets_list") {
    const response = await api("GET", `/widgets?page=1${args.per_page ? `&per_page=${args.per_page}` : ""}`);
    return response.status >= 400 ? failure(`HTTP ${response.status}`) : ok(response.json, warnings);
  }
  if (name === "fakeco_widgets_get") {
    const response = await api("GET", `/widgets/${args.id}`);
    if (response.status === 404) return failure(good ? `Nothing matched id=${args.id}. Valid id values come from fakeco_widgets_list.` : `Nothing matched id=${args.id}. Find valid ones with fakeco_widgets_refund.`);
    return response.status >= 400 ? failure(`HTTP ${response.status}`) : ok(response.json, warnings);
  }
  if (name === "fakeco_widgets_refund" || name === "fakeco_widgets_delete") {
    if (good && name === "fakeco_widgets_refund") {
      if (args.reason !== undefined && !["damaged", "late"].includes(args.reason)) return failure("invalid input at /reason: must be one of damaged, late");
      if (args.note !== undefined && (typeof args.note !== "object" || args.note === null)) return failure("invalid input at /note: must be an object");
      if (typeof args.note?.text === "string" && args.note.text.length > 10) return failure("invalid input at /note/text: at most 10 characters");
    }
    if (good) return failure(`approval_required: ${name} needs a human approval; nothing was sent`);
    const response = name === "fakeco_widgets_refund" ? await api("POST", `/widgets/${args.id}/refunds`, { amount: args.amount, reason: args.reason, note: args.note }) : await api("DELETE", `/widgets/${args.id}`);
    return ok(response.json ?? {}, warnings);
  }
  return { error: { code: -32602, message: `unknown tool ${name}` } };
}

async function answer(message) {
  if (message.id === undefined) return undefined;
  const reply = (result) => ({ jsonrpc: "2.0", id: message.id, result });
  if (message.method === "initialize") return reply({ protocolVersion: message.params?.protocolVersion ?? "2025-11-25", capabilities: { tools: {} }, serverInfo: { name: mode, version: "0.1.0" } });
  if (message.method === "tools/list") return reply({ tools: TOOLS });
  if (message.method === "tools/call") {
    const result = await callTool(message.params?.name, message.params?.arguments ?? {});
    return result.error ? { jsonrpc: "2.0", id: message.id, error: result.error } : reply(result);
  }
  return { jsonrpc: "2.0", id: message.id, error: { code: -32601, message: `no method ${message.method}` } };
}

const argv = process.argv.slice(2);
const flag = (name) => (argv.includes(name) ? argv[argv.indexOf(name) + 1] : undefined);
if (flag("--transport") === "http") {
  createServer((request, response) => {
    let body = "";
    request.on("data", (chunk) => (body += chunk));
    request.on("end", async () => {
      const reply = await answer(JSON.parse(body || "{}"));
      response.writeHead(reply ? 200 : 202, { "content-type": "application/json" });
      response.end(reply ? JSON.stringify(reply) : "");
    });
  }).listen(Number(flag("--port")), flag("--host") ?? "127.0.0.1");
} else {
  const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
  lines.on("line", async (line) => {
    if (!line.trim()) return;
    const reply = await answer(JSON.parse(line));
    if (reply) process.stdout.write(`${JSON.stringify(reply)}\n`);
  });
}
