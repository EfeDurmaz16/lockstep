// Shared helpers for the system criteria of ci-github, cold-start and security: run a process the
// way bench does (or replay it for a canned fixture), start the build's own `serve`, count what a
// command sends through a recording proxy, read a kit through its own RunContext, and look for a
// canary in files. Nothing here names an operation or a producer.
import { spawn } from "node:child_process";
import { createServer, request as httpRequest, type IncomingHttpHeaders } from "node:http";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import type { AddressInfo } from "node:net";
import { bodyText, startRecordingServer, type Respond, type WireRequest } from "../../../src/wirekit/index.js";
import { createRunContext, type OwnedRunContext } from "../../core/context.js";
import type { FixtureContext, RunContext } from "../../core/criterion.js";
import { allowlistedEnv, runProcess, type ProcOptions, type ProcResult } from "../../core/proc.js";
import type { Subject } from "../../core/types.js";
import { FACTS } from "../../facts/index.js";

/** A fixture subject replays `<root>/proc/<key>.json` ({ exit, stdout, stderr }); a missing file exits 127. */
export async function proc(ctx: RunContext, key: string, command: string, args: readonly string[], options: ProcOptions = {}): Promise<ProcResult> {
  if (ctx.subject.kind === "fixture") {
    const path = join(ctx.subject.root, "proc", `${key}.json`);
    if (!existsSync(path)) return { exit: 127, signal: null, stdout: "", stderr: `no canned output for ${key}\n`, ms: 0, timedOut: false };
    const canned = JSON.parse(readFileSync(path, "utf8")) as { exit?: number | null; stdout?: string; stderr?: string; ms?: number; timedOut?: boolean };
    return { exit: canned.exit ?? 0, signal: null, stdout: canned.stdout ?? "", stderr: canned.stderr ?? "", ms: canned.ms ?? 0, timedOut: canned.timedOut ?? false };
  }
  return runProcess(command, args, options);
}

/** git in a scratch dir, with a fixed identity so commits work on any machine. */
export async function gitIn(cwd: string, args: readonly string[]): Promise<ProcResult> {
  return runProcess("git", ["-c", "user.name=bench", "-c", "user.email=bench@example.invalid", "-c", "commit.gpgsign=false", "-c", "init.defaultBranch=main", ...args], { cwd, timeoutMs: 60_000 });
}

/** A fresh git repo holding `files`, committed once. */
export async function gitRepo(dir: string, files: Record<string, string> = {}): Promise<void> {
  writeTree(dir, files);
  await gitIn(dir, ["init", "-q"]);
  await gitIn(dir, ["add", "-A"]);
  await gitIn(dir, ["commit", "-q", "--allow-empty", "-m", "bench: initial"]);
}

export function writeTree(dir: string, files: Record<string, string>): void {
  mkdirSync(dir, { recursive: true });
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), content);
  }
}

/** Every file under dir (relative), node_modules and .git skipped. */
export function filesUnder(dir: string): string[] {
  const out: string[] = [];
  const walk = (current: string): void => {
    let names: string[];
    try {
      names = readdirSync(current);
    } catch {
      return;
    }
    for (const name of names) {
      if (name === "node_modules" || name === ".git") continue;
      const path = join(current, name);
      let stat;
      try {
        stat = statSync(path);
      } catch {
        continue;
      }
      if (stat.isDirectory()) walk(path);
      else if (stat.isFile()) out.push(relative(dir, path));
    }
  };
  walk(dir);
  return out.sort();
}

/** Files under dir whose bytes contain text (binary files included; files above 64 MB skipped). */
export function filesContaining(dir: string, text: string): string[] {
  const needle = Buffer.from(text, "utf8");
  return filesUnder(dir).filter((file) => {
    const path = join(dir, file);
    try {
      if (statSync(path).size > 64 * 1024 * 1024) return false;
      return readFileSync(path).includes(needle);
    } catch {
      return false;
    }
  });
}

export function readText(path: string): string | undefined {
  return existsSync(path) ? readFileSync(path, "utf8") : undefined;
}

/** The fixture dir of a fake build: a tree plus a `cli.js` that plays the Lockstep CLI. */
export async function fakeBuild(fx: FixtureContext, name: string, cliSource: string, files: Record<string, string> = {}): Promise<Subject> {
  const dir = join(fx.scratch, name);
  writeTree(dir, { ...files, "cli.js": cliSource });
  return fx.base({ kind: "tool", lockstepCli: join(dir, "cli.js"), repoRoot: dir });
}

export interface RunningServe {
  url: string;
  banner: string;
  stop(): Promise<void>;
}

/** `lockstep serve <spec> --port <free>` of the build under test; resolves once the banner names its URL. */
export async function startServe(ctx: RunContext, spec: string, options: { cwd: string; env?: Record<string, string>; timeoutMs?: number }): Promise<RunningServe | undefined> {
  if (!ctx.subject.lockstepCli) return undefined;
  const port = await freePort();
  const child = spawn(process.execPath, [ctx.subject.lockstepCli, "serve", spec, "--port", String(port)], { cwd: options.cwd, env: allowlistedEnv(options.env ?? {}), detached: true, stdio: ["ignore", "pipe", "pipe"] });
  let banner = "";
  child.stdout.setEncoding("utf8");
  child.stderr.setEncoding("utf8");
  const stop = async (): Promise<void> => {
    try {
      if (child.pid) process.kill(-child.pid, "SIGKILL");
    } catch {
      /* already gone */
    }
  };
  const ready = await new Promise<boolean>((resolveReady) => {
    const timer = setTimeout(() => resolveReady(false), options.timeoutMs ?? 20_000);
    const onData = (chunk: string): void => {
      banner += chunk;
      if (banner.includes(`127.0.0.1:${port}`) || banner.includes(`localhost:${port}`)) {
        clearTimeout(timer);
        resolveReady(true);
      }
    };
    child.stdout.on("data", onData);
    child.stderr.on("data", onData);
    child.on("exit", () => {
      clearTimeout(timer);
      resolveReady(false);
    });
  });
  if (!ready) {
    await stop();
    return undefined;
  }
  return { url: `http://127.0.0.1:${port}`, banner, stop };
}

export function freePort(): Promise<number> {
  return new Promise((resolvePort, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address() as AddressInfo;
      server.close(() => resolvePort(port));
    });
  });
}

export interface SeenRequest {
  method: string;
  path: string;
  headers: IncomingHttpHeaders;
  body: string;
}
export interface CountingProxy {
  url: string;
  seen: SeenRequest[];
  close(): Promise<void>;
}

/** Headers that belong to one connection, not to the message, so a proxy does not copy them. */
const HOP_BY_HOP = new Set(["connection", "keep-alive", "transfer-encoding", "te", "trailer", "upgrade", "proxy-connection", "content-length"]);

/** Forward one recorded request to upstream unchanged (host rewritten) and answer with what upstream said. */
function forward(target: URL, wire: WireRequest): Promise<Respond> {
  const headers: Record<string, string | string[]> = {};
  for (const [name, value] of wire.headers) {
    if (HOP_BY_HOP.has(name) || name === "host") continue;
    const seen = headers[name];
    headers[name] = seen === undefined ? value : [...(Array.isArray(seen) ? seen : [seen]), value];
  }
  headers.host = target.host;
  const body = Buffer.from(wire.bodyBase64, "base64");
  return new Promise((resolveAnswer) => {
    const outgoing = httpRequest(
      { host: target.hostname, port: target.port, path: `${wire.path}${wire.query ? `?${wire.query}` : ""}`, method: wire.method, headers: { ...headers, "content-length": String(body.length) } },
      (answer) => {
        const chunks: Buffer[] = [];
        answer.on("data", (chunk: Buffer) => chunks.push(chunk));
        answer.on("end", () => {
          const out: Record<string, string | string[]> = {};
          for (const [name, value] of Object.entries(answer.headers)) if (value !== undefined && !HOP_BY_HOP.has(name)) out[name] = value;
          resolveAnswer({ status: answer.statusCode ?? 502, headers: out, body: { base64: Buffer.concat(chunks).toString("base64") } });
        });
        answer.on("error", () => resolveAnswer({ status: 502 }));
      },
    );
    outgoing.on("error", () => resolveAnswer({ status: 502 }));
    outgoing.end(body);
  });
}

/**
 * A recording proxy on a real socket: every request is kept, then forwarded to upstream unchanged.
 * It is the responder of the one wirekit recording server, so what it saw is that server's exchanges.
 */
export async function startCountingProxy(upstream: string): Promise<CountingProxy> {
  const target = new URL(upstream);
  const server = await startRecordingServer({ maxBodyBytes: 64 * 1024 * 1024, responder: (wire) => forward(target, wire) });
  return {
    url: server.url,
    get seen(): SeenRequest[] {
      return server.exchanges().map((exchange) => {
        const headers: IncomingHttpHeaders = {};
        for (const [name, value] of exchange.request.headers) {
          const before = headers[name];
          headers[name] = before === undefined ? value : Array.isArray(before) ? [...before, value] : [before, value];
        }
        const query = exchange.request.query;
        return { method: exchange.request.method, path: `${exchange.request.path}${query ? `?${query}` : ""}`, headers, body: bodyText(exchange.request) };
      });
    },
    close: () => server.close(),
  };
}

/** The methods that change server state. */
export const WRITE_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

/**
 * A RunContext over a kit of the same build, for system criteria that judge a kit property (facts,
 * hosts). The caller disposes it. When the criterion's own subject is a kit (a red fixture), that kit
 * is judged instead.
 */
export async function kitContext(ctx: RunContext, specId: string): Promise<{ kit: Subject; kctx: OwnedRunContext; owned: boolean }> {
  if (ctx.subject.kind === "kit") return { kit: ctx.subject, kctx: ctx as OwnedRunContext, owned: false };
  const kit = await ctx.kit(specId);
  if (!ctx.subject.lockstepCli) throw new Error("the subject has no Lockstep build");
  const kctx = createRunContext({
    env: { repoRoot: ctx.subject.root, cacheDir: ctx.cacheDir, lockstepCli: ctx.subject.lockstepCli, commit: "unknown", dirty: false, jobs: 1 },
    subject: kit,
    scratch: join(ctx.scratch, `kit-${specId.replace(/[^a-zA-Z0-9-]+/g, "_")}`),
    deadline: ctx.deadline,
    facts: FACTS,
    factCache: new Map(),
  });
  return { kit, kctx, owned: true };
}

/** One line of a process result for evidence. */
export function exitLine(label: string, result: Pick<ProcResult, "exit" | "stdout" | "stderr" | "ms" | "timedOut">, lines = 2): string {
  const text = `${result.stdout}\n${result.stderr}`.split("\n").map((line) => line.trim()).filter(Boolean).slice(-lines).join(" / ");
  return `${label}: exit ${result.timedOut ? "timeout" : result.exit} in ${(result.ms / 1000).toFixed(1)} s${text ? `: ${text.slice(0, 220)}` : ""}`;
}
