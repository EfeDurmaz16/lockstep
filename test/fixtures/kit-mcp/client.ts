// A raw MCP client over stdio for the kit-mcp tests: any protocol revision, any client capabilities, and an answer
// for the requests the server sends back (elicitation on 2025-era revisions). src/mcp-client.ts speaks only
// 2025-11-25 and 2026-07-28 with empty capabilities, which these tests need to vary.
import { spawn, type ChildProcess } from "node:child_process";
import { createInterface } from "node:readline";

export const MODERN = "2026-07-28";

export interface Reply {
  id?: number;
  result?: Record<string, unknown>;
  error?: { code: number; message: string; data?: unknown };
}

export interface KitClientOptions {
  /** The revision: "2026-07-28" sends a per-request envelope, any other runs initialize first. */
  version: string;
  capabilities?: Record<string, unknown>;
  env?: Record<string, string>;
  args?: readonly string[];
  /** The answer to a request the server sends (elicitation/create, sampling/createMessage). */
  answer?(method: string, params: Record<string, unknown>): Record<string, unknown>;
}

export interface KitClient {
  request(method: string, params?: Record<string, unknown>): Promise<Reply>;
  /** Requests the server sent to the client, in order. */
  serverRequests: Array<{ method: string; params: Record<string, unknown> }>;
  notifications: Array<{ method: string; params?: Record<string, unknown> }>;
  stderr(): string;
  close(): Promise<void>;
  child: ChildProcess;
}

const CLIENT_INFO = { name: "kit-mcp-test", version: "1" };

export async function startKit(bin: string, options: KitClientOptions): Promise<KitClient> {
  const child = spawn(process.execPath, [bin, ...(options.args ?? [])], { env: { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "", ...options.env }, stdio: ["pipe", "pipe", "pipe"] });
  let stderr = "";
  child.stderr?.on("data", (chunk: Buffer) => {
    stderr += chunk.toString("utf8");
  });
  const waiting = new Map<number, (reply: Reply | undefined) => void>();
  const serverRequests: KitClient["serverRequests"] = [];
  const notifications: KitClient["notifications"] = [];
  const write = (message: Record<string, unknown>): void => {
    child.stdin?.write(`${JSON.stringify(message)}\n`);
  };
  createInterface({ input: child.stdout as NodeJS.ReadableStream, crlfDelay: Infinity }).on("line", (line) => {
    let message: Record<string, unknown>;
    try {
      message = JSON.parse(line) as Record<string, unknown>;
    } catch {
      return;
    }
    if (typeof message.method === "string") {
      const params = (message.params ?? {}) as Record<string, unknown>;
      if (message.id === undefined) {
        notifications.push({ method: message.method, params });
        return;
      }
      serverRequests.push({ method: message.method, params });
      const result = options.answer?.(message.method, params);
      write(result ? { jsonrpc: "2.0", id: message.id, result } : { jsonrpc: "2.0", id: message.id, error: { code: -32601, message: "not handled by the test client" } });
      return;
    }
    if (typeof message.id === "number") {
      waiting.get(message.id)?.(message as Reply);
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
  let nextId = 1;
  const modern = options.version === MODERN;
  const request = async (method: string, params: Record<string, unknown> = {}): Promise<Reply> => {
    const id = nextId++;
    const reply = new Promise<Reply | undefined>((resolve) => waiting.set(id, resolve));
    const envelope = modern
      ? {
          _meta: {
            "io.modelcontextprotocol/protocolVersion": MODERN,
            "io.modelcontextprotocol/clientInfo": CLIENT_INFO,
            "io.modelcontextprotocol/clientCapabilities": options.capabilities ?? {},
            ...((params._meta as Record<string, unknown> | undefined) ?? {}),
          },
        }
      : {};
    write({ jsonrpc: "2.0", id, method, params: { ...params, ...envelope } });
    const got = await reply;
    if (!got) throw new Error(`the server exited before answering ${method}: ${stderr.slice(-600)}`);
    return got;
  };
  if (!modern) {
    const init = await request("initialize", { protocolVersion: options.version, capabilities: options.capabilities ?? {}, clientInfo: CLIENT_INFO });
    if (init.error) throw new Error(`initialize failed: ${init.error.message}`);
    write({ jsonrpc: "2.0", method: "notifications/initialized" });
  }
  return {
    request,
    serverRequests,
    notifications,
    stderr: () => stderr,
    child,
    async close() {
      child.stdin?.end();
      const timer = setTimeout(() => child.kill("SIGKILL"), 3000);
      await closed;
      clearTimeout(timer);
    },
  };
}

/** The tools of a list, every page. */
export async function listAll(client: KitClient): Promise<Array<Record<string, unknown>>> {
  const tools: Array<Record<string, unknown>> = [];
  let cursor: string | undefined;
  for (let page = 0; page < 200; page += 1) {
    const reply = await client.request("tools/list", cursor ? { cursor } : {});
    if (reply.error) throw new Error(`tools/list failed: ${reply.error.message}`);
    tools.push(...((reply.result?.tools as Array<Record<string, unknown>> | undefined) ?? []));
    cursor = typeof reply.result?.nextCursor === "string" ? reply.result.nextCursor : undefined;
    if (!cursor) break;
  }
  return tools;
}

/** The text of a tool result's first content block. */
export function textOf(reply: Reply): string {
  const content = reply.result?.content as Array<{ text?: string }> | undefined;
  return content?.[0]?.text ?? "";
}
