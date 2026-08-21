import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { spawn } from "node:child_process";
import ts from "typescript";
import { COMPARE_OPPONENTS, type CompareFamily, type CompareOpponentId } from "./compare-spec.js";
import { writeCompareRaw } from "./compare-raw.js";
import { deriveCompareTasks, type CompareTask, type CompareTaskKind } from "./compare-tasks.js";
import { clientClassName, generateSurfaces } from "./generate.js";
import { parseOpenApi } from "./parse.js";
import { packageRoot } from "./project.js";
import { startReferenceServer, type ServeHandle } from "./serve.js";
import { writeGenerated } from "./write.js";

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

export interface CompareMethod {
  name: string;
  fn: (...args: unknown[]) => unknown;
}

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

export interface CompareBCell {
  spec: string;
  opponent: CompareOpponentId;
  family: CompareFamily;
  completed: number;
  attempted: number;
  wrongGuesses: number;
  sourceReads: number;
  skip?: string;
  rows: CompareBRow[];
}

export interface CompareBReport {
  date: string;
  rule: string;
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
  const inner = unwrap(value);
  if (Array.isArray(inner)) return inner;
  if (inner && typeof inner === "object") {
    const rec = inner as Record<string, unknown>;
    for (const key of ["data", "items", "results"]) {
      if (Array.isArray(rec[key])) return rec[key] as unknown[];
    }
  }
  return [];
}

function pageCursor(value: unknown): unknown {
  const inner = unwrap(value);
  if (!inner || typeof inner !== "object") return undefined;
  const rec = inner as Record<string, unknown>;
  return rec.next_cursor ?? rec.cursor ?? (rec.pagination && typeof rec.pagination === "object" ? (rec.pagination as { next?: unknown }).next : undefined);
}

async function tryCall(fn: CompareMethod["fn"], args: unknown[]): Promise<{ value?: unknown; error?: unknown }> {
  const shapes: unknown[][] = [args];
  if (args.length === 1 && (typeof args[0] === "string" || typeof args[0] === "number")) shapes.push([{ id: args[0] }]);
  if (args.length === 1 && args[0] && typeof args[0] === "object" && !Array.isArray(args[0])) {
    const rec = args[0] as Record<string, unknown>;
    shapes.push([{ newCustomer: rec }], [{ customer: rec }], [{ requestBody: rec }]);
  }
  let last: { value?: unknown; error?: unknown } = { error: new Error("no call") };
  for (const shape of shapes) {
    try {
      return { value: await fn(...shape) };
    } catch (error) {
      last = { error };
      if (statusOf({ error }) !== undefined) return last;
    }
  }
  return last;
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
  if (task.kind === "create-read") {
    const creates = ranked(methods, task).slice(0, limit);
    const gets = ranked(methods, { ...task, kind: "read" }).slice(0, limit);
    for (const create of creates) {
      guesses.push(create.name);
      const created = await tryCall(create.fn, [task.createBody]);
      if (pickId(created.value) === undefined) continue;
      for (const get of gets) {
        guesses.push(get.name);
        const got = await tryCall(get.fn, [pickId(created.value)]);
        const detail = checkTask(task, got, created.value);
        if (!detail) {
          return { ok: true, detail: "ok", wrongGuesses: Math.max(0, guesses.length - 2), sourceReads: 0, guesses };
        }
      }
    }
    return { ok: false, detail: "create-read failed", wrongGuesses: guesses.length, sourceReads: 0, guesses };
  }
  if (task.kind === "cursor") {
    for (const method of ranked(methods, task).slice(0, limit)) {
      guesses.push(method.name);
      const query = { [task.limitParam ?? "limit"]: 1 };
      const first = await tryCall(method.fn, [query]);
      if (first.error && listRows(first.value).length === 0 && unwrap(first.value) === undefined) continue;
      const cursor = pageCursor(first.value);
      const second = await tryCall(method.fn, [{ ...query, [task.cursorParam ?? "cursor"]: cursor }]);
      const detail = checkTask(task, second, second.value ?? first.value);
      if (!detail) return { ok: true, detail: "ok", wrongGuesses: guesses.length - 1, sourceReads: 0, guesses };
    }
    return { ok: false, detail: "cursor failed", wrongGuesses: guesses.length, sourceReads: 0, guesses };
  }
  const args =
    task.kind === "list-filter" && task.filter
      ? [{ [task.filter.name]: task.filter.value }]
      : task.kind === "missing"
        ? [task.missingId]
        : [task.id];
  for (const method of ranked(methods, task).slice(0, limit)) {
    guesses.push(method.name);
    const result = await tryCall(method.fn, args);
    const detail = checkTask(task, result);
    if (!detail) return { ok: true, detail: "ok", wrongGuesses: guesses.length - 1, sourceReads: 0, guesses };
  }
  return { ok: false, detail: "no method passed", wrongGuesses: guesses.length, sourceReads: 0, guesses };
}

function transpile(dir: string, files: string[]): void {
  for (const name of files) {
    const js = ts.transpileModule(readFileSync(join(dir, name), "utf8"), {
      compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
      fileName: name,
    }).outputText;
    writeFileSync(join(dir, name.replace(/\.ts$/, ".js")), js);
  }
}

async function loadLockstep(ir: ReturnType<typeof parseOpenApi>, dir: string, server: ServeHandle): Promise<CompareMethod[]> {
  writeGenerated(dir, { "sdk.ts": generateSurfaces(ir, { sanitizeIds: true }).files["sdk.ts"] ?? "" });
  transpile(dir, ["sdk.ts"]);
  const mod = (await import(pathToFileURL(join(dir, "sdk.js")).href)) as Record<string, unknown>;
  const Ctor = mod[clientClassName(ir)] as new (opts: { baseUrl: string; token?: string }) => object;
  const client = new Ctor({ baseUrl: server.url, token: server.token });
  return discoverMethods(client);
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

function skipReason(opponent: CompareOpponentId, specId: string, docker: boolean): string | undefined {
  if (opponent === "lockstep" || opponent === "raw-fetch" || opponent === "raw-requests") return undefined;
  if (opponent === "openapi-generator-ts" || opponent === "openapi-generator-py") {
    return docker ? undefined : "docker disabled";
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
  const rel = specPath.startsWith(root) ? specPath.slice(root.length + 1) : specPath;
  const outRel = `experiments/compare/openapi-ts/${specId}`;
  const outDir = join(root, outRel);
  const result = await runCommand(
    "docker",
    [
      "run",
      "--rm",
      "-v",
      `${root}:/local`,
      "openapitools/openapi-generator-cli:v7.19.0",
      "generate",
      "-g",
      "typescript-fetch",
      "-i",
      `/local/${rel}`,
      "-o",
      `/local/${outRel}`,
    ],
    root,
  );
  if (result.status !== 0) {
    const tail = result.stderr.trim().split("\n").filter(Boolean).at(-1) ?? "docker";
    return `openapi-generator failed: ${tail}`;
  }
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

async function loadPolar(server: ServeHandle): Promise<CompareMethod[] | string> {
  const dir = "/tmp/lockstep-compare-polar";
  const installed = await runCommand("npm", ["install", "--ignore-scripts", "--prefix", dir, "@polar-sh/sdk@0.49.0"], tmpdir());
  if (installed.status !== 0) return `polar install failed: ${installed.stderr.split("\n").at(-1) ?? "npm"}`;
  try {
    const href = pathToFileURL(join(dir, "node_modules/@polar-sh/sdk/dist/esm/index.js")).href;
    const mod = (await import(href)) as { Polar?: new (opts: { accessToken: string; serverURL: string }) => object };
    if (!mod.Polar) return "polar export Polar missing";
    const client = new mod.Polar({ accessToken: server.token, serverURL: server.url });
    const methods = discoverMethods(client);
    return methods.length ? methods : "polar client exposed no methods";
  } catch (error) {
    return `polar load failed: ${error instanceof Error ? error.message : String(error)}`;
  }
}

async function runCell(
  ir: ReturnType<typeof parseOpenApi>,
  specId: string,
  specPath: string,
  opponent: CompareOpponentId,
  root: string,
  docker: boolean,
): Promise<CompareBCell> {
  const family = familyOf(opponent);
  const skip = skipReason(opponent, specId, docker);
  const empty = { spec: specId, opponent, family, completed: 0, attempted: 0, wrongGuesses: 0, sourceReads: 0, rows: [] as CompareBRow[] };
  if (skip) return { ...empty, skip };
  const tasks = deriveCompareTasks(ir);
  const server = await startReferenceServer(ir);
  const work = join(tmpdir(), `lockstep-compare-b-${opponent}-${specId}-${Date.now()}`);
  try {
    let methods: CompareMethod[] | string;
    if (opponent === "lockstep") methods = await loadLockstep(ir, work, server);
    else if (opponent === "raw-fetch") methods = await loadRaw(ir, work, server);
    else if (opponent === "openapi-generator-ts") methods = await loadOpenApiGenerator(specPath, specId, root, server);
    else if (opponent === "polar") methods = await loadPolar(server);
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
}): Promise<CompareBReport> {
  const root = opts?.root ?? packageRoot();
  const docker = opts?.docker !== false;
  const specFilter = opts?.specs;
  const opponentFilter = opts?.opponents;
  const specs = COMPARE_B_SPECS.filter((row) => !specFilter || specFilter.includes(row.id));
  const opponents = (opponentFilter ?? (Object.values(COMPARE_B_FAMILY_OPPONENTS) as CompareOpponentId[])).filter(
    (id, index, all) => all.indexOf(id) === index,
  );
  const cells: CompareBCell[] = [];
  for (const spec of specs) {
    const specPath = resolve(root, spec.spec);
    const ir = parseOpenApi(spec.id, readFileSync(specPath, "utf8"));
    for (const opponent of opponents) {
      cells.push(await runCell(ir, spec.id, specPath, opponent, root, docker));
    }
  }
  const report: CompareBReport = {
    date: new Date().toLocaleDateString("en-CA"),
    rule: "docs-run specs; first C1 opponent per family; IR-derived tasks; surface walker; published clients skip without a same-shaped spec",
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
    if (cell.skip) continue;
    if (!cell.rows.length) issues.push(`${cell.spec}/${cell.opponent}: no task rows`);
    for (const row of cell.rows) {
      if (typeof row.wrongGuesses !== "number") issues.push(`${cell.spec}/${cell.opponent}/${row.kind}: missing wrongGuesses`);
    }
  }
  return issues;
}

export function formatCompareB(report: CompareBReport): string {
  return [
    "# Compare instrument B-walker",
    "",
    `Date ${report.date}. ${report.rule}.`,
    "",
    "This row is discoverability, not usability. The agent is a surface walker. It sees method names on one client and the task ask. It does not see the family. Wrong guesses are counted before the first success.",
    "",
    "| Spec | Opponent | Family | completed | attempted | wrong guesses | source reads | note |",
    "| --- | --- | --- | ---: | ---: | ---: | ---: | --- |",
    ...report.cells.map((cell) =>
      `| ${cell.spec} | ${cell.opponent} | ${cell.family} | ${cell.completed} | ${cell.attempted} | ${cell.wrongGuesses} | ${cell.sourceReads} | ${cell.skip ?? ""} |`,
    ),
    "",
    ...report.cells.flatMap((cell) => {
      if (cell.skip || !cell.rows.length) return [];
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
