import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { declarationPathsForPackage } from "./adapt-declarations.js";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import type { ApiIR, Operation } from "./ir.js";
import { jsIdent, pyIdent } from "./ident.js";
import { packageRoot } from "./project.js";
import { pythonArgv, spawnSyncPython } from "./python-floor.js";

export const ADAPT_REGISTRY_VERSION = 1;

export interface AdaptPathParam {
  name: string;
  integer: boolean;
}

export interface AdaptMapping {
  operationId: string;
  method: string;
  path: string;
  target: string;
  confidence: "high" | "medium" | "low";
  suggestion?: string;
  pathParams?: AdaptPathParam[];
}

export interface AdaptPackageEntry {
  package: string;
  language: "ts" | "py";
  version?: string;
  mappings: AdaptMapping[];
}

export interface AdaptRegistry {
  version: number;
  updated: string;
  packages: Record<string, AdaptPackageEntry>;
}

export interface ExportTree {
  [name: string]: ExportTree | "fn";
}

export interface PolarOfficialRoute {
  resource: string;
  list?: string;
  get?: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function camelIdent(raw: string): string {
  return raw.replace(/[-_]([a-zA-Z0-9])/g, (_, letter: string) => letter.toUpperCase());
}

export function snakeIdent(raw: string): string {
  return raw.replace(/-/g, "_");
}

export function lastStaticSegment(path: string): string {
  const parts = path.split("/").filter((part) => part && !part.startsWith("{") && !part.includes("=") && !/^v\d+$/i.test(part));
  return parts.at(-1) ?? "";
}

function normalizeKey(value: string): string {
  return value.toLowerCase().replace(/[-_.:]/g, "");
}

export function walkExports(value: unknown, prefix = "", depth = 0): string[] {
  if (depth > 3 || value == null) return [];
  if (value === Object.prototype || value === Function.prototype) return [];
  if (typeof value === "function") {
    const names = prefix ? [prefix] : [];
    if (value.prototype) names.push(...walkExports(value.prototype, prefix, depth + 1));
    return [...new Set(names)];
  }
  if (typeof value !== "object") return [];
  const out: string[] = [];
  const keys = [...new Set([...Object.getOwnPropertyNames(value), ...Object.keys(value)])];
  for (const key of keys) {
    if (key === "constructor" || key === "prototype" || key.startsWith("_")) continue;
    let child: unknown;
    try {
      child = (value as Record<string, unknown>)[key];
    } catch {
      continue;
    }
    const next = prefix ? `${prefix}.${key}` : key;
    if (typeof child === "function") {
      out.push(next);
      if (depth < 3) out.push(...walkExports(child, next, depth + 1));
    } else if (isRecord(child)) {
      out.push(...walkExports(child, next, depth + 1));
    }
  }
  return [...new Set(out)];
}

export function exportTreeFromModule(mod: unknown): ExportTree {
  return treeFromPaths(walkExports(mod));
}

export function treeFromPaths(paths: string[]): ExportTree {
  const tree: ExportTree = {};
  for (const path of paths) {
    let cur = tree;
    const parts = path.split(".").filter(Boolean);
    parts.forEach((part, i) => {
      if (i === parts.length - 1) {
        cur[part] = "fn";
        return;
      }
      const next = cur[part];
      if (!next || next === "fn") cur[part] = {};
      cur = cur[part] as ExportTree;
    });
  }
  return tree;
}

function flattenTree(tree: ExportTree, prefix = ""): string[] {
  const out: string[] = [];
  for (const [key, value] of Object.entries(tree)) {
    const next = prefix ? `${prefix}.${key}` : key;
    if (value === "fn") out.push(next);
    else out.push(...flattenTree(value, next));
  }
  return out;
}

export function synthesizeColonTarget(operationId: string, language: "ts" | "py"): string {
  if (!operationId.includes(":")) return "";
  const [rawRes, rawVerb] = operationId.split(":");
  const resource = language === "ts" ? camelIdent(rawRes ?? "") : snakeIdent(rawRes ?? "");
  const verb = language === "ts" ? camelIdent(rawVerb ?? "get") : snakeIdent(rawVerb ?? "get");
  if (!resource || !verb) return "";
  return `${resource}.${verb}`;
}

const VERB_LEAVES = new Set([
  "list",
  "get",
  "create",
  "update",
  "delete",
  "retrieve",
  "read",
  "write",
  "fetch",
  "find",
  "search",
  "post",
  "put",
  "patch",
  "head",
  "options",
  "trace",
]);

function staticPathSegments(path: string): string[] {
  return path.split("/").filter((part) => part && !part.startsWith("{") && !part.includes("=") && !/^v\d+$/i.test(part));
}

function exportNonVerbSegments(target: string): string[] {
  return target.split(".").filter((part) => part && !VERB_LEAVES.has(normalizeKey(part)));
}

export function modulePathCorroborated(op: Operation, target: string, resourceName: string): boolean {
  const hints = [...staticPathSegments(op.path), resourceName]
    .map(normalizeKey)
    .filter((hint) => hint && !VERB_LEAVES.has(hint));
  const segs = exportNonVerbSegments(target).map(normalizeKey).filter(Boolean);
  return hints.some((hint) => segs.includes(hint));
}

function targetExists(targets: string[], candidate: string): boolean {
  return targets.some((item) => item === candidate || normalizeKey(item) === normalizeKey(candidate));
}

export function mappingCorroborated(
  op: Operation,
  target: string,
  resourceName: string,
  synthesized: string,
  targets: string[],
): boolean {
  if (!target) return false;
  if (normalizeKey(target) === normalizeKey(op.id)) return true;
  if (synthesized && targetExists(targets, synthesized) && normalizeKey(target) === normalizeKey(synthesized)) return true;
  return modulePathCorroborated(op, target, resourceName);
}

export function mappedTarget(row: AdaptMapping): string {
  if (row.confidence === "low") return "";
  return row.target || "";
}

function scoreTarget(op: Operation, target: string): number {
  const leaf = target.split(".").at(-1)?.toLowerCase() ?? "";
  const ns = target.split(".")[0]?.toLowerCase() ?? "";
  const id = op.id.toLowerCase().replace(/[_:]/g, ".");
  const res = lastStaticSegment(op.path).toLowerCase().replace(/-/g, "");
  const verb = op.kind === "list" ? "list" : op.kind === "get" ? "get" : op.method;
  let score = 0;
  if (normalizeKey(target) === normalizeKey(op.id)) score += 8;
  if (normalizeKey(id).endsWith(normalizeKey(leaf))) score += 4;
  if (leaf === verb || normalizeKey(leaf) === normalizeKey(res)) score += 3;
  if (normalizeKey(ns) === normalizeKey(res) || normalizeKey(ns).includes(normalizeKey(res))) score += 3;
  if (op.method === "get" && (leaf === "get" || leaf === "retrieve" || normalizeKey(leaf) === normalizeKey(res))) score += 1;
  return score;
}

function pathParamsOf(op: Operation): AdaptPathParam[] {
  return op.pathParams.map((param) => ({ name: param.name, integer: param.schema.kind === "integer" }));
}

export function mapOpsToExports(ir: ApiIR, tree: ExportTree, language: "ts" | "py" = "ts"): AdaptMapping[] {
  const targets = flattenTree(tree);
  return ir.resources.flatMap((resource) =>
    resource.operations.map((op) => {
      const ranked = targets
        .map((target) => ({ target, score: scoreTarget(op, target) }))
        .sort((a, b) => b.score - a.score);
      const best = ranked[0] && ranked[0].score >= 3 ? ranked[0] : undefined;
      const synthesized = synthesizeColonTarget(op.id, language);
      const synthesizedInTree = Boolean(synthesized) && targetExists(targets, synthesized);
      const candidate = best?.target || (synthesizedInTree ? synthesized : "");
      const corroborated = mappingCorroborated(op, candidate, resource.name, synthesized, targets);
      const confidence = !candidate
        ? "medium"
        : !corroborated
          ? "low"
          : (best && best.score >= 6) || (synthesizedInTree && !best)
            ? "high"
            : "medium";
      return {
        operationId: op.id,
        method: op.method.toUpperCase(),
        path: op.path,
        target: corroborated ? candidate : "",
        confidence,
        ...(corroborated || !candidate ? {} : { suggestion: candidate }),
        pathParams: pathParamsOf(op),
      };
    }),
  );
}

export function polarRouteFromOperationId(operationId: string, language: "ts" | "py"): PolarOfficialRoute {
  const [rawRes, rawVerb] = operationId.split(":");
  const resource = language === "ts" ? camelIdent(rawRes ?? "") : snakeIdent(rawRes ?? "");
  const verb = language === "ts" ? camelIdent(rawVerb ?? "get") : snakeIdent(rawVerb ?? "get");
  if (verb.toLowerCase().startsWith("list")) return { resource, list: language === "ts" && verb === "list" ? "list" : verb };
  return { resource, get: language === "ts" && verb === "get" ? "get" : verb };
}

export function polarRoutesFromIds(ids: string[], language: "ts" | "py"): Record<string, PolarOfficialRoute> {
  return Object.fromEntries(ids.map((id) => [id, polarRouteFromOperationId(id, language)]));
}

export function defaultRegistryPath(root = packageRoot()): string {
  return resolve(root, "experiments/adapt/registry.json");
}

export function loadRegistry(path: string): AdaptRegistry {
  if (!existsSync(path)) return { version: ADAPT_REGISTRY_VERSION, updated: "", packages: {} };
  return JSON.parse(readFileSync(path, "utf8")) as AdaptRegistry;
}

export function writeRegistry(path: string, registry: AdaptRegistry): void {
  mkdirSync(dirname(path), { recursive: true });
  const next: AdaptRegistry = {
    ...registry,
    version: ADAPT_REGISTRY_VERSION,
    updated: registry.updated || new Date().toISOString().slice(0, 10),
  };
  writeFileSync(path, `${JSON.stringify(next, null, 2)}\n`);
}

export function upsertRegistry(path: string, entry: AdaptPackageEntry, merge = true): AdaptRegistry {
  const registry = loadRegistry(path);
  const prev = registry.packages[entry.package];
  if (merge && prev) {
    const byId = new Map(prev.mappings.map((row) => [row.operationId, row]));
    for (const row of entry.mappings) byId.set(row.operationId, row);
    registry.packages[entry.package] = { ...entry, mappings: [...byId.values()] };
  } else {
    registry.packages[entry.package] = entry;
  }
  if (!registry.updated) registry.updated = new Date().toISOString().slice(0, 10);
  writeRegistry(path, registry);
  return loadRegistry(path);
}

export function officialPolarRoutes(pkg: string, language: "ts" | "py", root = packageRoot()): Record<string, PolarOfficialRoute> {
  const entry = loadRegistry(defaultRegistryPath(root)).packages[pkg];
  const ids = entry?.mappings.map((row) => row.operationId) ?? [];
  return polarRoutesFromIds(ids, language);
}

function clientCall(target: string): string {
  const parts = target.split(".");
  if (parts.length > 1 && /^[A-Z]/.test(parts[0] ?? "")) return parts.slice(1).join(".");
  return target;
}

function pythonCallArgs(row: AdaptMapping): { sig: string; call: string } {
  const params = row.pathParams ?? [];
  // The lockstep runner passes query=... on list steps; forward it so pagination
  // scenarios reach the published client instead of dying on the adapter signature.
  const query = { sig: ", query=None", call: "**(query or {})" };
  if (params.length === 0) return { sig: query.sig, call: query.call };
  const sig = params.map((param) => `${pyIdent(param.name)}: int | str`).join(", ");
  const call = params.map((param) => (param.integer ? `int(${pyIdent(param.name)})` : pyIdent(param.name))).join(", ");
  return { sig: `, ${sig}${query.sig}`, call: `${call}, ${query.call}` };
}

export function emitPythonAdapter(opts: {
  className: string;
  importName: string;
  ctor: string;
  mappings: AdaptMapping[];
}): string {
  const methods = opts.mappings
    .filter((row) => mappedTarget(row))
    .map((row) => {
      const args = pythonCallArgs(row);
      return `    def ${jsIdent(row.operationId)}(self${args.sig}):\n        return self.client.${clientCall(row.target)}(${args.call})`;
    });
  return `# Generated by lockstep adapt. Review before use.

from __future__ import annotations


class ${opts.className}:
    def __init__(self, base_url: str, token: str | None = None) -> None:
        from ${opts.importName} import ${opts.ctor}

        self.base_url = base_url
        self.token = token
        self.client = ${opts.ctor}()

${methods.join("\n\n")}
`;
}

export function emitTypescriptAdapter(opts: { className: string; mappings: AdaptMapping[] }): string {
  const methods = opts.mappings
    .filter((row) => mappedTarget(row))
    .map((row) => {
      const needsId = (row.pathParams ?? []).length > 0 || row.path.includes("{");
      const names = (row.pathParams ?? []).map((param) => jsIdent(param.name));
      const sig = names.length ? names.map((name) => `${name}: string`).join(", ") : needsId ? "id: string" : "";
      const call = names.length ? names.join(", ") : needsId ? "id" : "";
      return `  ${jsIdent(row.operationId)}(${sig}) {\n    return this.client.${clientCall(row.target)}(${call});\n  }`;
    });
  return `// Generated by lockstep adapt. Review before use.
export class ${opts.className} {
  constructor(private readonly options: { baseUrl: string; token?: string }, private readonly client: Record<string, unknown> = {}) {}

${methods.join("\n\n")}
}
`;
}

export function refuseRemotePackage(pkg: string): void {
  if (/^https?:\/\//i.test(pkg) || pkg.startsWith("git+") || pkg.startsWith("github:")) {
    throw new Error("adapt refuses remote URLs. Pass an npm or PyPI package name, or a local path.");
  }
}

export function scrubbedEnv(): Record<string, string> {
  const keep = ["PATH", "HOME", "TMPDIR", "LANG", "LC_ALL"];
  const out: Record<string, string> = {};
  for (const name of keep) {
    const value = process.env[name];
    if (value !== undefined) out[name] = value;
  }
  return out;
}

export function adaptPythonCommand(scriptArgs: string[]): { command: string; args: string[] } {
  const { command, args } = pythonArgv();
  return { command, args: [...args, ...scriptArgs] };
}

const MISSING_DISTRIBUTION = /No matching distribution|from versions:\s*none|404 Not Found|E404|not in this registry|No matching version/i;

export function publishedInstallError(output: string, language: "ts" | "py"): Error {
  if (MISSING_DISTRIBUTION.test(output)) {
    return new Error("package is not on the registry. Use --from-dir with a local checkout.");
  }
  if (language === "py") {
    return new Error(output.trim() || "pip install failed (adapt installs wheels only; no sdist builds)");
  }
  return new Error(output.trim() || "npm install failed");
}

function installOutput(result: { stderr?: string | Buffer | null; stdout?: string | Buffer | null }): string {
  return `${result.stderr?.toString() ?? ""}\n${result.stdout?.toString() ?? ""}`;
}

export function installPublished(pkg: string, language: "ts" | "py", sandbox = join(tmpdir(), `lockstep-adapt-${process.pid}-${Date.now()}`)): string {
  refuseRemotePackage(pkg);
  mkdirSync(sandbox, { recursive: true });
  if (language === "py") {
    const pipArgs = ["-m", "pip", "install", "--target", sandbox, "--disable-pip-version-check", "--only-binary=:all:", pkg];
    const result = spawnSyncPython(pipArgs, { encoding: "utf8", env: scrubbedEnv() });
    if (result.status !== 0) throw publishedInstallError(installOutput(result), "py");
    return sandbox;
  }
  const result = spawnSync("npm", ["install", "--prefix", sandbox, "--omit=dev", "--no-fund", "--no-audit", "--ignore-scripts", pkg], {
    encoding: "utf8",
    env: scrubbedEnv(),
  });
  if (result.status !== 0) throw publishedInstallError(installOutput(result), "ts");
  return sandbox;
}

// Mirrors walkExports, but runs inside a token-free subprocess so untrusted
// package code never executes in the Lockstep process.
const NPM_WALK_SCRIPT = `
const { createRequire } = require("node:module");
const req = createRequire(process.argv[1] + "/package.json");
const mod = req(process.argv[2]);
const seen = new Set();
function walk(v, prefix, depth) {
  if (depth > 3 || v == null) return;
  if (v === Object.prototype || v === Function.prototype) return;
  if (typeof v === "function") {
    if (prefix) seen.add(prefix);
    if (v.prototype) walk(v.prototype, prefix, depth + 1);
    return;
  }
  if (typeof v !== "object") return;
  const keys = new Set([...Object.getOwnPropertyNames(v), ...Object.keys(v)]);
  for (const key of keys) {
    if (key === "constructor" || key === "prototype" || key.startsWith("_")) continue;
    let child;
    try { child = v[key]; } catch { continue; }
    const next = prefix ? prefix + "." + key : key;
    if (typeof child === "function") { seen.add(next); if (depth < 3) walk(child, next, depth + 1); }
    else if (child && typeof child === "object" && !Array.isArray(child)) walk(child, next, depth + 1);
  }
}
walk(mod, "", 0);
console.log(JSON.stringify([...seen]));
`;

function runtimeNpmTree(sandbox: string, pkg: string): ExportTree {
  const pkgDir = resolveAdaptPackageDir(sandbox, pkg) ?? sandbox;
  const result = spawnSync(process.execPath, ["-e", NPM_WALK_SCRIPT, pkgDir, "."], {
    encoding: "utf8",
    env: scrubbedEnv(),
  });
  if (result.status !== 0) throw wrapNpmIntrospectError(result.stderr || "npm introspect failed");
  return treeFromPaths(JSON.parse(result.stdout) as string[]);
}

export const UNBUILT_PACKAGE_ERROR =
  "unbuilt package: no dist and no usable TypeScript declarations. Use a built install or --from-dir with .d.ts files.";

function wrapNpmIntrospectError(text: string): Error {
  if (/MODULE_NOT_FOUND|Cannot find module/i.test(text)) {
    return new Error(UNBUILT_PACKAGE_ERROR);
  }
  return new Error(text);
}

function resolveAdaptPackageDir(sandbox: string, pkg: string): string | undefined {
  const nested = join(sandbox, "node_modules", ...pkg.split("/"));
  if (existsSync(nested)) return nested;
  if (existsSync(join(sandbox, "package.json"))) return sandbox;
  return undefined;
}

function exportTarget(value: unknown): string | undefined {
  if (typeof value === "string") return value.endsWith(".d.ts") ? undefined : value;
  if (!isRecord(value)) return undefined;
  for (const key of ["default", "require", "import", "node"]) {
    const inner = exportTarget(value[key]);
    if (inner) return inner;
  }
  return undefined;
}

function packageJsEntry(pkgDir: string): string | undefined {
  try {
    const manifest = JSON.parse(readFileSync(join(pkgDir, "package.json"), "utf8")) as Record<string, unknown>;
    if (typeof manifest.exports === "string") {
      return manifest.exports.endsWith(".d.ts") ? undefined : manifest.exports;
    }
    if (isRecord(manifest.exports)) {
      const root = manifest.exports["."] ?? manifest.exports;
      const target = exportTarget(root);
      if (target) return target;
    }
    if (typeof manifest.main === "string") return manifest.main;
    if (typeof manifest.module === "string") return manifest.module;
  } catch {
    return undefined;
  }
  return undefined;
}

function jsEntryExists(pkgDir: string): boolean {
  const entry = packageJsEntry(pkgDir);
  if (!entry) return existsSync(join(pkgDir, "index.js"));
  return existsSync(join(pkgDir, entry));
}

export function flattenExportTree(tree: ExportTree): string[] {
  return flattenTree(tree);
}

export function introspectNpm(sandbox: string, pkg: string): ExportTree {
  const pkgDir = resolveAdaptPackageDir(sandbox, pkg);
  const declared = pkgDir ? treeFromPaths(declarationPathsForPackage(pkgDir, sandbox)) : {};
  const declaredCount = flattenTree(declared).length;
  if (declaredCount >= 8) return declared;
  if (!pkgDir || !jsEntryExists(pkgDir)) {
    if (declaredCount > 0) return declared;
    throw new Error(UNBUILT_PACKAGE_ERROR);
  }
  try {
    const runtime = runtimeNpmTree(sandbox, pkg);
    return flattenTree(runtime).length > declaredCount ? runtime : declared;
  } catch (error) {
    if (declaredCount > 0) return declared;
    if (error instanceof Error) throw wrapNpmIntrospectError(error.message);
    throw error;
  }
}

export function introspectPython(sandbox: string, moduleName: string): ExportTree {
  const script = [
    "import importlib, inspect, json, sys",
    "sys.path.insert(0, sys.argv[1])",
    "mod = importlib.import_module(sys.argv[2])",
    "out = []",
    "def walk(obj, prefix, depth):",
    "    if depth > 3: return",
    "    if inspect.isclass(obj):",
    "        for name, member in inspect.getmembers(obj, inspect.isfunction):",
    "            if name.startswith('_'): continue",
    "            out.append(f'{prefix}.{name}' if prefix else name)",
    "        return",
    "    names = [n for n in dir(obj) if not n.startswith('_')]",
    "    for name in names:",
    "        try: child = getattr(obj, name)",
    "        except Exception: continue",
    "        nextp = f'{prefix}.{name}' if prefix else name",
    "        if inspect.isfunction(child) or inspect.ismethod(child):",
    "            out.append(nextp)",
    "        elif inspect.isclass(child):",
    "            walk(child, nextp, depth + 1)",
    "walk(mod, '', 0)",
    "print(json.dumps(out))",
  ].join("\n");
  const result = spawnSyncPython(["-c", script, sandbox, moduleName], { encoding: "utf8", env: scrubbedEnv() });
  if (result.status !== 0) throw new Error(String(result.stderr || "python introspect failed"));
  return treeFromPaths(JSON.parse(String(result.stdout)) as string[]);
}

export function guessLanguage(pkg: string, explicit?: string): "ts" | "py" {
  if (explicit === "ts" || explicit === "py") return explicit;
  if (pkg.startsWith("@") || pkg.includes("/")) return "ts";
  return "py";
}

export function adaptPublished(opts: {
  ir: ApiIR;
  pkg: string;
  language: "ts" | "py";
  className: string;
  tree: ExportTree;
  importName?: string;
  ctor?: string;
  version?: string;
}): { mappings: AdaptMapping[]; source: string; entry: AdaptPackageEntry } {
  refuseRemotePackage(opts.pkg);
  const mappings = mapOpsToExports(opts.ir, opts.tree, opts.language);
  const source =
    opts.language === "py"
      ? emitPythonAdapter({
          className: opts.className,
          importName: opts.importName ?? opts.pkg.replace(/\[.*$/, "").replace(/-/g, "_"),
          ctor: opts.ctor ?? "Client",
          mappings,
        })
      : emitTypescriptAdapter({ className: opts.className, mappings });
  return {
    mappings,
    source,
    entry: { package: opts.pkg, language: opts.language, version: opts.version, mappings },
  };
}

export function formatAdapt(pkg: string, mappings: AdaptMapping[], out?: string): string {
  const mapped = mappings.filter((row) => mappedTarget(row));
  const suggestions = mappings.filter((row) => !mappedTarget(row) && row.suggestion);
  const lines = [`adapt ${pkg}: ${mapped.length}/${mappings.length} mapped`];
  for (const row of mapped) {
    lines.push(`  ${row.method} ${row.path} → ${row.target} (${row.confidence})`);
  }
  for (const row of suggestions) {
    lines.push(`  suggested ${row.method} ${row.path} → ${row.suggestion} (${row.confidence})`);
  }
  const lag = surfaceLagFromMappings(pkg, mappings);
  if (lag.uncovered.length) {
    lines.push(`published client covers ${lag.covered} of ${lag.total} operations`);
    for (const row of lag.uncovered) {
      lines.push(`  uncovered ${row.method} ${row.path} ${row.operationId}`);
    }
  }
  if (out) lines.push(`wrote ${out}`);
  return `${lines.join("\n")}\n`;
}

export interface SurfaceLagOp {
  operationId: string;
  method: string;
  path: string;
}

export interface SurfaceLag {
  package: string;
  language?: "ts" | "py";
  covered: number;
  total: number;
  uncovered: SurfaceLagOp[];
}

export function opKey(method: string, path: string): string {
  const trimmed = path.replace(/\/+$/, "") || "/";
  return `${method.toUpperCase()} ${trimmed}`;
}

export function surfaceLagFromMappings(pkg: string, mappings: AdaptMapping[]): SurfaceLag {
  const uncovered = mappings.filter((row) => !mappedTarget(row)).map((row) => ({
    operationId: row.operationId,
    method: row.method.toUpperCase(),
    path: row.path,
  }));
  return {
    package: pkg,
    covered: mappings.length - uncovered.length,
    total: mappings.length,
    uncovered,
  };
}

export function surfaceLag(ir: ApiIR, mappings: AdaptMapping[], pkg = "published", language?: "ts" | "py"): SurfaceLag {
  const covered = new Set(mappings.filter((row) => mappedTarget(row)).map((row) => opKey(row.method, row.path)));
  const uncovered: SurfaceLagOp[] = [];
  for (const resource of ir.resources) {
    for (const op of resource.operations) {
      if (!covered.has(opKey(op.method, op.path))) {
        uncovered.push({ operationId: op.id, method: op.method.toUpperCase(), path: op.path });
      }
    }
  }
  const total = ir.resources.reduce((n, resource) => n + resource.operations.length, 0);
  return { package: pkg, language, covered: total - uncovered.length, total, uncovered };
}

export function matchingRegistryPackages(ir: ApiIR, registry: AdaptRegistry): AdaptPackageEntry[] {
  const keys = new Set<string>();
  for (const resource of ir.resources) {
    for (const op of resource.operations) keys.add(opKey(op.method, op.path));
  }
  return Object.values(registry.packages).filter((entry) =>
    entry.mappings.some((row) => mappedTarget(row) && keys.has(opKey(row.method, row.path))),
  );
}

export function formatSurfaceLag(lag: SurfaceLag): string {
  const lines = [
    `published client covers ${lag.covered} of ${lag.total} operations`,
    lag.package ? `(${lag.package}${lag.language ? ` ${lag.language}` : ""})` : "",
  ].filter(Boolean);
  for (const row of lag.uncovered) {
    lines.push(`- ${row.method} ${row.path} ${row.operationId}`);
  }
  return `${lines.join("\n")}\n`;
}
