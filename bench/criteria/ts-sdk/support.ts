// Helpers shared by the TypeScript SDK criteria: a probe adapter (to see what an SDK threw, which the
// host reports only by class name), a strict tsc run over a consumer file, and readers over the
// package's declaration files. Nothing here names an operation; callers pass role bindings.
//
// Exemplar safety (C2 follow-up). A probe adapter that brings its own construct() replaces the
// subject's adapter, so every probe constructs through constructPrelude(): the subject's own
// construct when it has one (stripe-node takes its key first and its host as host/port/protocol),
// else new <client export>({ baseUrl, ...credentials, ...options }) as the host does. Consumers that
// tsc checks import the client the way its declarations export it (clientImport: a named export, or
// the default of a CommonJS `export =`). Option names an SDK takes for the retry count are read from
// its declarations (optionDialect), never assumed.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { pathToFileURL } from "node:url";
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

/** The subject's own construct adapter (an exemplar whose client is not built from { baseUrl, ...credentials }), as a file URL. */
export function subjectAdapterUrl(subject: Subject): string | undefined {
  const path = subject.hosts?.ts?.adapter;
  return path ? pathToFileURL(path).href : undefined;
}

/**
 * Source lines for a probe adapter module: benchConstruct(ctx, extra) builds the client the way the
 * subject is built (its own construct adapter when it has one, else the client export with
 * { baseUrl, ...credentials, ...options }), with `extra` merged into the options. Every adapter a
 * criterion writes constructs through it, so it never replaces how an exemplar is built.
 */
export function constructPrelude(subject: Subject): string {
  const url = subjectAdapterUrl(subject);
  const clientExport = tsPackage(subject)?.clientExport;
  return `const BENCH_SUBJECT = ${url ? `await import(${JSON.stringify(url)})` : "undefined"};
const BENCH_CLIENT_EXPORT = ${JSON.stringify(clientExport ?? null)};
function benchClientClass(module) {
  if (BENCH_CLIENT_EXPORT && typeof module[BENCH_CLIENT_EXPORT] === "function") return module[BENCH_CLIENT_EXPORT];
  const named = Object.entries(module).find(([key, value]) => key.endsWith("Client") && typeof value === "function");
  return named ? named[1] : module.default;
}
function benchConstruct(ctx, extra) {
  const options = { ...(ctx.options ?? {}), ...(extra ?? {}) };
  if (BENCH_SUBJECT && typeof BENCH_SUBJECT.construct === "function") return BENCH_SUBJECT.construct({ ...ctx, options });
  const Client = benchClientClass(ctx.module);
  return new Client({ baseUrl: ctx.baseUrl, ...ctx.credentials, ...options });
}
`;
}

/** The construct export of a probe adapter that builds the client as the subject is built. */
export const CONSTRUCT_EXPORT = "export function construct(ctx) { return benchConstruct(ctx); }\n";

export interface OptionDialect {
  /** The option that sets the retry count, on the client and per request (maxRetries, maxNetworkRetries). */
  retries: string;
}

const dialects = new Map<string, OptionDialect>();

/**
 * The names this SDK's declarations use for request options, read from its declaration files: the
 * retry count is `maxRetries` (openai-node, Lockstep kits) or `maxNetworkRetries` (stripe-node).
 * Only property declarations count (`  maxRetries?: number;` on a line of its own): a function
 * parameter of the same name (stripe-node's `_shouldRetry(res, numRetries, maxRetries: number)`) is
 * not an option, and counting it made stripe-node read as `maxRetries`.
 */
export function optionDialect(subject: Subject): OptionDialect {
  const hit = dialects.get(subject.root);
  if (hit) return hit;
  const counts = new Map<string, number>();
  for (const file of declarationFiles(subject)) {
    const text = readFileSync(file, "utf8");
    for (const name of ["maxRetries", "maxNetworkRetries"]) counts.set(name, (counts.get(name) ?? 0) + (text.match(new RegExp(`^\\s*(?:readonly\\s+)?${name}\\??\\s*:[^,()]*;?\\s*$`, "gm"))?.length ?? 0));
  }
  const retries = (counts.get("maxRetries") ?? 0) === 0 && (counts.get("maxNetworkRetries") ?? 0) > 0 ? "maxNetworkRetries" : "maxRetries";
  const dialect = { retries };
  dialects.set(subject.root, dialect);
  return dialect;
}

const importForms = new Map<string, Promise<"named" | "default" | undefined>>();

/**
 * An import line that binds the subject's client class as a value named `alias` in a consumer in
 * `scratch`: `import { X as alias }` when the declarations export it by name, else `import alias`
 * (the default of a CommonJS `export =`, as stripe-node's types do). tsc decides, once per entry.
 */
export async function clientImport(scratch: string, subject: Subject, alias = "Client"): Promise<{ line: string; form: "named" | "default" } | undefined> {
  const pkg = tsPackage(subject);
  if (!pkg) return undefined;
  const key = `${pkg.entry}\0${pkg.clientExport}`;
  let form = importForms.get(key);
  if (!form) {
    form = (async () => {
      const dir = join(scratch, "import-probe");
      mkdirSync(dir, { recursive: true });
      const spec = JSON.stringify(importPath(dir, pkg.entry));
      for (const candidate of ["named", "default"] as const) {
        const line = candidate === "named" ? `import { ${pkg.clientExport} as Probe } from ${spec};` : `import Probe from ${spec};`;
        const checked = await tscCheck(dir, `${line}\nexport type Instance = InstanceType<typeof Probe>;\nexport const value: unknown = Probe;\n`);
        if (checked.ran && checked.errors.length === 0) return candidate;
      }
      return undefined;
    })();
    importForms.set(key, form);
  }
  const chosen = await form;
  if (!chosen) return undefined;
  const spec = JSON.stringify(importPath(scratch, pkg.entry));
  return { form: chosen, line: chosen === "named" ? `import { ${pkg.clientExport} as ${alias} } from ${spec};` : `import ${alias} from ${spec};` };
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
 * Keys in `probes` become adapter operation keys; bind them with { kind: "adapter" }. The client is
 * constructed as the subject is (constructPrelude), and request options use the SDK's own names.
 */
export function writeProbeAdapter(scratch: string, probes: Record<string, ProbeSpec>, subject?: Subject): string {
  const path = join(scratch, "probe-adapter.mjs");
  const retries = subject ? optionDialect(subject).retries : "maxRetries";
  const source = `// bench probe adapter (written by bench/criteria/ts-sdk/support.ts)
${subject ? `${constructPrelude(subject)}${CONSTRUCT_EXPORT}` : ""}const PROBES = ${JSON.stringify(probes)};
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
  if (ctx.options && ctx.options.maxRetries !== undefined) opts[${JSON.stringify(retries)}] = ctx.options.maxRetries;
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

/**
 * The "." entry of a package.json exports field: exports["."], or exports itself when its keys are
 * conditions, not subpaths (stripe-node: { browser, worker, default: { import, require } }), or a string.
 */
export function rootExport(exportsField: unknown): unknown {
  if (typeof exportsField === "string" || Array.isArray(exportsField)) return exportsField;
  if (!exportsField || typeof exportsField !== "object") return undefined;
  const keys = Object.keys(exportsField);
  if (keys.some((key) => key.startsWith("."))) return (exportsField as Record<string, unknown>)["."];
  return exportsField;
}

/**
 * Resolve an exports entry the way Node and TypeScript do: walk condition objects in key order and take
 * the first key in `conditions` (or "default"). Returns the target path, or undefined.
 */
export function resolveConditions(entry: unknown, conditions: readonly string[]): string | undefined {
  if (typeof entry === "string") return entry;
  if (Array.isArray(entry)) {
    for (const item of entry) {
      const hit = resolveConditions(item, conditions);
      if (hit) return hit;
    }
    return undefined;
  }
  if (!entry || typeof entry !== "object") return undefined;
  for (const [key, value] of Object.entries(entry as Record<string, unknown>)) {
    if (key !== "default" && !conditions.includes(key)) continue;
    const hit = resolveConditions(value, conditions);
    if (hit) return hit;
  }
  return undefined;
}

/** The ESM and CJS builds of the TS package under Node's conditions, as absolute paths (main as the CJS fallback). */
export function packageBuilds(subject: Subject): { dir: string; esm?: string; cjs?: string } | undefined {
  const pkg = tsPackage(subject);
  if (!pkg) return undefined;
  const dir = packageRootOf(pkg.entry);
  if (!dir) return undefined;
  const json = JSON.parse(readFileSync(join(dir, "package.json"), "utf8")) as { main?: string; module?: string; type?: string; exports?: unknown };
  const root = rootExport(json.exports);
  const esm = resolveConditions(root, ["import", "node"]) ?? json.module;
  const cjs = resolveConditions(root, ["require", "node"]) ?? json.main;
  const abs = (file: string | undefined): string | undefined => (file ? join(dir, file) : undefined);
  const esmPath = abs(esm);
  const cjsPath = abs(cjs);
  // A main that is the ESM file (type: module) is not a CommonJS build.
  return { dir, ...(esmPath ? { esm: esmPath } : {}), ...(cjsPath && cjsPath !== esmPath && !(json.type === "module" && !/\.c[jt]s$/.test(cjsPath)) ? { cjs: cjsPath } : {}) };
}
