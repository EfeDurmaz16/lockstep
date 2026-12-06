/**
 * MCP host entry. Keeps one stdio JSON-RPC session to the MCP server open through
 * src/mcp-client.ts and answers calls through it.
 *
 * - `mode: "tool"` calls tools/call on the named tool. Path, query, header and cookie
 *   values go in as top-level arguments by wire name and the body as `body`, the shape
 *   a Lockstep kit's tools take. Two values with one name are refused, never merged.
 * - `mode: "code"` calls the server's execute tool (client.options.executeTool, default
 *   "execute") with a one-line program: client[...call](path values in order, body, query,
 *   headers, cookies), each present one only, the generated TypeScript argument order.
 * - Only CallMode "call" exists here; iterate, stream and raw are unsupported-mode.
 *
 * The server's environment is the host's start environment, then load.env, then the
 * recording server's URL in client.options.baseUrlEnv and a credential in
 * client.options.credentialEnv. A load replaces the server process, so a changed env
 * reaches it. A server that exits is started again on the next call.
 */
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { connectStdio, type McpEra, type StdioMcpClient } from "../../mcp-client.js";
import type { CallArgs, OpBinding, Outcome, TypedError } from "../protocol.js";
import { childEnv, hostFailure, jsonSafe, runHost, type CallReply, type CallRequest, type LoadRequest } from "./node-host.js";

interface Launch {
  command: string;
  args: string[];
  env: Record<string, string | undefined>;
  era: McpEra;
}

let launch: Launch | undefined;
let session: StdioMcpClient | undefined;
let exited = false;
let executeTool = "execute";
let bindings: Record<string, OpBinding> = {};
let missing = new Set<string>();

function credentialValue(credentials: Record<string, string>): string | undefined {
  return credentials.apiKey ?? credentials.token ?? credentials.api_key ?? Object.values(credentials)[0];
}

async function stop(): Promise<void> {
  const current = session;
  session = undefined;
  if (current) {
    process.stderr.write(current.stderrText().slice(-4000));
    await current.close().catch(() => undefined);
  }
}

async function start(): Promise<StdioMcpClient> {
  if (!launch) throw new Error("no MCP server was loaded");
  exited = false;
  const started = await connectStdio(launch.command, launch.args, { env: launch.env, era: launch.era });
  started.child.on("exit", () => {
    if (session === started) exited = true;
  });
  session = started;
  return started;
}

async function load(request: LoadRequest): Promise<{ operations: number; missing: string[] }> {
  await stop();
  const entry = resolve(request.entry);
  if (!existsSync(entry)) throw new Error(`no MCP server at ${entry}`);
  const options = request.client?.options ?? {};
  const baseUrlEnv = typeof options.baseUrlEnv === "string" ? options.baseUrlEnv : undefined;
  if (!baseUrlEnv) throw new Error("set client.options.baseUrlEnv so the MCP server calls the recording server");
  const credentialEnv = typeof options.credentialEnv === "string" ? options.credentialEnv : undefined;
  const credential = credentialValue(request.credentials);
  if (credential !== undefined && !credentialEnv) throw new Error("set client.options.credentialEnv: an MCP server takes its credential from the environment");
  executeTool = typeof options.executeTool === "string" ? options.executeTool : "execute";
  const extraArgs = Array.isArray(options.args) ? options.args.map(String) : [];
  const base = /\.(mjs|cjs|js)$/.test(entry) ? { command: process.execPath, args: [entry] } : { command: entry, args: [] };
  launch = {
    command: base.command,
    args: [...base.args, ...extraArgs],
    env: childEnv(request.env, { [baseUrlEnv]: request.baseUrl, ...(credentialEnv && credential !== undefined ? { [credentialEnv]: credential } : {}) }),
    era: options.era === "legacy" ? "legacy" : "modern",
  };
  const current = await start();
  const tools = new Set((await current.listTools()).map((tool) => tool.name));
  bindings = request.bindings;
  missing = new Set(
    Object.entries(bindings)
      .filter(([, binding]) => binding.kind !== "mcp" || (binding.mode === "tool" ? !tools.has(binding.tool) : !tools.has(executeTool)))
      .map(([key]) => key),
  );
  return { operations: Object.keys(bindings).length - missing.size, missing: [...missing] };
}

/** Top-level tool arguments, or the reason they cannot be built. */
function toolArguments(args: CallArgs): Record<string, unknown> | string {
  const out: Record<string, unknown> = {};
  const groups: Array<[string, Record<string, unknown>]> = [["path", args.path], ["query", args.query], ["header", args.headers], ["cookie", args.cookies]];
  for (const [group, values] of groups) {
    for (const [name, value] of Object.entries(values)) {
      if (name in out) return `${group} parameter ${name} has the name of another argument`;
      out[name] = value;
    }
  }
  if (args.body !== undefined) {
    if ("body" in out) return "a parameter named body collides with the request body";
    out.body = args.body;
  }
  return out;
}

function program(call: string[], args: CallArgs): string {
  const values: unknown[] = [...Object.values(args.path)];
  if (args.body !== undefined) values.push(args.body);
  if (Object.keys(args.query).length) values.push(args.query);
  if (Object.keys(args.headers).length) values.push(args.headers);
  if (Object.keys(args.cookies).length) values.push(args.cookies);
  const target = `client${call.map((part) => `[${JSON.stringify(part)}]`).join("")}`;
  return `async () => ${target}(${values.map((value) => JSON.stringify(value)).join(", ")})`;
}

function parseText(result: { content?: Array<{ type: string; text?: string }> }): unknown {
  const text = result.content?.find((part) => part.type === "text")?.text;
  if (text === undefined) return undefined;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return text;
  }
}

function toolError(payload: unknown): TypedError {
  const record = (typeof payload === "object" && payload !== null ? payload : {}) as Record<string, unknown>;
  const inner = (typeof record.error === "object" && record.error !== null ? record.error : record) as Record<string, unknown>;
  const message = typeof inner.message === "string" ? inner.message : typeof record.error === "string" ? record.error : JSON.stringify(payload);
  const status = typeof inner.status === "number" ? inner.status : undefined;
  const requestId = typeof inner.request_id === "string" ? inner.request_id : typeof inner.requestId === "string" ? inner.requestId : undefined;
  // A Lockstep kit's server puts the API's own code under `code` and its classification (not_found, rate_limited)
  // under `reason`; with no API code the reason is the code, as the CLI host reads it from the CLI's error line.
  const code = typeof inner.code === "string" ? inner.code : typeof inner.type === "string" ? inner.type : typeof inner.reason === "string" ? inner.reason : undefined;
  return {
    className: "ToolError",
    isSdkError: true,
    message,
    ...(status !== undefined ? { status } : {}),
    ...(code !== undefined ? { code } : {}),
    ...(requestId !== undefined ? { requestId } : {}),
    ...(typeof inner.retryable === "boolean" ? { retryable: inner.retryable } : {}),
  };
}

async function call(request: CallRequest): Promise<CallReply> {
  const binding = bindings[request.opKey];
  if (!binding || binding.kind !== "mcp" || missing.has(request.opKey)) return { protocolError: { code: "unknown-op", message: `no resolved MCP binding for ${request.opKey}` } };
  if (request.mode !== "call") return { protocolError: { code: "unsupported-mode", message: `an MCP tool call has no ${request.mode} mode` } };
  if (request.options && Object.keys(request.options).length) return { outcome: hostFailure("the MCP host has no per-call options", "HostArgError") };
  let name: string;
  let toolArgs: Record<string, unknown>;
  if (binding.mode === "tool") {
    const built = toolArguments(request.args);
    if (typeof built === "string") return { outcome: hostFailure(built, "HostArgError") };
    name = binding.tool;
    toolArgs = built;
  } else {
    name = executeTool;
    toolArgs = { code: program(binding.call, request.args) };
  }
  const current = !session || exited ? await start() : session;
  let reply;
  try {
    reply = await current.request("tools/call", { name, arguments: toolArgs });
  } catch (error) {
    exited = true;
    return { outcome: { kind: "error", error: { className: "ServerExited", isSdkError: true, message: `${error instanceof Error ? error.message : String(error)}` } } };
  }
  if (reply.error) {
    return { outcome: { kind: "error", error: { className: "JsonRpcError", isSdkError: true, message: reply.error.message, code: String(reply.error.code) } } };
  }
  const result = (reply.result ?? {}) as { content?: Array<{ type: string; text?: string }>; structuredContent?: Record<string, unknown>; isError?: boolean };
  if (result.isError) return { outcome: { kind: "error", error: toolError(result.structuredContent ?? parseText(result)) } };
  const structured = result.structuredContent;
  // mcp-envelope: a client before structuredContent reads the same envelope from the text part.
  const envelope = structured ?? parseText(result);
  const value = envelope !== null && typeof envelope === "object" && !Array.isArray(envelope) && "result" in envelope ? (envelope as { result: unknown }).result : envelope ?? null;
  const outcome: Outcome = { kind: "value", value: jsonSafe(value) };
  return { outcome };
}

runHost({ language: "mcp", host: "wirekit-mcp/1", modes: ["call"], load, call, close: stop });
