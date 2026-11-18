// Helpers shared by the CLI criteria: run the subject's real CLI binary as a child process against the
// recording server (piped, under a pseudo-terminal through script(1), or with a signal mid-request),
// collect exit code, stdout, stderr and every request it caused, and build argv from a manifest
// binding. Nothing here names an operation; criteria pass roles and bindings.
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { CallArgs, Exchange, OpBinding, Script } from "../../../src/wirekit/index.js";
import type { OwnedRunContext } from "../../core/context.js";
import type { RunContext } from "../../core/criterion.js";
import { allowlistedEnv } from "../../core/proc.js";
import type { Subject } from "../../core/types.js";

export type CliBinding = Extract<OpBinding, { kind: "cli" }>;

export const CANARY = "bench-canary-cli-0";

export interface CliTarget {
  /** argv[0] and the args before the CLI's own (node and the entry for a JS CLI). */
  command: string;
  prefix: string[];
  bin: string;
  baseUrlEnv?: string;
  credentialEnv?: string;
}

/** How to start the subject's CLI, from its load spec (entry plus env names). */
export function cliTarget(ctx: RunContext): CliTarget | undefined {
  let spec;
  try {
    spec = (ctx as OwnedRunContext).loadSpec("cli");
  } catch {
    return undefined;
  }
  const options = (spec.client?.options ?? {}) as Record<string, unknown>;
  const entry = spec.entry;
  const js = /\.(c|m)?js$/.test(entry);
  return {
    command: js ? process.execPath : entry,
    prefix: js ? [entry] : [],
    bin: ctx.subject.manifest?.packages.cli?.bin ?? entry.split("/").pop()!.replace(/\.(c|m)?js$/, ""),
    ...(typeof options.baseUrlEnv === "string" ? { baseUrlEnv: options.baseUrlEnv } : {}),
    ...(typeof options.credentialEnv === "string" ? { credentialEnv: options.credentialEnv } : {}),
  };
}

export function hasCli(subject: Subject): boolean {
  return Boolean(subject.manifest?.packages.cli || subject.hosts?.cli);
}

export interface CliRunOptions {
  script?: Script;
  /** Extra env on top of the allowlist; undefined removes a name. */
  env?: Record<string, string | undefined>;
  stdin?: string;
  timeoutMs?: number;
  /** The credential env value; null leaves it unset. Default CANARY. */
  credential?: string | null;
  /** The base URL env value; null leaves it unset. Default the recording server. */
  baseUrl?: string | null;
  /** HOME (and XDG_CONFIG_HOME under it). Default: a fresh dir per run. */
  home?: string;
  /** Run under a pseudo-terminal (script(1)); stdin is typed into it. */
  tty?: boolean;
  /** Send this signal to the CLI after this many ms. */
  signal?: { name: NodeJS.Signals; afterMs: number };
  /** Close the CLI's stdout after its first full line (the reader went away, like `| head -1`). */
  closeAfterFirstLine?: boolean;
}

export interface CliRun {
  exit: number | null;
  signal: NodeJS.Signals | null;
  stdout: string;
  stderr: string;
  ms: number;
  timedOut: boolean;
  wire: Exchange[];
  /** The command line, for evidence (no secrets: the canary only). */
  line: string;
  /** ms from spawn to the first stdout byte, when there was one. */
  firstStdoutMs?: number;
}

let homes = 0;

/** A fresh HOME for a run (or a shared one a criterion passes to several runs). */
export function freshHome(ctx: RunContext): string {
  const home = join(ctx.scratch, `home-${(homes += 1)}`);
  mkdirSync(join(home, ".config"), { recursive: true });
  return home;
}

/**
 * A pseudo-terminal runner: python3's pty module spawns the CLI on a terminal (stdin, stdout and
 * stderr are all the tty), types the given input after a short delay, copies what the terminal
 * shows to stdout, and writes {"exit": n} as its last stderr line. script(1) is not used because the
 * BSD one refuses a non-terminal stdin.
 */
const PTY_SOURCE = `import json, os, pty, select, sys, time
cmd = json.loads(sys.argv[1])
data = sys.argv[2].encode()
delay = float(sys.argv[3])
pid, fd = pty.fork()
if pid == 0:
    os.execvp(cmd[0], cmd)
out = sys.stdout.buffer
start = time.time()
sent = not data
while True:
    if not sent and time.time() - start >= delay:
        os.write(fd, data)
        sent = True
    ready, _, _ = select.select([fd], [], [], 0.05)
    if fd in ready:
        try:
            chunk = os.read(fd, 65536)
        except OSError:
            break
        if not chunk:
            break
        out.write(chunk)
        out.flush()
_, status = os.waitpid(pid, 0)
code = os.waitstatus_to_exitcode(status) if hasattr(os, "waitstatus_to_exitcode") else (os.WEXITSTATUS(status) if os.WIFEXITED(status) else 128 + os.WTERMSIG(status))
sys.stderr.write(json.dumps({"exit": code}) + "\\n")
`;

let ptyOk: boolean | undefined;
/** python3 with a working pty module is on PATH. */
export function ttyRunner(): boolean {
  if (ptyOk === undefined) ptyOk = spawnSync("python3", ["-I", "-c", "import pty"], { encoding: "utf8" }).status === 0;
  return ptyOk;
}

let windows = 0;

/** Run the CLI once against the recording server; every request it sends is in `wire`. */
export async function runCli(ctx: RunContext, argv: readonly string[], options: CliRunOptions = {}): Promise<CliRun> {
  const target = cliTarget(ctx);
  if (!target) throw new Error("the subject has no CLI load spec");
  const server = await ctx.server();
  server.load(options.script ?? { steps: [] });
  const home = options.home ?? freshHome(ctx);
  mkdirSync(join(home, ".config"), { recursive: true });
  const env: Record<string, string | undefined> = {
    HOME: home,
    XDG_CONFIG_HOME: join(home, ".config"),
    APPDATA: join(home, "AppData"),
    ...(target.baseUrlEnv ? { [target.baseUrlEnv]: options.baseUrl === null ? undefined : (options.baseUrl ?? server.url) } : {}),
    ...(target.credentialEnv ? { [target.credentialEnv]: options.credential === null ? undefined : (options.credential ?? CANARY) } : {}),
    ...(options.env ?? {}),
  };
  let command = target.command;
  let args = [...target.prefix, ...argv];
  if (options.tty) {
    if (!ttyRunner()) throw new Error("no python3 with a pty module for a pseudo-terminal run");
    args = ["-I", "-c", PTY_SOURCE, JSON.stringify([command, ...args]), options.stdin ?? "", "0.5"];
    command = "python3";
  }
  const id = `cli-${(windows += 1)}`;
  server.openWindow(id);
  const started = performance.now();
  let firstStdoutMs: number | undefined;
  const result = await new Promise<Omit<CliRun, "wire" | "line">>((resolvePromise) => {
    const child = spawn(command, args, { cwd: home, env: allowlistedEnv(env), detached: true, stdio: ["pipe", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      firstStdoutMs ??= performance.now() - started;
      if (stdout.length < 16 * 1024 * 1024) stdout += chunk;
      if (options.closeAfterFirstLine && stdout.includes("\n")) child.stdout.destroy();
    });
    child.stderr.on("data", (chunk: string) => {
      if (stderr.length < 16 * 1024 * 1024) stderr += chunk;
    });
    const killGroup = (): void => {
      try {
        if (child.pid) process.kill(-child.pid, "SIGKILL");
      } catch {
        /* gone */
      }
    };
    const timer = setTimeout(() => {
      timedOut = true;
      killGroup();
    }, options.timeoutMs ?? 30_000);
    const signalTimer = options.signal
      ? setTimeout(() => {
          try {
            if (child.pid) process.kill(child.pid, options.signal!.name);
          } catch {
            /* gone */
          }
        }, options.signal.afterMs)
      : undefined;
    child.on("error", (error) => {
      clearTimeout(timer);
      if (signalTimer) clearTimeout(signalTimer);
      resolvePromise({ exit: null, signal: null, stdout, stderr: `${stderr}${error.message}\n`, ms: performance.now() - started, timedOut });
    });
    child.on("close", (exit, signal) => {
      clearTimeout(timer);
      if (signalTimer) clearTimeout(signalTimer);
      killGroup();
      resolvePromise({ exit, signal, stdout, stderr, ms: performance.now() - started, timedOut });
    });
    if (options.stdin !== undefined && !options.tty) child.stdin.end(options.stdin);
    else child.stdin.end();
  });
  if (options.tty) {
    // The pty runner reports the CLI's own exit code on its last stderr line.
    const lines = result.stderr.trimEnd().split("\n");
    const last = lines.pop() ?? "";
    try {
      const parsed = JSON.parse(last) as { exit?: number };
      if (typeof parsed.exit === "number") {
        result.exit = parsed.exit;
        result.stderr = lines.join("\n");
      }
    } catch {
      /* the runner itself failed; keep its exit */
    }
  }
  const wire = await server.closeWindow({ maxWaitMs: 2_000 });
  return { ...result, wire, line: [target.bin, ...argv].join(" "), ...(firstStdoutMs !== undefined ? { firstStdoutMs } : {}) };
}

/** The manifest's CLI binding for an operation key. */
export function cliBindingFor(subject: Subject, opKey: string): CliBinding | undefined {
  return subject.manifest?.operations.find((row) => row.key === opKey)?.cli;
}

/** kebab-case of a wire name: customer_id gives customer-id, perPage gives per-page. */
export function kebab(name: string): string {
  return name
    .replace(/([a-z0-9])([A-Z])/g, "$1-$2")
    .replace(/[^A-Za-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .toLowerCase();
}

/** argv for a call: the binding's words, path values as positionals, query flags, the body through bodyFlag. */
export function argvFor(binding: CliBinding, args: Partial<CallArgs>, options: { bodyAs?: "flag" | "none" } = {}): string[] {
  const out = [...binding.argv];
  for (const name of binding.positionals) out.push(String(args.path?.[name] ?? `${name}_1`));
  for (const [wire, value] of Object.entries(args.query ?? {})) {
    const flag = binding.flags[wire];
    if (flag && value !== undefined) out.push(flag, String(value));
  }
  if (args.body !== undefined && options.bodyAs !== "none" && binding.bodyFlag) out.push(binding.bodyFlag, JSON.stringify(args.body));
  return out;
}

/** Every JSON document a stream of text holds, one per line, or the whole text as one. */
export function jsonDocuments(text: string): unknown[] {
  const trimmed = text.trim();
  if (!trimmed) return [];
  try {
    return [JSON.parse(trimmed)];
  } catch {
    const out: unknown[] = [];
    for (const line of trimmed.split("\n")) {
      try {
        out.push(JSON.parse(line));
      } catch {
        return out.length ? out : [];
      }
    }
    return out;
  }
}

/** The rows of a list output: a bare array, or the array under data, items or results. */
export function rowsOf(value: unknown): unknown[] | undefined {
  if (Array.isArray(value)) return value;
  if (value && typeof value === "object") {
    for (const key of ["data", "items", "results"]) {
      const inner = (value as Record<string, unknown>)[key];
      if (Array.isArray(inner)) return inner;
    }
  }
  return undefined;
}

/** The single-line JSON error a CLI wrote to stderr under --json, when it wrote one. */
export function jsonError(stderr: string): Record<string, unknown> | undefined {
  for (const line of stderr.trim().split("\n").reverse()) {
    try {
      const value = JSON.parse(line) as unknown;
      if (value && typeof value === "object" && !Array.isArray(value)) return value as Record<string, unknown>;
    } catch {
      /* not JSON */
    }
  }
  return undefined;
}

/** ANSI escape sequences present. */
export function hasAnsi(text: string): boolean {
  // eslint-disable-next-line no-control-regex
  return /\u001b\[/.test(text);
}

export function stripAnsi(text: string): string {
  // eslint-disable-next-line no-control-regex
  return text.replace(/\u001b\[[0-9;?]*[A-Za-z]/g, "").replace(/\r/g, "");
}

/** The product word the CLI should be named after: the API name's first word. */
export function productWord(subject: Subject): string | undefined {
  return subject.manifest?.api.name?.split(/[^A-Za-z0-9]+/).find(Boolean)?.toLowerCase();
}

export const GENERATOR_NAMES = ["lockstep", "stainless", "speakeasy", "fern", "openapi-generator", "openapigenerator", "swagger", "autorest", "kiota"];

export interface CommandTree {
  commands: Array<{ name: string; flags?: Array<{ name: string; type?: string; enum?: unknown[] }>; args?: unknown[]; aliases?: string[]; examples?: unknown[] }>;
  [key: string]: unknown;
}

/** `help --all --json`, parsed, or undefined when the CLI has no machine-readable help. */
export async function commandTree(ctx: RunContext): Promise<CommandTree | undefined> {
  for (const argv of [["help", "--all", "--json"], ["help", "--json"], ["--help", "--json"]]) {
    const run = await runCli(ctx, argv);
    if (run.exit !== 0) continue;
    const doc = jsonDocuments(run.stdout)[0];
    if (doc && typeof doc === "object" && Array.isArray((doc as CommandTree).commands)) return doc as CommandTree;
  }
  return undefined;
}

/** A Node --require hook that logs every outbound connection's host and port, one JSON line per connection. */
export function netHook(dir: string): { path: string; log: string } {
  const path = join(dir, "bench-nethook.cjs");
  const log = join(dir, "bench-nethook.log");
  writeFileSync(
    path,
    `// bench: log outbound connections (TEL-1)
const fs = require("node:fs");
const net = require("node:net");
const log = ${JSON.stringify(log)};
const original = net.Socket.prototype.connect;
net.Socket.prototype.connect = function (...args) {
  try {
    // Node calls connect with its normalized [options, callback] array, or with (options) or (port, host).
    const first = Array.isArray(args[0]) ? args[0][0] : args[0];
    const options = typeof first === "object" && first !== null ? first : { port: first, host: typeof args[1] === "string" ? args[1] : undefined };
    if (options.path === undefined) fs.appendFileSync(log, JSON.stringify({ host: options.host ?? "localhost", port: options.port }) + "\\n");
  } catch {}
  return original.apply(this, args);
};
`,
  );
  return { path, log };
}
