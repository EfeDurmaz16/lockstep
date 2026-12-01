/**
 * WorkerClient: spawn a host, speak the NDJSON protocol to it, and attach the wire to
 * each call. A call opens a window on the recording server named after its callId,
 * sends `call`, waits for `result`, closes the window and returns outcome plus wire.
 *
 * Calls are serialized: one window at a time. When the host dies (it printed a
 * non-protocol line, exited, or a call timed out and it was killed) the call that saw
 * it fails, and the next call starts a fresh host and replays the last load.
 */
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { safeHostEnv } from "./env.js";
import type { Exchange } from "./exchange.js";
import { hostFor, type HostProgram } from "./hosts/index.js";
import {
  PROTOCOL_VERSION,
  STDERR_MARK,
  WirekitError,
  decodeReply,
  encodeMessage,
  type CallArgs,
  type CallControl,
  type CallMode,
  type ClientSpec,
  type HostLanguage,
  type HostReply,
  type HostRequest,
  type OpBinding,
  type Outcome,
  type WireCallOptions,
} from "./protocol.js";
import type { Script } from "./script.js";
import type { RecordingServer } from "./server.js";

export type WorkerTarget = "ts" | "python" | "python-async" | "go" | "cli" | "mcp";

export interface LoadSpec {
  target: WorkerTarget;
  entry: string;
  adapter?: string;
  credentials?: Record<string, string>;
  env?: Record<string, string | null>;
  client?: ClientSpec;
  bindings: Record<string, OpBinding>;
  /** Override the host program (an exemplar's own Go host, for example). */
  hostCommand?: { command: string; args: string[]; cwd?: string };
}

export interface CallResult {
  callId: string;
  outcome: Outcome;
  /** Every request the call caused, in order. */
  wire: Exchange[];
  ms: number;
}

export interface CallExtra extends CallControl {
  limit?: number;
  options?: WireCallOptions;
  script?: Script;
  variant?: "sync" | "async";
}

export interface WorkerClient {
  readonly target: WorkerTarget;
  readonly ready: Extract<HostReply, { type: "ready" }>;
  load(spec: LoadSpec): Promise<{ operations: number; missing: string[] }>;
  /** extra.variant (Python targets only) picks the sync or async client in the same host process; default from the target. */
  call(opKey: string, args: Partial<CallArgs>, mode?: CallMode, extra?: CallExtra): Promise<CallResult>;
  stderr(): string;
  close(): Promise<void>;
}

export interface WorkerOptions {
  startTimeoutMs?: number;
  callTimeoutMs?: number;
  /** The host process's start environment. Default: a small allowlist (Python: isolatedPythonEnv). */
  env?: NodeJS.ProcessEnv;
  /** Scratch directory for host files. Default: a fresh temp directory, removed on close. */
  scratch?: string;
  /** Where a built Go host is kept and reused by content hash. Default: inside scratch, so not reused. */
  cacheDir?: string;
}

const LANGUAGE: Record<WorkerTarget, HostLanguage> = { ts: "ts", python: "python", "python-async": "python", go: "go", cli: "cli", mcp: "mcp" };
const WINDOW_GRACE_MS = 5_000;
const STDERR_LIMIT = 256 * 1024;
export { safeHostEnv };

/**
 * Hosts run in their own process group, so a kill reaches what they spawned too: the CLI binary
 * the cli host runs per call, and the interpreter `uv run` starts for Python. Killing only the
 * direct child left those running as orphans, holding the recorded request open.
 */
const GROUPS = process.platform !== "win32";

function killTree(child: ChildProcessWithoutNullStreams | undefined): void {
  if (!child || child.pid === undefined) return;
  if (GROUPS) {
    try {
      process.kill(-child.pid, "SIGKILL");
    } catch {
      /* the group is already gone */
    }
  }
  if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
}

interface Pending {
  resolve: (reply: HostReply) => void;
  reject: (error: Error) => void;
  timer?: NodeJS.Timeout;
}

class TimedOut extends Error {}

class Worker implements WorkerClient {
  readonly target: WorkerTarget;
  ready!: Extract<HostReply, { type: "ready" }>;
  private spec: LoadSpec;
  private child: ChildProcessWithoutNullStreams | undefined;
  private dead = true;
  private stderrText = "";
  /** The current host's stderr after the last newline, not yet a whole line. */
  private stderrPartial = "";
  /** Reply ids whose stderr mark arrived from the current host, and who waits for one. */
  private marks = new Set<number>();
  private markWaiters = new Map<number, () => void>();
  private nextId = 1;
  private callSeq = 0;
  private pending = new Map<number, Pending>();
  private queue: Promise<unknown> = Promise.resolve();
  private closed = false;

  constructor(
    private readonly server: RecordingServer,
    spec: LoadSpec,
    private readonly program: HostProgram,
    private readonly env: NodeJS.ProcessEnv,
    private readonly startTimeoutMs: number,
    private readonly callTimeoutMs: number,
    private readonly ownedScratch: string | undefined,
  ) {
    this.target = spec.target;
    this.spec = spec;
  }

  private appendStderr(chunk: string): void {
    // Whole lines only, so a mark line split across two chunks is still recognized; a mark never reaches stderr().
    const text = this.stderrPartial + chunk;
    const end = text.lastIndexOf("\n");
    this.stderrPartial = end < 0 ? text : text.slice(end + 1);
    if (end < 0) return;
    // A host starts each mark on a new line (a leading newline ends any partial line the SDK left), so the
    // newline before a mark goes with it.
    const whole = text.slice(0, end + 1);
    let kept = "";
    let at = 0;
    for (const found of whole.matchAll(MARK_LINE)) {
      kept += whole.slice(at, found.index);
      at = found.index + found[0].length;
      const id = Number(found[1]);
      this.marks.add(id);
      this.markWaiters.get(id)?.();
      this.markWaiters.delete(id);
    }
    this.stderrText += kept + whole.slice(at);
    if (this.stderrText.length > STDERR_LIMIT) this.stderrText = this.stderrText.slice(-STDERR_LIMIT);
  }

  /**
   * Resolves once the host's stderr mark for reply `id` arrived, when the host writes marks: stdout and stderr are
   * separate pipes, so a reply can arrive before the stderr the call wrote. Also resolves when the host exits.
   */
  private afterMark(child: ChildProcessWithoutNullStreams, id: number): Promise<void> {
    if (!this.ready?.stderrMarks || this.marks.delete(id)) return Promise.resolve();
    return new Promise<void>((resolve) => {
      const done = (): void => {
        this.marks.delete(id);
        child.off("exit", done);
        resolve();
      };
      this.markWaiters.set(id, done);
      child.once("exit", done);
    });
  }

  private crash(reason: string): void {
    if (this.dead) return;
    this.dead = true;
    const child = this.child;
    this.child = undefined;
    killTree(child);
    const error = new WirekitError("host-crash", `${reason}${this.stderrText ? `; stderr: ${this.stderrText.slice(-2000)}` : ""}`);
    for (const [id, waiter] of this.pending) {
      if (waiter.timer) clearTimeout(waiter.timer);
      this.pending.delete(id);
      waiter.reject(error);
    }
  }

  private spawnHost(): void {
    const child = spawn(this.program.command, this.program.args, { cwd: this.program.cwd, env: this.env, stdio: ["pipe", "pipe", "pipe"], detached: GROUPS });
    this.child = child;
    this.dead = false;
    if (this.stderrPartial) this.stderrText += this.stderrPartial;
    this.stderrPartial = "";
    this.marks.clear();
    this.markWaiters.clear();
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk: string) => this.appendStderr(chunk));
    child.stdin.on("error", () => {
      /* a dead host's stdin; the exit handler reports it */
    });
    const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
    lines.on("line", (line) => {
      if (this.child !== child) return;
      if (!line.trim()) return;
      const reply = decodeReply(line);
      if ("error" in reply) {
        this.crash(`host printed a non-protocol line (${reply.error}): ${JSON.stringify(line.slice(0, 200))}`);
        return;
      }
      const waiter = this.pending.get(reply.id);
      if (!waiter) {
        this.crash(`host replied to unknown id ${reply.id}`);
        return;
      }
      this.pending.delete(reply.id);
      if (waiter.timer) clearTimeout(waiter.timer);
      void this.afterMark(child, reply.id).then(() => waiter.resolve(reply));
    });
    child.on("error", (error) => {
      if (this.child === child) this.crash(`host failed to start: ${error.message}`);
    });
    child.on("exit", (code, signal) => {
      if (this.child === child && !this.closed) this.crash(`host exited (code ${code ?? "none"}, signal ${signal ?? "none"})`);
    });
  }

  private send(message: HostRequest, timeoutMs: number): Promise<HostReply> {
    return new Promise((resolve, reject) => {
      const child = this.child;
      if (this.dead || !child) {
        reject(new WirekitError("host-crash", "host is not running"));
        return;
      }
      const waiter: Pending = { resolve, reject };
      if (timeoutMs > 0) {
        waiter.timer = setTimeout(() => {
          this.pending.delete(message.id);
          reject(new TimedOut(`no reply to ${message.type} within ${timeoutMs} ms`));
        }, timeoutMs);
      }
      this.pending.set(message.id, waiter);
      child.stdin.write(encodeMessage(message));
    });
  }

  private loadRequest(spec: LoadSpec): HostRequest {
    return {
      v: PROTOCOL_VERSION,
      id: this.nextId++,
      type: "load",
      language: LANGUAGE[spec.target],
      entry: spec.entry,
      ...(spec.adapter !== undefined ? { adapter: spec.adapter } : {}),
      baseUrl: this.server.url,
      credentials: spec.credentials ?? {},
      ...(spec.env !== undefined ? { env: spec.env } : {}),
      ...(spec.client !== undefined ? { client: spec.client } : {}),
      bindings: spec.bindings,
    };
  }

  private async sendLoad(spec: LoadSpec): Promise<{ operations: number; missing: string[] }> {
    let reply: HostReply;
    try {
      reply = await this.send(this.loadRequest(spec), this.startTimeoutMs);
    } catch (error) {
      if (error instanceof TimedOut) {
        this.crash("host did not answer load in time");
        throw new WirekitError("load-failed", `${error.message}`);
      }
      throw error;
    }
    if (reply.type === "loaded") return { operations: reply.operations, missing: reply.missing };
    if (reply.type === "error") throw new WirekitError(reply.code, reply.message);
    throw new WirekitError("bad-message", `expected loaded, got ${reply.type}`);
  }

  /** Spawn, hello, load. Used at start and to replace a dead host. */
  async boot(): Promise<{ operations: number; missing: string[] }> {
    this.spawnHost();
    let hello: HostReply;
    try {
      hello = await this.send({ v: PROTOCOL_VERSION, id: this.nextId++, type: "hello" }, this.startTimeoutMs);
    } catch (error) {
      if (error instanceof TimedOut) {
        this.crash("host did not answer hello in time");
        throw new WirekitError("start-failed", `host did not answer hello within ${this.startTimeoutMs} ms; stderr: ${this.stderrText.slice(-2000)}`);
      }
      throw error;
    }
    if (hello.type !== "ready") throw new WirekitError("bad-message", `expected ready, got ${hello.type}`);
    this.ready = hello;
    return this.sendLoad(this.spec);
  }

  private serialize<T>(work: () => Promise<T>): Promise<T> {
    const run = this.queue.then(work, work);
    this.queue = run.catch(() => undefined);
    return run;
  }

  load(spec: LoadSpec): Promise<{ operations: number; missing: string[] }> {
    return this.serialize(async () => {
      if (this.closed) throw new Error("worker is closed");
      if (spec.target !== this.target) throw new Error(`worker target is ${this.target}, not ${spec.target}`);
      if (JSON.stringify(spec.hostCommand) !== JSON.stringify(this.spec.hostCommand)) throw new Error("a load cannot change the host program; start another worker");
      if (this.target === "go" && spec.entry !== this.spec.entry) throw new Error("a Go host is built for one module; start another worker for a different entry");
      if (this.dead) {
        this.spec = spec;
        return this.boot();
      }
      const result = await this.sendLoad(spec);
      this.spec = spec;
      return result;
    });
  }

  call(opKey: string, args: Partial<CallArgs>, mode: CallMode = "call", extra: CallExtra = {}): Promise<CallResult> {
    return this.serialize(async () => {
      if (this.closed) throw new Error("worker is closed");
      const python = this.target === "python" || this.target === "python-async";
      if (extra.variant !== undefined && !python) throw new Error(`variant applies to Python targets, not ${this.target}`);
      const variant = python ? extra.variant ?? (this.target === "python-async" ? "async" : "sync") : undefined;
      if (this.dead) await this.boot();
      const callId = `c-${String(++this.callSeq).padStart(4, "0")}`;
      if (extra.script) this.server.load(extra.script);
      const request: HostRequest = {
        v: PROTOCOL_VERSION,
        id: this.nextId++,
        type: "call",
        callId,
        opKey,
        args: { path: args.path ?? {}, query: args.query ?? {}, headers: args.headers ?? {}, cookies: args.cookies ?? {}, ...(args.body !== undefined ? { body: args.body } : {}) },
        mode,
        ...(variant !== undefined ? { variant } : {}),
        ...(extra.limit !== undefined ? { limit: extra.limit } : {}),
        ...(extra.options !== undefined ? { options: extra.options } : {}),
        ...(extra.via !== undefined ? { via: extra.via } : {}),
        ...(extra.alias !== undefined ? { alias: extra.alias } : {}),
        ...(extra.abortAfterMs !== undefined ? { abortAfterMs: extra.abortAfterMs } : {}),
        ...(extra.concurrent !== undefined ? { concurrent: extra.concurrent } : {}),
      };
      this.server.openWindow(callId);
      let reply: HostReply;
      try {
        reply = await this.send(request, this.callTimeoutMs);
      } catch (error) {
        if (error instanceof TimedOut) {
          this.crash("host timed out");
          const wire = await this.server.closeWindow({ maxWaitMs: WINDOW_GRACE_MS });
          return { callId, outcome: { kind: "error", error: { className: "HostTimeout", isSdkError: false, message: "host timed out" } }, wire, ms: this.callTimeoutMs };
        }
        await this.server.closeWindow({ maxWaitMs: WINDOW_GRACE_MS });
        throw error;
      }
      const wire = await this.server.closeWindow({ maxWaitMs: WINDOW_GRACE_MS });
      if (reply.type === "result") return { callId, outcome: reply.outcome, wire, ms: reply.ms };
      if (reply.type === "error") throw new WirekitError(reply.code, reply.message);
      throw new WirekitError("bad-message", `expected result, got ${reply.type}`);
    });
  }

  stderr(): string {
    return this.stderrText + this.stderrPartial;
  }

  async close(): Promise<void> {
    await this.serialize(async () => {
      const child = this.child;
      const first = !this.closed;
      if (first && !this.dead && child) {
        try {
          await this.send({ v: PROTOCOL_VERSION, id: this.nextId++, type: "close" }, 3_000);
        } catch {
          /* the host is killed below */
        }
      }
      this.closed = true;
      if (child && child.exitCode === null && child.signalCode === null) {
        child.stdin.end();
        await new Promise<void>((resolve) => {
          const timer = setTimeout(() => {
            killTree(child);
            resolve();
          }, 3_000);
          child.once("exit", () => {
            clearTimeout(timer);
            resolve();
          });
        });
      }
      // Whatever the host started and left behind (it exited, its group may not have).
      killTree(child);
      this.dead = true;
      this.child = undefined;
      if (!first) return;
      await this.program.dispose?.();
      if (this.ownedScratch) rmSync(this.ownedScratch, { recursive: true, force: true });
    });
  }
}

const MARK_LINE = new RegExp(`\\n?${STDERR_MARK}(\\d+)\\n`, "g");

export async function startWorker(server: RecordingServer, spec: LoadSpec, options: WorkerOptions = {}): Promise<WorkerClient> {
  const ownedScratch = options.scratch ? undefined : mkdtempSync(join(tmpdir(), "wirekit-"));
  const scratch = options.scratch ?? ownedScratch!;
  const cleanup = (): void => {
    if (ownedScratch) rmSync(ownedScratch, { recursive: true, force: true });
  };
  let program: HostProgram;
  try {
    program = await hostFor(spec.target, spec, scratch, { cacheDir: options.cacheDir });
    await program.prepare?.();
  } catch (error) {
    cleanup();
    throw error;
  }
  const env = options.env ?? program.env ?? safeHostEnv();
  const worker = new Worker(server, spec, program, env, options.startTimeoutMs ?? 60_000, options.callTimeoutMs ?? 60_000, ownedScratch);
  try {
    await worker.boot();
  } catch (error) {
    await worker.close().catch(() => undefined);
    throw error;
  }
  return worker;
}
