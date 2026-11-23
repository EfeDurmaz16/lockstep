// Helpers shared by the MCP criteria: a small stdio JSON-RPC client that drives the subject's MCP
// server as a client would (newline-delimited JSON, the 2026-07-28 per-request metadata, or the
// 2025-11-25 initialize handshake), with every upstream call landing on the recording server; an
// HTTP launcher for the Streamable HTTP transport; routes from a role to the tool that runs it; and
// a JSON Schema checker for the subset tool schemas use. Nothing here names an operation or a
// generator: tools come from the manifest bindings and from tools/list.
import { spawn, type ChildProcess } from "node:child_process";
import { mkdirSync } from "node:fs";
import { createServer } from "node:net";
import { join, relative } from "node:path";
import { createInterface } from "node:readline";
import type { SurfaceManifestV2 } from "../../../src/surface/manifest.js";
import { safeHostEnv, type CallArgs, type Exchange, type Respond, type Script } from "../../../src/wirekit/index.js";
import type { OwnedRunContext } from "../../core/context.js";
import type { RunContext } from "../../core/criterion.js";
import type { RoleBinding } from "../../core/roles.js";
import { runProcess } from "../../core/proc.js";

export const MODERN = "2026-07-28";
export const LEGACY = "2025-11-25";
export const CANARY = "bench-mcp-canary-7f3a";
/**
 * Every server runs behind a dead proxy for any host but the loopback (the exemplar hosts' rule):
 * a server that ignores the base URL, or phones home with its own telemetry, fails locally instead of
 * reaching the network. The recording servers listen on 127.0.0.1, which NO_PROXY lets through.
 */
export const NO_EGRESS: Record<string, string> = {
  HTTP_PROXY: "http://127.0.0.1:9",
  HTTPS_PROXY: "http://127.0.0.1:9",
  ALL_PROXY: "http://127.0.0.1:9",
  NO_PROXY: "127.0.0.1,localhost,::1",
  NODE_USE_ENV_PROXY: "1",
};

export interface McpTool {
  name: string;
  title?: string;
  description?: string;
  inputSchema?: JsonSchema;
  outputSchema?: JsonSchema;
  annotations?: Record<string, unknown>;
}
export interface RpcError {
  code: number;
  message: string;
  data?: unknown;
}
export interface RpcReply {
  id?: number | string | null;
  result?: Record<string, unknown>;
  error?: RpcError;
}
export interface ToolResult {
  content?: Array<{ type: string; text?: string }>;
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
  resultType?: string;
  [key: string]: unknown;
}
export interface CallOutcome {
  /** The JSON-RPC reply; undefined when none arrived in time. */
  reply?: RpcReply;
  result?: ToolResult;
  error?: RpcError;
  wire: Exchange[];
  ms: number;
}
export interface McpLaunch {
  /** Extra command-line arguments (options the server documents in --help). */
  args?: string[];
  /** Environment on top of the defaults; null removes a name. */
  env?: Record<string, string | null>;
  /** The credential put in the credential env var; null leaves it unset. Default CANARY. */
  credential?: string | null;
  /** Default "auto": the 2026-07-28 era, falling back to the initialize handshake. */
  era?: "modern" | "legacy" | "auto";
  /** Base URL the server calls; default the recording server. */
  baseUrl?: string;
  /** Client capabilities this client declares (elicitation, for example). */
  capabilities?: Record<string, unknown>;
  /** Start the server of another kit dir with the subject's layout (a regenerated copy). */
  root?: string;
}
export interface McpSession {
  readonly era: "modern" | "legacy";
  /** The initialize result, when the session used the 2025-11-25 handshake. */
  readonly handshake?: Record<string, unknown>;
  readonly launch: LaunchInfo;
  tools(): Promise<McpTool[]>;
  request(method: string, params?: Record<string, unknown>, timeoutMs?: number): Promise<RpcReply | undefined>;
  send(method: string, params?: Record<string, unknown>): { id: number; reply: Promise<RpcReply | undefined> };
  notify(method: string, params?: Record<string, unknown>): void;
  /** tools/call with a script on the recording server, collecting the requests the call caused. */
  call(name: string, args: Record<string, unknown>, options?: { script?: Script; timeoutMs?: number; waitMs?: number; meta?: Record<string, unknown> }): Promise<CallOutcome>;
  stdoutLines: string[];
  /** Requests and notifications the server sent to this client. */
  serverRequests: Array<{ id?: number | string; method: string; params?: Record<string, unknown> }>;
  /** Answer a server request (an elicitation, for example). */
  respond(id: number | string, result: Record<string, unknown>): void;
  stderr(): string;
  exited(): boolean;
  close(): Promise<void>;
}
export interface LaunchInfo {
  command: string;
  argv: string[];
  credentialEnv?: string;
  baseUrlEnv?: string;
  entry: string;
}

/** How to start the subject's MCP server: the manifest entry and its env names. root: another kit dir with the same layout (a regenerated copy). */
export function launchInfo(ctx: RunContext, root?: string): LaunchInfo | undefined {
  const owned = ctx as OwnedRunContext;
  let spec;
  try {
    spec = owned.loadSpec("mcp");
  } catch {
    return undefined;
  }
  const options = spec.client?.options ?? {};
  const entry = root ? join(root, relative(ctx.subject.root, spec.entry)) : spec.entry;
  const extra = Array.isArray(options.args) ? options.args.map(String) : [];
  const node = /\.(mjs|cjs|js)$/.test(entry);
  return {
    command: node ? process.execPath : entry,
    argv: [...(node ? [entry] : []), ...extra],
    entry,
    ...(typeof options.credentialEnv === "string" ? { credentialEnv: options.credentialEnv } : {}),
    ...(typeof options.baseUrlEnv === "string" ? { baseUrlEnv: options.baseUrlEnv } : {}),
  };
}

let sessionSeq = 0;

/** The environment the server starts with: an allowlist, a private HOME, the base URL and the credential. */
async function serverEnv(ctx: RunContext, info: LaunchInfo, launch: McpLaunch): Promise<Record<string, string>> {
  const home = join(ctx.scratch, `mcp-home-${sessionSeq}`);
  mkdirSync(home, { recursive: true });
  const env: Record<string, string> = {};
  for (const [name, value] of Object.entries(safeHostEnv())) if (value !== undefined) env[name] = value;
  Object.assign(env, NO_EGRESS);
  env.HOME = home;
  env.XDG_CONFIG_HOME = join(home, ".config");
  const baseUrl = launch.baseUrl ?? (await ctx.server()).url;
  if (info.baseUrlEnv) env[info.baseUrlEnv] = baseUrl;
  const credential = launch.credential === undefined ? CANARY : launch.credential;
  if (info.credentialEnv && credential !== null) env[info.credentialEnv] = credential;
  for (const [name, value] of Object.entries(launch.env ?? {})) {
    if (value === null) delete env[name];
    else env[name] = value;
  }
  return env;
}

function modernMeta(capabilities: Record<string, unknown>): Record<string, unknown> {
  return {
    "io.modelcontextprotocol/protocolVersion": MODERN,
    "io.modelcontextprotocol/clientInfo": { name: "bench-mcp-client", version: "1" },
    "io.modelcontextprotocol/clientCapabilities": capabilities,
  };
}

/** Start the subject's MCP server over stdio. The caller closes it (use withMcp). */
export async function openMcp(ctx: RunContext, launch: McpLaunch = {}): Promise<McpSession> {
  const info = launchInfo(ctx, launch.root);
  if (!info) throw new Error("the subject has no MCP server entry");
  sessionSeq += 1;
  const env = await serverEnv(ctx, info, launch);
  const child: ChildProcess = spawn(info.command, [...info.argv, ...(launch.args ?? [])], { env, cwd: ctx.scratch, stdio: ["pipe", "pipe", "pipe"] });
  const stdoutLines: string[] = [];
  let stderr = "";
  let exited = false;
  let nextId = 1;
  const waiting = new Map<number, (reply: RpcReply | undefined) => void>();
  child.stderr?.on("data", (chunk: Buffer) => {
    if (stderr.length < 1_000_000) stderr += chunk.toString("utf8");
  });
  const lines = createInterface({ input: child.stdout!, crlfDelay: Infinity });
  const serverRequests: Array<{ id?: number | string; method: string; params?: Record<string, unknown> }> = [];
  lines.on("line", (line) => {
    stdoutLines.push(line);
    let message: RpcReply & { method?: string; params?: Record<string, unknown> };
    try {
      message = JSON.parse(line) as RpcReply & { method?: string; params?: Record<string, unknown> };
    } catch {
      return;
    }
    if (typeof message.method === "string") {
      // A request or notification from the server (elicitation, progress): recorded, never taken as a reply.
      serverRequests.push({ ...(message.id !== undefined && message.id !== null ? { id: message.id } : {}), method: message.method, ...(message.params ? { params: message.params } : {}) });
      return;
    }
    if (typeof message.id === "number" && waiting.has(message.id)) {
      waiting.get(message.id)!(message);
      waiting.delete(message.id);
    }
  });
  const closed = new Promise<void>((resolve) => {
    child.on("close", () => {
      exited = true;
      for (const settle of waiting.values()) settle(undefined);
      waiting.clear();
      resolve();
    });
    child.on("error", () => {
      exited = true;
      resolve();
    });
  });
  const capabilities = launch.capabilities ?? {};
  let era: "modern" | "legacy" = launch.era === "legacy" ? "legacy" : "modern";
  const write = (message: Record<string, unknown>): void => {
    if (!exited) child.stdin?.write(`${JSON.stringify(message)}\n`);
  };
  const paramsFor = (params: Record<string, unknown> = {}): Record<string, unknown> => (era === "modern" ? { ...params, _meta: { ...modernMeta(capabilities), ...((params._meta as Record<string, unknown>) ?? {}) } } : params);
  const send: McpSession["send"] = (method, params) => {
    const id = nextId;
    nextId += 1;
    const reply = new Promise<RpcReply | undefined>((resolve) => waiting.set(id, resolve));
    write({ jsonrpc: "2.0", id, method, params: paramsFor(params) });
    return { id, reply };
  };
  const request: McpSession["request"] = async (method, params, timeoutMs = 20_000) => {
    const sent = send(method, params);
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<undefined>((resolve) => {
      timer = setTimeout(() => resolve(undefined), timeoutMs);
    });
    const reply = await Promise.race([sent.reply, late]);
    clearTimeout(timer);
    if (!reply) waiting.delete(sent.id);
    return reply;
  };
  let initResult: Record<string, unknown> | undefined;
  const handshake = async (): Promise<void> => {
    const init = await request("initialize", { protocolVersion: LEGACY, capabilities, clientInfo: { name: "bench-mcp-client", version: "1" } });
    if (!init || init.error) throw new Error(`initialize failed: ${init?.error?.message ?? "no reply"}; stderr: ${stderr.slice(-300)}`);
    initResult = init.result;
    write({ jsonrpc: "2.0", method: "notifications/initialized" });
  };
  if (era === "legacy") await handshake();
  else if (launch.era !== "modern") {
    // auto: a server that does not take the stateless era answers tools/list with an error.
    const probe = await request("tools/list", {});
    if (!probe && exited) throw new Error(`the MCP server exited at start: ${stderr.slice(-400)}`);
    if (!probe || probe.error) {
      era = "legacy";
      await handshake();
    }
  }
  let toolCache: McpTool[] | undefined;
  let callSeq = 0;
  const session: McpSession = {
    get era() {
      return era;
    },
    get handshake() {
      return initResult;
    },
    launch: info,
    async tools() {
      if (toolCache) return toolCache;
      const out: McpTool[] = [];
      let cursor: string | undefined;
      for (let page = 0; page < 200; page += 1) {
        const reply = await request("tools/list", cursor ? { cursor } : {});
        if (!reply) throw new Error(`tools/list got no reply${exited ? `; the server exited: ${stderr.slice(-300)}` : ""}`);
        if (reply.error) throw new Error(`tools/list failed: ${reply.error.code} ${reply.error.message}`);
        out.push(...(((reply.result?.tools as McpTool[] | undefined) ?? []) as McpTool[]));
        cursor = typeof reply.result?.nextCursor === "string" ? reply.result.nextCursor : undefined;
        if (!cursor) break;
      }
      toolCache = out;
      return out;
    },
    request,
    send,
    notify: (method, params) => write({ jsonrpc: "2.0", method, ...(params ? { params } : {}) }),
    async call(name, args, options = {}) {
      const server = await ctx.server();
      if (options.script) server.load(options.script);
      callSeq += 1;
      const window = `mcp-${sessionSeq}-${callSeq}-${Math.random().toString(16).slice(2, 6)}`;
      server.openWindow(window);
      const started = performance.now();
      const reply = await request("tools/call", { name, arguments: args, ...(options.meta ? { _meta: options.meta } : {}) }, options.timeoutMs ?? 30_000);
      // closeWindow waits for in-flight requests; a hung request is cut off after waitMs.
      const wire = await server.closeWindow({ maxWaitMs: options.waitMs ?? 3_000 });
      const ms = Math.round(performance.now() - started);
      const out: CallOutcome = { wire, ms };
      if (reply) out.reply = reply;
      if (reply?.error) out.error = reply.error;
      if (reply?.result) out.result = reply.result as ToolResult;
      return out;
    },
    stdoutLines,
    serverRequests,
    respond: (id, result) => write({ jsonrpc: "2.0", id, result }),
    stderr: () => stderr,
    exited: () => exited,
    async close() {
      child.stdin?.end();
      const timer = setTimeout(() => child.kill("SIGKILL"), 2_000);
      child.kill("SIGTERM");
      await closed;
      clearTimeout(timer);
    },
  };
  return session;
}

/** Run fn with an open session and always close it. */
export async function withMcp<T>(ctx: RunContext, launch: McpLaunch, fn: (session: McpSession) => Promise<T>): Promise<T> {
  const session = await openMcp(ctx, launch);
  try {
    return await fn(session);
  } finally {
    await session.close();
  }
}

/**
 * The command that starts the server, when the bin is a command set whose top-level --help lists
 * it ("mcp   Start a local Sentry MCP server"): its flags are documented under `<bin> <command> --help`.
 */
export function serverCommand(help: string): string | undefined {
  for (const line of help.split("\n")) {
    const match = /^\s{2,}([a-z][a-z0-9-]*)\s{2,}(.*)$/.exec(line);
    if (match && /\b(start|run|serve)s?\b/i.test(match[2]!) && /\bMCP\b/i.test(match[2]!) && /\bserver\b|\bover stdio\b/i.test(match[2]!)) return match[1];
  }
  return undefined;
}

/**
 * The server's --help text (stdout and stderr), or "" when it has none. When the top-level help
 * names a command that starts the server, that command's --help is appended: the flags and env
 * names an operator configures the server with live there.
 */
export async function helpText(ctx: RunContext, root?: string): Promise<string> {
  const info = launchInfo(ctx, root);
  if (!info) return "";
  const env = await serverEnv(ctx, info, { credential: null });
  const result = await runProcess(info.command, [...info.argv, "--help"], { env, cwd: ctx.scratch, timeoutMs: 15_000 });
  const top = `${result.stdout}\n${result.stderr}`;
  const command = serverCommand(top);
  if (!command) return top;
  const sub = await runProcess(info.command, [...info.argv, command, "--help"], { env, cwd: ctx.scratch, timeoutMs: 15_000 });
  return `${top}\n${sub.stdout}\n${sub.stderr}`;
}

/** Whether --help documents a flag (exact token). */
export function documents(help: string, flag: string): boolean {
  return new RegExp(`(^|\\s)${flag.replace(/[-]/g, "\\-")}(\\s|=|<|,|$)`, "m").test(help);
}

/**
 * The documented option that lists one tool per operation, read from --help: an option whose
 * help text says "one tool per operation", with the choice named before that phrase.
 */
export function granularOption(help: string): string[] | undefined {
  const lines = help.split("\n");
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]!;
    const phrase = /([A-Za-z-]+):?\s+one tool per (operation|endpoint)/i.exec(line);
    if (!phrase) continue;
    for (let back = index; back >= Math.max(0, index - 3); back -= 1) {
      const option = /(--[a-z][a-z0-9-]*)\s+<([^>]+)>/i.exec(lines[back]!);
      if (!option) continue;
      const choices = option[2]!.split("|").map((choice) => choice.trim());
      const choice = choices.find((candidate) => candidate.toLowerCase() === phrase[1]!.toLowerCase()) ?? choices[0]!;
      return [option[1]!, choice];
    }
    const bare = /(--[a-z][a-z0-9-]*(?:=[a-z]+)?)/i.exec(line);
    if (bare) return [bare[1]!];
  }
  return undefined;
}

/**
 * The documented option that switches to a smaller search, meta or code surface, as arguments: a
 * choice of a valued option ("--mode <tools|search>"), or a flag named for it ("--dynamic-toolsets").
 */
export function searchOption(help: string): string[] | undefined {
  for (const line of help.split("\n")) {
    const option = /(--[a-z][a-z0-9-]*)\s+<([^>]+)>/i.exec(line);
    const choice = option?.[2]!.split("|").map((value) => value.trim()).find((value) => /^(search|code|codemode|code-mode|meta)$/i.test(value));
    if (option && choice) return [option[1]!, choice];
  }
  const flag = /^\s*\[?(--(?:search|meta|code-?mode|dynamic-toolsets|search-mode))\b(?!-)/im.exec(help);
  return flag ? [flag[1]!] : undefined;
}

/** The text content of a tool result, joined. */
export function resultText(result: ToolResult | undefined): string {
  return (result?.content ?? []).filter((part) => part.type === "text").map((part) => part.text ?? "").join("\n");
}

/** structuredContent, else the text parsed as JSON, else undefined. */
export function resultJson(result: ToolResult | undefined): unknown {
  if (!result) return undefined;
  if (result.structuredContent !== undefined) return result.structuredContent;
  const text = resultText(result);
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

/** Everything a model would read from a call: text, structured content, error message. */
export function modelVisible(outcome: CallOutcome): string {
  return [resultText(outcome.result), outcome.result?.structuredContent ? JSON.stringify(outcome.result.structuredContent) : "", outcome.error?.message ?? "", outcome.error?.data ? JSON.stringify(outcome.error.data) : ""].join("\n");
}

/** Top-level tool arguments from wire arguments: path, query, header and cookie values by name, the body as body. */
export function toolArgs(args: Partial<CallArgs>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const group of [args.path, args.query, args.headers, args.cookies]) for (const [name, value] of Object.entries(group ?? {})) out[name] = value;
  if (args.body !== undefined) out.body = args.body;
  return out;
}

export interface Route {
  /** The tool to call. */
  tool: string;
  via: "direct" | "meta";
  /** Arguments for tools/call. */
  args(wire: Partial<CallArgs>, extra?: Record<string, unknown>): Record<string, unknown>;
  /** The listed tool definition. */
  definition: McpTool;
  /** For a direct route: the operation's own tool. */
  operationTool?: McpTool;
  /** For a meta route: the operation id it passes. */
  operation?: string;
}

/** Arguments with extra keys at the operation level (top level of a direct tool, inside arguments of a meta tool). */
export function argsWithExtra(route: Route, wire: Partial<CallArgs>, extra: Record<string, unknown>): Record<string, unknown> {
  return route.via === "meta" ? { operation: route.operation, arguments: { ...toolArgs(wire), ...extra } } : { ...toolArgs(wire), ...extra };
}

export function isMetaTool(tool: McpTool): boolean {
  const props = tool.inputSchema?.properties ?? {};
  return typeof props === "object" && "operation" in props && "arguments" in props;
}

/**
 * The tool that runs an operation on this server: its own tool when the server lists it (the
 * manifest binding names it), else a listed tool that takes { operation, arguments } and has the
 * operation's read or write safety, with the operation named by its binding path.
 */
export async function routeFor(ctx: RunContext, session: McpSession, opKey: string): Promise<Route | undefined> {
  const row = ctx.subject.manifest?.operations.find((candidate) => candidate.key === opKey);
  if (!row) return undefined;
  const tools = await session.tools();
  const binding = row.mcp;
  if (binding?.kind === "mcp" && binding.mode === "tool") {
    const own = tools.find((tool) => tool.name === binding.tool);
    if (own) return { tool: own.name, via: "direct", definition: own, operationTool: own, args: (wire, extra = {}) => ({ ...toolArgs(wire), ...extra }) };
  }
  const read = row.safe;
  const meta = tools.filter(isMetaTool);
  const pick = meta.find((tool) => (tool.annotations?.readOnlyHint === true) === read) ?? (read ? undefined : meta.find((tool) => tool.annotations?.readOnlyHint !== true));
  const operation = row.ts?.kind === "ts" ? row.ts.path.join(".") : row.docs ? `${row.docs.resource}.${row.docs.method}` : undefined;
  if (!pick || !operation) return undefined;
  return { tool: pick.name, via: "meta", definition: pick, operation, args: (wire, extra = {}) => ({ operation, arguments: toolArgs(wire), ...extra }) };
}

/** The operation tools of the subject: the default list when it holds the bound tools, else the list under the documented per-operation option. */
export async function operationSurface(
  ctx: RunContext,
  options: { root?: string; manifest?: SurfaceManifestV2 } = {},
): Promise<{ tools: McpTool[]; args: string[]; byKey: Map<string, McpTool> } | undefined> {
  const keys = ((options.manifest ?? ctx.subject.manifest)?.operations ?? []).filter((row) => row.mcp?.kind === "mcp" && row.mcp.mode === "tool");
  const collect = async (args: string[]): Promise<{ tools: McpTool[]; args: string[]; byKey: Map<string, McpTool> }> =>
    withMcp(ctx, { args, ...(options.root ? { root: options.root } : {}) }, async (session) => {
      const tools = await session.tools();
      const byName = new Map(tools.map((tool) => [tool.name, tool]));
      const byKey = new Map<string, McpTool>();
      for (const row of keys) if (row.mcp?.kind === "mcp" && row.mcp.mode === "tool" && byName.has(row.mcp.tool)) byKey.set(row.key, byName.get(row.mcp.tool)!);
      return { tools, args, byKey };
    });
  const first = await collect([]);
  if (first.byKey.size > 0 && first.byKey.size >= keys.length / 2) return first;
  const option = granularOption(await helpText(ctx, options.root));
  if (!option) return first.byKey.size ? first : undefined;
  const second = await collect(option);
  return second.byKey.size ? second : undefined;
}

/** A free TCP port on 127.0.0.1. */
export function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const address = probe.address();
      const port = typeof address === "object" && address ? address.port : 0;
      probe.close(() => resolve(port));
    });
  });
}

export interface HttpServer {
  url: string;
  post(body: unknown, headers?: Record<string, string>): Promise<{ status: number; headers: Headers; json: unknown; text: string }>;
  get(path: string): Promise<{ status: number; headers: Headers; text: string }>;
  stderr(): string;
  close(): Promise<void>;
}

/**
 * Start the server's Streamable HTTP transport, when --help documents one (`--transport <..http..>`,
 * or `--http`), on a free loopback port. undefined when no HTTP option is documented.
 */
export async function startHttp(ctx: RunContext, help: string, launch: McpLaunch = {}): Promise<HttpServer | "no-option" | { failed: string }> {
  const info = launchInfo(ctx, launch.root);
  if (!info) return "no-option";
  const port = await freePort();
  const args: string[] = [];
  if (/--transport\s+<[^>]*http[^>]*>/i.test(help)) args.push("--transport", "http");
  else if (documents(help, "--http")) args.push("--http");
  else return "no-option";
  if (documents(help, "--port")) args.push("--port", String(port));
  else return "no-option";
  if (documents(help, "--host")) args.push("--host", "127.0.0.1");
  sessionSeq += 1;
  const env = await serverEnv(ctx, info, launch);
  const child = spawn(info.command, [...info.argv, ...args, ...(launch.args ?? [])], { env, cwd: ctx.scratch, stdio: ["ignore", "pipe", "pipe"] });
  let stderr = "";
  let exited = false;
  child.stderr?.on("data", (chunk: Buffer) => (stderr += chunk.toString("utf8")));
  child.stdout?.on("data", (chunk: Buffer) => (stderr += chunk.toString("utf8")));
  const closed = new Promise<void>((resolve) => child.on("close", () => ((exited = true), resolve())));
  const pathMatch = /--path\s+<(\/[^>]*)>/.exec(help);
  const url = `http://127.0.0.1:${port}${pathMatch ? pathMatch[1] : "/mcp"}`;
  const post: HttpServer["post"] = async (body, headers = {}) => {
    const response = await fetch(url, { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...headers }, body: JSON.stringify(body) });
    const text = await response.text();
    let json: unknown;
    try {
      json = text ? JSON.parse(text) : undefined;
    } catch {
      const data = /^data:\s*(.*)$/m.exec(text);
      try {
        json = data ? JSON.parse(data[1]!) : text;
      } catch {
        json = text;
      }
    }
    return { status: response.status, headers: response.headers, json, text };
  };
  const close = async (): Promise<void> => {
    const timer = setTimeout(() => child.kill("SIGKILL"), 2_000);
    child.kill("SIGTERM");
    await closed;
    clearTimeout(timer);
  };
  for (let attempt = 0; attempt < 60; attempt += 1) {
    if (exited) return { failed: `the HTTP server exited: ${stderr.slice(-300)}` };
    try {
      const probe = await fetch(url, { method: "GET" });
      await probe.text();
      return {
        url,
        post,
        get: async (path) => {
          const response = await fetch(new URL(path, url));
          return { status: response.status, headers: response.headers, text: await response.text() };
        },
        stderr: () => stderr,
        close,
      };
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
  await close();
  return { failed: `the HTTP server did not listen on ${url}: ${stderr.slice(-300)}` };
}

/** tools/list over HTTP in the 2026-07-28 era, falling back to an initialize handshake. */
export async function httpToolsList(server: HttpServer): Promise<{ ok: boolean; tools: McpTool[]; note: string }> {
  const modern = await server.post(
    { jsonrpc: "2.0", id: 1, method: "tools/list", params: { _meta: modernMeta({}) } },
    { "mcp-protocol-version": MODERN, "mcp-method": "tools/list" },
  );
  const tools = ((modern.json as RpcReply | undefined)?.result?.tools as McpTool[] | undefined) ?? [];
  if (modern.status === 200 && tools.length) return { ok: true, tools, note: `HTTP ${MODERN} tools/list: ${tools.length} tools` };
  const init = await server.post({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: LEGACY, capabilities: {}, clientInfo: { name: "bench", version: "1" } } });
  const session = init.headers.get("mcp-session-id");
  const headers: Record<string, string> = { "mcp-protocol-version": LEGACY, ...(session ? { "mcp-session-id": session } : {}) };
  await server.post({ jsonrpc: "2.0", method: "notifications/initialized" }, headers);
  const legacy = await server.post({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} }, headers);
  const legacyTools = ((legacy.json as RpcReply | undefined)?.result?.tools as McpTool[] | undefined) ?? [];
  return legacyTools.length ? { ok: true, tools: legacyTools, note: `HTTP ${LEGACY} tools/list: ${legacyTools.length} tools` } : { ok: false, tools: [], note: `HTTP tools/list answered ${modern.status} and ${legacy.status}` };
}

/** A one-step script for a role: its ok response, or the given responses. */
export function roleScript(role: RoleBinding, respond = [role.ok()]): Script {
  return { steps: [{ match: role.match, respond }] };
}

// ---------------------------------------------------------------- tools no role binds (exemplars)
//
// An exemplar's roles.json binds a few operations; the server lists many more. A row whose role the
// exemplar does not bind is unknown, never not-applicable: the API may well have the operation. Where
// the row asks only what the server does with a call (validation, confirmation, an interrupted write),
// bench calls a tool the server itself lists, with arguments built from its inputSchema, and answers
// every request the tool causes: reads get a generic object, writes get what the row needs.

/** The methods that change something upstream. */
export const WRITE_METHODS = ["POST", "PUT", "PATCH", "DELETE"] as const;

/** A generic JSON object a read of any resource can be answered with. */
export function genericOk(status = 200): Respond {
  return { status, headers: { "content-type": "application/json", connection: "close" }, body: { json: { id: "1", slug: "bench_1", name: "bench", status: "active" } } };
}

/** Every read answers a generic object; every write gets `write` (a fault, or responses in order). */
export function anyRequestScript(write: { respond?: Respond[]; fault?: Script["steps"][number]["fault"]; faultOn?: number[] } = {}): Script {
  const respond = write.respond ?? [genericOk(201)];
  return {
    steps: WRITE_METHODS.map((method) => ({ match: { method }, respond, ...(write.fault ? { fault: write.fault, faultOn: write.faultOn ?? [0, 1, 2, 3, 4] } : {}) })),
    fallback: genericOk(),
  };
}

/** The requests of a call that change something upstream. */
export function writesSent(wire: Exchange[]): Exchange[] {
  return wire.filter((exchange) => (WRITE_METHODS as readonly string[]).includes(exchange.request.method));
}

const STRING_CANDIDATES = ["bench_1", "1", "bench-1", "bench", "12345"];

/** A value the schema accepts, or undefined when bench cannot build one (a pattern none of its candidates meets). */
export function synthValue(schema: JsonSchema | undefined, root: JsonSchema | undefined = schema, depth = 0): unknown {
  if (!schema || depth > 6) return "bench_1";
  if (schema.$ref) return synthValue(root?.$defs?.[schema.$ref.replace(/^#\/(\$defs|definitions)\//, "")] ?? root?.definitions?.[schema.$ref.replace(/^#\/(\$defs|definitions)\//, "")], root, depth + 1);
  if (schema.const !== undefined) return schema.const;
  if (schema.enum?.length) return schema.enum.find((value) => value !== null) ?? schema.enum[0];
  for (const key of ["anyOf", "oneOf"] as const) {
    const options = (schema[key] ?? []).filter((option) => option.type !== "null");
    if (options.length) return synthValue(options[0], root, depth + 1);
  }
  if (schema.allOf?.length) return synthValue(Object.assign({}, ...schema.allOf), root, depth + 1);
  const type = Array.isArray(schema.type) ? schema.type.find((name) => name !== "null") : schema.type;
  if (type === "integer" || type === "number") return typeof schema.minimum === "number" ? Math.max(schema.minimum, 1) : 1;
  if (type === "boolean") return false;
  if (type === "array") {
    const item = synthValue(schema.items, root, depth + 1);
    return typeof schema.minItems === "number" && schema.minItems > 0 ? (item === undefined ? undefined : [item]) : [];
  }
  if (type === "object" || schema.properties) {
    const out: Record<string, unknown> = {};
    for (const name of schema.required ?? []) {
      const value = synthValue(schema.properties?.[name], root, depth + 1);
      if (value === undefined) return undefined;
      out[name] = value;
    }
    return out;
  }
  if (schema.format === "date-time") return "2026-01-01T00:00:00Z";
  if (schema.format === "date") return "2026-01-01";
  if (schema.format === "email") return "bench@example.com";
  if (schema.format === "uri" || schema.format === "url") return "https://bench.example/x";
  if (typeof schema.pattern === "string") {
    let pattern: RegExp;
    try {
      pattern = new RegExp(schema.pattern, "u");
    } catch {
      return undefined;
    }
    return STRING_CANDIDATES.find((candidate) => pattern.test(candidate));
  }
  return "bench_1";
}

/**
 * Arguments for a tool from its inputSchema alone: every required property, plus the string ids and
 * slugs a call usually needs to name its target (organizationSlug, projectId). undefined when a
 * required value cannot be built.
 */
export function synthToolArgs(tool: McpTool): Record<string, unknown> | undefined {
  const schema = tool.inputSchema;
  const out = synthValue({ ...(schema ?? {}), type: "object" }, schema) as Record<string, unknown> | undefined;
  if (!out) return undefined;
  for (const [name, property] of Object.entries(schema?.properties ?? {})) {
    if (name in out || !/(slug|id)$/i.test(name)) continue;
    const value = synthValue(property, schema);
    if (typeof value === "string") out[name] = value;
  }
  return out;
}

/** Tools the server itself marks as writes (readOnlyHint false), and the destructive ones among them, each with arguments bench can build. */
export function listedWrites(tools: McpTool[]): { writes: Array<{ tool: McpTool; args: Record<string, unknown> }>; destructive: Array<{ tool: McpTool; args: Record<string, unknown> }> } {
  const built = tools
    .filter((tool) => tool.annotations?.readOnlyHint === false || tool.annotations?.destructiveHint === true)
    .map((tool) => ({ tool, args: synthToolArgs(tool) }))
    .filter((entry): entry is { tool: McpTool; args: Record<string, unknown> } => entry.args !== undefined);
  const removes = (name: string): number => (/(^|[_.-])(delete|remove|destroy|purge)([_.-]|$)/i.test(name) ? 0 : 1);
  return {
    writes: built.filter((entry) => entry.tool.annotations?.destructiveHint !== true).sort((a, b) => Number(!/(^|[_.-])(create|add|new)([_.-]|$)/i.test(a.tool.name)) - Number(!/(^|[_.-])(create|add|new)([_.-]|$)/i.test(b.tool.name))),
    destructive: built.filter((entry) => entry.tool.annotations?.destructiveHint === true).sort((a, b) => removes(a.tool.name) - removes(b.tool.name)),
  };
}

/** The note for a role an exemplar's roles.json does not bind. */
export function unboundNote(ctx: RunContext, role: string, listed?: string): string {
  const bound = (["list", "get", "create", "update", "delete", "stream"] as const).filter((name) => ctx.role(name));
  return `no ${role} role is bound for this exemplar (its roles.json binds ${bound.join(", ") || "none"})${listed ? `; ${listed}` : ""}, so the row cannot be run on it`;
}

// ---------------------------------------------------------------- JSON Schema (the subset tools use)

export interface JsonSchema {
  type?: string | string[];
  properties?: Record<string, JsonSchema>;
  required?: string[];
  items?: JsonSchema;
  enum?: unknown[];
  const?: unknown;
  additionalProperties?: boolean | JsonSchema;
  anyOf?: JsonSchema[];
  oneOf?: JsonSchema[];
  allOf?: JsonSchema[];
  $ref?: string;
  $defs?: Record<string, JsonSchema>;
  definitions?: Record<string, JsonSchema>;
  description?: string;
  minimum?: number;
  maximum?: number;
  default?: unknown;
  format?: string;
  [key: string]: unknown;
}

function typeOf(value: unknown): string {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  if (typeof value === "number") return Number.isInteger(value) ? "integer" : "number";
  return typeof value;
}

/** Problems of value against schema, as "path: message"; [] when it conforms. */
export function schemaProblems(schema: JsonSchema | undefined, value: unknown, root: JsonSchema | undefined = schema, path = "$", out: string[] = []): string[] {
  if (!schema || out.length > 50) return out;
  if (schema.$ref) {
    const name = schema.$ref.replace(/^#\/(\$defs|definitions)\//, "");
    const target = root?.$defs?.[name] ?? root?.definitions?.[name];
    if (target) schemaProblems(target, value, root, path, out);
    return out;
  }
  if (schema.allOf) for (const part of schema.allOf) schemaProblems(part, value, root, path, out);
  for (const key of ["anyOf", "oneOf"] as const) {
    const options = schema[key];
    if (options?.length && !options.some((option) => schemaProblems(option, value, root, path, []).length === 0)) out.push(`${path}: matches none of ${key}`);
  }
  if (schema.type !== undefined) {
    const types = Array.isArray(schema.type) ? schema.type : [schema.type];
    const actual = typeOf(value);
    if (!types.includes(actual) && !(actual === "integer" && types.includes("number"))) {
      out.push(`${path}: expected ${types.join("|")}, got ${actual}`);
      return out;
    }
  }
  if (schema.enum && !schema.enum.some((option) => JSON.stringify(option) === JSON.stringify(value))) out.push(`${path}: ${JSON.stringify(value)} is not one of the enum`);
  if (value && typeof value === "object" && !Array.isArray(value)) {
    const record = value as Record<string, unknown>;
    for (const name of schema.required ?? []) if (!(name in record)) out.push(`${path}.${name}: required`);
    for (const [name, child] of Object.entries(record)) {
      const declared = schema.properties?.[name];
      if (declared) schemaProblems(declared, child, root, `${path}.${name}`, out);
      else if (schema.additionalProperties === false) out.push(`${path}.${name}: not declared`);
      else if (typeof schema.additionalProperties === "object") schemaProblems(schema.additionalProperties, child, root, `${path}.${name}`, out);
    }
  }
  if (Array.isArray(value) && schema.items) value.forEach((item, index) => schemaProblems(schema.items, item, root, `${path}[${index}]`, out));
  return out;
}

/** Every key path the schema declares (properties, through items and refs), for "documented field" checks. */
export function declaredKeys(schema: JsonSchema | undefined, root: JsonSchema | undefined = schema, depth = 0, out = new Set<string>()): Set<string> {
  if (!schema || depth > 12) return out;
  if (schema.$ref) return declaredKeys(root?.$defs?.[schema.$ref.replace(/^#\/(\$defs|definitions)\//, "")], root, depth + 1, out);
  for (const part of [...(schema.allOf ?? []), ...(schema.anyOf ?? []), ...(schema.oneOf ?? [])]) declaredKeys(part, root, depth + 1, out);
  for (const [name, child] of Object.entries(schema.properties ?? {})) {
    out.add(name);
    declaredKeys(child, root, depth + 1, out);
  }
  if (schema.items) declaredKeys(schema.items, root, depth + 1, out);
  return out;
}

/** Every object key in a JSON value. */
export function valueKeys(value: unknown, out = new Set<string>()): Set<string> {
  if (Array.isArray(value)) for (const item of value) valueKeys(item, out);
  else if (value && typeof value === "object") {
    for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
      out.add(key);
      valueKeys(child, out);
    }
  }
  return out;
}

/** The first string-valued key path of a value with this text, for locating a cursor in a result. */
export function findValue(value: unknown, wanted: string, path = ""): string | undefined {
  if (value === wanted) return path || "$";
  if (Array.isArray(value)) return undefined;
  if (value && typeof value === "object") {
    for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
      const hit = findValue(child, wanted, path ? `${path}.${key}` : key);
      if (hit) return hit;
    }
  }
  return undefined;
}

export function readPath(value: unknown, path: string): unknown {
  let cursor = value;
  for (const key of path.split(".").filter(Boolean)) cursor = cursor && typeof cursor === "object" ? (cursor as Record<string, unknown>)[key] : undefined;
  return cursor;
}

/** Arrays inside a JSON value with their length, largest first. */
export function arraysIn(value: unknown, path = "$", out: Array<{ path: string; length: number }> = []): Array<{ path: string; length: number }> {
  if (Array.isArray(value)) out.push({ path, length: value.length });
  else if (value && typeof value === "object") for (const [key, child] of Object.entries(value as Record<string, unknown>)) arraysIn(child, `${path}.${key}`, out);
  return out.sort((a, b) => b.length - a.length);
}
