// Helpers shared by the TypeScript SDK criteria: a probe adapter (to see what an SDK threw, which the
// host reports only by class name), a strict tsc run over a consumer file, and readers over the
// package's declaration files. Nothing here names an operation; callers pass role bindings.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import type { OpBinding } from "../../../src/wirekit/index.js";
import { listFiles, repoRoot } from "../../core/paths.js";
import { runProcess, tail } from "../../core/proc.js";
import type { Subject } from "../../core/types.js";

/**
 * The package root above an entry: the nearest dir whose package.json has a name. A package.json
 * with no name is a module-type marker ({"type":"commonjs"} in stripe-node's cjs/), not the package.
 */
export function packageRootOf(entry: string, maxDepth = 8): string | undefined {
  let dir = dirname(entry);
  for (let depth = 0; depth < maxDepth; depth += 1) {
    const path = join(dir, "package.json");
    if (existsSync(path)) {
      try {
        if (typeof (JSON.parse(readFileSync(path, "utf8")) as { name?: unknown }).name === "string") return dir;
      } catch {
        return dir;
      }
    }
    const up = dirname(dir);
    if (up === dir) return undefined;
    dir = up;
  }
  return undefined;
}

/** The TS package entry (absolute) and client export of a subject. */
export function tsPackage(subject: Subject): { entry: string; clientExport: string; dir: string } | undefined {
  const hint = subject.hosts?.ts;
  const pkg = subject.manifest?.packages.ts;
  const entry = hint?.entry ?? (pkg ? join(subject.root, pkg.entry) : undefined);
  const clientExport = hint?.client?.export ?? pkg?.clientExport;
  if (!entry || !clientExport) return undefined;
  return { entry, clientExport, dir: dirname(entry) };
}

export interface ProbeSpec {
  /** The ts binding to call. */
  binding: Extract<OpBinding, { kind: "ts" }>;
  /** Abort the call with an AbortSignal that is already aborted. */
  abort?: boolean;
}

/**
 * Write a TS adapter module that calls ts bindings itself and reports a thrown error as a value
 * ({ ok: false, chain, name, status, code, requestId, message }), so a criterion can check the class
 * hierarchy (instanceof the SDK's base error) without the host changing what the SDK did.
 * Keys in `probes` become adapter operation keys; bind them with { kind: "adapter" }.
 */
export function writeProbeAdapter(scratch: string, probes: Record<string, ProbeSpec>): string {
  const path = join(scratch, "probe-adapter.mjs");
  const source = `// bench probe adapter (written by bench/criteria/ts-sdk/support.ts)
const PROBES = ${JSON.stringify(probes)};
function chainOf(error) {
  const chain = [];
  let proto = error === null || error === undefined ? undefined : Object.getPrototypeOf(error);
  while (proto && proto !== Object.prototype) {
    chain.push(proto.constructor && proto.constructor.name ? proto.constructor.name : "?");
    proto = Object.getPrototypeOf(proto);
  }
  return chain;
}
function safe(value) {
  try { return JSON.parse(JSON.stringify(value ?? null)); } catch { return String(value); }
}
export async function invoke(ctx) {
  const probe = PROBES[ctx.opKey];
  if (!probe) throw new Error("no probe for " + ctx.opKey);
  let owner;
  let fn = ctx.client;
  for (const key of probe.binding.path) { owner = fn; fn = fn == null ? undefined : fn[key]; }
  if (typeof fn !== "function") return { ok: false, chain: [], name: "NotAFunction", message: "binding does not resolve" };
  const args = probe.binding.args.map((slot) => slot.slot === "path" ? ctx.args.path[slot.name] : ctx.args[slot.slot]);
  const opts = {};
  if (ctx.options && ctx.options.timeoutMs !== undefined) opts.timeout = ctx.options.timeoutMs;
  if (ctx.options && ctx.options.maxRetries !== undefined) opts.maxRetries = ctx.options.maxRetries;
  if (ctx.options && ctx.options.headers !== undefined) opts.headers = ctx.options.headers;
  if (ctx.options && ctx.options.idempotencyKey !== undefined) opts.idempotencyKey = ctx.options.idempotencyKey;
  if (probe.abort) { const controller = new AbortController(); controller.abort(); opts.signal = controller.signal; }
  try {
    const value = await fn.apply(owner, [...args, ...(Object.keys(opts).length ? [opts] : [])]);
    return { ok: true, value: safe(value) };
  } catch (error) {
    return {
      ok: false,
      chain: chainOf(error),
      name: error && error.constructor ? error.constructor.name : typeof error,
      status: error ? (error.status ?? error.statusCode) : undefined,
      code: error ? error.code : undefined,
      requestId: error ? (error.requestId ?? error.requestID ?? error.request_id) : undefined,
      message: String(error && error.message !== undefined ? error.message : error),
    };
  }
}
`;
  writeFileSync(path, source);
  return path;
}

export interface ProbeOutcome {
  ok: boolean;
  value?: unknown;
  chain?: string[];
  name?: string;
  status?: number;
  code?: string;
  requestId?: string;
  message?: string;
}

export interface TscResult {
  ran: boolean;
  exit: number | null;
  errors: Array<{ line: number; message: string }>;
  output: string;
}

/**
 * Type-check one consumer file with the repo's TypeScript, strict, nodenext, Node types available.
 * The consumer imports the SDK by absolute path; its .d.mts files are what is checked against.
 */
export async function tscCheck(scratch: string, consumer: string, options: { skipLibCheck?: boolean } = {}): Promise<TscResult> {
  const root = repoRoot();
  const tsc = join(root, "node_modules", "typescript", "bin", "tsc");
  if (!existsSync(tsc)) return { ran: false, exit: null, errors: [], output: "typescript is not installed in the repo" };
  const file = join(scratch, "consumer.mts");
  writeFileSync(file, consumer);
  const config = {
    compilerOptions: {
      target: "ES2022",
      module: "NodeNext",
      moduleResolution: "NodeNext",
      strict: true,
      noEmit: true,
      skipLibCheck: options.skipLibCheck ?? true,
      types: ["node"],
      typeRoots: [join(root, "node_modules", "@types")],
    },
    files: ["consumer.mts"],
  };
  writeFileSync(join(scratch, "tsconfig.json"), JSON.stringify(config, null, 2));
  const result = await runProcess(process.execPath, [tsc, "-p", join(scratch, "tsconfig.json"), "--pretty", "false"], { cwd: scratch, timeoutMs: 180_000 });
  const errors = [...result.stdout.matchAll(/consumer\.mts\((\d+),\d+\): error (TS\d+: .*)/g)].map((match) => ({ line: Number(match[1]), message: match[2]! }));
  return { ran: true, exit: result.exit, errors, output: tail(result.stdout + result.stderr, 30) };
}

/** An import specifier for the SDK entry, relative to the consumer in scratch. */
export function importPath(scratch: string, entry: string): string {
  const rel = relative(scratch, entry).split("\\").join("/");
  return rel.startsWith(".") ? rel : `./${rel}`;
}

/** Every declaration file of the TS package (the dir of the entry and below). */
export function declarationFiles(subject: Subject): string[] {
  const pkg = tsPackage(subject);
  if (!pkg) return [];
  return listFiles(pkg.dir)
    .filter((file) => /\.d\.(m|c)?ts$/.test(file))
    .map((file) => join(pkg.dir, file));
}

/** The JSDoc `@example` blocks of a declaration text, with the line each starts on. */
export function examplesOf(text: string): Array<{ code: string; line: number }> {
  const out: Array<{ code: string; line: number }> = [];
  for (const block of text.matchAll(/\/\*\*([\s\S]*?)\*\//g)) {
    const body = block[1]!;
    const start = text.slice(0, block.index).split("\n").length;
    const lines = body.split("\n").map((line) => line.replace(/^\s*\* ?/, ""));
    for (let index = 0; index < lines.length; index += 1) {
      if (!/^@example\b/.test(lines[index]!.trim())) continue;
      const code: string[] = [];
      const inline = lines[index]!.trim().replace(/^@example\s*/, "");
      if (inline) code.push(inline);
      for (let next = index + 1; next < lines.length && !/^@\w/.test(lines[next]!.trim()); next += 1) code.push(lines[next]!);
      const joined = code.join("\n").replace(/^```\w*\n?|```\s*$/gm, "").trim();
      if (joined) out.push({ code: joined, line: start + index });
    }
  }
  return out;
}

/** Text of a file in the subject, or undefined. */
export function readText(path: string): string | undefined {
  return existsSync(path) ? readFileSync(path, "utf8") : undefined;
}
