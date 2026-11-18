// Run a child process the way bench always does: an allowlisted environment (no foreign credential
// reaches the child), its own process group (a deadline kills the whole tree), and a time limit.
import { spawn } from "node:child_process";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

/** The only parent variables a child sees, unless a caller names more. */
export const ENV_ALLOWLIST = ["PATH", "HOME", "TMPDIR", "LANG", "LC_ALL", "LC_CTYPE", "TZ", "TERM", "SHELL", "USER", "LOGNAME", "GOPATH", "GOCACHE", "GOMODCACHE", "GOFLAGS", "GOTOOLCHAIN", "UV_CACHE_DIR", "XDG_CACHE_HOME"];

export function allowlistedEnv(extra: Record<string, string | undefined> = {}): Record<string, string> {
  const env: Record<string, string> = {};
  for (const name of ENV_ALLOWLIST) {
    const value = process.env[name];
    if (value !== undefined) env[name] = value;
  }
  for (const [name, value] of Object.entries(extra)) {
    if (value === undefined) delete env[name];
    else env[name] = value;
  }
  return env;
}

export interface ProcOptions {
  cwd?: string;
  /** Added on top of the allowlist (undefined removes a name). */
  env?: Record<string, string | undefined>;
  timeoutMs?: number;
  stdin?: string;
  /** Cap on captured stdout and stderr each, in bytes (default 32 MiB). */
  maxBytes?: number;
  /** Measure the peak resident set size with /usr/bin/time when it exists. */
  measureRss?: boolean;
}
export interface ProcResult {
  exit: number | null;
  signal: NodeJS.Signals | null;
  stdout: string;
  stderr: string;
  ms: number;
  timedOut: boolean;
  rssMb?: number;
}

const TIME_BIN = "/usr/bin/time";

export function runProcess(command: string, args: readonly string[], options: ProcOptions = {}): Promise<ProcResult> {
  const maxBytes = options.maxBytes ?? 32 * 1024 * 1024;
  const timeoutMs = options.timeoutMs ?? 120_000;
  let rssFile: string | undefined;
  let file = command;
  let argv = [...args];
  if (options.measureRss && existsSync(TIME_BIN)) {
    rssFile = join(tmpdir(), `bench-rss-${process.pid}-${Math.random().toString(16).slice(2)}.txt`);
    const flag = process.platform === "darwin" ? "-l" : "-v";
    file = TIME_BIN;
    argv = [flag, "-o", rssFile, command, ...args];
  }
  const started = performance.now();
  return new Promise((resolvePromise) => {
    const child = spawn(file, argv, {
      cwd: options.cwd,
      env: allowlistedEnv(options.env),
      detached: true,
      stdio: ["pipe", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      if (stdout.length < maxBytes) stdout += chunk;
    });
    child.stderr.on("data", (chunk: string) => {
      if (stderr.length < maxBytes) stderr += chunk;
    });
    const killGroup = (): void => {
      try {
        if (child.pid) process.kill(-child.pid, "SIGKILL");
      } catch {
        /* already gone */
      }
    };
    const timer = setTimeout(() => {
      timedOut = true;
      killGroup();
    }, timeoutMs);
    child.on("error", (error) => {
      clearTimeout(timer);
      resolvePromise({ exit: null, signal: null, stdout, stderr: `${stderr}${error.message}\n`, ms: performance.now() - started, timedOut });
    });
    child.on("close", (exit, signal) => {
      clearTimeout(timer);
      killGroup();
      let rssMb: number | undefined;
      if (rssFile && existsSync(rssFile)) {
        rssMb = parseRss(readFileSync(rssFile, "utf8"));
        rmSync(rssFile, { force: true });
      }
      resolvePromise({ exit, signal, stdout, stderr, ms: performance.now() - started, timedOut, ...(rssMb !== undefined ? { rssMb } : {}) });
    });
    if (options.stdin !== undefined) child.stdin.end(options.stdin);
    else child.stdin.end();
  });
}

/** macOS `time -l` prints "<bytes>  maximum resident set size"; GNU `time -v` prints "Maximum resident set size (kbytes): <n>". */
export function parseRss(text: string): number | undefined {
  const mac = /(\d+)\s+maximum resident set size/.exec(text);
  if (mac) return Math.round(Number(mac[1]) / (1024 * 1024));
  const gnu = /Maximum resident set size \(kbytes\):\s*(\d+)/.exec(text);
  if (gnu) return Math.round(Number(gnu[1]) / 1024);
  return undefined;
}

/** Last n lines of a text, for evidence. */
export function tail(text: string, lines = 12): string {
  return text.trimEnd().split("\n").slice(-lines).join("\n");
}
