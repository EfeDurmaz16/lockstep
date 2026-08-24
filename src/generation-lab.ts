import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { spawn } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import { parse as parseYaml } from "yaml";
import { parseOpenApi } from "./parse.js";
import { generateSurfaces } from "./generate.js";
import { writeGenerated } from "./write.js";
import { runLocalCheck, strictTypeErrors, type KitTypeError } from "./check.js";
import { needsSanitizing } from "./ident.js";
import { groupingKind, largestResource } from "./shape.js";
import { countIrDiscriminators } from "./schema.js";
import type { ApiIR } from "./ir.js";
import type { SpecOverlay } from "./overlay.js";
import { pythonArgv, pythonImportArgs } from "./python-floor.js";

export const LAB_VERSION = "generation-lab-0.6";
export const BENCHMARK_VERSION = "2026-08-21";

const USER_AGENT = "lockstep-generation-lab/0.2 (+https://github.com/EfeDurmaz16)";
const MAX_BYTES = 32 * 1024 * 1024;
const METHODS = ["get", "post", "put", "patch", "delete"] as const;

export interface CorpusEntry {
  id: string;
  name: string;
  url?: string;
  file?: string;
  repository?: string;
  category: string;
  why?: string;
  bundled?: boolean;
  source_kind?: string;
  overlay?: SpecOverlay;
}

export interface SpecInventory {
  openapi_version: string;
  paths: number;
  operations: number;
  schemas: number;
  parameters: number;
  responses: number;
  header_params: number;
  cookie_params: number;
  query_params: number;
  path_params: number;
  auth_schemes: string[];
  local_refs: number;
  file_refs: number;
  remote_refs: number;
  oneOf: number;
  anyOf: number;
  allOf: number;
  discriminator: number;
  nullable: number;
  enums: number;
  webhooks: number;
  callbacks: number;
  servers: number;
  content_types: string[];
}

export interface SurfaceScore {
  score: number;
  evidence: string[];
}

export interface LabApiResult {
  id: string;
  name: string;
  source: string;
  repository?: string;
  spec_version: string;
  openapi: string;
  operation_count: number;
  schema_count: number;
  path_count: number;
  bytes?: number;
  sha256?: string;
  snapshot?: string;
  download_date: string;
  bundled?: boolean;
  external_refs: boolean;
  parse_status: string;
  ir_status: string;
  generation_status: string;
  ts_status: string;
  py_status: string;
  cli_status: string;
  mcp_status: string;
  docs_status: string;
  skills_status: string;
  runtime_status: string;
  claims_status: string;
  claims?: { id: string; ok: boolean; detail: string }[];
  scores: {
    parser_ir: SurfaceScore;
    typescript: SurfaceScore;
    python: SurfaceScore;
    cli: SurfaceScore;
    mcp: SurfaceScore;
    docs: SurfaceScore;
    skills: SurfaceScore;
  };
  failure_categories: string[];
  inventory?: SpecInventory;
  ir_ops?: number;
  ir_schemas?: number;
  ir_path_params?: number;
  ir_query_params?: number;
  ir_header_params?: number;
  ir_cookie_params?: number;
  auth?: string;
  ir_resources?: number;
  largest_resource?: string;
  largest_resource_ops?: number;
  grouping?: "good" | "dump" | "version";
  ir_discriminators?: number;
  timings: { parse_ms?: number; generate_ms?: number };
  timestamp: string;
  benchmark_version: string;
}

export interface LabSummary {
  version: string;
  benchmark_version: typeof BENCHMARK_VERSION;
  started: string;
  finished: string;
  apis: LabApiResult[];
  totals: Record<string, number>;
  rates: Record<string, number>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function sha256(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

function parseDoc(text: string): unknown {
  return text.trimStart().startsWith("{") ? JSON.parse(text) : parseYaml(text);
}

export function inventorySpec(text: string): SpecInventory {
  const doc = parseDoc(text);
  const root = isRecord(doc) ? doc : {};
  const paths = isRecord(root.paths) ? root.paths : {};
  const components = isRecord(root.components) ? root.components : {};
  const schemas = isRecord(components.schemas)
    ? components.schemas
    : isRecord(root.definitions)
      ? root.definitions
      : {};
  const security = isRecord(components.securitySchemes)
    ? components.securitySchemes
    : isRecord(root.securityDefinitions)
      ? root.securityDefinitions
      : {};
  const inv: SpecInventory = {
    openapi_version: typeof root.openapi === "string" ? root.openapi : typeof root.swagger === "string" ? root.swagger : "unknown",
    paths: Object.keys(paths).length,
    operations: 0,
    schemas: Object.keys(schemas).length,
    parameters: 0,
    responses: 0,
    header_params: 0,
    cookie_params: 0,
    query_params: 0,
    path_params: 0,
    auth_schemes: [],
    local_refs: 0,
    file_refs: 0,
    remote_refs: 0,
    oneOf: 0,
    anyOf: 0,
    allOf: 0,
    discriminator: 0,
    nullable: 0,
    enums: 0,
    webhooks: isRecord(root.webhooks) ? Object.keys(root.webhooks).length : 0,
    callbacks: 0,
    servers: Array.isArray(root.servers) ? root.servers.length : root.host ? 1 : 0,
    content_types: [],
  };
  for (const [name, scheme] of Object.entries(security)) {
    if (!isRecord(scheme)) continue;
    const type = typeof scheme.type === "string" ? scheme.type : "unknown";
    const loc = typeof scheme.in === "string" ? scheme.in : "";
    inv.auth_schemes.push(loc ? `${name}:${type}:${loc}` : `${name}:${type}`);
  }
  const contentTypes = new Set<string>();
  const walk = (node: unknown): void => {
    if (Array.isArray(node)) {
      for (const item of node) walk(item);
      return;
    }
    if (!isRecord(node)) return;
    if (typeof node.$ref === "string") {
      if (node.$ref.startsWith("#")) inv.local_refs += 1;
      else if (/^https?:\/\//i.test(node.$ref)) inv.remote_refs += 1;
      else inv.file_refs += 1;
    }
    if (Array.isArray(node.oneOf)) inv.oneOf += 1;
    if (Array.isArray(node.anyOf)) inv.anyOf += 1;
    if (Array.isArray(node.allOf)) inv.allOf += 1;
    if (node.discriminator || isRecord(node.discriminator)) inv.discriminator += 1;
    if (node.nullable === true) inv.nullable += 1;
    if (Array.isArray(node.enum)) inv.enums += 1;
    if (isRecord(node.callbacks)) inv.callbacks += Object.keys(node.callbacks).length;
    if (isRecord(node.content)) {
      for (const type of Object.keys(node.content)) contentTypes.add(type);
    }
    if (typeof node.in === "string" && typeof node.name === "string") {
      const scheme = typeof node.type === "string" ? node.type : "";
      if (scheme === "apiKey" || scheme === "http" || scheme === "oauth2" || scheme === "openIdConnect") {
        return;
      }
      inv.parameters += 1;
      if (node.in === "header") inv.header_params += 1;
      if (node.in === "cookie") inv.cookie_params += 1;
      if (node.in === "query") inv.query_params += 1;
      if (node.in === "path") inv.path_params += 1;
    }
    if (isRecord(node.responses)) inv.responses += Object.keys(node.responses).length;
    for (const value of Object.values(node)) walk(value);
  };
  for (const item of Object.values(paths)) {
    if (!isRecord(item)) continue;
    for (const method of METHODS) {
      if (isRecord(item[method])) inv.operations += 1;
    }
    walk(item);
  }
  walk(components);
  walk(root.webhooks);
  inv.content_types = [...contentTypes].sort();
  return inv;
}

/**
 * One surface's share of a strict typecheck. A surface fails on its own type errors and on
 * `sdk.ts` errors, because `cli.ts` and `mcp.ts` both import the SDK and inherit its types.
 */
function compileTs(
  source: string,
  fileName: string,
  errors: KitTypeError[] | undefined,
): { ok: boolean; detail: string } {
  if (!source.trim()) return { ok: false, detail: `${fileName} is empty` };
  if (!errors) return { ok: false, detail: "node types are not installed, strict typecheck unavailable" };
  const mine = errors.filter((error) => error.file === fileName || error.file === "sdk.ts");
  const first = mine[0];
  if (first) {
    return {
      ok: false,
      detail: `${mine.length} type error${mine.length === 1 ? "" : "s"}: ${first.file}:${first.line} ${first.message}`.slice(0, 240),
    };
  }
  return { ok: true, detail: `${source.length} bytes, strict typecheck clean` };
}

function runCommand(cmd: string, args: string[]): Promise<{ ok: boolean; detail: string }> {
  return new Promise((resolvePromise) => {
    const child = spawn(cmd, args, { stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1" } });
    let stderr = "";
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      resolvePromise({ ok: false, detail: `${cmd} timed out` });
    }, 90_000);
    child.stderr.on("data", (chunk) => {
      stderr += String(chunk);
    });
    child.on("error", (error) => {
      clearTimeout(timer);
      resolvePromise({ ok: false, detail: error.message });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolvePromise({
        ok: code === 0,
        detail: code === 0 ? "ok" : (stderr.split("\n").filter((line) => line.trim()).at(-1) ?? `${cmd} exit ${code}`).slice(0, 240),
      });
    });
  });
}

async function fetchSpec(url: string): Promise<{ text: string; contentType: string; bytes: number }> {
  const response = await fetch(url, {
    headers: { "user-agent": USER_AGENT, accept: "application/json, application/yaml, text/yaml, text/plain, */*" },
    signal: AbortSignal.timeout(60_000),
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const contentType = response.headers.get("content-type") ?? "";
  const text = await response.text();
  if (text.length > MAX_BYTES) throw new Error(`too large: ${text.length} bytes`);
  if (contentType.includes("text/html") && text.includes("<html")) {
    throw new Error("HTML page, not an OpenAPI document");
  }
  return { text, contentType, bytes: text.length };
}

function extFor(url: string, contentType: string, text: string): string {
  if (url.endsWith(".yaml") || url.endsWith(".yml")) return ".yaml";
  if (url.endsWith(".json")) return ".json";
  if (contentType.includes("yaml")) return ".yaml";
  return text.trimStart().startsWith("{") ? ".json" : ".yaml";
}

function scoreOf(n: number, evidence: string[]): SurfaceScore {
  return { score: n, evidence };
}

function methodCoverage(ir: ApiIR, source: string, lang: "js" | "py"): { present: number; missing: number } {
  let present = 0;
  let missing = 0;
  for (const resource of ir.resources) {
    for (const op of resource.operations) {
      const needle = lang === "js" ? `async ${op.id}` : `def ${op.id}`;
      const sanitized = lang === "js"
        ? source.includes(`async ${op.id.replace(/[^A-Za-z0-9_]/g, "_")}`) || source.includes(needle)
        : source.includes(`def ${op.id}`) || source.includes(`def ${op.id.replace(/[^A-Za-z0-9_]/g, "_")}`);
      if (source.includes(needle) || sanitized) present += 1;
      else missing += 1;
    }
  }
  return { present, missing };
}

function countIrParams(ir: ApiIR, field: "pathParams" | "queryParams" | "headerParams" | "cookieParams"): number {
  return ir.resources.reduce(
    (n, resource) => n + resource.operations.reduce((m, op) => m + op[field].length, 0),
    0,
  );
}

function scoreParser(parseOk: boolean, empty: boolean, inv: SpecInventory | undefined, ir?: ApiIR): SurfaceScore {
  if (!parseOk) return scoreOf(0, ["parser threw or rejected the document"]);
  if (empty || !ir) return scoreOf(1, ["parse produced 0 operations"]);
  const evidence: string[] = [];
  const specOps = inv?.operations ?? 0;
  const irOps = ir.resources.reduce((n, resource) => n + resource.operations.length, 0);
  const irHeaders = countIrParams(ir, "headerParams");
  const irCookies = countIrParams(ir, "cookieParams");
  const ratio = specOps ? irOps / specOps : 1;
  evidence.push(`spec ops ${specOps}, IR ops ${irOps} (${Math.round(ratio * 100)}%)`);
  evidence.push(`spec schemas ${inv?.schemas ?? 0}, IR schemas ${Object.keys(ir.schemas).length}`);
  if (inv && inv.header_params) {
    evidence.push(
      irHeaders === 0
        ? `${inv.header_params} header params dropped (IR has no header params)`
        : `spec headers ${inv.header_params}, IR headers ${irHeaders}`,
    );
  }
  if (inv && inv.cookie_params) {
    evidence.push(
      irCookies === 0
        ? `${inv.cookie_params} cookie params dropped`
        : `spec cookies ${inv.cookie_params}, IR cookies ${irCookies}`,
    );
  }
  if (inv && inv.remote_refs) evidence.push(`${inv.remote_refs} remote $ref values are not fetched`);
  if (inv && inv.file_refs) evidence.push(`${inv.file_refs} file $ref values (bundled only when entry is a real path)`);
  const headerLost = Boolean(inv?.header_params && irHeaders === 0);
  const cookieLost = Boolean(inv?.cookie_params && irCookies === 0);
  const irDisc = countIrDiscriminators(ir);
  if (inv && inv.discriminator > 0) {
    evidence.push(
      irDisc > 0
        ? `spec discriminators ${inv.discriminator}, IR ${irDisc}`
        : `${inv.discriminator} discriminators dropped`,
    );
  }
  if (ratio < 0.5) return scoreOf(2, evidence);
  if (ratio < 0.95 || (inv && inv.remote_refs > 0)) return scoreOf(3, evidence);
  if (headerLost || cookieLost || (inv && inv.discriminator > 0 && irDisc === 0)) {
    evidence.push("structural counts match; header/cookie/discriminator modeling is incomplete");
    return scoreOf(3, evidence);
  }
  return scoreOf(4, evidence);
}

export { scoreParser };

function scoreCompileSurface(
  generated: boolean,
  compileOk: boolean,
  compileDetail: string,
  ir: ApiIR | undefined,
  source: string,
  lang: "js" | "py",
  runtimeOk?: boolean,
): SurfaceScore {
  if (!generated) return scoreOf(0, ["surface was not generated"]);
  if (!compileOk) return scoreOf(1, [compileDetail]);
  if (!ir) return scoreOf(2, ["compiled but IR missing"]);
  const coverage = methodCoverage(ir, source, lang);
  const evidence = [`compile ok`, `${coverage.present}/${coverage.present + coverage.missing} operation ids visible in source`];
  evidence.push(`${ir.resources.length} resources, largest ${largestResource(ir).name} (${Math.round(largestResource(ir).share * 100)}%)`);
  if (coverage.missing > ir.resources.reduce((n, resource) => n + resource.operations.length, 0) * 0.2) {
    return scoreOf(2, evidence);
  }
  if (runtimeOk) return scoreOf(5, [...evidence, "reference-server check passed"]);
  if (runtimeOk === false) return scoreOf(3, [...evidence, "reference-server check failed"]);
  return scoreOf(3, evidence);
}

function scoreCli(generated: boolean, compileOk: boolean, detail: string, ir: ApiIR | undefined, source: string, invoked?: boolean): SurfaceScore {
  if (!generated) return scoreOf(0, ["CLI was not generated"]);
  if (!compileOk) return scoreOf(1, [detail]);
  if (!ir) return scoreOf(2, ["compiled but IR missing"]);
  const evidence: string[] = ["CLI TypeScript compiled"];
  const helpHasName = source.includes(ir.name);
  const helpHasJson = source.includes("--json");
  const resourcesListed = ir.resources.filter((resource) => source.includes(resource.name)).length;
  evidence.push(helpHasName ? `root help names ${ir.name}` : "root help missing API name");
  evidence.push(helpHasJson ? "documents --json/--jsonl" : "no --json flag");
  evidence.push(`${resourcesListed}/${ir.resources.length} resources appear in CLI source`);
  const grouping = groupingKind(ir);
  evidence.push(`grouping ${grouping}, ${ir.resources.length} resources`);
  if (!helpHasName || !helpHasJson || resourcesListed < Math.min(1, ir.resources.length)) return scoreOf(2, evidence);
  if (invoked) return scoreOf(4, [...evidence, "CLI --help exited 0"]);
  if (grouping === "good") return scoreOf(4, evidence);
  return scoreOf(3, evidence);
}

function scoreMcp(generated: boolean, compileOk: boolean, detail: string, source: string): SurfaceScore {
  if (!generated) return scoreOf(0, ["MCP was not generated"]);
  if (!compileOk) return scoreOf(1, [detail]);
  const toolNames = [...source.matchAll(/"name": "([^"]+)"/g)].map((m) => m[1]).filter((name) => name && !["resource", "id", "query", "body", "code"].includes(name));
  const unique = [...new Set(toolNames)];
  const evidence = [`${unique.length} tool names`, unique.slice(0, 8).join(", ")];
  if (unique.length > 15) return scoreOf(2, [...evidence, "more than 15 tools"]);
  if (!source.includes("description")) return scoreOf(2, [...evidence, "tools lack descriptions"]);
  const codeMode = unique.includes("search") && unique.includes("execute") && unique.length <= 3;
  if (codeMode) return scoreOf(4, [...evidence, "code mode search+execute"]);
  if (source.includes("list_resources")) return scoreOf(3, evidence);
  return scoreOf(2, [...evidence, "missing search/execute or list_resources"]);
}

function scoreDocs(generated: boolean, source: string, ir: ApiIR | undefined): SurfaceScore {
  if (!generated || !source) return scoreOf(0, ["no README"]);
  if (!ir) return scoreOf(1, ["docs exist but IR missing"]);
  const evidence: string[] = [];
  const hasTitle = source.includes(`# ${ir.name}`) || source.startsWith("# ");
  const hasAuth = /Auth:/i.test(source);
  const hasExample = source.includes("const client") || source.includes("Client(");
  const hasToken = source.includes("LOCKSTEP_TOKEN");
  const resources = ir.resources.filter((resource) => source.includes(resource.name)).length;
  evidence.push(hasTitle ? "has title" : "missing title");
  evidence.push(hasAuth ? `documents auth ${ir.authScheme ? `${ir.auth} ${ir.authScheme.in ?? ""} ${ir.authScheme.name ?? ""}`.trim() : ir.auth}` : "missing auth");
  evidence.push(hasExample ? "has SDK example" : "missing SDK example");
  evidence.push(hasToken ? "token via LOCKSTEP_TOKEN" : "no token guidance");
  evidence.push(`${resources}/${ir.resources.length} resources listed`);
  if (!hasTitle || !hasExample) return scoreOf(2, evidence);
  if (resources === ir.resources.length && hasAuth && hasToken) return scoreOf(4, evidence);
  return scoreOf(3, evidence);
}

function scoreSkills(files: Record<string, string>, ir: ApiIR | undefined): SurfaceScore {
  const skillFiles = Object.keys(files).filter((key) => key.startsWith("skills/") && key.endsWith("SKILL.md"));
  if (!skillFiles.length) return scoreOf(1, ["no skill files"]);
  if (!ir) return scoreOf(2, [`${skillFiles.length} skills but IR missing`]);
  const evidence = [`${skillFiles.length} skill files for ${ir.resources.length} resources`];
  const codeMode = files["skills/code-mode/SKILL.md"] ?? "";
  if (codeMode) {
    evidence.push("code-mode skill");
    if (codeMode.includes("search") && codeMode.includes("execute") && codeMode.includes("--json")) {
      return scoreOf(4, evidence);
    }
    return scoreOf(3, evidence);
  }
  let listed = 0;
  let jsonHint = 0;
  for (const file of skillFiles) {
    const text = files[file] ?? "";
    if (text.includes("GET ") || text.includes("POST ")) listed += 1;
    if (text.includes("--json")) jsonHint += 1;
  }
  evidence.push(`${listed} list HTTP methods`);
  evidence.push(`${jsonHint} mention --json`);
  if (skillFiles.length < ir.resources.length) return scoreOf(2, evidence);
  if (listed === skillFiles.length && jsonHint === skillFiles.length) return scoreOf(4, evidence);
  return scoreOf(3, evidence);
}

function categoriesOf(result: LabApiResult): string[] {
  const out = new Set<string>();
  if (result.parse_status !== "pass") out.add(result.parse_status === "empty" ? "parser_empty" : "parser_failure");
  if (result.inventory && result.inventory.remote_refs > 0) out.add("remote_ref");
  if (result.inventory && result.inventory.file_refs > 0 && result.parse_status === "pass") out.add("file_ref");
  if (result.inventory && result.inventory.header_params > 0 && (result.ir_header_params ?? 0) === 0) {
    out.add("header_param_loss");
  }
  if (result.inventory && result.inventory.cookie_params > 0 && (result.ir_cookie_params ?? 0) === 0) {
    out.add("cookie_param_loss");
  }
  if (result.generation_status !== "pass" && result.parse_status === "pass") out.add("generate_failure");
  if (result.ts_status === "fail") out.add("ts_compile");
  if (result.py_status === "fail") out.add("py_compile");
  if (result.cli_status === "fail") out.add("cli_compile");
  if (result.mcp_status === "fail") out.add("mcp_compile");
  if (result.runtime_status === "fail") out.add("runtime_check");
  if (result.scores.parser_ir.score <= 3 && result.parse_status === "pass") out.add("ir_loss");
  if (result.grouping === "dump") out.add("resource_dump");
  if (result.grouping === "version") out.add("version_resource");
  return [...out];
}

export function loadCorpus(root: string): CorpusEntry[] {
  const path = resolve(root, "experiments/generation/corpus/index.json");
  return JSON.parse(readFileSync(path, "utf8")) as CorpusEntry[];
}

export async function loadSpec(
  entry: CorpusEntry,
  root: string,
): Promise<{ text: string; snapshot: string; download_date: string; bytes: number; sha: string } | { error: string }> {
  const snapshots = resolve(root, "experiments/corpus/snapshots");
  const specs = resolve(root, "experiments/generation/specs");
  mkdirSync(snapshots, { recursive: true });
  mkdirSync(specs, { recursive: true });
  const existing = ["json", "yaml", "yml"]
    .map((ext) => join(snapshots, `${entry.id}.${ext}`))
    .find((path) => existsSync(path));
  if (entry.file) {
    const path = resolve(root, entry.file);
    if (!existsSync(path)) return { error: `missing file ${entry.file}` };
    const text = readFileSync(path, "utf8");
    const date = statSync(path).mtime.toISOString().slice(0, 10);
    return { text, snapshot: entry.file, download_date: date, bytes: text.length, sha: sha256(text) };
  }
  if (existing) {
    const text = readFileSync(existing, "utf8");
    const date = statSync(existing).mtime.toISOString().slice(0, 10);
    return { text, snapshot: existing.replace(`${root}/`, ""), download_date: date, bytes: text.length, sha: sha256(text) };
  }
  if (!entry.url) return { error: "no url or file" };
  try {
    const fetched = await fetchSpec(entry.url);
    const snap = join(specs, `${entry.id}${extFor(entry.url, fetched.contentType, fetched.text)}`);
    mkdirSync(dirname(snap), { recursive: true });
    writeFileSync(snap, fetched.text);
    return {
      text: fetched.text,
      snapshot: snap.replace(`${root}/`, ""),
      download_date: new Date().toISOString().slice(0, 10),
      bytes: fetched.bytes,
      sha: sha256(fetched.text),
    };
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) };
  }
}

export function firstFailingClaim(claims?: { id: string; ok: boolean; detail: string }[]): { id: string; detail: string } | undefined {
  const claim = claims?.find((row) => !row.ok);
  return claim ? { id: claim.id, detail: claim.detail } : undefined;
}

export function claimsEligible(operationCount: number, maxOps = 30): boolean {
  return operationCount > 0 && operationCount <= maxOps;
}

export async function processLabApi(
  entry: CorpusEntry,
  opts: { root: string; skipRuntime?: boolean; claimsMaxOps?: number },
): Promise<LabApiResult> {
  const timestamp = new Date().toISOString();
  const result: LabApiResult = {
    id: entry.id,
    name: entry.name,
    source: entry.url ?? entry.file ?? "unknown",
    repository: entry.repository,
    spec_version: "",
    openapi: "",
    operation_count: 0,
    schema_count: 0,
    path_count: 0,
    download_date: "",
    bundled: entry.bundled,
    external_refs: false,
    parse_status: "pending",
    ir_status: "pending",
    generation_status: "pending",
    ts_status: "skip",
    py_status: "skip",
    cli_status: "skip",
    mcp_status: "skip",
    docs_status: "skip",
    skills_status: "skip",
    runtime_status: "skip",
    claims_status: "skip",
    scores: {
      parser_ir: scoreOf(0, ["not run"]),
      typescript: scoreOf(0, ["not run"]),
      python: scoreOf(0, ["not run"]),
      cli: scoreOf(0, ["not run"]),
      mcp: scoreOf(0, ["not run"]),
      docs: scoreOf(0, ["not run"]),
      skills: scoreOf(0, ["not run"]),
    },
    failure_categories: [],
    timings: {},
    timestamp,
    benchmark_version: BENCHMARK_VERSION,
  };

  const loaded = await loadSpec(entry, opts.root);
  if ("error" in loaded) {
    result.parse_status = "fetch_fail";
    result.ir_status = "skip";
    result.generation_status = "skip";
    result.scores.parser_ir = scoreOf(0, [loaded.error]);
    result.failure_categories = ["fetch_failure"];
    return result;
  }
  result.snapshot = loaded.snapshot;
  result.download_date = loaded.download_date;
  result.bytes = loaded.bytes;
  result.sha256 = loaded.sha;

  let inv: SpecInventory | undefined;
  try {
    inv = inventorySpec(loaded.text);
    result.inventory = inv;
    result.openapi = inv.openapi_version;
    result.path_count = inv.paths;
    result.external_refs = inv.file_refs > 0 || inv.remote_refs > 0;
  } catch (error) {
    result.parse_status = "fail";
    result.scores.parser_ir = scoreOf(0, [`inventory failed: ${error instanceof Error ? error.message : String(error)}`]);
    result.failure_categories = ["parser_failure"];
    return result;
  }

  const parseStarted = Date.now();
  let ir: ApiIR | undefined;
  try {
    const source = loaded.snapshot
      ? resolve(opts.root, loaded.snapshot)
      : entry.file
        ? resolve(opts.root, entry.file)
        : entry.id;
    ir = parseOpenApi(source, loaded.text, entry.overlay);
    result.timings.parse_ms = Date.now() - parseStarted;
  } catch (error) {
    result.timings.parse_ms = Date.now() - parseStarted;
    result.parse_status = "fail";
    result.ir_status = "fail";
    result.generation_status = "skip";
    result.scores.parser_ir = scoreOf(0, [error instanceof Error ? error.message : String(error)]);
    result.failure_categories = ["parser_failure"];
    return result;
  }

  const irOps = ir.resources.reduce((n, resource) => n + resource.operations.length, 0);
  result.spec_version = ir.version;
  result.operation_count = ir.source.operationCount;
  result.schema_count = Object.keys(ir.schemas).length;
  result.ir_ops = irOps;
  result.ir_schemas = Object.keys(ir.schemas).length;
  result.ir_path_params = countIrParams(ir, "pathParams");
  result.ir_query_params = countIrParams(ir, "queryParams");
  result.ir_header_params = countIrParams(ir, "headerParams");
  result.ir_cookie_params = countIrParams(ir, "cookieParams");
  result.auth = ir.auth;
  result.ir_resources = ir.resources.length;
  result.ir_discriminators = countIrDiscriminators(ir);
  const largest = largestResource(ir);
  result.largest_resource = largest.name;
  result.largest_resource_ops = largest.ops;
  result.grouping = groupingKind(ir);
  const empty = ir.source.operationCount === 0;
  result.parse_status = empty ? "empty" : "pass";
  result.ir_status = empty ? "empty" : "pass";
  result.scores.parser_ir = scoreParser(!empty, empty, inv, ir);
  if (empty) {
    result.generation_status = "skip";
    result.failure_categories = categoriesOf(result);
    return result;
  }

  const genStarted = Date.now();
  let files: Record<string, string> = {};
  try {
    files = generateSurfaces(ir, { sanitizeIds: true }).files;
    if (files["ir.json"] && files["ir.json"].length > 1_500_000) {
      delete files["ir.json"];
      files["ir.skipped.txt"] = "ir.json omitted\n";
    }
    result.timings.generate_ms = Date.now() - genStarted;
    result.generation_status = "pass";
  } catch (error) {
    result.timings.generate_ms = Date.now() - genStarted;
    result.generation_status = "fail";
    result.scores.typescript = scoreOf(0, [error instanceof Error ? error.message : String(error)]);
    result.failure_categories = ["generate_failure"];
    return result;
  }

  const outDir = resolve(opts.root, "experiments/generation/out", entry.id);
  writeGenerated(outDir, files);

  const typeErrors = strictTypeErrors(outDir, ["sdk.ts", "cli.ts", "mcp.ts"]);
  const ts = compileTs(files["sdk.ts"] ?? "", "sdk.ts", typeErrors);
  const cli = compileTs(files["cli.ts"] ?? "", "cli.ts", typeErrors);
  const mcp = compileTs(files["mcp.ts"] ?? "", "mcp.ts", typeErrors);
  const pyCmd = pythonArgv();
  const py = await runCommand(pyCmd.command, [...pyCmd.args, ...pythonImportArgs(join(outDir, "sdk.py"))]);
  result.ts_status = ts.ok ? "pass" : "fail";
  result.cli_status = cli.ok ? "pass" : "fail";
  result.mcp_status = mcp.ok ? "pass" : "fail";
  result.py_status = py.ok ? "pass" : "fail";
  result.docs_status = files["README.md"] ? "pass" : "fail";
  result.skills_status = Object.keys(files).some((key) => key.startsWith("skills/")) ? "pass" : "fail";

  let runtimeOk: boolean | undefined;
  if (!opts.skipRuntime && claimsEligible(ir.source.operationCount, opts.claimsMaxOps ?? 30)) {
    if (!ts.ok || !py.ok) {
      result.runtime_status = "fail";
      result.claims_status = "fail";
      result.claims = [
        {
          id: "1",
          ok: false,
          detail: !py.ok ? `python import: ${py.detail}` : `typescript compile: ${ts.detail}`,
        },
      ];
    } else {
      try {
        const check = await runLocalCheck(ir, { limit: 6, claims: true });
        runtimeOk = check.ok;
        result.runtime_status = check.ok ? "pass" : "fail";
        result.claims_status = check.claims.every((claim) => claim.ok) ? "pass" : "fail";
        result.claims = check.claims.map((claim) => ({ id: claim.id, ok: claim.ok, detail: claim.detail }));
      } catch (error) {
        result.runtime_status = "fail";
        result.claims_status = "fail";
        runtimeOk = false;
        result.claims = [{ id: "1", ok: false, detail: error instanceof Error ? error.message : String(error) }];
      }
    }
  }

  result.scores.typescript = scoreCompileSurface(true, ts.ok, ts.detail, ir, files["sdk.ts"] ?? "", "js", runtimeOk);
  result.scores.python = scoreCompileSurface(true, py.ok, py.detail, ir, files["sdk.py"] ?? "", "py", runtimeOk);
  result.scores.cli = scoreCli(true, cli.ok, cli.detail, ir, files["cli.ts"] ?? "");
  result.scores.mcp = scoreMcp(true, mcp.ok, mcp.detail, files["mcp.ts"] ?? "");
  result.scores.docs = scoreDocs(Boolean(files["README.md"]), files["README.md"] ?? "", ir);
  result.scores.skills = scoreSkills(files, ir);
  const unsafeIds = ir.resources.flatMap((resource) => resource.operations.filter((op) => needsSanitizing(op.id)));
  if (unsafeIds.length) {
    result.scores.typescript.evidence.push(`${unsafeIds.length} operation ids required sanitizing`);
  }
  result.failure_categories = categoriesOf(result);
  return result;
}

function pct(n: number, d: number): number {
  return d ? Math.round((n / d) * 1000) / 10 : 0;
}

export interface LabDelta {
  from: string;
  to: string;
  apis: number;
  totals: Record<string, { before: number; after: number }>;
  grouping: { before: Record<string, number>; after: Record<string, number> };
  notable: string[];
}

function groupingCounts(summary: LabSummary): Record<string, number> {
  const out: Record<string, number> = { good: 0, dump: 0, version: 0, unset: 0 };
  for (const row of summary.apis) {
    const key = row.grouping ?? "unset";
    out[key] = (out[key] ?? 0) + 1;
  }
  return out;
}

export function labResultsName(full: boolean, prevParsed: number | undefined, parsed: number): string {
  if (!full) return "results.partial.json";
  if (prevParsed !== undefined && parsed < prevParsed) return "results.degraded.json";
  return "results.json";
}

export function compareLab(prev: LabSummary, next: LabSummary): LabDelta {
  const keys = [
    "parsed",
    "ts_compile",
    "py_compile",
    "cli_compile",
    "mcp_compile",
    "ts_usable",
    "py_usable",
    "cli_usable",
    "mcp_usable",
    "runtime",
    "cli_good",
    "mcp_good",
    "grouping_good",
    "parser_good",
  ] as const;
  const totals: LabDelta["totals"] = {};
  for (const key of keys) {
    totals[key] = { before: prev.totals[key] ?? 0, after: next.totals[key] ?? 0 };
  }
  const notable: string[] = [];
  for (const id of ["stripe", "cloudflare", "github", "gitlab", "widget", "harbor"]) {
    const before = prev.apis.find((row) => row.id === id);
    const after = next.apis.find((row) => row.id === id);
    if (!before || !after) continue;
    notable.push(
      `${id}: resources ${before.ir_resources ?? "?"}→${after.ir_resources ?? "?"} largest ${before.largest_resource ?? "?"}→${after.largest_resource ?? "?"} grouping ${before.grouping ?? "?"}→${after.grouping ?? "?"} mcp ${before.scores.mcp.score}→${after.scores.mcp.score}`,
    );
  }
  return {
    from: prev.version,
    to: next.version,
    apis: next.apis.length,
    totals,
    grouping: { before: groupingCounts(prev), after: groupingCounts(next) },
    notable,
  };
}

export function formatLabDelta(delta: LabDelta): string {
  const lines = [`generation-lab delta ${delta.from} → ${delta.to}`, ""];
  for (const [key, pair] of Object.entries(delta.totals)) {
    if (pair.before === pair.after) continue;
    lines.push(`${key}: ${pair.before} → ${pair.after}`);
  }
  if (lines.length === 2) lines.push("totals unchanged");
  lines.push(`grouping: good ${delta.grouping.before.good ?? 0}→${delta.grouping.after.good ?? 0} dump ${delta.grouping.before.dump ?? 0}→${delta.grouping.after.dump ?? 0} version ${delta.grouping.before.version ?? 0}→${delta.grouping.after.version ?? 0}`);
  for (const row of delta.notable) lines.push(row);
  return `${lines.join("\n")}\n`;
}

export async function runGenerationLab(opts: {
  root: string;
  limit?: number;
  only?: string[];
  skipRuntime?: boolean;
  claimsMaxOps?: number;
}): Promise<LabSummary> {
  const started = new Date().toISOString();
  let entries = loadCorpus(opts.root);
  if (opts.only?.length) entries = entries.filter((item) => opts.only!.includes(item.id));
  if (opts.limit) entries = entries.slice(0, opts.limit);
  const apis: LabApiResult[] = [];
  for (const entry of entries) {
    process.stdout.write(`generation-lab ${entry.id}...\n`);
    const row = await processLabApi(entry, {
      root: opts.root,
      skipRuntime: opts.skipRuntime,
      claimsMaxOps: opts.claimsMaxOps,
    });
    apis.push(row);
    process.stdout.write(
      `  parse=${row.parse_status} gen=${row.generation_status} ts=${row.ts_status} py=${row.py_status} ir=${row.scores.parser_ir.score} tsScore=${row.scores.typescript.score}\n`,
    );
  }
  const n = apis.length;
  const count = (pred: (row: LabApiResult) => boolean) => apis.filter(pred).length;
  const usable = (key: keyof LabApiResult["scores"]) => count((row) => row.scores[key].score >= 3);
  const good = (key: keyof LabApiResult["scores"]) => count((row) => row.scores[key].score >= 4);
  const excellent = (key: keyof LabApiResult["scores"]) => count((row) => row.scores[key].score >= 5);
  const totals = {
    apis: n,
    fetched: count((row) => row.parse_status !== "fetch_fail"),
    parsed: count((row) => row.parse_status === "pass"),
    generated: count((row) => row.generation_status === "pass"),
    ts_compile: count((row) => row.ts_status === "pass"),
    py_compile: count((row) => row.py_status === "pass"),
    cli_compile: count((row) => row.cli_status === "pass"),
    mcp_compile: count((row) => row.mcp_status === "pass"),
    ts_usable: usable("typescript"),
    py_usable: usable("python"),
    cli_usable: usable("cli"),
    mcp_usable: usable("mcp"),
    docs_usable: usable("docs"),
    skills_usable: usable("skills"),
    ts_good: good("typescript"),
    py_good: good("python"),
    runtime: count((row) => row.runtime_status === "pass"),
    ts_excellent: excellent("typescript"),
    py_excellent: excellent("python"),
    cli_good: good("cli"),
    mcp_good: good("mcp"),
    claims_ok: count((row) => row.claims_status === "pass"),
    claims_sampled: count((row) => row.claims_status === "pass" || row.claims_status === "fail"),
    grouping_good: count((row) => row.parse_status === "pass" && row.grouping === "good"),
    grouping_dump: count((row) => row.parse_status === "pass" && row.grouping === "dump"),
    grouping_version: count((row) => row.parse_status === "pass" && row.grouping === "version"),
    parser_good: count((row) => row.scores.parser_ir.score >= 4),
  };
  const summary: LabSummary = {
    version: LAB_VERSION,
    benchmark_version: BENCHMARK_VERSION,
    started,
    finished: new Date().toISOString(),
    apis,
    totals,
    rates: {
      parse: pct(totals.parsed, n),
      generate: pct(totals.generated, n),
      ts_compile: pct(totals.ts_compile, n),
      py_compile: pct(totals.py_compile, n),
      ts_usable: pct(totals.ts_usable, n),
      py_usable: pct(totals.py_usable, n),
      cli_usable: pct(totals.cli_usable, n),
      mcp_usable: pct(totals.mcp_usable, n),
      docs_usable: pct(totals.docs_usable, n),
      skills_usable: pct(totals.skills_usable, n),
    },
  };
  const outDir = resolve(opts.root, "experiments/generation");
  mkdirSync(outDir, { recursive: true });
  const full = !opts.only?.length && !opts.limit;
  const prevPath = join(outDir, "results.json");
  let prev: LabSummary | undefined;
  if (existsSync(prevPath)) {
    try {
      prev = JSON.parse(readFileSync(prevPath, "utf8")) as LabSummary;
    } catch {
      prev = undefined;
    }
  }
  const resultsName = labResultsName(full, prev?.totals.parsed, totals.parsed);
  if (resultsName === "results.degraded.json") {
    writeFileSync(join(outDir, resultsName), `${JSON.stringify(summary, null, 2)}\n`);
    process.stdout.write(
      `refusing to clobber results.json: parsed ${prev?.totals.parsed} → ${totals.parsed}. wrote results.degraded.json\n`,
    );
    return summary;
  }
  if (full && prev) {
    writeFileSync(join(outDir, "results.prev.json"), `${JSON.stringify(prev, null, 2)}\n`);
  }
  writeFileSync(join(outDir, resultsName), `${JSON.stringify(summary, null, 2)}\n`);
  if (full) writeFileSync(join(outDir, "results.jsonl"), `${apis.map((row) => JSON.stringify(row)).join("\n")}\n`);
  if (prev && full) {
    const delta = compareLab(prev, summary);
    writeFileSync(join(outDir, "delta.json"), `${JSON.stringify(delta, null, 2)}\n`);
    process.stdout.write(formatLabDelta(delta));
  }
  return summary;
}

export function formatLabSummary(summary: LabSummary): string {
  const t = summary.totals;
  return [
    `generation-lab ${summary.benchmark_version}`,
    `apis: ${t.apis}`,
    `parsed: ${t.parsed} (${summary.rates.parse}%)`,
    `generated: ${t.generated} (${summary.rates.generate}%)`,
    `ts compile: ${t.ts_compile} (${summary.rates.ts_compile}%) usable: ${t.ts_usable} (${summary.rates.ts_usable}%)`,
    `py compile: ${t.py_compile} (${summary.rates.py_compile}%) usable: ${t.py_usable} (${summary.rates.py_usable}%)`,
    `cli usable: ${t.cli_usable} good: ${t.cli_good ?? 0}  mcp usable: ${t.mcp_usable} good: ${t.mcp_good ?? 0}  docs usable: ${t.docs_usable}  skills usable: ${t.skills_usable}`,
    `grouping good: ${t.grouping_good ?? 0} dump: ${t.grouping_dump ?? 0} version: ${t.grouping_version ?? 0}`,
    `parser good: ${t.parser_good ?? 0}`,
    `runtime checks passed: ${t.runtime}`,
    `M3C claims: ${t.claims_ok ?? 0}/${t.claims_sampled ?? 0}`,
    "",
  ].join("\n");
}
