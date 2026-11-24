import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { declarationPathsForPackage, hasDeclarations } from "./adapt-declarations.js";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import type { ApiIR, Operation } from "./ir.js";
import { operationIdIdent } from "./client/names/legacy.js";
import { jsIdent, pyIdent } from "./ident.js";
import { packageRoot } from "./project.js";
import { pythonArgv, spawnSyncPython } from "./python-floor.js";

export const ADAPT_REGISTRY_VERSION = 2;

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

/**
 * Storage key for one reviewed mapping. A package name alone is not an identity:
 * npm `foo` and PyPI `foo` are different clients, and `foo@2` is not `foo@1`. Keying
 * on the name alone let the second adapt overwrite the first, or worse, merge v1
 * mappings into a v2 entry and report coverage the reviewed install never had.
 */
export function registryKey(entry: Pick<AdaptPackageEntry, "package" | "language" | "version">): string {
  return `${entry.language}:${entry.package}@${entry.version ?? "unversioned"}`;
}

export function loadRegistry(path: string): AdaptRegistry {
  if (!existsSync(path)) return { version: ADAPT_REGISTRY_VERSION, updated: "", packages: {} };
  const raw = JSON.parse(readFileSync(path, "utf8")) as AdaptRegistry;
  // Re-key on read so a registry written under the old package-name key migrates, and so
  // a key that disagrees with the entry it holds cannot be looked up by the name it claims.
  const packages: Record<string, AdaptPackageEntry> = {};
  for (const entry of Object.values(raw.packages ?? {})) packages[registryKey(entry)] = entry;
  return { ...raw, packages };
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
  const key = registryKey(entry);
  const prev = registry.packages[key];
  if (merge && prev) {
    const byId = new Map(prev.mappings.map((row) => [row.operationId, row]));
    for (const row of entry.mappings) byId.set(row.operationId, row);
    registry.packages[key] = { ...entry, mappings: [...byId.values()] };
  } else {
    registry.packages[key] = entry;
  }
  if (!registry.updated) registry.updated = new Date().toISOString().slice(0, 10);
  writeRegistry(path, registry);
  return loadRegistry(path);
}

export function officialPolarRoutes(pkg: string, language: "ts" | "py", root = packageRoot()): Record<string, PolarOfficialRoute> {
  const entry = registryEntriesFor(loadRegistry(defaultRegistryPath(root)), pkg, language)[0];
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
      return `    def ${operationIdIdent(row.operationId, "ts")}(self${args.sig}):\n        return self.client.${clientCall(row.target)}(${args.call})`;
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
      return `  ${operationIdIdent(row.operationId, "ts")}(${sig}) {\n    return this.client.${clientCall(row.target)}(${call});\n  }`;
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

export const UNBUILT_PACKAGE_ERROR =
  "unbuilt package: no TypeScript declarations to read. adapt reads .d.ts and never instantiates the client, so an untyped package has no surface to draft from. Use a built install, --from-dir with .d.ts files, or --exports with a reviewed tree.";

export const EMPTY_CLIENT_SURFACE_ERROR =
  "the package ships declarations but no client class is reachable from its type entry. adapt will not fall back to matching names against whatever symbols it can see. Pass --exports with a reviewed tree.";

function resolveAdaptPackageDir(sandbox: string, pkg: string): string | undefined {
  const nested = join(sandbox, "node_modules", ...pkg.split("/"));
  if (existsSync(nested)) return nested;
  if (existsSync(join(sandbox, "package.json"))) return sandbox;
  return undefined;
}

export function flattenExportTree(tree: ExportTree): string[] {
  return flattenTree(tree);
}

function pythonDistName(raw: string): string {
  return (raw.split(/[[<>=!~;\s]/)[0] ?? "").toLowerCase().replace(/[-_.]+/g, "_");
}

/**
 * Version of `pkg` as actually installed under `dir`, or undefined when it cannot be read
 * with certainty. A guessed version would be written into a reviewed mapping and then
 * compared against the audited client, so an unreadable install stays unversioned.
 */
export function installedPackageVersion(dir: string, pkg: string, language: "ts" | "py"): string | undefined {
  if (language === "ts") {
    const pkgDir = resolveAdaptPackageDir(dir, pkg);
    if (!pkgDir) return undefined;
    try {
      const meta = JSON.parse(readFileSync(join(pkgDir, "package.json"), "utf8")) as { name?: string; version?: string };
      if (meta.name !== pkg) return undefined;
      return typeof meta.version === "string" && meta.version ? meta.version : undefined;
    } catch {
      return undefined;
    }
  }
  const want = pythonDistName(pkg);
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return undefined;
  }
  for (const name of names) {
    if (!name.endsWith(".dist-info")) continue;
    const base = name.slice(0, -".dist-info".length);
    const cut = base.lastIndexOf("-");
    if (cut <= 0) continue;
    if (pythonDistName(base.slice(0, cut)) !== want) continue;
    return base.slice(cut + 1) || undefined;
  }
  return undefined;
}

export function introspectNpm(sandbox: string, pkg: string): ExportTree {
  const pkgDir = resolveAdaptPackageDir(sandbox, pkg);
  if (!pkgDir) throw new Error(`${pkg}: ${UNBUILT_PACKAGE_ERROR}`);
  const declared = treeFromPaths(declarationPathsForPackage(pkgDir, sandbox));
  if (flattenTree(declared).length > 0) return declared;
  throw new Error(`${pkg}: ${hasDeclarations(pkgDir) ? EMPTY_CLIENT_SURFACE_ERROR : UNBUILT_PACKAGE_ERROR}`);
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

export interface AdaptDraftOptions {
  ir: ApiIR;
  pkg: string;
  language: "ts" | "py";
  className: string;
  tree: ExportTree;
  importName?: string;
  ctor?: string;
  version?: string;
}

/**
 * The exports to map, paired with the install they were read from. Paired because the
 * version stamped on the mapping is read off that install: a tree that travels without
 * its install root stamps nothing, and audit reports an unversioned mapping as
 * unavailable. Keeping them one value means no call site can pass one and forget the other.
 */
export interface AdaptSurface {
  tree: ExportTree;
  /** undefined only when the tree came from a file rather than an install, as with `--exports`. */
  installRoot?: string;
}

/** The published surface named by the adapt flags: an exports file, a directory, or a sandbox install. */
export function readAdaptSurface(opts: {
  pkg: string;
  language: "ts" | "py";
  exportsFile?: string;
  installDir?: string;
  sandbox?: string;
  importName?: string;
}): AdaptSurface {
  if (opts.exportsFile) return { tree: JSON.parse(readFileSync(opts.exportsFile, "utf8")) as ExportTree };
  const installRoot = opts.installDir ?? installPublished(opts.pkg, opts.language, opts.sandbox);
  const tree =
    opts.language === "py"
      ? introspectPython(installRoot, opts.importName ?? opts.pkg.replace(/-/g, "_"))
      : introspectNpm(installRoot, opts.pkg);
  return { tree, installRoot };
}

/**
 * The adapt draft plus the version stamped on its registry entry. The install on disk is
 * the truth: `versionFlag` only fills the gap when there is no install to read, as with
 * `--exports`. A flag that could restamp a real install would write a version the reviewed
 * mapping never had, and audit binds coverage to exactly that version.
 */
export function adaptDraft(
  opts: Omit<AdaptDraftOptions, "version" | "tree"> & { surface: AdaptSurface; versionFlag?: string },
): { mappings: AdaptMapping[]; source: string; entry: AdaptPackageEntry; version?: string } {
  const version =
    (opts.surface.installRoot
      ? installedPackageVersion(opts.surface.installRoot, opts.pkg, opts.language)
      : undefined)
    ?? opts.versionFlag;
  return { ...adaptPublished({ ...opts, tree: opts.surface.tree, version }), version };
}

export function adaptPublished(opts: AdaptDraftOptions): {
  mappings: AdaptMapping[];
  source: string;
  entry: AdaptPackageEntry;
} {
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

export interface SurfaceLagIdentity {
  package: string;
  language?: "ts" | "py";
  version?: string;
}

export interface SurfaceLagCoverage extends SurfaceLagIdentity {
  mapping?: undefined;
  covered: number;
  total: number;
  uncovered: SurfaceLagOp[];
}

export interface SurfaceLagUnavailable extends SurfaceLagIdentity {
  mapping: "unavailable";
  reason: string;
}

/**
 * Either a coverage count or the reason there is none. Split so an unavailable row
 * carries no `covered` or `total` for a renderer to print as a real number.
 */
export type SurfaceLag = SurfaceLagCoverage | SurfaceLagUnavailable;

/** `(pkg lang version)` for one row. Every renderer prints the same label. */
export function lagLabel(lag: SurfaceLagIdentity): string {
  return `${lag.package}${lag.language ? ` ${lag.language}` : ""}${lag.version ? ` ${lag.version}` : ""}`;
}

export function opKey(method: string, path: string): string {
  const trimmed = path.replace(/\/+$/, "") || "/";
  return `${method.toUpperCase()} ${trimmed}`;
}

export function surfaceLagFromMappings(pkg: string, mappings: AdaptMapping[]): SurfaceLagCoverage {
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

/**
 * A shared method and path is a coincidence, not evidence: Harbor and Polar both publish
 * `GET /v1/customers`. A mapping counts as covering an operation only when it also names
 * that operation's own id, which only a mapping adapted from this spec can do.
 */
function coversOperation(mappings: AdaptMapping[]): (op: Operation) => boolean {
  const byKey = new Map<string, Set<string>>();
  for (const row of mappings) {
    if (!mappedTarget(row)) continue;
    const key = opKey(row.method, row.path);
    const ids = byKey.get(key) ?? new Set<string>();
    ids.add(row.operationId);
    byKey.set(key, ids);
  }
  return (op) => byKey.get(opKey(op.method, op.path))?.has(op.id) === true;
}

export function surfaceLag(
  ir: ApiIR,
  mappings: AdaptMapping[],
  pkg = "published",
  language?: "ts" | "py",
  version?: string,
): SurfaceLagCoverage {
  const covers = coversOperation(mappings);
  const uncovered: SurfaceLagOp[] = [];
  for (const resource of ir.resources) {
    for (const op of resource.operations) {
      if (!covers(op)) uncovered.push({ operationId: op.id, method: op.method.toUpperCase(), path: op.path });
    }
  }
  const total = ir.resources.reduce((n, resource) => n + resource.operations.length, 0);
  return { package: pkg, language, version, covered: total - uncovered.length, total, uncovered };
}

/** Reviewed entries that declare this package, narrowed by language when one is given. */
export function registryEntriesFor(
  registry: AdaptRegistry,
  pkg: string,
  language?: "ts" | "py",
): AdaptPackageEntry[] {
  return Object.values(registry.packages).filter(
    (entry) => entry.package === pkg && (!language || entry.language === language),
  );
}

export function matchingRegistryPackages(ir: ApiIR, registry: AdaptRegistry): AdaptPackageEntry[] {
  const ops = ir.resources.flatMap((resource) => resource.operations);
  return Object.values(registry.packages).filter((entry) => ops.some(coversOperation(entry.mappings)));
}

export function formatSurfaceLag(lag: SurfaceLag): string {
  if (lag.mapping === "unavailable") {
    return [
      "published client mapping unavailable",
      `(${lagLabel(lag)})`,
      `reason: ${lag.reason}`,
      "",
    ].join("\n");
  }
  const lines = [
    `published client covers ${lag.covered} of ${lag.total} operations`,
    lag.package ? `(${lagLabel(lag)})` : "",
  ].filter(Boolean);
  for (const row of lag.uncovered) {
    lines.push(`- ${row.method} ${row.path} ${row.operationId}`);
  }
  return `${lines.join("\n")}\n`;
}
