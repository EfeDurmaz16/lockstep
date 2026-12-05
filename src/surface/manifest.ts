// Surface manifest v2: for every operation key, the symbol each generated surface (TypeScript,
// Python, Go, CLI, MCP, docs) gives it, as the binding a wirekit host needs to call it.
//
// This file is kernel code: it imports from src outside the kernel only types. The manifest's
// contents are plain data the caller builds (src/client/manifest.ts surfaceManifestOf fills them
// from the client model, design-pr3 3.13); buildSurfaceManifest only validates them and puts the
// operations in key order. Names that only exist as emitted text (env names, package identity) are
// read from a kit's files for an old kit that only has surface-manifest.json v1.
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { operationKey } from "../match/key.js";
import type { ArgSlot, KwField, OpBinding } from "../wirekit/protocol.js";
import type { LoadSpec, WorkerTarget } from "../wirekit/worker.js";

export const SURFACE_MANIFEST_V2_FILE = "surface-manifest.v2.json";
export type SurfaceName = "ts" | "python" | "go" | "cli" | "mcp";
export const SURFACE_NAMES: readonly SurfaceName[] = ["ts", "python", "go", "cli", "mcp"];

export interface SurfaceOperationV2 {
  /** OperationKey. Two operations on one method and path (GraphQL) get "#<operationId>" appended. */
  key: string;
  operationId: string;
  /** OperationKind from src/ir.ts. */
  kind: string;
  pageable: boolean;
  streaming: boolean;
  /** GET, HEAD or QUERY. */
  safe: boolean;
  ts?: Extract<OpBinding, { kind: "ts" }>;
  python?: Extract<OpBinding, { kind: "python" }>;
  go?: Extract<OpBinding, { kind: "go" }>;
  cli?: Extract<OpBinding, { kind: "cli" }>;
  mcp?: Extract<OpBinding, { kind: "mcp" }>;
  docs?: { resource: string; method: string };
}

export interface SurfaceManifestV2 {
  schema: "lockstep.surface/v2";
  api: { name: string; version: string; baseUrl: string };
  /** Each surface's names exactly as that surface's emitter wrote them. Not unified on purpose: a fact compares them. */
  env: Partial<Record<SurfaceName, { credential?: string; baseUrl?: string }>>;
  packages: {
    ts?: { name: string; entry: string; clientExport: string };
    python?: { name: string; importRoot: string; module: string; clientClass: string; asyncClientClass: string };
    go?: { module: string; dir: string; pkg: string; constructor: string };
    cli?: { bin: string; entry: string };
    mcp?: { bin: string; entry: string; mode: "code" | "classic" };
  };
  operations: SurfaceOperationV2[];
}


/** The manifest's contents as plain data. buildSurfaceManifest validates them and sorts the operations by key. */
export interface SurfaceManifestInput {
  api: SurfaceManifestV2["api"];
  env: SurfaceManifestV2["env"];
  packages: SurfaceManifestV2["packages"];
  operations: SurfaceOperationV2[];
}

/** One key per operation, unique: a repeated method and path gets "#<operationId>". */
export function surfaceOperationKeys(rows: ReadonlyArray<{ method: string; path: string; operationId: string }>): string[] {
  const base = rows.map((row) => operationKey(row.method, row.path) as string);
  const counts = new Map<string, number>();
  for (const key of base) counts.set(key, (counts.get(key) ?? 0) + 1);
  return base.map((key, index) => ((counts.get(key) ?? 0) > 1 ? `${key}#${rows[index]!.operationId}` : key));
}

/** The checks parseSurfaceManifest and buildSurfaceManifest share: an api block, and one row per key, each with an id. */
function checkedManifest(parsed: Partial<SurfaceManifestV2>): SurfaceManifestV2 {
  if (!parsed || parsed.schema !== "lockstep.surface/v2") throw new Error(`surface manifest schema must be lockstep.surface/v2, got ${String(parsed?.schema)}`);
  if (!parsed.api || typeof parsed.api.name !== "string") throw new Error("surface manifest has no api block");
  if (!Array.isArray(parsed.operations)) throw new Error("surface manifest has no operations array");
  const seen = new Set<string>();
  for (const [index, row] of parsed.operations.entries()) {
    if (!row || typeof row.key !== "string" || typeof row.operationId !== "string") throw new Error(`surface manifest operation ${index} has no key or operationId`);
    if (seen.has(row.key)) throw new Error(`surface manifest names ${row.key} twice`);
    seen.add(row.key);
  }
  return { schema: "lockstep.surface/v2", api: parsed.api, env: parsed.env ?? {}, packages: parsed.packages ?? {}, operations: parsed.operations };
}

/** Validates the manifest's contents and returns them with the operations in key order (code unit order). */
export function buildSurfaceManifest(input: SurfaceManifestInput): SurfaceManifestV2 {
  const operations = [...input.operations].sort((left, right) => (left.key < right.key ? -1 : left.key > right.key ? 1 : 0));
  return checkedManifest({ schema: "lockstep.surface/v2", api: input.api, env: input.env, packages: input.packages, operations });
}

export function parseSurfaceManifest(text: string): SurfaceManifestV2 {
  return checkedManifest(JSON.parse(text) as Partial<SurfaceManifestV2>);
}

// ---------------------------------------------------------------------------
// The v1 upgrade path: an old kit's surface-manifest.json (its surface plan) and its ir.json, read
// through the minimal shapes declared here, so the kernel names no generator type.

interface V1Param { name: string }
interface V1Operation {
  id: string;
  method: string;
  path: string;
  kind: string;
  pathParams: V1Param[];
  queryParams: V1Param[];
  headerParams: V1Param[];
  cookieParams: V1Param[];
  body?: unknown;
  stream?: unknown;
  pagination?: { location?: string };
}
interface V1Ir { name: string; version: string; baseUrl: string; resources: Array<{ operations: V1Operation[] }> }
interface V1Field { wire: string; name: string }
interface V1PlanRow {
  operationId: string;
  method: string;
  path: string;
  kind: string;
  semantic: {
    ts: { resource: string; method: string };
    py: {
      resource: string;
      method: string;
      inputs: {
        path: V1Field[];
        query: V1Field[];
        headers: V1Field[];
        cookies: V1Field[];
        body?: { kind: "fields"; fields: V1Field[] } | { kind: "value"; name: string };
      };
    };
  };
  docs: { resource: string; method: string };
}
interface V1Plan { version: 1; operations: V1PlanRow[] }

const SAFE_METHODS = new Set(["GET", "HEAD", "QUERY"]);

/** The operations of a v1 ir.json: resources in order, operations in order. */
function irOperations(api: V1Ir): V1Operation[] {
  return api.resources.flatMap((resource) => resource.operations);
}

/** The argument order the generated TypeScript method takes (src/harness.ts generatedTsArgs). */
function tsArgs(op: V1Operation): ArgSlot[] {
  return [
    ...op.pathParams.map((param): ArgSlot => ({ slot: "path", name: param.name })),
    ...(op.body ? [{ slot: "body" } as const] : []),
    ...(op.queryParams.length ? [{ slot: "query" } as const] : []),
    ...(op.headerParams.length ? [{ slot: "headers" } as const] : []),
    ...(op.cookieParams.length ? [{ slot: "cookies" } as const] : []),
  ];
}

function kw(fields: ReadonlyArray<{ wire: string; name: string }>): KwField[] {
  return fields.map((field) => ({ wire: field.wire, name: field.name }));
}

function pythonBinding(row: V1PlanRow, op: V1Operation, pager: string | undefined): Extract<OpBinding, { kind: "python" }> {
  const inputs = row.semantic.py.inputs;
  const body = inputs.body
    ? inputs.body.kind === "fields"
      ? { mode: "fields" as const, fields: kw(inputs.body.fields) }
      : { mode: "value" as const, name: inputs.body.name }
    : undefined;
  const path = [row.semantic.py.resource, row.semantic.py.method];
  return {
    kind: "python",
    path,
    asyncPath: path,
    kwargs: { path: kw(inputs.path), query: kw(inputs.query), headers: kw(inputs.headers), cookies: kw(inputs.cookies), ...(body ? { body } : {}) },
    // A Lockstep Python list() returns one page; paginate() walks them and takes the query as one dict.
    // A list paged through its request body has no query dict to hand over, so it gets no pager here.
    ...(pager && op.pagination?.location !== "body"
      ? { pager: { path: [row.semantic.py.resource, pager], asyncPath: [row.semantic.py.resource, pager], queryArg: "query" } }
      : {}),
  };
}

/**
 * The command table an old kit's cli.ts carries (const SPEC), as far as the v1 upgrade reads it: the fields of the
 * removed cli-kit CliModel this file uses. Structural, so the upgrade path keeps no tie to the legacy CLI emitter.
 */
interface CliModel {
  env: { apiKey?: string; baseUrl?: string };
  commands: Array<{
    resource: string;
    name: string;
    method: string;
    path: string;
    options: Array<{ flag: string; wire: string; in: string }>;
    body?: unknown;
  }>;
}

function cliBinding(command: CliModel["commands"][number]): Extract<OpBinding, { kind: "cli" }> {
  const pathOrder = [...command.path.matchAll(/\{([^}]+)\}/g)].map((match) => match[1]!);
  const pathOptions = new Set(command.options.filter((option) => option.in === "path").map((option) => option.wire));
  const flags: Record<string, string> = {};
  for (const option of command.options) {
    if (option.in === "path" || option.in === "body") continue;
    // Keyed by wire name, as the CLI host reads it. A wire name used twice (a query and a header
    // with one name) keeps the first; the host refuses what it cannot carry.
    if (!(option.wire in flags)) flags[option.wire] = `--${option.flag}`;
  }
  return {
    kind: "cli",
    argv: [command.resource, command.name],
    positionals: pathOrder.filter((wire) => pathOptions.has(wire)),
    flags,
    ...(command.body ? { bodyFlag: "--data" } : {}),
  };
}

/**
 * The rows of a v1 kit: the plan's ts, python, cli and docs names, with the TypeScript argument order and the
 * pagers from its ir.json. Go and MCP are left out: a v1 kit's files do not say them.
 */
function v1Operations(api: V1Ir, plan: V1Plan, files: Record<string, string>): SurfaceOperationV2[] {
  const ops = irOperations(api);
  if (plan.operations.length !== ops.length) {
    throw new Error(`surface plan has ${plan.operations.length} operations and the IR has ${ops.length}; they must come from the same build`);
  }
  const keys = surfaceOperationKeys(plan.operations);
  const pageable = (op: V1Operation) => Boolean(op.pagination) && op.kind === "list" && op.pathParams.length === 0 && !op.stream;
  // The Python pager name rule (nsPagerName): one pageable list in a namespace gets paginate.
  const perNamespace = new Map<string, number>();
  plan.operations.forEach((row, index) => {
    if (ops[index] && pageable(ops[index]!)) perNamespace.set(row.semantic.py.resource, (perNamespace.get(row.semantic.py.resource) ?? 0) + 1);
  });
  const cli = cliModelFromFiles(files);
  const cliByRoute = new Map((cli?.commands ?? []).map((command) => [operationKey(command.method, command.path) as string, command]));
  return plan.operations.map((row, index): SurfaceOperationV2 => {
    const op = ops[index]!;
    if (op.id !== row.operationId || op.path !== row.path || op.method.toUpperCase() !== row.method) {
      throw new Error(`surface plan row ${index} (${row.method} ${row.path}) does not match the IR operation ${op.method.toUpperCase()} ${op.path}`);
    }
    const pager = pageable(op) ? (perNamespace.get(row.semantic.py.resource) === 1 ? "paginate" : `paginate_${row.semantic.py.method}`) : undefined;
    const command = cliByRoute.get(operationKey(row.method, row.path) as string);
    return {
      key: keys[index]!,
      operationId: row.operationId,
      kind: row.kind,
      pageable: pager !== undefined,
      streaming: Boolean(op.stream),
      safe: SAFE_METHODS.has(row.method),
      ts: { kind: "ts", path: [row.semantic.ts.resource, row.semantic.ts.method], args: tsArgs(op) },
      python: pythonBinding(row, op, pager),
      ...(command ? { cli: cliBinding(command) } : {}),
      docs: { resource: row.docs.resource, method: row.docs.method },
    };
  });
}

// ---------------------------------------------------------------------------
// Names that exist only as emitted text.

function firstMatch(text: string | undefined, pattern: RegExp): string | undefined {
  return text ? pattern.exec(text)?.[1] : undefined;
}

function pythonModuleOf(files: Record<string, string>): string | undefined {
  const modules = Object.keys(files)
    .map((path) => /^src\/([A-Za-z_][A-Za-z0-9_]*)\/__init__\.py$/.exec(path)?.[1])
    .filter((name): name is string => Boolean(name))
    .sort();
  return modules[0];
}

/** The CLI's command table, read from an old kit's emitted cli.ts. */
function cliModelFromFiles(files: Record<string, string>): CliModel | undefined {
  const match = /\nconst SPEC: CliSpec = (\{[\s\S]*?\n\});\n/.exec(files["cli.ts"] ?? "");
  if (!match?.[1]) return undefined;
  try {
    return JSON.parse(match[1]) as CliModel;
  } catch {
    return undefined;
  }
}

interface McpServerText {
  envPrefix?: string;
  auth?: { tokenEnv?: string };
  bin?: string;
}

function mcpServerFromFiles(files: Record<string, string>): { server?: McpServerText; operations: Array<{ method?: string; path?: string; operationId?: string; tool?: string }> } {
  const text = files["mcp-server.ts"] ?? "";
  let server: McpServerText | undefined;
  const serverJson = /\nexport const SERVER: ServerIdentity = (\{[\s\S]*?\n\});\n/.exec(text)?.[1];
  if (serverJson) {
    try {
      server = JSON.parse(serverJson) as McpServerText;
    } catch {
      server = undefined;
    }
  }
  let operations: Array<{ method?: string; path?: string; operationId?: string; tool?: string }> = [];
  const opsJson = /\nexport const OPERATIONS = JSON\.parse\(("(?:[^"\\]|\\.)*")\) as OperationRow\[\];/.exec(text)?.[1];
  if (opsJson) {
    try {
      const parsed = JSON.parse(JSON.parse(opsJson) as string) as unknown;
      if (Array.isArray(parsed)) operations = parsed as typeof operations;
    } catch {
      operations = [];
    }
  }
  return { ...(server ? { server } : {}), operations };
}

/** The MCP server's tool per operation key, from the emitted mcp-server.ts. */
export function mcpToolsFromFiles(files: Record<string, string>): Array<{ operationKey: string; tool: string }> {
  return mcpServerFromFiles(files)
    .operations.filter((row) => row.method && row.path && row.tool)
    .map((row) => ({ operationKey: operationKey(row.method!, row.path!), tool: row.tool! }));
}

/**
 * Each surface's credential and base-URL variable, read from the constant its emitter wrote:
 * TypeScript API_KEY_ENV and BASE_URL_ENV, Python _TOKEN_ENV and _BASE_URL_ENV, Go EnvAPIKey and
 * EnvBaseURL, the CLI's SPEC.env, the MCP server's SERVER.auth.tokenEnv and <envPrefix>_BASE_URL.
 * A surface whose constant is not found is left out: the bench fact reads behavior anyway.
 */
export function envFromKitFiles(files: Record<string, string>, cli?: CliModel): SurfaceManifestV2["env"] {
  const env: SurfaceManifestV2["env"] = {};
  const put = (surface: SurfaceName, credential: string | undefined, baseUrl: string | undefined) => {
    if (credential || baseUrl) env[surface] = { ...(credential ? { credential } : {}), ...(baseUrl ? { baseUrl } : {}) };
  };
  const tsText = files["sdk/core/options.ts"] ?? files["sdk.ts"];
  put("ts", firstMatch(tsText, /\bAPI_KEY_ENV = "([^"]+)"/), firstMatch(tsText, /\bBASE_URL_ENV = "([^"]+)"/));
  const module = pythonModuleOf(files);
  const pyText = module ? files[`src/${module}/_constants.py`] : undefined;
  put("python", firstMatch(pyText, /^_TOKEN_ENV = "([^"]+)"/m), firstMatch(pyText, /^_BASE_URL_ENV = "([^"]+)"/m));
  const goText = files["go/client.go"];
  put("go", firstMatch(goText, /\bEnvAPIKey\s*=\s*"([^"]+)"/), firstMatch(goText, /\bEnvBaseURL\s*=\s*"([^"]+)"/));
  const model = cli ?? cliModelFromFiles(files);
  if (model) put("cli", model.env.apiKey, model.env.baseUrl);
  const { server } = mcpServerFromFiles(files);
  if (server) put("mcp", server.auth?.tokenEnv, server.envPrefix ? `${server.envPrefix}_BASE_URL` : undefined);
  return env;
}

function packagesFromFiles(files: Record<string, string>, mcpMode: "code" | "classic"): SurfaceManifestV2["packages"] {
  const packages: SurfaceManifestV2["packages"] = {};
  let pkg: { name?: string; bin?: Record<string, string> | string; exports?: Record<string, unknown> } = {};
  try {
    pkg = JSON.parse(files["package.json"] ?? "{}") as typeof pkg;
  } catch {
    pkg = {};
  }
  const strip = (path: string) => path.replace(/^\.\//, "");
  const root = pkg.exports?.["."] as { import?: { default?: string } | string } | undefined;
  const tsEntry = typeof root?.import === "string" ? root.import : root?.import?.default;
  const tsClient = firstMatch(files["sdk/client.ts"], /^export class (\w+)\b/m) ?? firstMatch(files["sdk.ts"], /^export class (\w+Client)\b/m);
  if (pkg.name && tsEntry && tsClient) packages.ts = { name: pkg.name, entry: strip(tsEntry), clientExport: tsClient };

  const module = pythonModuleOf(files);
  const clientText = module ? files[`src/${module}/_client.py`] : undefined;
  const pyClient = firstMatch(clientText, /^class (\w+)\((?:SyncAPIClient|_SyncRuntimeClient)\):/m);
  const pyAsync = firstMatch(clientText, /^class (\w+)\((?:AsyncAPIClient|_AsyncRuntimeClient)\):/m);
  const distribution = firstMatch(files["pyproject.toml"], /^\[project\][\s\S]*?^name = "([^"]+)"/m);
  if (module && pyClient && pyAsync && distribution) {
    packages.python = { name: distribution, importRoot: "src", module, clientClass: pyClient, asyncClientClass: pyAsync };
  }

  const goModule = firstMatch(files["go/go.mod"], /^module\s+(\S+)/m);
  const goPkg = firstMatch(files["go/client.go"], /^package (\w+)/m);
  if (goModule && goPkg && /\nfunc NewClient\(/.test(files["go/client.go"] ?? "")) {
    packages.go = { module: goModule, dir: "go", pkg: goPkg, constructor: "NewClient" };
  }

  const bins = typeof pkg.bin === "object" && pkg.bin ? Object.entries(pkg.bin) : [];
  const { server } = mcpServerFromFiles(files);
  const mcpBin = bins.find(([name]) => name === server?.bin) ?? bins.find(([name]) => name.endsWith("-mcp"));
  const cliBin = bins.find((entry) => entry !== mcpBin);
  if (cliBin) packages.cli = { bin: cliBin[0], entry: strip(cliBin[1]) };
  if (mcpBin) packages.mcp = { bin: mcpBin[0], entry: strip(mcpBin[1]), mode: mcpMode };
  return packages;
}

// ---------------------------------------------------------------------------

/** Every regular file under dir, relative path to text. Skips dependency and build caches. */
function readKitFiles(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (current: string) => {
    for (const name of readdirSync(current)) {
      if (name === "node_modules" || name === ".git" || name === "__pycache__" || name === ".venv") continue;
      const path = join(current, name);
      const stat = statSync(path);
      if (stat.isDirectory()) walk(path);
      else if (stat.isFile() && stat.size < 8 * 1024 * 1024) out[relative(dir, path).split("\\").join("/")] = readFileSync(path, "utf8");
    }
  };
  walk(dir);
  return out;
}

/**
 * Reads surface-manifest.v2.json from a kit dir. When absent, upgrades surface-manifest.json (v1) with the kit's
 * ir.json: ts, python, cli and docs rows are filled, go and mcp are left out, env and packages come from the kit's
 * files. Without a generator at hand, pageable is the visible half of the generator's rule (a list with a declared
 * pagination, no path parameters, not a stream); the response-shape half is not checked.
 */
export function readSurfaceManifest(kitDir: string): { manifest: SurfaceManifestV2; source: "v2" | "v1-upgraded" } {
  const v2 = join(kitDir, SURFACE_MANIFEST_V2_FILE);
  if (existsSync(v2)) return { manifest: parseSurfaceManifest(readFileSync(v2, "utf8")), source: "v2" };
  // A native kit stamps its vendored runtime. Its SDKs take the native call shapes (one TypeScript params object, no
  // Python paginate()), which a v1 plan does not describe, so an upgrade would bind calls the SDK refuses.
  if (existsSync(join(kitDir, ".lockstep", "runtime.json"))) {
    throw new Error(`${kitDir} is a native kit (.lockstep/runtime.json) without ${SURFACE_MANIFEST_V2_FILE}; its bindings come from the generator, so regenerate the kit instead of upgrading surface-manifest.json`);
  }
  const v1Path = join(kitDir, "surface-manifest.json");
  const irPath = join(kitDir, "ir.json");
  if (!existsSync(v1Path)) throw new Error(`${kitDir} has neither ${SURFACE_MANIFEST_V2_FILE} nor surface-manifest.json`);
  if (!existsSync(irPath)) throw new Error(`${kitDir} has surface-manifest.json but no ir.json, so the TypeScript argument order cannot be read`);
  const plan = JSON.parse(readFileSync(v1Path, "utf8")) as V1Plan;
  if (plan.version !== 1 || !Array.isArray(plan.operations)) throw new Error(`${v1Path} is not a version 1 surface manifest`);
  const api = JSON.parse(readFileSync(irPath, "utf8")) as V1Ir;
  const files = readKitFiles(kitDir);
  const env = envFromKitFiles(files);
  const packages = packagesFromFiles(files, "code");
  delete packages.go;
  delete packages.mcp;
  delete env.go;
  delete env.mcp;
  const manifest = buildSurfaceManifest({ api: { name: api.name, version: api.version, baseUrl: api.baseUrl }, env, packages, operations: v1Operations(api, plan, files) });
  return { manifest, source: "v1-upgraded" };
}

/** The bindings a wirekit host needs for one target, keyed by operation key. python-async uses the python binding. */
export function bindingsFor(manifest: SurfaceManifestV2, target: WorkerTarget): Record<string, OpBinding> {
  const surface: SurfaceName = target === "python-async" ? "python" : target;
  const out: Record<string, OpBinding> = {};
  for (const row of manifest.operations) {
    const binding = row[surface];
    if (binding) out[row.key] = binding;
  }
  return out;
}

/** Where the host loads the kit from and how it builds the client. Credentials, env and bindings are the caller's. */
export function loadSpecFor(manifest: SurfaceManifestV2, target: WorkerTarget, kitDir: string): Omit<LoadSpec, "bindings" | "credentials" | "env"> {
  const { packages, env } = manifest;
  switch (target) {
    case "ts": {
      if (!packages.ts) throw new Error("the manifest names no TypeScript package");
      return { target, entry: join(kitDir, packages.ts.entry), client: { export: packages.ts.clientExport } };
    }
    case "python":
    case "python-async": {
      if (!packages.python) throw new Error("the manifest names no Python package");
      return {
        target,
        entry: join(kitDir, packages.python.importRoot),
        client: { module: packages.python.module, export: packages.python.clientClass, asyncExport: packages.python.asyncClientClass },
      };
    }
    case "go": {
      if (!packages.go) throw new Error("the manifest names no Go module");
      // The Go host names the constructor through client.export.
      return { target, entry: join(kitDir, packages.go.dir), client: { export: packages.go.constructor } };
    }
    case "cli": {
      if (!packages.cli) throw new Error("the manifest names no CLI");
      return {
        target,
        entry: join(kitDir, packages.cli.entry),
        client: { options: { ...(env.cli?.baseUrl ? { baseUrlEnv: env.cli.baseUrl } : {}), ...(env.cli?.credential ? { credentialEnv: env.cli.credential } : {}) } },
      };
    }
    case "mcp": {
      if (!packages.mcp) throw new Error("the manifest names no MCP server");
      // A tool binding names one tool per operation, which the server lists only in tools mode. Over
      // MCP_SEARCH_THRESHOLD operations the server starts in search mode by default and lists none of them.
      // The server also denies a destructive operation the operator has not listed, and in tools mode does not
      // list its tool: every operation is enabled, as the bindings name every operation. What keeps a delete off a
      // live API is the caller's target (a recording server, or the check proxy's admission policy).
      const toolBound = manifest.operations.some((row) => row.mcp?.mode === "tool");
      return {
        target,
        entry: join(kitDir, packages.mcp.entry),
        client: {
          options: {
            ...(env.mcp?.baseUrl ? { baseUrlEnv: env.mcp.baseUrl } : {}),
            ...(env.mcp?.credential ? { credentialEnv: env.mcp.credential } : {}),
            args: [...(toolBound ? ["--mode", "tools"] : []), "--allow-destructive", "*"],
          },
        },
      };
    }
  }
}
