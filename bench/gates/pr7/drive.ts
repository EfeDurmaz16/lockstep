// How the PR 7 scorers drive a kit: the kernel recording server (HTTP is the oracle, real sockets),
// the kit's CLI launcher as a child process, its MCP launcher over stdio through the kernel MCP client,
// and a pseudo-terminal through script(1). Every child gets bench's allowlisted environment, a HOME and
// config dir in scratch, the recording server's URL in the kit's base URL variable and a fake credential.
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { connectStdio, type McpEra, type McpReply, type StdioMcpClient } from "../../../src/mcp-client.js";
import { startRecordingServer, type Exchange, type RecordingServer, type Respond, type Responder } from "../../../src/wirekit/index.js";
import { allowlistedEnv, runProcess, type ProcResult } from "../../core/proc.js";
import type { IdentityView } from "./kit.js";

/** The credential every kit child gets: a fake that never reaches a real API. */
export const BENCH_TOKEN = "bench-gate-token-not-real";

export async function withServer<T>(work: (server: RecordingServer) => Promise<T>, options: { responder?: Responder; fallback?: Respond } = {}): Promise<T> {
  const server = await startRecordingServer(options.responder ? { responder: options.responder } : {});
  if (options.fallback) server.load({ steps: [], fallback: options.fallback });
  try {
    return await work(server);
  } finally {
    await server.close();
  }
}

/**
 * Runs the items through count workers, each on its own recording server (the windows of one server
 * are sequential, so parallel calls need one server each). setup makes a worker's state once.
 */
export async function inWorkers<T, S>(
  items: readonly T[],
  count: number,
  hooks: {
    options?: (server: () => RecordingServer | undefined) => { responder?: Responder; fallback?: Respond };
    setup: (server: RecordingServer, worker: number) => Promise<S>;
    work: (state: S, server: RecordingServer, item: T, index: number) => Promise<void>;
    teardown?: (state: S) => Promise<void>;
  },
): Promise<void> {
  let next = 0;
  const workers = Array.from({ length: Math.max(1, Math.min(count, items.length)) }, (_, worker) => {
    let current: RecordingServer | undefined;
    return withServer(async (server) => {
      current = server;
      const state = await hooks.setup(server, worker);
      try {
        while (next < items.length) {
          const index = next;
          next += 1;
          await hooks.work(state, server, items[index]!, index);
        }
      } finally {
        await hooks.teardown?.(state);
      }
    }, hooks.options?.(() => current) ?? {});
  });
  await Promise.all(workers);
}

/** Runs work inside a window of the server and returns what it caused on the wire. */
export async function windowed<T>(server: RecordingServer, id: string, work: () => Promise<T>): Promise<{ value: T; wire: Exchange[] }> {
  server.openWindow(id);
  let outcome: { ok: true; value: T } | { ok: false; error: unknown };
  try {
    outcome = { ok: true, value: await work() };
  } catch (error) {
    outcome = { ok: false, error };
  }
  // The window is closed even when work threw, or the next window could not open.
  const wire = await server.closeWindow({ maxWaitMs: 2000 });
  if (!outcome.ok) throw outcome.error;
  return { value: outcome.value, wire };
}

/** The variables a kit child gets on top of bench's allowlist. */
export function kitEnv(identity: IdentityView, baseUrl: string, scratch: string, extra: Record<string, string> = {}): Record<string, string> {
  const home = join(scratch, "home");
  const config = join(scratch, "config");
  const tmp = join(scratch, "tmp");
  for (const dir of [home, config, tmp]) mkdirSync(dir, { recursive: true });
  const env: Record<string, string> = { HOME: home, XDG_CONFIG_HOME: config, APPDATA: config, TMPDIR: tmp, NO_COLOR: "1" };
  if (identity.baseUrlEnv) env[identity.baseUrlEnv] = baseUrl;
  if (identity.credentialEnv) env[identity.credentialEnv] = BENCH_TOKEN;
  for (const name of Object.values(identity.extraCredentialEnv ?? {})) env[name] = BENCH_TOKEN;
  if (identity.auth?.fallback?.env) env[identity.auth.fallback.env] = BENCH_TOKEN;
  return { ...env, ...extra };
}

/** One run of a kit's CLI launcher: stdin is a pipe, so the CLI is never on a terminal. */
export function runKitCli(bin: string, argv: readonly string[], env: Record<string, string>, options: { cwd?: string; timeoutMs?: number; stdin?: string } = {}): Promise<ProcResult> {
  return runProcess(process.execPath, [bin, ...argv], { env, timeoutMs: options.timeoutMs ?? 30_000, ...(options.cwd ? { cwd: options.cwd } : {}), stdin: options.stdin ?? "" });
}

/** The environment connectStdio passes: only the allowlist and env, every other parent variable unset. */
function stdioEnv(env: Record<string, string>): Record<string, string | undefined> {
  const out: Record<string, string | undefined> = {};
  for (const name of Object.keys(process.env)) out[name] = undefined;
  return { ...out, ...allowlistedEnv(env) };
}

export async function withTimeout<T>(promise: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([promise, new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new Error(`${what} did not answer within ${ms} ms`)), ms)))]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export interface McpSession {
  client: StdioMcpClient;
  request(method: string, params?: Record<string, unknown>, timeoutMs?: number): Promise<McpReply>;
  close(): Promise<void>;
}

/** The kit's MCP launcher over stdio, in one protocol era. Throws with the server's stderr tail when it does not start. */
export async function openMcp(bin: string, flags: readonly string[], env: Record<string, string>, era: McpEra = "legacy", timeoutMs = 30_000): Promise<McpSession> {
  const client = await withTimeout(connectStdio(process.execPath, [bin, ...flags], { env: stdioEnv(env), era }), timeoutMs, `the MCP server ${bin}`);
  return {
    client,
    request: (method, params, ms = timeoutMs) => withTimeout(client.request(method, params), ms, `${method} on ${bin}`),
    close: () => client.close(),
  };
}

/** Every tool of tools/list, following nextCursor. */
export async function listTools(session: McpSession): Promise<Array<Record<string, unknown>>> {
  const tools: Array<Record<string, unknown>> = [];
  let cursor: string | undefined;
  for (let page = 0; page < 200; page += 1) {
    const reply = await session.request("tools/list", cursor ? { cursor } : {});
    if (reply.error) throw new Error(`tools/list failed: ${reply.error.code} ${reply.error.message}`);
    tools.push(...((reply.result?.tools as Array<Record<string, unknown>> | undefined) ?? []));
    cursor = typeof reply.result?.nextCursor === "string" ? reply.result.nextCursor : undefined;
    if (!cursor) break;
  }
  return tools;
}

/** A free loopback port: the one bench/criteria/mcp already uses. */
export { freePort } from "../../criteria/mcp/support.js";

/**
 * argv that runs a command on a pseudo-terminal through script(1); undefined when script is not installed.
 * script reads its own stdin as the terminal's input, and macOS script refuses a pipe there, so the shell
 * hands it /dev/null.
 */
export function onPty(command: string, args: readonly string[]): { command: string; args: string[] } | undefined {
  const script = ["/usr/bin/script", "/bin/script"].find((path) => existsSync(path));
  if (!script) return undefined;
  const quote = (word: string): string => `'${word.replace(/'/g, "'\\''")}'`;
  const inner = [command, ...args].map(quote).join(" ");
  const line = process.platform === "darwin" ? `exec ${quote(script)} -q /dev/null ${inner} < /dev/null` : `exec ${quote(script)} -qec ${quote(inner)} /dev/null < /dev/null`;
  return { command: "/bin/sh", args: ["-c", line] };
}

/** The text of a tool result for a reader: content text plus structuredContent, as one string. */
export function resultText(result: Record<string, unknown> | undefined): string {
  if (!result) return "";
  const content = Array.isArray(result.content) ? (result.content as Array<{ text?: unknown }>).map((item) => (typeof item.text === "string" ? item.text : "")).join("\n") : "";
  return `${content}\n${result.structuredContent ? JSON.stringify(result.structuredContent) : ""}\n${result._meta ? JSON.stringify(result._meta) : ""}`;
}
