/**
 * A minimal MCP client, used to drive a generated server through the real protocol
 * in tests and in the eval harness. It speaks the two eras a generated server serves:
 * `modern` (2026-07-28: per-request metadata, no handshake) and `legacy` (2025-11-25:
 * `initialize`, then bare requests). No dependency: stdio is newline-delimited JSON,
 * HTTP is one POST per message.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { createInterface } from "node:readline";

export const MODERN_PROTOCOL = "2026-07-28";
export const LEGACY_PROTOCOL = "2025-11-25";
export type McpEra = "modern" | "legacy";

export interface McpReply {
  id?: string | number | null;
  result?: Record<string, unknown>;
  error?: { code: number; message: string; data?: unknown };
}

export interface McpToolResult {
  content: Array<{ type: string; text: string }>;
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
}

export interface McpToolInfo {
  name: string;
  title?: string;
  description?: string;
  inputSchema?: Record<string, unknown>;
  outputSchema?: Record<string, unknown>;
  annotations?: Record<string, unknown>;
}

export interface McpClient {
  era: McpEra;
  /** Send one request and wait for its reply. Never throws on a JSON-RPC error: the reply carries it. */
  request(method: string, params?: Record<string, unknown>): Promise<McpReply>;
  /** Every tool, following `nextCursor` until the list ends. */
  listTools(): Promise<McpToolInfo[]>;
  callTool(name: string, args?: Record<string, unknown>): Promise<McpToolResult>;
  close(): Promise<void>;
}

const CLIENT_INFO = { name: "lockstep-mcp-client", version: "1" };

function modernMeta(): Record<string, unknown> {
  return {
    "io.modelcontextprotocol/protocolVersion": MODERN_PROTOCOL,
    "io.modelcontextprotocol/clientInfo": CLIENT_INFO,
    "io.modelcontextprotocol/clientCapabilities": {},
  };
}

function withHelpers(era: McpEra, request: McpClient["request"], close: McpClient["close"]): McpClient {
  return {
    era,
    request,
    close,
    async listTools() {
      const tools: McpToolInfo[] = [];
      let cursor: string | undefined;
      for (let page = 0; page < 100; page += 1) {
        const reply = await request("tools/list", cursor ? { cursor } : {});
        if (reply.error) throw new Error(`tools/list failed: ${reply.error.code} ${reply.error.message}`);
        tools.push(...((reply.result?.tools as McpToolInfo[] | undefined) ?? []));
        cursor = typeof reply.result?.nextCursor === "string" ? reply.result.nextCursor : undefined;
        if (!cursor) break;
      }
      return tools;
    },
    async callTool(name, args = {}) {
      const reply = await request("tools/call", { name, arguments: args });
      if (reply.error) throw new Error(`tools/call ${name} failed: ${reply.error.code} ${reply.error.message}`);
      return reply.result as unknown as McpToolResult;
    },
  };
}

export interface StdioMcpClient extends McpClient {
  /** Every stdout line the server wrote, verbatim. A conforming server writes only JSON-RPC here. */
  stdoutLines: string[];
  stderrText(): string;
  /** Send a notification (no id, no reply). */
  notify(method: string, params?: Record<string, unknown>): void;
  /** Send a request without waiting, for cancellation tests. Resolves to the reply, or undefined if none arrived before close. */
  send(method: string, params?: Record<string, unknown>): { id: number; reply: Promise<McpReply | undefined> };
  child: ChildProcess;
}

export async function connectStdio(
  command: string,
  args: string[],
  options: { env?: Record<string, string | undefined>; era?: McpEra } = {},
): Promise<StdioMcpClient> {
  const era = options.era ?? "modern";
  const child = spawn(command, args, { env: { ...process.env, ...options.env }, stdio: ["pipe", "pipe", "pipe"] });
  const stdoutLines: string[] = [];
  let stderr = "";
  let nextId = 1;
  const waiting = new Map<number, (reply: McpReply | undefined) => void>();
  child.stderr?.on("data", (chunk: Buffer) => { stderr += chunk.toString("utf8"); });
  const lines = createInterface({ input: child.stdout as NodeJS.ReadableStream, crlfDelay: Infinity });
  lines.on("line", (line) => {
    stdoutLines.push(line);
    let message: McpReply;
    try { message = JSON.parse(line) as McpReply; } catch { return; }
    if (typeof message.id === "number") {
      waiting.get(message.id)?.(message);
      waiting.delete(message.id);
    }
  });
  const closed = new Promise<void>((resolve) => {
    child.on("close", () => {
      for (const settle of waiting.values()) settle(undefined);
      waiting.clear();
      resolve();
    });
  });
  const write = (message: Record<string, unknown>): void => { child.stdin?.write(`${JSON.stringify(message)}\n`); };
  const paramsFor = (params: Record<string, unknown> = {}): Record<string, unknown> => (era === "modern" ? { ...params, _meta: modernMeta() } : params);
  const send: StdioMcpClient["send"] = (method, params) => {
    const id = nextId;
    nextId += 1;
    const reply = new Promise<McpReply | undefined>((resolve) => { waiting.set(id, resolve); });
    write({ jsonrpc: "2.0", id, method, params: paramsFor(params) });
    return { id, reply };
  };
  const request: McpClient["request"] = async (method, params) => {
    const reply = await send(method, params).reply;
    if (!reply) throw new Error(`server exited before answering ${method}. stderr: ${stderr.slice(-400)}`);
    return reply;
  };
  const close = async (): Promise<void> => {
    child.stdin?.end();
    const timer = setTimeout(() => child.kill("SIGKILL"), 3000);
    await closed;
    clearTimeout(timer);
  };
  if (era === "legacy") {
    const init = await request("initialize", { protocolVersion: LEGACY_PROTOCOL, capabilities: {}, clientInfo: CLIENT_INFO });
    if (init.error) throw new Error(`initialize failed: ${init.error.code} ${init.error.message}`);
    write({ jsonrpc: "2.0", method: "notifications/initialized" });
  }
  return {
    ...withHelpers(era, request, close),
    stdoutLines,
    stderrText: () => stderr,
    notify: (method, params) => write({ jsonrpc: "2.0", method, ...(params ? { params } : {}) }),
    send,
    child,
  };
}

export interface HttpMcpClient extends McpClient {
  /** The raw exchange, for tests of status codes and headers. */
  post(body: unknown, headers?: Record<string, string>): Promise<{ status: number; headers: Headers; json: unknown }>;
}

export async function connectHttp(url: string, options: { era?: McpEra; headers?: Record<string, string> } = {}): Promise<HttpMcpClient> {
  const era = options.era ?? "modern";
  let nextId = 1;
  const post: HttpMcpClient["post"] = async (body, headers = {}) => {
    const response = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...options.headers, ...headers },
      body: typeof body === "string" ? body : JSON.stringify(body),
    });
    const text = await response.text();
    let json: unknown;
    try { json = text ? JSON.parse(text) : undefined; } catch { json = text; }
    return { status: response.status, headers: response.headers, json };
  };
  const request: McpClient["request"] = async (method, params = {}) => {
    const id = nextId;
    nextId += 1;
    if (era === "legacy") {
      const sent = await post({ jsonrpc: "2.0", id, method, params }, method === "initialize" ? {} : { "mcp-protocol-version": LEGACY_PROTOCOL });
      return sent.json as McpReply;
    }
    const name = typeof params.name === "string" ? params.name : undefined;
    const sent = await post(
      { jsonrpc: "2.0", id, method, params: { ...params, _meta: modernMeta() } },
      { "mcp-protocol-version": MODERN_PROTOCOL, "mcp-method": method, ...(method === "tools/call" && name ? { "mcp-name": name } : {}) },
    );
    return sent.json as McpReply;
  };
  if (era === "legacy") {
    const init = await request("initialize", { protocolVersion: LEGACY_PROTOCOL, capabilities: {}, clientInfo: CLIENT_INFO });
    if (init.error) throw new Error(`initialize failed: ${init.error.code} ${init.error.message}`);
    await post({ jsonrpc: "2.0", method: "notifications/initialized" }, { "mcp-protocol-version": LEGACY_PROTOCOL });
  }
  return { ...withHelpers(era, request, async () => undefined), post };
}
