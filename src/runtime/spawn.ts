/**
 * The one way new code starts a child process. No shell, its own process group, an environment
 * built from the EnvView (never inherited whole), a required timeout and an output cap. On timeout,
 * on the cap, or on abort the whole group gets SIGKILL, so a grandchild does not outlive the call.
 */
import { spawn } from "node:child_process";
import { accessSync, constants, statSync } from "node:fs";
import { constants as osConstants, getPriority, setPriority } from "node:os";
import { delimiter, isAbsolute, join } from "node:path";
import type { EnvView } from "./env.js";

export interface SpawnOptions {
  cwd: string;
  /** Env names the child may inherit from the EnvView, on top of the base set. Default []. */
  envAllow?: readonly string[];
  env?: Record<string, string | null>;
  /** Required; no default. */
  timeoutMs: number;
  /** stdout plus stderr; default 16 MiB; the child is killed when exceeded. */
  outputCapBytes?: number;
  stdin?: string | Uint8Array;
  /**
   * Keep stdin open after writing `stdin` until this returns true for the stdout read so far, then close it. For a
   * child that drops the requests still in flight when its stdin ends (an MCP stdio server on the official SDK
   * does). The timeout still bounds the run.
   */
  stdinOpenUntil?: (stdout: string) => boolean;
  /**
   * Run the child below normal CPU priority (nice 10 on Unix, below-normal on Windows), so other work gets the
   * cores first; the processes it starts inherit it. Where the OS refuses, the child runs at this process's
   * priority. Never above it: a parent already below normal keeps its own.
   */
  lowPriority?: boolean;
  /** Kills the group when aborted (a caller watching disk use, for example). The result then has `aborted: true`. */
  signal?: AbortSignal;
}

export interface SpawnResult {
  exit: number | null;
  signal: string | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  outputCapped: boolean;
  ms: number;
  /** stdout as bytes, for binary output (a git blob). Capped like `stdout`. */
  stdoutBytes: Uint8Array;
  /** True when `options.signal` ended the run. */
  aborted: boolean;
}

export interface Spawner {
  run(command: string, args: readonly string[], options: SpawnOptions): Promise<SpawnResult>;
  /** Absolute path of `command` on the child PATH, or undefined. */
  which(command: string): string | undefined;
}

export const DEFAULT_OUTPUT_CAP_BYTES = 16 * 1024 * 1024;

const BARE_NAME = /^[A-Za-z0-9._+-]+$/;
const SHELL_TEXT = /[\s'"`$&|;<>(){}[\]*?!~#\\]/;

/** Throws unless `command` is a bare program name or an absolute path with no space or shell metacharacter. */
function checkCommand(command: string): void {
  if (!command || SHELL_TEXT.test(command)) throw new Error(`refused: ${JSON.stringify(command)} is not a program name (no spaces or shell characters)`);
  if (!isAbsolute(command) && !BARE_NAME.test(command)) throw new Error(`refused: ${JSON.stringify(command)} must be a bare program name or an absolute path`);
}

function executable(path: string): boolean {
  try {
    accessSync(path, constants.X_OK);
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

/** Sends SIGKILL to the child's whole process group; a group that is already gone is fine. */
function killGroup(pid: number | undefined): void {
  if (pid === undefined) return;
  try {
    process.kill(-pid, "SIGKILL");
  } catch {
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      // already gone
    }
  }
}

/**
 * Set a child's priority below normal, right after it starts and before it has had time to start its own
 * children. A refusal (no such process any more, a platform without priorities) leaves it as it is.
 */
function lower(pid: number | undefined): void {
  if (pid === undefined) return;
  try {
    setPriority(pid, Math.max(getPriority(), osConstants.priority.PRIORITY_BELOW_NORMAL));
  } catch {
    // runs at normal priority
  }
}

export function createSpawner(env: EnvView): Spawner {
  const which = (command: string): string | undefined => {
    checkCommand(command);
    if (isAbsolute(command)) return executable(command) ? command : undefined;
    for (const dir of (env.get("PATH") ?? "").split(delimiter)) {
      if (!dir || !isAbsolute(dir)) continue;
      const candidate = join(dir, command);
      if (executable(candidate)) return candidate;
    }
    return undefined;
  };

  return {
    which,
    run(command, args, options) {
      const program = which(command);
      if (!program) return Promise.reject(new Error(`${command} was not found on the PATH Lockstep gives child processes`));
      if (!Number.isFinite(options.timeoutMs) || options.timeoutMs <= 0) return Promise.reject(new Error("spawn needs a positive timeoutMs"));
      const childEnv = env.forChild(options.envAllow ?? [], options.env);
      const cap = options.outputCapBytes ?? DEFAULT_OUTPUT_CAP_BYTES;
      const started = Date.now();
      return new Promise<SpawnResult>((resolve, reject) => {
        const child = spawn(program, [...args], { cwd: options.cwd, env: childEnv, shell: false, detached: true, stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
        if (options.lowPriority) lower(child.pid);
        const out: Buffer[] = [];
        const err: Buffer[] = [];
        let total = 0;
        let timedOut = false;
        let outputCapped = false;
        let aborted = false;
        let settled = false;
        const timer = setTimeout(() => {
          timedOut = true;
          killGroup(child.pid);
        }, options.timeoutMs);
        const onAbort = (): void => {
          aborted = true;
          killGroup(child.pid);
        };
        if (options.signal?.aborted) onAbort();
        else options.signal?.addEventListener("abort", onAbort, { once: true });

        const take = (into: Buffer[]) => (chunk: Buffer): void => {
          if (outputCapped) return;
          const room = cap - total;
          if (chunk.length > room) {
            if (room > 0) into.push(chunk.subarray(0, room));
            total = cap;
            outputCapped = true;
            killGroup(child.pid);
            return;
          }
          into.push(chunk);
          total += chunk.length;
        };
        child.stdout.on("data", take(out));
        child.stderr.on("data", take(err));
        child.stdin.on("error", () => {
          // The child may exit before reading its stdin; that is its answer, not ours to raise.
        });
        const until = options.stdinOpenUntil;
        if (options.stdin !== undefined && until) {
          child.stdin.write(options.stdin);
          let ended = false;
          child.stdout.on("data", () => {
            if (ended || !until(Buffer.concat(out).toString("utf8"))) return;
            ended = true;
            child.stdin.end();
          });
        } else if (options.stdin !== undefined) child.stdin.end(options.stdin);
        else child.stdin.end();

        const finish = (exit: number | null, signal: NodeJS.Signals | null): void => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          options.signal?.removeEventListener("abort", onAbort);
          const stdoutBytes = Buffer.concat(out);
          resolve({
            exit,
            signal,
            stdout: stdoutBytes.toString("utf8"),
            stderr: Buffer.concat(err).toString("utf8"),
            timedOut,
            outputCapped,
            ms: Date.now() - started,
            stdoutBytes: new Uint8Array(stdoutBytes.buffer, stdoutBytes.byteOffset, stdoutBytes.byteLength),
            aborted,
          });
        };
        child.once("error", (error) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          killGroup(child.pid);
          reject(error);
        });
        // The child is done: whatever is left in its group is a leftover, so it goes too. Then wait for
        // the pipes to close, which they do once nothing in the group holds them.
        child.once("exit", () => killGroup(child.pid));
        child.once("close", (exit, signal) => finish(exit, signal));
      });
    },
  };
}
