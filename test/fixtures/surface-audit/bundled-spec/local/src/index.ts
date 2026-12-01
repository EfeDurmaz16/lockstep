// @ts-nocheck
// Synthetic fixture written for Lockstep after the layout of an MCP server that makes one tool per operation of a
// spec it ships (as makenotion/notion-mcp-server does, MIT). No vendor text.
import { readFileSync } from "node:fs";
import { join } from "node:path";

const spec = JSON.parse(readFileSync(join(__dirname, "../scripts/notes-openapi.json"), "utf8"));
export const tools = buildTools(spec);
