import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { spawn } from "node:child_process";
import ts from "typescript";
import { introspectNpm, mapOpsToExports, type AdaptMapping } from "../../src/adapt.js";
import { generateWithOpenApiGenerator } from "./compare-generator.js";
import { COMPARE_OPPONENTS, type CompareFamily, type CompareOpponentId } from "./compare-spec.js";
import { writeCompareRaw } from "./compare-raw.js";
import { deriveCompareTasks, seatCompareTasks, type CompareTask, type CompareTaskKind } from "./compare-tasks.js";
import { cursorFromPage } from "./page-cursor.js";
import { generateSurfaces, parseOpenApi } from "./compat.js";
import { clientClassName } from "../../src/legacy-emit/plan.js";
import type { ApiIR } from "../../src/ir.js";
import { BENCHMARK_PAIRS, sliceIr } from "./kit-benchmark.js";
import { packageRoot } from "../../src/project.js";
import { startReferenceServer, type ServeHandle } from "../../src/serve.js";
import { writeGenerated } from "../../src/write.js";

export const COMPARE_B_SPECS = [
  { id: "harbor", spec: "examples/harbor/openapi.yaml" },
  { id: "polar-slice", spec: "test/fixtures/polar-slice.yaml" },
  { id: "pokeapi-slice", spec: "test/fixtures/pokeapi-slice.yaml" },
] as const;

export const COMPARE_B_FAMILY_OPPONENTS: Record<CompareFamily, CompareOpponentId> = {
  "free-generator": "openapi-generator-ts",
  "commercial-generator": "polar",
  "handwritten-mature": "stripe",
  "handwritten-small": "resend",
  "no-sdk": "raw-fetch",
  lockstep: "lockstep",
};

export const COMPARE_B_K10_SPECS = [
  { id: "stripe", ops: 16 },
  { id: "polar", ops: 16 },
  { id: "cloudflare", ops: 16 },
  { id: "square", ops: 16 },
  { id: "adyen", ops: 12 },
] as const;

const PUBLISHED_INSTALL: Partial<Record<CompareOpponentId, { pkg: string; version: string }>> = {
  polar: { pkg: "@polar-sh/sdk", version: "0.49.0" },
  stripe: { pkg: "stripe", version: "22.5.0" },
  cloudflare: { pkg: "cloudflare", version: "7.1.0" },
  adyen: { pkg: "@adyen/api-library", version: "32.0.0" },
};

export function isK10Spec(id: string): boolean {
  return COMPARE_B_K10_SPECS.some((row) => row.id === id);
}

export function k10SpecPath(root: string, id: string): string {
  const pair = BENCHMARK_PAIRS.find((row) => row.id === id);
  if (!pair) throw new Error(`unknown K10 vendor ${id}`);
  if (pair.localSpec) return resolve(root, pair.localSpec);
  return resolve(root, "experiments/benchmark/specs", `${id}.spec`);
}

export function loadK10Slice(root: string, id: string): ApiIR {
  const pair = BENCHMARK_PAIRS.find((row) => row.id === id);
  if (!pair) throw new Error(`unknown K10 vendor ${id}`);
  return sliceIr(parseOpenApi(id, readFileSync(k10SpecPath(root, id), "utf8")), pair.prefer);
}

export function sliceOpCount(ir: ApiIR): number {
  return ir.resources.reduce((sum, row) => sum + row.operations.length, 0);
}

export function opponentsForSpec(specId: string): CompareOpponentId[] {
  if (!isK10Spec(specId)) return Object.values(COMPARE_B_FAMILY_OPPONENTS);
  return (Object.keys(COMPARE_B_FAMILY_OPPONENTS) as CompareFamily[]).map((family) => {
    const match = COMPARE_OPPONENTS.find((row) => row.family === family && row.id === specId);
    return match?.id ?? COMPARE_B_FAMILY_OPPONENTS[family];
  });
}

export interface CompareMethod {
  name: string;
  fn: (...args: unknown[]) => unknown;
  operationId?: string;
}

/** First Polar published cell. Walker, not adapt. Do not replace quietly. */
export const POLAR_B_WALKER_FIRST = {
  spec: "polar-slice",
  opponent: "polar" as const,
  completed: 2,
  attempted: 5,
  wrongGuesses: 24,
  reason:
    "B walked the object tree and ranked alias tokens. Polar 0.49.0 get takes { id }; the first positional call returned an HTTP error and later shapes were skipped. The two finished tasks were missing and rate-limit.",
};

export interface WalkResult {
  ok: boolean;
  detail: string;
  wrongGuesses: number;
  sourceReads: number;
  guesses: string[];
}

export interface CompareBRow {
  kind: CompareTaskKind;
  ask: string;
  ok: boolean;
  detail: string;
  wrongGuesses: number;
  sourceReads: number;
  guesses: string[];
}

export const VENDOR_NOT_COMPARABLE =
  "NOT COMPARABLE: the server is derived from the spec, the vendor client targets the live API";

export const VENDOR_FAMILIES = new Set<CompareFamily>([
  "commercial-generator",
  "handwritten-mature",
  "handwritten-small",
]);

export function vendorNotComparable(family: CompareFamily): boolean {
  return VENDOR_FAMILIES.has(family);
}

export interface CompareBCell {
  spec: string;
  opponent: CompareOpponentId;
  family: CompareFamily;
  completed: number;
  attempted: number;
  wrongGuesses: number;
  sourceReads: number;
  skip?: string;
  comparable?: boolean;
  note?: string;
  rows: CompareBRow[];
}

export interface CompareBReport {
  date: string;
  rule: string;
  polarWalkerFirst?: typeof POLAR_B_WALKER_FIRST;
  cells: CompareBCell[];
}

const KIND_TOKENS: Record<CompareTaskKind, string[]> = {
  read: ["get", "retrieve", "fetch", "find", "show", "read"],
  "list-filter": ["list", "search", "filter", "findall", "all"],
  cursor: ["list", "page", "next", "cursor"],
  nested: ["items", "list", "get", "lineitems"],
  "create-read": ["create", "add", "insert", "new", "post"],
  missing: ["get", "retrieve", "fetch", "find", "show"],
  "rate-limit": ["get", "retrieve", "fetch", "find", "show"],
};

function familyOf(id: CompareOpponentId): CompareFamily {
  const row = COMPARE_OPPONENTS.find((item) => item.id === id);
  if (!row) throw new Error(`undeclared opponent ${id}`);
  return row.family;
}

const SKIP_KEYS = new Set([
  "lastRequest",
  "lastResponse",
  "request",
  "constructor",
  "then",
  "configuration",
  "middleware",
  "options",
  "headers",
  "clone",
  "fetchApi",
  "createFetchParams",
  "withMiddleware",
  "withPreMiddleware",
  "withPostMiddleware",
  "accessToken",
  "apiKey",
  "basePath",
]);

export function discoverMethods(root: object, prefix = "", depth = 0): CompareMethod[] {
  if (!root || typeof root !== "object" || Array.isArray(root) || depth > 3) return [];
  const names = new Set<string>();
  for (let cur: object | null = root; cur && cur !== Object.prototype && cur !== Array.prototype; cur = Object.getPrototypeOf(cur)) {
    for (const key of Object.getOwnPropertyNames(cur)) names.add(key);
  }
  const out: CompareMethod[] = [];
  for (const key of names) {
    if (SKIP_KEYS.has(key) || key.startsWith("_") || key.endsWith("Raw")) continue;
    let value: unknown;
    try {
      value = (root as Record<string, unknown>)[key];
    } catch {
      continue;
    }
    const name = prefix ? `${prefix}.${key}` : key;
    if (typeof value === "function") out.push({ name, fn: (value as (...args: unknown[]) => unknown).bind(root) });
    else if (value && typeof value === "object" && !Array.isArray(value)) {
      out.push(...discoverMethods(value as object, name, depth + 1));
    }
  }
  return out;
}

export function lookupExport(root: unknown, target: string): CompareMethod["fn"] | undefined {
  const parts = target.split(".").filter(Boolean);
  const walk = (start: unknown, bits: string[]): CompareMethod["fn"] | undefined => {
    let ctx = start;
    let fn: CompareMethod["fn"] | undefined;
    for (const part of bits) {
      if (ctx == null || (typeof ctx !== "object" && typeof ctx !== "function")) return undefined;
      let next: unknown;
      try {
        next = (ctx as Record<string, unknown>)[part];
      } catch {
        return undefined;
      }
      if (typeof next === "function") {
        fn = (next as (...args: unknown[]) => unknown).bind(ctx);
        ctx = next;
      } else if (next && typeof next === "object") {
        ctx = next;
        fn = undefined;
      } else {
        return undefined;
      }
    }
    return fn;
  };
  const direct = walk(root, parts);
  if (direct) return direct;
  if (parts.length > 1 && /^[A-Z]/.test(parts[0] ?? "")) return walk(root, parts.slice(1));
  return undefined;
}

export function methodsFromAdapt(client: object, mappings: AdaptMapping[]): CompareMethod[] {
  const out: CompareMethod[] = [];
  for (const row of mappings) {
    if (!row.target) continue;
    const fn = lookupExport(client, row.target);
    if (!fn) continue;
    out.push({ name: row.target, fn, operationId: row.operationId });
  }
  return out;
}

export function harnessGuard(adaptMapped: number, bVisible: number): string | undefined {
  if (adaptMapped <= 0) return undefined;
  if (bVisible <= 0) return `harness defect: adapt mapped ${adaptMapped} methods, B bound 0`;
  if (bVisible / adaptMapped < 0.8) {
    return `harness defect: B bound ${bVisible} of ${adaptMapped} adapt-mapped methods`;
  }
  return undefined;
}

function tokens(task: CompareTask): string[] {
  return [...KIND_TOKENS[task.kind], ...task.resource.split(/[^a-z0-9]+/i), ...task.path.split(/[^a-z0-9]+/i)]
    .map((bit) => bit.toLowerCase())
    .filter((bit) => bit.length > 1 && !/^v\d+$/.test(bit));
}

function scoreMethod(name: string, task: CompareTask): number {
  const bits = name.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
  const want = tokens(task);
  let score = 0;
  for (const bit of bits) {
    for (const token of want) {
      if (bit === token) score += 3;
      else if (token.includes(bit) || bit.includes(token)) score += 1;
    }
  }
  return score - name.split(".").length;
}

function ranked(methods: CompareMethod[], task: CompareTask): CompareMethod[] {
  return methods.slice().sort((a, b) => scoreMethod(b.name, task) - scoreMethod(a.name, task) || a.name.localeCompare(b.name));
}

function preferred(methods: CompareMethod[], task: CompareTask): CompareMethod[] {
  const mapped = methods.filter((row) => row.operationId === task.operationId);
  if (mapped.length) return mapped;
  return ranked(methods, task);
}

function unwrap(value: unknown): unknown {
  if (value && typeof value === "object" && "status" in value && "body" in value) return (value as { body: unknown }).body;
  return value;
}

function statusOf(result: { value?: unknown; error?: unknown }): number | undefined {
  for (const side of [result.error, result.value]) {
    if (!side || typeof side !== "object") continue;
    const rec = side as { status?: unknown; statusCode?: unknown; response?: { status?: unknown } };
    if (typeof rec.status === "number") return rec.status;
    if (typeof rec.statusCode === "number") return rec.statusCode;
    if (typeof rec.response?.status === "number") return rec.response.status;
  }
  return undefined;
}

function errorName(error: unknown): string {
  if (error && typeof error === "object" && "name" in error) return String((error as { name: unknown }).name);
  if (error instanceof Error) return error.name;
  return "";
}

function pickId(value: unknown): unknown {
  const rec = unwrap(value);
  if (rec && typeof rec === "object" && rec && "id" in rec) return (rec as { id: unknown }).id;
  return undefined;
}

function listRows(value: unknown): unknown[] {
  let inner = unwrap(value);
  for (let hop = 0; hop < 3; hop += 1) {
    if (Array.isArray(inner)) return inner;
    if (!inner || typeof inner !== "object") return [];
    const rec = inner as Record<string, unknown>;
    for (const key of ["data", "items", "results"]) {
      if (Array.isArray(rec[key])) return rec[key] as unknown[];
    }
    if (rec.result !== undefined) {
      inner = rec.result;
      continue;
    }
    return [];
  }
  return [];
}

function pageCursor(value: unknown): unknown {
  return cursorFromPage(unwrap(value));
}

function samePage(first: unknown, second: unknown): boolean {
  return JSON.stringify(listRows(first)) === JSON.stringify(listRows(second));
}

async function oneCall(fn: CompareMethod["fn"], shape: unknown[]): Promise<{ value?: unknown; error?: unknown }> {
  try {
    return { value: await fn(...shape) };
  } catch (error) {
    return { error };
  }
}

function shapesFor(task: CompareTask, extra?: unknown): unknown[][] {
  if (task.kind === "create-read" && extra === undefined) {
    const body = task.createBody ?? {};
    const shapes: unknown[][] = [[body]];
    if (body && typeof body === "object" && !Array.isArray(body)) {
      const rec = body as Record<string, unknown>;
      shapes.push([{ newCustomer: rec }], [{ customer: rec }], [{ requestBody: rec }]);
    }
    return shapes;
  }
  const id =
    extra !== undefined
      ? (pickId(extra) ?? (typeof extra === "string" || typeof extra === "number" ? extra : undefined))
      : task.kind === "missing"
        ? task.missingId
        : task.id;
  const rec: Record<string, unknown> = {};
  if (id !== undefined && task.kind !== "list-filter" && task.kind !== "cursor") rec.id = id;
  if (task.filter) rec[task.filter.name] = task.filter.value;
  if (task.kind === "cursor") rec[task.limitParam ?? "limit"] = 1;
  const shapes: unknown[][] = [];
  if (Object.keys(rec).length) shapes.push([rec]);
  if (id !== undefined && task.kind !== "list-filter" && task.kind !== "cursor") shapes.push([id]);
  return shapes.length ? shapes : [[]];
}

async function callUntilCheck(
  method: CompareMethod,
  task: CompareTask,
  extra?: unknown,
): Promise<{ result: { value?: unknown; error?: unknown }; passed: boolean }> {
  const shapes = shapesFor(task, extra);
  let last: { value?: unknown; error?: unknown } = { error: new Error("no call") };
  for (const shape of shapes) {
    last = await oneCall(method.fn, shape);
    if (!checkTask(task, last, extra)) return { result: last, passed: true };
  }
  return { result: last, passed: false };
}

function checkTask(task: CompareTask, result: { value?: unknown; error?: unknown }, extra?: unknown): string | undefined {
  const status = statusOf(result);
  if (task.kind === "missing") {
    return status === 404 || errorName(result.error).includes("NotFound") ? undefined : "expected 404";
  }
  if (task.kind === "rate-limit") {
    if (status === 429 || errorName(result.error).includes("RateLimit")) return undefined;
    if (pickId(result.value) !== undefined && String(pickId(result.value)) === String(task.id)) return undefined;
    return "expected 429 or a retried read";
  }
  if (result.error) return errorName(result.error) || (result.error instanceof Error ? result.error.message : String(result.error));
  if (task.kind === "read") return String(pickId(result.value)) === String(task.id) ? undefined : "id mismatch";
  if (task.kind === "list-filter") {
    const rows = listRows(result.value);
    if (!task.filter) return "no filter";
    if (!rows.length) return "empty filter";
    return rows.every((row) => row && typeof row === "object" && String((row as Record<string, unknown>)[task.filter!.name]) === String(task.filter!.value))
      ? undefined
      : "filter leaked";
  }
  if (task.kind === "cursor") return extra !== undefined ? undefined : "no next page";
  if (task.kind === "nested") return unwrap(result.value) !== undefined ? undefined : "nested failed";
  if (task.kind === "create-read") {
    const createdId = pickId(extra);
    const got = pickId(result.value);
    return createdId !== undefined && String(createdId) === String(got) ? undefined : "create-read mismatch";
  }
  return "unchecked";
}

export async function walkSurface(methods: CompareMethod[], task: CompareTask): Promise<WalkResult> {
  const guesses: string[] = [];
  const limit = 8;
  const mappedOnly = methods.some((row) => row.operationId === task.operationId);
  if (task.kind === "create-read") {
    const creates = preferred(methods, task).slice(0, limit);
    const getTask = { ...task, kind: "read" as const, operationId: task.createGetOperationId ?? task.operationId };
    const gets = preferred(methods, getTask).slice(0, limit);
    for (const create of creates) {
      guesses.push(create.name);
      let created: { value?: unknown; error?: unknown } | undefined;
      for (const shape of shapesFor(task)) {
        created = await oneCall(create.fn, shape);
        if (pickId(created.value) !== undefined) break;
      }
      if (!created || pickId(created.value) === undefined) continue;
      for (const get of gets) {
        guesses.push(get.name);
        const got = await callUntilCheck(get, task, created.value);
        if (got.passed) {
          return { ok: true, detail: "ok", wrongGuesses: Math.max(0, guesses.length - 2), sourceReads: 0, guesses };
        }
      }
    }
    return {
      ok: false,
      detail: "create-read failed",
      wrongGuesses: mappedOnly ? 0 : guesses.length,
      sourceReads: 0,
      guesses,
    };
  }
  if (task.kind === "cursor") {
    for (const method of preferred(methods, task).slice(0, limit)) {
      guesses.push(method.name);
      const query = { [task.limitParam ?? "limit"]: 1 };
      let first: { value?: unknown; error?: unknown } | undefined;
      for (const shape of [[query], [query, {}], []]) {
        first = await oneCall(method.fn, shape);
        if (!first.error || listRows(first.value).length || unwrap(first.value) !== undefined) break;
      }
      if (!first) continue;
      if (first.error && listRows(first.value).length === 0 && unwrap(first.value) === undefined) continue;
      const cursor = pageCursor(first.value);
      // No cursor on page one means this surface never proved it paginates.
      if (cursor === undefined) continue;
      const second = await oneCall(method.fn, [{ ...query, [task.cursorParam ?? "cursor"]: cursor }]);
      // A page two that replays page one is a surface ignoring the cursor.
      if (samePage(first.value, second.value)) continue;
      const detail = checkTask(task, second, second.value);
      if (!detail) return { ok: true, detail: "ok", wrongGuesses: guesses.length - 1, sourceReads: 0, guesses };
    }
    return { ok: false, detail: "cursor failed", wrongGuesses: mappedOnly ? 0 : guesses.length, sourceReads: 0, guesses };
  }
  let lastDetail = "no method passed";
  for (const method of preferred(methods, task).slice(0, limit)) {
    guesses.push(method.name);
    const walk = await callUntilCheck(method, task);
    if (walk.passed) return { ok: true, detail: "ok", wrongGuesses: guesses.length - 1, sourceReads: 0, guesses };
    lastDetail = checkTask(task, walk.result) ?? lastDetail;
  }
  return { ok: false, detail: lastDetail, wrongGuesses: mappedOnly ? 0 : guesses.length, sourceReads: 0, guesses };
}

function transpile(dir: string, files: string[]): void {
  const paths = files.map((name) => join(dir, name));
  const program = ts.createProgram(paths, {
    module: ts.ModuleKind.ESNext,
    target: ts.ScriptTarget.ES2022,
    lib: ["lib.es2022.d.ts", "lib.dom.d.ts"],
    skipLibCheck: true,
    noEmitOnError: false,
  });
  program.emit();
}

async function loadLockstep(ir: ApiIR, dir: string, server: ServeHandle): Promise<CompareMethod[] | string> {
  // The whole kit, loaded through the build it ships (dist/sdk.mjs re-exports the dist/sdk module tree).
  writeGenerated(dir, generateSurfaces(ir, { sanitizeIds: true }).files);
  try {
    const mod = (await import(pathToFileURL(join(dir, "dist/sdk.mjs")).href)) as Record<string, unknown>;
    const Ctor = mod[clientClassName(ir)] as new (opts: { baseUrl: string; apiKey?: string }) => object;
    if (typeof Ctor !== "function") return `lockstep client ${clientClassName(ir)} missing after emit`;
    const client = new Ctor({ baseUrl: server.url, ...(server.token ? { apiKey: server.token } : {}) });
    return discoverMethods(client);
  } catch (error) {
    return `lockstep emit failed: ${error instanceof Error ? error.message : String(error)}`;
  }
}

async function loadRaw(ir: ReturnType<typeof parseOpenApi>, dir: string, server: ServeHandle): Promise<CompareMethod[]> {
  writeCompareRaw(dir, ir, "ts");
  transpile(dir, ["raw.ts"]);
  const mod = (await import(pathToFileURL(join(dir, "raw.js")).href)) as Record<string, unknown>;
  const ctx = { baseUrl: server.url, token: server.token };
  return Object.entries(mod)
    .filter(([, value]) => typeof value === "function")
    .map(([name, fn]) => ({
      name,
      fn: (input?: unknown, extra?: unknown) => (fn as (...args: unknown[]) => unknown)(input, extra ?? ctx),
    }));
}

function skipReason(opponent: CompareOpponentId, specId: string, generator: boolean): string | undefined {
  if (vendorNotComparable(familyOf(opponent))) return undefined;
  if (opponent === "lockstep" || opponent === "raw-fetch" || opponent === "raw-requests") return undefined;
  if (opponent === "openapi-generator-ts" || opponent === "openapi-generator-py") {
    return generator ? undefined : "generator disabled";
  }
  if (isK10Spec(specId)) {
    if (opponent === specId) return undefined;
    return `skip: ${opponent} has no artifact for the ${specId} K10 slice`;
  }
  if (opponent === "polar" && specId === "polar-slice") return undefined;
  return `skip: ${opponent} has no same-shaped spec in the docs-run set`;
}

function runCommand(command: string, args: string[], cwd: string): Promise<{ status: number | null; stderr: string }> {
  return new Promise((done) => {
    const child = spawn(command, args, { cwd });
    let stderr = "";
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      done({ status: 1, stderr: "timed out" });
    }, 120_000);
    child.stdout.on("data", (chunk) => {
      stderr += String(chunk);
    });
    child.stderr.on("data", (chunk) => {
      stderr += String(chunk);
    });
    child.on("close", (status) => {
      clearTimeout(timer);
      done({ status, stderr });
    });
    child.on("error", (error) => {
      clearTimeout(timer);
      done({ status: 1, stderr: error.message });
    });
  });
}

function listFiles(dir: string, suffix: string, acc: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) listFiles(path, suffix, acc);
    else if (name.endsWith(suffix)) acc.push(path);
  }
  return acc;
}

function transpileTree(root: string): void {
  for (const file of listFiles(root, ".ts")) {
    const js = ts
      .transpileModule(readFileSync(file, "utf8"), {
        compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
        fileName: file,
      })
      .outputText.replace(/from ["'](\.[^"']+)["']/g, (all, spec: string) =>
        spec.endsWith(".js") ? all : `from "${spec}.js"`,
      );
    writeFileSync(file.replace(/\.ts$/, ".js"), js);
  }
}

async function loadOpenApiGenerator(
  specPath: string,
  specId: string,
  root: string,
  server: ServeHandle,
): Promise<CompareMethod[] | string> {
  const outRel = `experiments/compare/openapi-ts/${specId}`;
  const outDir = join(root, outRel);
  const generated = await generateWithOpenApiGenerator({
    specPath,
    outDir,
    generator: "typescript-fetch",
    cwd: root,
  });
  if (!generated.ok) return generated.detail;
  try {
    transpileTree(outDir);
    const mod = (await import(pathToFileURL(join(outDir, "index.js")).href)) as Record<string, unknown>;
    const Configuration = mod.Configuration as new (opts: { basePath: string; accessToken?: string }) => object;
    if (typeof Configuration !== "function") return "openapi-generator Configuration missing";
    const config = new Configuration({ basePath: server.url, accessToken: server.token });
    const methods: CompareMethod[] = [];
    for (const [name, Ctor] of Object.entries(mod)) {
      if (!name.endsWith("Api") || typeof Ctor !== "function") continue;
      const api = new (Ctor as new (cfg: object) => object)(config);
      methods.push(...discoverMethods(api, name.replace(/Api$/, "").toLowerCase()));
    }
    return methods.length ? methods : "openapi-generator client exposed no methods";
  } catch (error) {
    return `openapi-generator load failed: ${error instanceof Error ? error.message : String(error)}`;
  }
}

async function importPublished(dir: string, pkg: string): Promise<unknown> {
  try {
    return createRequire(join(dir, "package.json"))(pkg);
  } catch {
    const pkgDir = join(dir, "node_modules", ...pkg.split("/"));
    const manifest = JSON.parse(readFileSync(join(pkgDir, "package.json"), "utf8")) as {
      exports?: { "."?: { import?: string } | string };
      module?: string;
      main?: string;
    };
    const exp = manifest.exports?.["."];
    const rel = (typeof exp === "string" ? exp : exp?.import) ?? manifest.module ?? manifest.main;
    if (!rel) throw new Error(`${pkg} has no entry`);
    return import(pathToFileURL(join(pkgDir, rel)).href);
  }
}

function asCtor(mod: unknown, names: string[]): new (...args: never[]) => object {
  if (typeof mod === "function") return mod as new (...args: never[]) => object;
  if (!mod || typeof mod !== "object") throw new Error("published export is not a constructor");
  const rec = mod as Record<string, unknown>;
  for (const name of names) {
    if (typeof rec[name] === "function") return rec[name] as new (...args: never[]) => object;
  }
  if (typeof rec.default === "function") return rec.default as new (...args: never[]) => object;
  throw new Error(`no constructor among ${names.join(", ")}`);
}

function makePublishedClient(opponent: CompareOpponentId, mod: unknown, server: ServeHandle): object {
  const url = new URL(server.url);
  if (opponent === "polar") {
    const Polar = asCtor(mod, ["Polar"]);
    return new Polar({ accessToken: server.token, serverURL: server.url } as never);
  }
  if (opponent === "stripe") {
    const Stripe = asCtor(mod, ["Stripe"]);
    return new Stripe(server.token as never, {
      host: url.hostname,
      port: Number(url.port || (url.protocol === "https:" ? 443 : 80)),
      protocol: url.protocol.replace(":", ""),
    } as never);
  }
  if (opponent === "cloudflare") {
    const Cloudflare = asCtor(mod, ["Cloudflare"]);
    return new Cloudflare({ apiToken: server.token, baseURL: server.url } as never);
  }
  if (opponent === "adyen") {
    throw new Error("adyen 32.0.0 has no documented reference-server URL; refusing live TEST");
  }
  throw new Error(`no published constructor for ${opponent}`);
}

async function loadPublished(
  opponent: CompareOpponentId,
  ir: ApiIR,
  server: ServeHandle,
): Promise<CompareMethod[] | string> {
  const install = PUBLISHED_INSTALL[opponent];
  if (!install) return `skip: no published runner for ${opponent}`;
  const dir = `/tmp/lockstep-compare-${opponent}`;
  const installed = await runCommand(
    "npm",
    ["install", "--ignore-scripts", "--prefix", dir, `${install.pkg}@${install.version}`],
    tmpdir(),
  );
  if (installed.status !== 0) return `${opponent} install failed: ${installed.stderr.split("\n").at(-1) ?? "npm"}`;
  try {
    const tree = introspectNpm(dir, install.pkg);
    const mappings = mapOpsToExports(ir, tree, "ts");
    const adaptMapped = mappings.filter((row) => row.target).length;
    const mod = await importPublished(dir, install.pkg);
    const client = makePublishedClient(opponent, mod, server);
    const methods = methodsFromAdapt(client, mappings);
    const defect = harnessGuard(adaptMapped, methods.length);
    if (defect) return defect;
    return methods.length ? methods : `${opponent} client exposed no mapped methods`;
  } catch (error) {
    return `${opponent} load failed: ${error instanceof Error ? error.message : String(error)}`;
  }
}

function writeSliceOpenApi(fullText: string, ir: ApiIR, outPath: string): string {
  const spec = JSON.parse(fullText) as { paths?: Record<string, Record<string, unknown>> };
  const keep = new Set(
    ir.resources.flatMap((resource) => resource.operations.map((op) => `${op.method.toLowerCase()} ${op.path}`)),
  );
  const next: Record<string, Record<string, unknown>> = {};
  for (const [path, item] of Object.entries(spec.paths ?? {})) {
    const filtered: Record<string, unknown> = {};
    for (const [method, op] of Object.entries(item ?? {})) {
      if (keep.has(`${method.toLowerCase()} ${path}`)) filtered[method] = op;
    }
    if (Object.keys(filtered).length) next[path] = filtered;
  }
  spec.paths = next;
  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, `${JSON.stringify(spec)}\n`);
  return outPath;
}

async function runCell(
  ir: ReturnType<typeof parseOpenApi>,
  specId: string,
  specPath: string,
  opponent: CompareOpponentId,
  root: string,
  generator: boolean,
): Promise<CompareBCell> {
  const family = familyOf(opponent);
  const empty = { spec: specId, opponent, family, completed: 0, attempted: 0, wrongGuesses: 0, sourceReads: 0, rows: [] as CompareBRow[] };
  if (vendorNotComparable(family)) {
    return { ...empty, comparable: false, note: VENDOR_NOT_COMPARABLE };
  }
  const skip = skipReason(opponent, specId, generator);
  if (skip) return { ...empty, skip };
  const server = await startReferenceServer(ir);
  const tasks = await seatCompareTasks(deriveCompareTasks(ir), ir, async (path) => {
    const response = await fetch(`${server.url}${path}`, { headers: { authorization: `Bearer ${server.token}` } });
    return response.ok ? ((await response.json()) as unknown) : undefined;
  });
  const work = join(tmpdir(), `lockstep-compare-b-${opponent}-${specId}-${Date.now()}`);
  try {
    let methods: CompareMethod[] | string;
    if (opponent === "lockstep") methods = await loadLockstep(ir, work, server);
    else if (opponent === "raw-fetch") methods = await loadRaw(ir, work, server);
    else if (opponent === "openapi-generator-ts") methods = await loadOpenApiGenerator(specPath, specId, root, server);
    else if (PUBLISHED_INSTALL[opponent]) methods = await loadPublished(opponent, ir, server);
    else return { ...empty, skip: `skip: no runner for ${opponent}` };
    if (typeof methods === "string") return { ...empty, skip: methods };
    const rows: CompareBRow[] = [];
    for (const task of tasks) {
      if (task.kind === "rate-limit") server.armRateLimit(task.method, task.path);
      const walk = await walkSurface(methods, task);
      rows.push({
        kind: task.kind,
        ask: task.ask,
        ok: walk.ok,
        detail: walk.detail,
        wrongGuesses: walk.wrongGuesses,
        sourceReads: walk.sourceReads,
        guesses: walk.guesses,
      });
    }
    return {
      spec: specId,
      opponent,
      family,
      completed: rows.filter((row) => row.ok).length,
      attempted: rows.length,
      wrongGuesses: rows.reduce((sum, row) => sum + row.wrongGuesses, 0),
      sourceReads: rows.reduce((sum, row) => sum + row.sourceReads, 0),
      rows,
    };
  } catch (error) {
    return { ...empty, skip: `${opponent} threw: ${error instanceof Error ? error.message : String(error)}` };
  } finally {
    await server.close();
  }
}

export async function runCompareB(opts?: {
  root?: string;
  out?: string;
  specs?: string[];
  opponents?: CompareOpponentId[];
  docker?: boolean;
  generator?: boolean;
  k10?: boolean;
}): Promise<CompareBReport> {
  const root = opts?.root ?? packageRoot();
  const generator = opts?.generator ?? opts?.docker ?? true;
  const specIds = opts?.specs?.length
    ? opts.specs
    : opts?.k10
      ? COMPARE_B_K10_SPECS.map((row) => row.id)
      : COMPARE_B_SPECS.map((row) => row.id);
  const cells: CompareBCell[] = [];
  for (const specId of specIds) {
    const docs = COMPARE_B_SPECS.find((row) => row.id === specId);
    const ir = docs ? parseOpenApi(docs.id, readFileSync(resolve(root, docs.spec), "utf8")) : loadK10Slice(root, specId);
    const specPath = docs
      ? resolve(root, docs.spec)
      : writeSliceOpenApi(readFileSync(k10SpecPath(root, specId), "utf8"), ir, join(root, "experiments/compare/slices", `${specId}.json`));
    const opponents = (opts?.opponents ?? opponentsForSpec(specId)).filter((id, index, all) => all.indexOf(id) === index);
    for (const opponent of opponents) {
      cells.push(await runCell(ir, specId, specPath, opponent, root, generator));
    }
  }
  const report: CompareBReport = {
    date: new Date().toLocaleDateString("en-CA"),
    rule: "docs-run and K10 specs; vendor cells on a spec-derived server are NOT COMPARABLE; comparable cells are lockstep, raw-fetch, and openapi-generator from the 7.19.0 jar",
    polarWalkerFirst: POLAR_B_WALKER_FIRST,
    cells,
  };
  if (opts?.out) {
    mkdirSync(opts.out, { recursive: true });
    writeFileSync(join(opts.out, "results.json"), `${JSON.stringify(report, null, 2)}\n`);
    writeFileSync(join(opts.out, "REPORT.md"), formatCompareB(report));
  }
  return report;
}

export function compareBIssues(report: CompareBReport): string[] {
  const issues: string[] = [];
  for (const cell of report.cells) {
    if (cell.skip || cell.comparable === false) continue;
    if (!cell.rows.length) issues.push(`${cell.spec}/${cell.opponent}: no task rows`);
    for (const row of cell.rows) {
      if (typeof row.wrongGuesses !== "number") issues.push(`${cell.spec}/${cell.opponent}/${row.kind}: missing wrongGuesses`);
    }
  }
  return issues;
}

function cellResult(cell: CompareBCell): string {
  if (cell.comparable === false) return "NOT COMPARABLE";
  if (cell.skip) return cell.skip;
  return `${cell.completed}/${cell.attempted}`;
}

export function rawFetchPairs(
  cells: CompareBCell[],
): Array<{ spec: string; lockstep?: CompareBCell; raw?: CompareBCell }> {
  const specs = [...new Set(cells.map((cell) => cell.spec))];
  return specs.map((spec) => ({
    spec,
    lockstep: cells.find((cell) => cell.spec === spec && cell.opponent === "lockstep" && !cell.skip),
    raw: cells.find((cell) => cell.spec === spec && cell.opponent === "raw-fetch" && !cell.skip),
  }));
}

function pairLine(pair: { spec: string; lockstep?: CompareBCell; raw?: CompareBCell }): string | undefined {
  if (!pair.lockstep || !pair.raw) return undefined;
  const ours = `${pair.lockstep.completed}/${pair.lockstep.attempted}`;
  const theirs = `${pair.raw.completed}/${pair.raw.attempted}`;
  const winner =
    pair.lockstep.completed === pair.raw.completed
      ? "tie"
      : pair.lockstep.completed > pair.raw.completed
        ? "lockstep"
        : "raw-fetch";
  return `| ${pair.spec} | ${ours} | ${theirs} | ${winner} |`;
}

export function formatCompareB(report: CompareBReport): string {
  const pairs = rawFetchPairs(report.cells).filter((pair) => pair.lockstep && pair.raw);
  const losses = pairs.filter(
    (pair) => pair.lockstep && pair.raw && pair.lockstep.completed < pair.raw.completed,
  );
  const wins = pairs.filter(
    (pair) => pair.lockstep && pair.raw && pair.lockstep.completed > pair.raw.completed,
  );
  return [
    "# Compare instrument B-walker",
    "",
    `Date ${report.date}. ${report.rule}.`,
    "",
    "This row is discoverability, not usability. The agent is a surface walker. It sees method names on one client and the task ask. It does not see the family. Wrong guesses are counted before the first success.",
    "",
    "Vendor cells on a spec-derived reference server are NOT COMPARABLE. The server is derived from the spec. The vendor client targets the live API. A fair vendor comparison is the audit path, not this instrument.",
    "",
    `First Polar published cell (walker, 2026-08-22): ${POLAR_B_WALKER_FIRST.completed}/${POLAR_B_WALKER_FIRST.attempted}, ${POLAR_B_WALKER_FIRST.wrongGuesses} wrong guesses. ${POLAR_B_WALKER_FIRST.reason} That number is not a Polar SDK score.`,
    "Polar re-run (adapt driver): still 2/5, now 0 wrong guesses. The driver invoked customers.get, customers.list, and customers.create. The three misses are Polar inbound validation against the polar-slice Customer (id and email), not missing methods. Kept as history. Not a Polar SDK score.",
    "K10 slices (stripe 16, polar 16, cloudflare 16, square 16, adyen 12) were frozen in the kit campaign. Using them is not spec-shopping.",
    "",
    "## lockstep vs raw-fetch",
    "",
    "These cells are comparable: same spec, same reference server.",
    "",
    losses.length
      ? `Losses (lockstep finishes fewer tasks than raw-fetch): ${losses
          .map((pair) => `${pair.spec} ${pair.lockstep!.completed}/${pair.lockstep!.attempted} vs ${pair.raw!.completed}/${pair.raw!.attempted}`)
          .join("; ")}.`
      : "No lockstep losses against raw-fetch in this run.",
    wins.length
      ? `Wins: ${wins
          .map((pair) => `${pair.spec} ${pair.lockstep!.completed}/${pair.lockstep!.attempted} vs ${pair.raw!.completed}/${pair.raw!.attempted}`)
          .join("; ")}.`
      : "No lockstep wins against raw-fetch in this run.",
    "",
    "| Spec | lockstep | raw-fetch | Winner |",
    "| --- | ---: | ---: | --- |",
    ...pairs.map(pairLine).filter((row): row is string => Boolean(row)),
    "",
    "| Spec | Opponent | Family | result | wrong guesses | source reads | note |",
    "| --- | --- | --- | --- | --- | ---: | --- |",
    ...report.cells.map((cell) =>
      `| ${cell.spec} | ${cell.opponent} | ${cell.family} | ${cellResult(cell)} | ${
        cell.comparable === false ? "" : cell.skip ? "" : String(cell.wrongGuesses)
      } | ${cell.comparable === false ? "" : cell.skip ? "" : String(cell.sourceReads)} | ${
        cell.comparable === false ? VENDOR_NOT_COMPARABLE : (cell.skip ?? cell.note ?? "")
      } |`,
    ),
    "",
    ...report.cells.flatMap((cell) => {
      if (cell.comparable === false || cell.skip || !cell.rows.length) return [];
      return [
        `## ${cell.spec} / ${cell.opponent}`,
        "",
        "| Kind | Ask | Result | wrong guesses | guesses |",
        "| --- | --- | --- | ---: | --- |",
        ...cell.rows.map((row) => `| ${row.kind} | ${row.ask} | ${row.ok ? "ok" : row.detail} | ${row.wrongGuesses} | ${row.guesses.join(", ")} |`),
        "",
      ];
    }),
  ].join("\n");
}
