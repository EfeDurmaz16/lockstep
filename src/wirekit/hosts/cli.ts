/**
 * CLI host entry. A CLI cannot stay alive between calls, so this host is a small Node
 * program that speaks the protocol and spawns the CLI once per call: argv from the
 * binding, path values as positionals, query, header and cookie values through the
 * binding's flag names (always as --flag=value), the body as JSON through bodyFlag,
 * then the binding's callFlag for one call (--raw on a PR 7 kit; an older kit names none and
 * gets --json, which it prints one call's value under) and --json for a walk or a stream. Under --json a list command
 * prints its {data, next} page envelope (design-pr7 D4); --raw prints the value one call
 * returns, which is what a call is judged on. Exit 0 with JSON on stdout is the value; any other exit is an error
 * named exit:<code>, read from the CLI's one-line JSON error on stderr when it prints one.
 *
 * Environment: the CLI gets the host's start environment, then load.env, then the
 * recording server's URL in client.options.baseUrlEnv (or --base-url style flag in
 * client.options.baseUrlFlag) and a credential in client.options.credentialEnv. HOME
 * and XDG_CONFIG_HOME point into scratch so a stored profile on the machine is never read.
 */
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import type { CallArgs, OpBinding, TypedError } from "../protocol.js";
import { MAX_ITEMS, childEnv, hostFailure, jsonSafe, runHost, type CallReply, type CallRequest, type LoadRequest } from "./node-host.js";

type CliBinding = Extract<OpBinding, { kind: "cli" }>;

function argValue(name: string): string | undefined {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

const scratch = resolve(argValue("--scratch") ?? process.cwd());

let runner: { command: string; args: string[] } = { command: "", args: [] };
let env: Record<string, string | undefined> = {};
let baseUrlFlag: string | undefined;
let baseUrl = "";
let bindings: Record<string, OpBinding> = {};

/** A .js/.mjs/.cjs entry runs under this Node; anything else is executed directly. */
function cliRunner(entry: string): { command: string; args: string[] } {
  return /\.(mjs|cjs|js)$/.test(entry) ? { command: process.execPath, args: [entry] } : { command: entry, args: [] };
}

function credentialValue(credentials: Record<string, string>): string | undefined {
  return credentials.apiKey ?? credentials.token ?? credentials.api_key ?? Object.values(credentials)[0];
}

async function load(request: LoadRequest): Promise<{ operations: number; missing: string[] }> {
  const entry = resolve(request.entry);
  if (!existsSync(entry)) throw new Error(`no CLI at ${entry}`);
  const options = request.client?.options ?? {};
  const baseUrlEnv = typeof options.baseUrlEnv === "string" ? options.baseUrlEnv : undefined;
  baseUrlFlag = typeof options.baseUrlFlag === "string" ? options.baseUrlFlag : undefined;
  if (!baseUrlEnv && !baseUrlFlag) throw new Error("set client.options.baseUrlEnv (or baseUrlFlag) so the CLI calls the recording server");
  const credentialEnv = typeof options.credentialEnv === "string" ? options.credentialEnv : undefined;
  const credential = credentialValue(request.credentials);
  if (credential !== undefined && !credentialEnv) throw new Error("set client.options.credentialEnv: a CLI takes its credential from the environment");
  const home = join(scratch, "cli-home");
  mkdirSync(join(home, ".config"), { recursive: true });
  baseUrl = request.baseUrl;
  env = childEnv(request.env, {
    HOME: home,
    XDG_CONFIG_HOME: join(home, ".config"),
    ...(baseUrlEnv ? { [baseUrlEnv]: request.baseUrl } : {}),
    ...(credentialEnv && credential !== undefined ? { [credentialEnv]: credential } : {}),
  });
  runner = cliRunner(entry);
  const probe = spawnSync(runner.command, [...runner.args, "--version"], { env: env as NodeJS.ProcessEnv, cwd: scratch, encoding: "utf8", timeout: 30_000 });
  if (probe.error || probe.status !== 0) {
    throw new Error(`${entry} --version failed: ${probe.error?.message ?? `exit ${probe.status}`} ${(probe.stderr ?? "").trim().slice(0, 500)}`);
  }
  bindings = request.bindings;
  const missing = Object.entries(bindings).filter(([, binding]) => binding.kind !== "cli").map(([key]) => key);
  return { operations: Object.keys(bindings).length - missing.length, missing };
}

function flagPairs(flag: string, value: unknown): string[] {
  if (Array.isArray(value)) return value.flatMap((item) => flagPairs(flag, item));
  if (value === undefined) return [];
  const text = typeof value === "string" ? value : typeof value === "object" && value !== null ? JSON.stringify(value) : String(value);
  return [`${flag}=${text}`];
}

/** argv for one call, or the reason the call cannot be expressed (never a silent drop). */
function buildArgv(binding: CliBinding, args: CallArgs, request: CallRequest): string[] | string {
  const argv = [...binding.argv];
  const options = request.options ?? {};
  if (options.headers && Object.keys(options.headers).length) return "the CLI host has no per-call header option";
  if (options.maxRetries !== undefined) argv.push(`--max-retries=${options.maxRetries}`);
  if (options.timeoutMs !== undefined) argv.push(`--timeout=${options.timeoutMs / 1000}`);
  if (options.idempotencyKey !== undefined) argv.push(`--idempotency-key=${options.idempotencyKey}`);
  if (baseUrlFlag) argv.push(`${baseUrlFlag}=${baseUrl}`);
  const groups: Array<[string, Record<string, unknown>]> = [["query", args.query], ["header", args.headers], ["cookie", args.cookies]];
  for (const [group, values] of groups) {
    for (const [wire, value] of Object.entries(values)) {
      const flag = binding.flags[wire];
      if (!flag) return `${group} parameter ${wire} has no flag in the binding`;
      argv.push(...flagPairs(flag, value));
    }
  }
  for (const name of Object.keys(args.path)) {
    if (!binding.positionals.includes(name)) return `path parameter ${name} is not a positional in the binding`;
  }
  if (args.body !== undefined) {
    if (!binding.bodyFlag) return "the call has a body and the binding names no body flag";
    argv.push(`${binding.bodyFlag}=${JSON.stringify(args.body)}`);
  }
  if (request.mode === "iterate") argv.push(request.limit !== undefined ? `--limit=${request.limit}` : "--all");
  // The binding names the flag for one call's value; a kit from before PR 7 names none and prints it under --json.
  argv.push(request.mode === "call" ? binding.callFlag ?? "--json" : "--json");
  const positionals: string[] = [];
  for (const name of binding.positionals) {
    if (!(name in args.path)) return `missing path parameter ${name}`;
    positionals.push(String(args.path[name]));
  }
  if (positionals.some((value) => value.startsWith("-"))) argv.push("--");
  return [...argv, ...positionals];
}

function lastJsonLine(text: string): Record<string, unknown> | undefined {
  const lines = text.split("\n").map((line) => line.trim()).filter(Boolean).reverse();
  for (const line of lines) {
    try {
      const parsed = JSON.parse(line) as unknown;
      if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) return parsed as Record<string, unknown>;
    } catch {
      /* a text line */
    }
  }
  return undefined;
}

function exitError(code: number | null, signal: NodeJS.Signals | null, stderr: string): TypedError {
  const parsed = lastJsonLine(stderr);
  const message = typeof parsed?.error === "string" ? parsed.error : stderr.trim().slice(-500) || `exit ${code}`;
  return {
    className: signal ? `signal:${signal}` : `exit:${code}`,
    isSdkError: true,
    message,
    ...(typeof parsed?.status === "number" ? { status: parsed.status } : {}),
    ...(typeof parsed?.reason === "string" ? { code: parsed.reason } : {}),
    ...(typeof parsed?.request_id === "string" ? { requestId: parsed.request_id } : {}),
    ...(typeof parsed?.retryable === "boolean" ? { retryable: parsed.retryable } : {}),
  };
}

/** The CLI process of the call in flight. It dies with the host, so a killed host leaves no orphan. */
let current: ReturnType<typeof spawn> | undefined;
process.on("exit", () => {
  if (current && current.exitCode === null && current.signalCode === null) current.kill("SIGKILL");
});
process.on("SIGTERM", () => process.exit(143));

function run(argv: string[]): Promise<{ code: number | null; signal: NodeJS.Signals | null; stdout: string; stderr: string; spawnError?: string }> {
  return new Promise((done) => {
    const child = spawn(runner.command, [...runner.args, ...argv], { env: env as NodeJS.ProcessEnv, cwd: scratch, stdio: ["ignore", "pipe", "pipe"] });
    current = child;
    child.on("exit", () => {
      if (current === child) current = undefined;
    });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => (stdout += chunk));
    child.stderr.on("data", (chunk: string) => (stderr += chunk));
    child.on("error", (error) => done({ code: null, signal: null, stdout, stderr, spawnError: error.message }));
    child.on("close", (code, signal) => done({ code, signal, stdout, stderr }));
  });
}

async function call(request: CallRequest): Promise<CallReply> {
  const binding = bindings[request.opKey];
  if (!binding || binding.kind !== "cli") return { protocolError: { code: "unknown-op", message: `no CLI binding for ${request.opKey}` } };
  if (request.mode === "raw") return { protocolError: { code: "unsupported-mode", message: "a CLI has no raw response form" } };
  const argv = buildArgv(binding, request.args, request);
  if (typeof argv === "string") return { outcome: hostFailure(argv, "HostArgError") };
  const result = await run(argv);
  if (result.spawnError) return { outcome: hostFailure(`could not run the CLI: ${result.spawnError}`) };
  if (result.stderr) process.stderr.write(result.stderr.slice(-4000));
  if (result.code !== 0) return { outcome: { kind: "error", error: exitError(result.code, result.signal, result.stderr) } };
  const text = result.stdout.trim();
  let value: unknown = null;
  if (text) {
    try {
      value = JSON.parse(text) as unknown;
    } catch {
      return { outcome: { kind: "error", error: { className: "NonJsonOutput", isSdkError: true, message: `--json printed text that is not JSON: ${text.slice(0, 200)}` } } };
    }
  }
  const cap = Math.min(request.limit ?? MAX_ITEMS, MAX_ITEMS);
  if (request.mode === "iterate") {
    const rows = Array.isArray(value) ? value : Array.isArray((value as { data?: unknown } | null)?.data) ? (value as { data: unknown[] }).data : undefined;
    if (!rows) return { outcome: { kind: "error", error: { className: "UnexpectedOutput", isSdkError: true, message: "an iterated list printed neither an array nor {data: [...]}" } } };
    return { outcome: { kind: "value", value: jsonSafe(value), items: rows.slice(0, cap) } };
  }
  if (request.mode === "stream") {
    const chunks = Array.isArray(value) ? value : [value];
    return { outcome: { kind: "value", value: null, chunks: chunks.slice(0, cap) } };
  }
  return { outcome: { kind: "value", value } };
}

runHost({ language: "cli", host: "wirekit-cli/1", modes: ["call", "iterate", "stream"], load, call });
