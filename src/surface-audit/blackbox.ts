// The black box half of the surface audit (design PR 9 section 4.7, decision D6): list the tools an MCP server
// answers with, or the commands a CLI's help shows, and in call mode call each read-only entry once against a
// local recording server.
//
// Every child runs through ctx.spawn (no shell, an env built from the EnvView, a timeout, its own process
// group), and every network read through ctx.http. An MCP stdio server is driven by writing the JSON-RPC lines
// on its stdin and reading its stdout after stdin closes; a server that keeps running is ended by the timeout and
// its output is still read. The HTTP transport posts one JSON-RPC message per request.
import { isAbsolute, resolve } from "node:path";
import type { Contract } from "../contract/types.js";
import { createValidatorPool } from "../contract/validators.js";
import { exampleResponse } from "../cases/serialize.js";
import type { LanguageId } from "../lang.js";
import { asVerb, cleanPath, routeShape } from "../match/route.js";
import { LEGACY_PROTOCOL, MODERN_PROTOCOL, type McpEra, type McpToolInfo } from "../mcp-client.js";
import { requestId, segmentsOf, type RequestFact, type SourceRef } from "../read/model.js";
import type { RuntimeContext } from "../runtime/context.js";
import type { SpawnResult } from "../runtime/spawn.js";
import { loadApi } from "../source/load.js";
import type { JsonObject } from "../source/json.js";
import type { Exchange } from "../wirekit/exchange.js";
import type { Respond } from "../wirekit/script.js";
import { startRecordingServer } from "../wirekit/server.js";
import type { BlackboxSpec, SurfaceEntry, SurfaceInventory } from "./types.js";

/** What a listing gave. */
export interface Listed {
  entries: SurfaceEntry[];
  /** The MCP era the server answered in, so call mode speaks the same one. */
  era?: McpEra;
  notes: string[];
}
export type ListOutcome = { ok: true; listed: Listed } | { ok: false; detail: string };

/** Limits of decision D6 and cut X14. */
export const HELP_MAX_COMMANDS = 400;
export const HELP_TIMEOUT_MS = 5_000;
export const MCP_LIST_TIMEOUT_MS = 15_000;
export const CALL_TIMEOUT_MS = 15_000;
/** A credential a black box child gets in call mode: the target is the local recording server, never the API. */
export const PLACEHOLDER_CREDENTIAL = "lockstep-placeholder-credential";
const STDERR_SHOWN = 400;
const CLIENT_INFO = { name: "lockstep-audit-surface", version: "1" };

// ---------------------------------------------------------------------------------------------------------------
// Starting a binary.

/** A command line split on spaces (no shell): a script file runs under this Node, a relative path is made absolute. */
export function commandLine(command: string, args: readonly string[], cwd: string): { program: string; args: string[] } {
  const words = [...command.trim().split(/\s+/).filter(Boolean), ...args];
  const first = words.shift() ?? "";
  const path = first.includes("/") && !isAbsolute(first) ? resolve(cwd, first) : first;
  if (/\.(mjs|cjs|js)$/.test(path)) return { program: process.execPath, args: [path, ...words] };
  return { program: path, args: words };
}

interface ChildEnv {
  /** Names the child may inherit from the EnvView (the token's own variable, for a server that needs it to start). */
  allow: readonly string[];
  extra: Record<string, string | null>;
}

async function runChild(ctx: RuntimeContext, program: string, args: readonly string[], env: ChildEnv, options: { timeoutMs: number; stdin?: string; stdinOpenUntil?: (stdout: string) => boolean; cwd: string }): Promise<SpawnResult | { error: string }> {
  try {
    return await ctx.spawn.run(program, args, { cwd: options.cwd, envAllow: env.allow, env: env.extra, timeoutMs: options.timeoutMs, ...(options.stdin !== undefined ? { stdin: options.stdin } : {}), ...(options.stdinOpenUntil ? { stdinOpenUntil: options.stdinOpenUntil } : {}), outputCapBytes: 8 * 1024 * 1024 });
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) };
  }
}

function shownStderr(ctx: RuntimeContext, text: string): string {
  const tail = text.trim().slice(-STDERR_SHOWN);
  return ctx.creds.redact(tail);
}

// ---------------------------------------------------------------------------------------------------------------
// MCP: JSON-RPC lines.

function meta(): Record<string, unknown> {
  return {
    "io.modelcontextprotocol/protocolVersion": MODERN_PROTOCOL,
    "io.modelcontextprotocol/clientInfo": CLIENT_INFO,
    "io.modelcontextprotocol/clientCapabilities": {},
  };
}

/** The lines to write for one request in one era; the legacy era starts with initialize. Ids from 1; the last id is the request's. */
export function rpcLines(era: McpEra, method: string, params: Record<string, unknown>): { text: string; id: number } {
  if (era === "modern") return { text: `${JSON.stringify({ jsonrpc: "2.0", id: 1, method, params: { ...params, _meta: meta() } })}\n`, id: 1 };
  const lines = [
    { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: LEGACY_PROTOCOL, capabilities: {}, clientInfo: CLIENT_INFO } },
    { jsonrpc: "2.0", method: "notifications/initialized" },
    { jsonrpc: "2.0", id: 2, method, params },
  ];
  return { text: lines.map((line) => `${JSON.stringify(line)}\n`).join(""), id: 2 };
}

interface RpcReply {
  id?: unknown;
  result?: Record<string, unknown>;
  error?: { code: number; message: string };
}

/** The reply with this id among stdout lines (other lines, a log line on stdout, are skipped). */
export function replyOf(stdout: string, id: number): RpcReply | undefined {
  for (const line of stdout.split("\n")) {
    const text = line.startsWith("data:") ? line.slice(5).trim() : line.trim();
    if (!text.startsWith("{")) continue;
    try {
      const message = JSON.parse(text) as RpcReply;
      if (message.id === id) return message;
    } catch {
      // not JSON
    }
  }
  return undefined;
}

/** One request to a stdio server: start it, write the lines, close stdin, read the reply. Tries the modern era first. */
async function stdioRequest(
  ctx: RuntimeContext,
  spec: Extract<BlackboxSpec, { kind: "mcp-stdio" }>,
  env: ChildEnv,
  method: string,
  params: Record<string, unknown>,
  options: { era?: McpEra; timeoutMs: number; cwd: string },
): Promise<{ reply: RpcReply; era: McpEra } | { error: string }> {
  const { program, args } = commandLine(spec.command, spec.args, ctx.cwd);
  let last = "";
  for (const era of options.era ? [options.era] : (["modern", "legacy"] as const)) {
    const { text, id } = rpcLines(era, method, params);
    // Once the era is known the server answers it, so stdin stays open until the reply: a server on the official
    // SDK drops a request still in flight when stdin ends (a tools/call that waits on the API). The era probe
    // still closes stdin at once, so a server that ignores the wrong era's request exits instead of timing out.
    const ran = await runChild(ctx, program, args, env, { timeoutMs: options.timeoutMs, stdin: text, ...(options.era ? { stdinOpenUntil: (stdout: string) => replyOf(stdout, id) !== undefined } : {}), cwd: options.cwd });
    if ("error" in ran) return { error: ran.error };
    const reply = replyOf(ran.stdout, id);
    if (reply && !reply.error) return { reply, era };
    last = reply?.error ? `${method}: ${reply.error.code} ${reply.error.message}` : `no reply to ${method} (exit ${ran.exit ?? ran.signal}${ran.timedOut ? ", timed out" : ""}): ${shownStderr(ctx, ran.stderr)}`;
  }
  return { error: last };
}

/** One request to a hosted server through ctx.http. The POST is allowed to this one host only. */
async function httpRequest(
  ctx: RuntimeContext,
  spec: Extract<BlackboxSpec, { kind: "mcp-http" }>,
  method: string,
  params: Record<string, unknown>,
  era: McpEra,
  session?: string,
): Promise<{ reply?: RpcReply; session?: string; error?: string }> {
  const host = new URL(spec.url).host;
  const body = era === "modern" ? { jsonrpc: "2.0", id: 1, method, params: { ...params, _meta: meta() } } : { jsonrpc: "2.0", id: 1, method, params };
  const headers: Record<string, string> = {
    "content-type": "application/json",
    accept: "application/json, text/event-stream",
    "mcp-protocol-version": era === "modern" ? MODERN_PROTOCOL : LEGACY_PROTOCOL,
    ...(era === "modern" ? { "mcp-method": method } : {}),
    ...(session ? { "mcp-session-id": session } : {}),
  };
  try {
    const answer = await ctx.http(spec.url, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
      ...(spec.credential ? { credential: spec.credential } : {}),
      policy: { mode: "read-write", writeHosts: [host], allowHosts: [host], redirects: "none", timeoutMs: MCP_LIST_TIMEOUT_MS },
    });
    const reply = replyOf(answer.text(), 1);
    if (!reply) return { error: `${method}: HTTP ${answer.status} with no JSON-RPC reply` };
    const id = answer.headers["mcp-session-id"];
    return { reply, ...(id ? { session: id } : session ? { session } : {}) };
  } catch (error) {
    return { error: ctx.creds.redact(error instanceof Error ? error.message : String(error)) };
  }
}

async function httpList(ctx: RuntimeContext, spec: Extract<BlackboxSpec, { kind: "mcp-http" }>): Promise<{ tools: McpToolInfo[]; era: McpEra } | { error: string }> {
  const modern = await httpList1(ctx, spec, "modern");
  if (!("error" in modern)) return modern;
  const legacy = await httpList1(ctx, spec, "legacy");
  return "error" in legacy ? { error: `${modern.error}; legacy era: ${legacy.error}` } : legacy;
}

async function httpList1(ctx: RuntimeContext, spec: Extract<BlackboxSpec, { kind: "mcp-http" }>, era: McpEra): Promise<{ tools: McpToolInfo[]; era: McpEra } | { error: string }> {
  let session: string | undefined;
  if (era === "legacy") {
    const init = await httpRequest(ctx, spec, "initialize", { protocolVersion: LEGACY_PROTOCOL, capabilities: {}, clientInfo: CLIENT_INFO }, era);
    if (init.error || init.reply?.error) return { error: init.error ?? `initialize: ${init.reply?.error?.message}` };
    session = init.session;
  }
  const tools: McpToolInfo[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < 50; page += 1) {
    const sent = await httpRequest(ctx, spec, "tools/list", cursor ? { cursor } : {}, era, session);
    if (sent.error || !sent.reply || sent.reply.error) return { error: sent.error ?? `tools/list: ${sent.reply?.error?.message ?? "no reply"}` };
    tools.push(...((sent.reply.result?.tools as McpToolInfo[] | undefined) ?? []));
    cursor = typeof sent.reply.result?.nextCursor === "string" ? sent.reply.result.nextCursor : undefined;
    if (!cursor) break;
  }
  return { tools, era };
}

/** Names the child may inherit and the values it gets, from the spec. A credential variable is allowed through, never set here. */
function childEnvOf(spec: BlackboxSpec, extra: Record<string, string | null> = {}): ChildEnv {
  const allow = spec.kind === "mcp-http" ? [] : spec.credentialEnv ? [spec.credentialEnv] : [];
  return { allow, extra: { ...(spec.kind === "mcp-stdio" ? (spec.env ?? {}) : {}), ...extra } };
}

/** An MCP tool as a SurfaceEntry: source "listed", nothing linked until call mode observes it. */
export function toolEntry(tool: McpToolInfo): SurfaceEntry {
  const schema = (tool.inputSchema ?? {}) as { properties?: Record<string, { type?: unknown }>; required?: unknown };
  const required = new Set(Array.isArray(schema.required) ? schema.required.filter((name): name is string => typeof name === "string") : []);
  const inputs = Object.entries(schema.properties ?? {}).map(([name, property]) => ({
    name,
    required: required.has(name),
    ...(typeof property?.type === "string" ? { type: property.type } : {}),
  }));
  const annotations = (tool.annotations ?? {}) as Record<string, unknown>;
  const hints: NonNullable<SurfaceEntry["hints"]> = {};
  if (typeof annotations.readOnlyHint === "boolean") hints.readOnly = annotations.readOnlyHint;
  if (typeof annotations.destructiveHint === "boolean") hints.destructive = annotations.destructiveHint;
  if (typeof annotations.idempotentHint === "boolean") hints.idempotent = annotations.idempotentHint;
  if (typeof annotations.openWorldHint === "boolean") hints.openWorld = annotations.openWorldHint;
  return {
    kind: "tool",
    name: tool.name,
    ...(tool.description ? { description: tool.description } : {}),
    inputs,
    ...(Object.keys(hints).length ? { hints } : {}),
    ...(tool.outputSchema ? { outputSchema: tool.outputSchema as JsonObject } : {}),
    requests: [],
    source: "listed",
    unlinked: "not-observed",
  };
}

/** tools/list of an MCP server, through stdio or HTTP. */
export async function listMcp(spec: Extract<BlackboxSpec, { kind: "mcp-stdio" | "mcp-http" }>, ctx: RuntimeContext): Promise<ListOutcome> {
  if (spec.kind === "mcp-http") {
    const listed = await httpList(ctx, spec);
    if ("error" in listed) return { ok: false, detail: listed.error };
    return { ok: true, listed: { entries: listed.tools.map(toolEntry), era: listed.era, notes: [] } };
  }
  const cwd = ctx.workspace.scratch("audit-surface-mcp");
  const env = childEnvOf(spec, { HOME: cwd });
  const tools: McpToolInfo[] = [];
  let era: McpEra | undefined;
  let cursor: string | undefined;
  for (let page = 0; page < 50; page += 1) {
    const sent = await stdioRequest(ctx, spec, env, "tools/list", cursor ? { cursor } : {}, { ...(era ? { era } : {}), timeoutMs: MCP_LIST_TIMEOUT_MS, cwd });
    if ("error" in sent) return { ok: false, detail: sent.error };
    era = sent.era;
    tools.push(...((sent.reply.result?.tools as McpToolInfo[] | undefined) ?? []));
    cursor = typeof sent.reply.result?.nextCursor === "string" ? sent.reply.result.nextCursor : undefined;
    if (!cursor) break;
  }
  return { ok: true, listed: { entries: tools.map(toolEntry), ...(era ? { era } : {}), notes: [] } };
}

// ---------------------------------------------------------------------------------------------------------------
// CLI: the help crawl (cobra, commander, oclif, click, clap and Lockstep's own layout).

export interface HelpPage {
  commands: Array<{ name: string; description?: string }>;
  /** Flags of this command; global and inherited sections are left out. */
  flags: Array<{ flag: string; takesValue: boolean; required: boolean; description?: string }>;
  /** A commands or a flags section was found. */
  recognized: boolean;
}

/** The help and completion commands cobra, commander and clap add to every CLI. */
const BUILT_IN_COMMANDS = new Set(["help", "completion"]);
const HEADER = /^ {0,2}([A-Za-z][A-Za-z -]*?)\s*:?\s*$/;
/**
 * Lockstep's own kit CLI (src/kit-runtime/cli/help.ts) packs its root groups several to a line, each with its
 * command count ("customers (4) health (1) whoami"), and writes a flag's type in a padded column
 * ("--status   enum: a|b"). A packed line has at least one counted name and nothing but names.
 */
const PACKED_ROW = /^\s+[A-Za-z0-9][\w:.-]*(?: \(\d+\))?(?:\s+[A-Za-z0-9][\w:.-]*(?: \(\d+\))?)*\s*$/;
const TYPE_COLUMN = /^\s{2,}(string|integer|number|boolean|object|array|enum:|one of:)(?=[\s:(]|$)/;

function sectionKind(label: string): "commands" | "flags" | "other-flags" | undefined {
  const text = label.toLowerCase().trim();
  if (/^(global|inherited|persistent|common)\b/.test(text) && /(flags|options)$/.test(text)) return "other-flags";
  if (/(flags|options|arguments and options)$/.test(text)) return "flags";
  if (/(commands|subcommands|resources|topics|groups)$/.test(text) || text === "command") return "commands";
  return undefined;
}

/** One help text: its subcommands and flags. Rows are indented lines under a header such as "Commands:", "Available Commands:", "COMMANDS", "Flags:" or "Options:". */
export function parseHelp(text: string): HelpPage {
  const page: HelpPage = { commands: [], flags: [], recognized: false };
  let section: ReturnType<typeof sectionKind> | "none" = "none";
  for (const raw of text.replace(/\r/g, "").split("\n")) {
    // ANSI colors some frameworks print.
    const line = raw.replace(/\u001b\[[0-9;]*m/g, "");
    if (!line.trim()) continue;
    const header = HEADER.exec(line);
    const indent = /^\s*/.exec(line)?.[0].length ?? 0;
    if (header && (indent === 0 || sectionKind(header[1]!) !== undefined) && !/^\s*-/.test(line)) {
      const kind = sectionKind(header[1]!);
      section = kind ?? "none";
      if (kind === "commands" || kind === "flags") page.recognized = true;
      continue;
    }
    if (indent === 0) {
      section = "none";
      continue;
    }
    if (section === "commands") {
      if (/ \(\d+\)/.test(line) && PACKED_ROW.test(line)) {
        for (const name of line.trim().replace(/ \(\d+\)/g, "").split(/\s+/)) {
          if (!BUILT_IN_COMMANDS.has(name) && !page.commands.some((command) => command.name === name)) page.commands.push({ name });
        }
        continue;
      }
      const row = /^\s+([A-Za-z0-9][\w:.-]*)((?:[|,]\s*[\w-]+)*)(.*)$/.exec(line);
      if (!row) continue;
      const name = row[1]!;
      if (BUILT_IN_COMMANDS.has(name) || name.startsWith("-")) continue;
      const description = row[3]!.replace(/^(\s*(\[[^\]]*\]|<[^>]*>))*/, "").trim();
      if (!page.commands.some((command) => command.name === name)) page.commands.push({ name, ...(description ? { description } : {}) });
    } else if (section === "flags") {
      const row = /^\s+(?:-[A-Za-z0-9],?\s+)?(--[A-Za-z0-9][\w-]*)(?:(?:=| )(\S+))?(.*)$/.exec(line);
      if (!row) continue;
      const flag = row[1]!;
      if (flag === "--help" || flag === "--version") continue;
      const value = row[2];
      const column = value === undefined ? TYPE_COLUMN.exec(row[3] ?? "")?.[1] : undefined;
      const takesValue = (value !== undefined && /^(<.*>|\[.*\]|[A-Z][A-Z_]*|string|strings|int|int\d*|uint|float\d*|duration|stringArray|stringSlice|value|number|path|file|text|integer)$/.test(value)) || (column !== undefined && column !== "boolean");
      const rest = `${takesValue ? "" : (value ?? "")}${row[3] ?? ""}`.trim();
      page.flags.push({ flag, takesValue, required: /\brequired\b/i.test(rest), ...(rest ? { description: rest } : {}) });
    }
  }
  return page;
}

/** The binary's name, for the entry of a CLI that has no subcommands. */
function binName(bin: string): string {
  const last = bin.trim().split(/\s+/)[0]!.split("/").pop() ?? bin;
  return last.replace(/\.(mjs|cjs|js)$/, "");
}

/** `<bin> --help`, then `<bin> <command> --help`, breadth first, at most HELP_MAX_COMMANDS runs, 4 at a time. */
export async function crawlHelp(spec: Extract<BlackboxSpec, { kind: "cli" }>, ctx: RuntimeContext): Promise<ListOutcome> {
  const cwd = ctx.workspace.scratch("audit-surface-cli");
  const env = childEnvOf(spec, { HOME: cwd, XDG_CONFIG_HOME: `${cwd}/.config`, NO_COLOR: "1" });
  const { program, args } = commandLine(spec.bin, [], ctx.cwd);
  const helpFlag = spec.helpFlag ?? "--help";
  const entries: SurfaceEntry[] = [];
  const notes: string[] = [];
  let runs = 0;
  let queue: string[][] = [[]];
  const seen = new Set<string>();
  while (queue.length) {
    const next: string[][] = [];
    for (let index = 0; index < queue.length; index += 4) {
      const batch = queue.slice(index, index + 4).filter(() => runs < HELP_MAX_COMMANDS);
      runs += batch.length;
      const pages = await Promise.all(
        batch.map(async (path) => {
          const ran = await runChild(ctx, program, [...args, ...path, helpFlag], env, { timeoutMs: HELP_TIMEOUT_MS, cwd });
          return { path, ran };
        }),
      );
      for (const { path, ran } of pages) {
        if ("error" in ran) {
          if (!path.length) return { ok: false, detail: `${spec.bin} did not start: ${ran.error}` };
          notes.push(`${path.join(" ")}: ${ran.error}`);
          continue;
        }
        const page = parseHelp(ran.stdout.trim() ? ran.stdout : ran.stderr);
        if (!path.length && !page.recognized) {
          const why = ran.timedOut ? `${helpFlag} did not finish in ${HELP_TIMEOUT_MS / 1000} s` : `the help layout is not one Lockstep reads (cobra, commander, oclif, click, clap)`;
          return { ok: false, detail: `${spec.bin} ${helpFlag}: ${why}${ran.stderr.trim() ? `; stderr: ${shownStderr(ctx, ran.stderr)}` : ""}` };
        }
        const children = page.commands.filter((command) => !seen.has([...path, command.name].join(" ")));
        if (children.length) {
          for (const child of children) {
            const childPath = [...path, child.name];
            seen.add(childPath.join(" "));
            next.push(childPath);
          }
          continue;
        }
        entries.push({
          kind: "command",
          name: path.length ? path.join(" ") : binName(spec.bin),
          inputs: page.flags.map((flag) => ({ name: flag.flag.replace(/^--/, ""), flag: flag.flag, required: flag.required, ...(flag.takesValue ? {} : { type: "boolean" }) })),
          requests: [],
          source: "help",
          unlinked: "not-observed",
        });
      }
    }
    queue = next;
    if (runs >= HELP_MAX_COMMANDS && queue.length) {
      notes.push(`the help crawl stopped at ${HELP_MAX_COMMANDS} commands; ${queue.length} more were not read`);
      break;
    }
  }
  return { ok: true, listed: { entries, notes } };
}

// ---------------------------------------------------------------------------------------------------------------
// Merging listed entries into the static inventory.

function nameKey(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]/g, "");
}

/**
 * Listed entries joined to static ones by name: exactly, then by name with separators and case ignored, then a
 * listed name that ends with the static name after a prefix (Notion lists "API-get-user" for the operation
 * "get-user"). A joined entry keeps its static requests and takes the listed hints, schemas and description where
 * the source declared none. An entry only in the list keeps its source "listed" or "help". `listedNames` maps a
 * static name to the name the running server lists, when they differ, so call mode calls the listed name.
 */
export function mergeListed(entries: readonly SurfaceEntry[], listed: readonly SurfaceEntry[]): { entries: SurfaceEntry[]; listedNames: Map<string, string> } {
  const out = entries.map((entry) => ({ ...entry }));
  const listedNames = new Map<string, string>();
  const exact = new Map(out.map((entry) => [entry.name, entry]));
  const loose = new Map(out.map((entry) => [nameKey(entry.name), entry]));
  for (const item of listed) {
    const match =
      exact.get(item.name) ??
      loose.get(nameKey(item.name)) ??
      out.find((entry) => entry.source !== "listed" && entry.source !== "help" && entry.name.length > 2 && (item.name.endsWith(`-${entry.name}`) || item.name.endsWith(`_${entry.name}`) || item.name.endsWith(`:${entry.name}`)));
    if (!match) {
      out.push(item);
      continue;
    }
    if (!match.description && item.description) match.description = item.description;
    if (!match.hints && item.hints) match.hints = item.hints;
    if (!match.outputSchema && item.outputSchema) match.outputSchema = item.outputSchema;
    if (!match.inputs.length && item.inputs.length) match.inputs = item.inputs;
    if (match.name !== item.name) listedNames.set(match.name, item.name);
  }
  return { entries: out, listedNames };
}

// ---------------------------------------------------------------------------------------------------------------
// Call mode: each read-only entry once against a recording server.

export interface Observed {
  /** Facts seen on the wire, provenance observed, keyed by entry name. */
  facts: Map<string, RequestFact[]>;
  /** The structured result of each MCP tool call that answered, for the output schema rule. */
  results: Map<string, unknown>;
  /** Entries that were called. */
  called: string[];
  notes: string[];
}

/** An entry says it only reads: a readOnly hint, or every request it reaches is a GET or HEAD. */
export function readOnlyEntry(entry: SurfaceEntry, factById: ReadonlyMap<string, RequestFact>): boolean {
  if (entry.hints?.readOnly === true) return true;
  if (entry.hints?.readOnly === false || !entry.requests.length) return false;
  return entry.requests.every((id) => {
    const verb = factById.get(id)?.verb;
    return verb === "GET" || verb === "HEAD";
  });
}

type InputSchemaNode = { type?: unknown; enum?: unknown; default?: unknown; examples?: unknown; example?: unknown; const?: unknown };

/** A value for one required input: const, an example, the default, the first enum value, else a plain value of the type. */
// Kept apart from sampleOf in src/docs/judge/spec.ts on purpose: this one calls live MCP tools, so its boolean is false (the safe choice).
export function sampleValue(node: InputSchemaNode | undefined, type?: string): unknown {
  if (node?.const !== undefined) return node.const;
  if (node?.example !== undefined) return node.example;
  if (Array.isArray(node?.examples) && node.examples.length) return node.examples[0];
  if (node?.default !== undefined) return node.default;
  if (Array.isArray(node?.enum) && node.enum.length) return node.enum[0];
  const kind = typeof node?.type === "string" ? node.type : Array.isArray(node?.type) ? node.type.find((item) => item !== "null") : type;
  switch (kind) {
    case "integer":
    case "number":
      return 1;
    case "boolean":
      return false;
    case "array":
      return [];
    case "object":
      return {};
    default:
      return "lockstep-1";
  }
}

/** Arguments for a tool call: every required input, nothing optional. */
export function toolArguments(entry: SurfaceEntry, listedSchema?: Record<string, unknown>): Record<string, unknown> {
  const properties = ((listedSchema as { properties?: Record<string, InputSchemaNode> } | undefined)?.properties ?? {}) as Record<string, InputSchemaNode>;
  const out: Record<string, unknown> = {};
  for (const input of entry.inputs) if (input.required) out[input.name] = sampleValue(properties[input.name], input.type);
  return out;
}

function responderOf(contract: Contract | undefined): (request: Exchange["request"]) => Respond {
  return (request) => {
    if (!contract) return { status: 200, headers: { "content-type": "application/json" }, body: { json: {} } };
    const routed = contract.route(request.method, request.path);
    const operation = routed.kind === "match" ? contract.operation(routed.value) : undefined;
    if (!operation || routed.kind !== "match") return { status: 404, headers: { "content-type": "application/json" }, body: { json: { error: "not found" } } };
    const made = exampleResponse(operation, { path: routed.params, query: {}, headers: {}, cookies: {} }, 1);
    return made.ok ? made.value : { status: 200, headers: { "content-type": "application/json" }, body: { json: {} } };
  };
}

/** A RequestFact for one exchange the entry caused: the template comes from the contract when the route matches. */
export function observedFact(exchange: Exchange, entry: string, contract: Contract | undefined, language: LanguageId): RequestFact | undefined {
  const verb = asVerb(exchange.request.method);
  if (!verb) return undefined;
  const routed = contract?.route(exchange.request.method, exchange.request.path);
  const raw = routed?.kind === "match" ? routed.template : exchange.request.path;
  const cleaned = cleanPath(decodeURI(raw));
  if (!cleaned) return undefined;
  const pathTemplate = cleaned.path;
  const shape = routeShape(verb, pathTemplate);
  const site: SourceRef = { file: `observed:${entry}`, line: exchange.seq };
  const query = [...new URLSearchParams(exchange.request.query).keys()];
  let body: string[] = [];
  if (exchange.request.bodyBase64) {
    try {
      const value = JSON.parse(Buffer.from(exchange.request.bodyBase64, "base64").toString("utf8")) as unknown;
      if (value && typeof value === "object" && !Array.isArray(value)) body = Object.keys(value);
    } catch {
      // not JSON
    }
  }
  return {
    id: requestId({ site, verb, shape, impl: entry }),
    verb,
    pathTemplate,
    shape,
    segments: segmentsOf(pathTemplate),
    prefixUnknown: false,
    query: [...new Set(query)].sort(),
    body: body.sort(),
    paramsOpen: false,
    impl: entry,
    site,
    via: [{ at: site, rule: "observe" }],
    provenance: { verb: "observed", path: "observed", params: "observed" },
    alternatives: 1,
    language,
    region: `observed:${entry}`,
  };
}

export interface ObserveOptions {
  /** The reference contract: answers with its success examples and gives request templates. */
  contract?: Contract;
  /** MCP era the listing found. */
  era?: McpEra;
  /** The tool's listed input schema, by listed name, for argument values. */
  inputSchemas?: ReadonlyMap<string, Record<string, unknown>>;
  /** Static name to listed name (mergeListed). */
  listedNames?: ReadonlyMap<string, string>;
}

/**
 * Calls each read-only entry once with arguments made from its input schema, the binary pointed at a recording
 * server through spec.baseUrlEnv (and a placeholder credential in spec.credentialEnv). Each call is one window.
 */
export async function observeEntries(inventory: SurfaceInventory, spec: Exclude<BlackboxSpec, { kind: "mcp-http" }>, ctx: RuntimeContext, options: ObserveOptions = {}): Promise<Observed> {
  const observed: Observed = { facts: new Map(), results: new Map(), called: [], notes: [] };
  if (!spec.baseUrlEnv) return observed;
  const factById = new Map(inventory.model.requests.map((fact) => [fact.id, fact]));
  const server = await startRecordingServer({ responder: responderOf(options.contract) });
  const cwd = ctx.workspace.scratch("audit-surface-call");
  const extra: Record<string, string | null> = { HOME: cwd, XDG_CONFIG_HOME: `${cwd}/.config`, NO_COLOR: "1", [spec.baseUrlEnv]: server.url };
  if (spec.credentialEnv) extra[spec.credentialEnv] = PLACEHOLDER_CREDENTIAL;
  const env: ChildEnv = { allow: [], extra: { ...(spec.kind === "mcp-stdio" ? (spec.env ?? {}) : {}), ...extra } };
  const language: LanguageId = inventory.model.languages[0] ?? "ts";
  try {
    for (const entry of inventory.entries) {
      if (!readOnlyEntry(entry, factById)) continue;
      observed.called.push(entry.name);
      server.openWindow(entry.name);
      if (spec.kind === "mcp-stdio") {
        const name = options.listedNames?.get(entry.name) ?? entry.name;
        const sent = await stdioRequest(ctx, spec, env, "tools/call", { name, arguments: toolArguments(entry, options.inputSchemas?.get(name)) }, { ...(options.era ? { era: options.era } : {}), timeoutMs: CALL_TIMEOUT_MS, cwd });
        if ("error" in sent) observed.notes.push(`${entry.name}: ${sent.error}`);
        else {
          const result = sent.reply.result as { structuredContent?: unknown; isError?: boolean } | undefined;
          if (result && !result.isError && result.structuredContent !== undefined) observed.results.set(entry.name, result.structuredContent);
        }
      } else {
        const { program, args } = commandLine(spec.bin, [], ctx.cwd);
        const flags = entry.inputs.filter((input) => input.required && input.flag).map((input) => `${input.flag}=${String(sampleValue(undefined, input.type))}`);
        const ran = await runChild(ctx, program, [...args, ...entry.name.split(" "), ...flags], env, { timeoutMs: CALL_TIMEOUT_MS, cwd });
        if ("error" in ran) observed.notes.push(`${entry.name}: ${ran.error}`);
      }
      const exchanges = await server.closeWindow({ maxWaitMs: 2_000 });
      const facts = exchanges.map((exchange) => observedFact(exchange, entry.name, options.contract, language)).filter((fact): fact is RequestFact => fact !== undefined);
      if (facts.length) observed.facts.set(entry.name, facts);
    }
  } finally {
    await server.close();
  }
  return observed;
}

/** The tool's own outputSchema against a structured result; the problems as text, [] when it fits. Read through the contract's validator. */
export function outputSchemaProblems(schema: JsonObject, value: unknown): string[] {
  // The schema is the document root, so its own "#/$defs/..." references resolve.
  const doc = loadApi("output-schema.json", { text: JSON.stringify({ openapi: "3.1.0", info: { title: "outputSchema", version: "1" }, paths: {}, ...schema }) });
  const issues = createValidatorPool(doc, { formats: "annotate" }).handle("#").validate(value, "response");
  return issues.map((issue) => `${issue.instancePath || "/"} ${issue.message}`);
}
