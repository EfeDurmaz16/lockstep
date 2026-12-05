/**
 * The official MCP server package, vendored into a kit (decision D2, under the offline rule): the ESM modules the
 * kit's MCP server loads from @modelcontextprotocol/server, and from the packages those modules import, copied byte
 * for byte from Lockstep's own exact-pinned dependency, with each package's package.json and license file. The kit
 * ships them at agent/runtime/node_modules/<package>/, so the server starts with no `npm install` and Node resolves
 * the bare imports by its own rule. The kit's package.json still declares the dependency: after an install the
 * same package resolves from the kit's own node_modules.
 *
 * Only what is loaded ships: the import closure of the package's entry points ("." and "./stdio") under the Node
 * conditions, read from TypeScript's syntax tree (static imports, re-exports, literal dynamic imports and import
 * types; comments and strings are not imports). The declaration files of the two MCP packages ship too, so the kit runtime typechecks
 * inside the kit; their own imports of other packages resolve to `any` under skipLibCheck.
 *
 * `pnpm build` walks the closure once and writes its file list to dist/mcp-vendor-index.json, with a sha256 per
 * file (scripts/build-kit-runtime.mjs). Generation reads the files the index names and uses them only when every
 * package resolves and every file has the bytes the build walked; otherwise it walks the closure itself. The walk
 * loads and runs TypeScript's scanner over about 120 files, which every generation paid before the index.
 *
 * Reads files under the package root and Lockstep's installed dependencies only; no network, no environment.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, statSync, writeFileSync } from "node:fs";
import { builtinModules } from "node:module";
import { dirname, join, relative, resolve, sep } from "node:path";
import { packageRoot } from "../../package-root.js";
import type * as TypeScript from "typescript";
import { typescript } from "../../typescript-lazy.js";

/** The package a kit's MCP server is built on. The version is Lockstep's exact pin in package.json. */
export const MCP_SERVER_PACKAGE = "@modelcontextprotocol/server";
/** The subpaths of the server package the kit runtime imports (src/kit-runtime/mcp/server.ts). */
export const MCP_SERVER_ENTRIES: readonly string[] = Object.freeze([".", "./stdio"]);
/** The vendored code may not grow past this many bytes (the spike's budget). */
export const VENDOR_MAX_BYTES = 2_000_000;
/** Packages whose declaration files ship as well. */
const TYPED = new Set([MCP_SERVER_PACKAGE, "@modelcontextprotocol/core"]);
const RUNTIME_CONDITIONS = ["node", "import", "module-sync", "default"];
const TYPE_CONDITIONS = ["types", "import", "node", "default"];
const LICENSE = /^(licen[cs]e|copying|notice)(\.[a-z]+)?$/i;

export interface VendoredPackage { name: string; version: string; license: string; files: number; bytes: number }
export interface VendoredServer {
  /** Paths under the kit's vendor folder, LAYOUT.mcp.vendor ("@modelcontextprotocol/server/dist/index.mjs"), sorted. */
  files: Record<string, string>;
  packages: VendoredPackage[];
  /** Bytes of the runtime modules (declarations and package files not counted). */
  runtimeBytes: number;
}

interface PackageInfo { name: string; dir: string; json: Record<string, unknown> }

const BUILTINS = new Set(builtinModules);

function packageName(specifier: string): { name: string; subpath: string } {
  const parts = specifier.split("/");
  const name = specifier.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0]!;
  const rest = specifier.slice(name.length);
  return { name, subpath: rest ? `.${rest}` : "." };
}

/** The package directory Node would find for `name` from `fromDir`: the nearest node_modules/<name> above it. */
function findPackage(name: string, fromDir: string): PackageInfo {
  for (let dir = fromDir; ; dir = dirname(dir)) {
    const candidate = join(dir, "node_modules", name, "package.json");
    if (existsSync(candidate)) {
      const real = realpathSync(dirname(candidate));
      return { name, dir: real, json: JSON.parse(readFileSync(join(real, "package.json"), "utf8")) as Record<string, unknown> };
    }
    if (dirname(dir) === dir) throw new Error(`vendor: ${name} is not installed above ${fromDir}. Run pnpm install.`);
  }
}

/** The package that holds `file`: the nearest package.json with a name above it. */
function ownerOf(file: string, packages: ReadonlyMap<string, PackageInfo>): PackageInfo {
  for (const info of packages.values()) if (file === info.dir || file.startsWith(`${info.dir}${sep}`)) return info;
  throw new Error(`vendor: ${file} is in no known package`);
}

/** One `exports` target under Node's condition order: the first key in the object that is a wanted condition. */
function pickTarget(value: unknown, conditions: readonly string[]): string | undefined {
  if (typeof value === "string") return value;
  if (Array.isArray(value)) {
    for (const item of value) {
      const found = pickTarget(item, conditions);
      if (found) return found;
    }
    return undefined;
  }
  if (value && typeof value === "object") {
    for (const [key, inner] of Object.entries(value as Record<string, unknown>)) {
      if (!conditions.includes(key)) continue;
      const found = pickTarget(inner, conditions);
      if (found) return found;
    }
  }
  return undefined;
}

/** The file a package subpath resolves to under its `exports` map (patterns with one `*` included). */
function exported(info: PackageInfo, subpath: string, conditions: readonly string[]): string | undefined {
  const exportsField = info.json.exports;
  if (exportsField === undefined) {
    if (subpath !== ".") return join(info.dir, subpath);
    const main = typeof info.json.module === "string" ? info.json.module : typeof info.json.main === "string" ? info.json.main : "index.js";
    return join(info.dir, main);
  }
  const map = typeof exportsField === "string" || Array.isArray(exportsField) || !Object.keys(exportsField as object).some((key) => key.startsWith("."))
    ? { ".": exportsField }
    : (exportsField as Record<string, unknown>);
  if (Object.hasOwn(map, subpath)) {
    const target = pickTarget(map[subpath], conditions);
    return target ? join(info.dir, target) : undefined;
  }
  for (const [key, value] of Object.entries(map)) {
    const star = key.indexOf("*");
    if (star < 0) continue;
    const head = key.slice(0, star);
    const tail = key.slice(star + 1);
    if (subpath.startsWith(head) && subpath.endsWith(tail) && subpath.length >= head.length + tail.length) {
      const target = pickTarget(value, conditions);
      if (target) return join(info.dir, target.replace("*", subpath.slice(head.length, subpath.length - tail.length)));
    }
  }
  return undefined;
}

/** `export * as ns from`, which preProcessFile does not read. Matched on the raw text, so a comment that holds it costs a parse. */
const EXPORT_STAR_AS = /export\s*\*\s*as\b/;

/**
 * Every module a file imports: import and export declarations, literal dynamic imports, and import types in
 * declarations. Comments and strings are not imports. preProcessFile, the scanner-only reading TypeScript's
 * language service runs on every open file, reads all of them but `export * as ns from`; a file whose text could
 * hold that form is read from its syntax tree instead. Every generation pays this for the whole closure, and the
 * full parse was most of it.
 */
function importsOf(text: string, fileName: string): string[] {
  const ts = typescript();
  if (!EXPORT_STAR_AS.test(text)) return ts.preProcessFile(text, true, false).importedFiles.map((ref) => ref.fileName);
  const source = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, false);
  const found: string[] = [];
  const visit = (node: TypeScript.Node): void => {
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
      found.push(node.moduleSpecifier.text);
    } else if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword && node.arguments.length && ts.isStringLiteralLike(node.arguments[0]!)) {
      found.push((node.arguments[0] as TypeScript.StringLiteralLike).text);
    } else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument) && ts.isStringLiteral(node.argument.literal)) {
      found.push(node.argument.literal.text);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}
function licenseFile(info: PackageInfo): string | undefined {
  return readdirSync(info.dir).filter((name) => LICENSE.test(name)).sort()[0];
}

/** For a declaration file: the declaration a relative ".mjs" or ".js" import names. */
function declarationOf(path: string): string {
  if (existsSync(path) && statSync(path).isFile()) return path;
  for (const [from, to] of [[".mjs", ".d.mts"], [".js", ".d.ts"], [".cjs", ".d.cts"]] as const) {
    if (path.endsWith(from)) {
      const candidate = `${path.slice(0, -from.length)}${to}`;
      if (existsSync(candidate)) return candidate;
    }
  }
  for (const suffix of [".d.mts", ".d.ts"]) if (existsSync(`${path}${suffix}`)) return `${path}${suffix}`;
  return path;
}

/**
 * The vendored files of the official MCP server package as installed under `root` (Lockstep's package root): the
 * runtime import closure of its entry points, the declaration closure of the two MCP packages, and each package's
 * package.json and license. Throws when a module the closure needs is missing, when one package would be needed at
 * two versions, or when the runtime modules pass VENDOR_MAX_BYTES.
 */
export function vendorMcpServer(root: string = packageRoot()): VendoredServer {
  return walk(root).server;
}

/** A package lookup of the walk, in the order it ran: `name` found from the directory of package `from` (null: the package root). */
interface Lookup { name: string; from: string | null }

function walk(root: string): { server: VendoredServer; lookups: Lookup[] } {
  const server = findPackage(MCP_SERVER_PACKAGE, root);
  const packages = new Map<string, PackageInfo>([[server.name, server]]);
  const lookups: Lookup[] = [{ name: server.name, from: null }];
  const runtime = new Set<string>();
  const types = new Set<string>();
  const queue: Array<{ file: string; kind: "runtime" | "types" }> = [];
  const enqueue = (file: string | undefined, kind: "runtime" | "types", from: string): void => {
    if (!file) throw new Error(`vendor: ${from} names a module that does not resolve`);
    const path = kind === "types" ? declarationOf(file) : file;
    if (!existsSync(path)) throw new Error(`vendor: ${from} imports ${relative(root, path)}, which does not exist`);
    queue.push({ file: realpathSync(path), kind });
  };
  for (const entry of MCP_SERVER_ENTRIES) {
    enqueue(exported(server, entry, RUNTIME_CONDITIONS), "runtime", `${MCP_SERVER_PACKAGE} ${entry}`);
    enqueue(exported(server, entry, TYPE_CONDITIONS), "types", `${MCP_SERVER_PACKAGE} ${entry} (types)`);
  }
  while (queue.length) {
    const { file, kind } = queue.shift()!;
    const seen = kind === "runtime" ? runtime : types;
    if (seen.has(file)) continue;
    seen.add(file);
    const owner = ownerOf(file, packages);
    for (const specifier of importsOf(readFileSync(file, "utf8"), file)) {
      if (specifier.startsWith("node:") || BUILTINS.has(specifier)) continue;
      if (specifier.startsWith(".")) {
        enqueue(resolve(dirname(file), specifier), kind, relative(root, file));
        continue;
      }
      const { name, subpath } = packageName(specifier);
      // Declarations of a package outside the typed set are not shipped; under skipLibCheck they read as any.
      if (kind === "types" && !TYPED.has(name)) continue;
      let info = packages.get(name);
      if (!info) {
        info = name === owner.name ? owner : findPackage(name, owner.dir);
        packages.set(name, info);
        lookups.push({ name, from: owner.name });
      } else if (name !== owner.name) {
        const found = findPackage(name, owner.dir);
        if (found.dir !== info.dir) throw new Error(`vendor: ${name} is needed at two versions (${info.json.version} and ${found.json.version}); a flat node_modules cannot hold both`);
      }
      enqueue(exported(info, subpath, kind === "runtime" ? RUNTIME_CONDITIONS : TYPE_CONDITIONS), kind, `${relative(root, file)} -> ${specifier}`);
    }
  }
  const files: Record<string, string> = {};
  const counts = new Map<string, { files: number; bytes: number }>();
  let runtimeBytes = 0;
  const add = (info: PackageInfo, path: string, countRuntime: boolean): void => {
    const text = readFileSync(path, "utf8");
    files[`${info.name}/${relative(info.dir, path).split(sep).join("/")}`] = text;
    const count = counts.get(info.name) ?? { files: 0, bytes: 0 };
    count.files += 1;
    count.bytes += text.length;
    counts.set(info.name, count);
    if (countRuntime) runtimeBytes += text.length;
  };
  for (const file of runtime) add(ownerOf(file, packages), file, true);
  for (const file of types) add(ownerOf(file, packages), file, false);
  const vendored: VendoredPackage[] = [];
  for (const info of [...packages.values()].sort((a, b) => (a.name < b.name ? -1 : 1))) {
    add(info, join(info.dir, "package.json"), false);
    const license = licenseFile(info);
    if (!license) throw new Error(`vendor: ${info.name} ships no license file; it cannot be vendored`);
    add(info, join(info.dir, license), false);
    const count = counts.get(info.name)!;
    vendored.push({ name: info.name, version: String(info.json.version ?? ""), license: String(info.json.license ?? ""), files: count.files, bytes: count.bytes });
  }
  if (runtimeBytes > VENDOR_MAX_BYTES) throw new Error(`vendor: the MCP server's runtime modules are ${runtimeBytes} bytes, over the ${VENDOR_MAX_BYTES} byte budget`);
  const sorted = Object.fromEntries(Object.keys(files).sort().map((path) => [path, files[path]!]));
  return { server: { files: sorted, packages: vendored, runtimeBytes }, lookups };
}

/** Under the package root. */
export const MCP_VENDOR_INDEX_FILE = "dist/mcp-vendor-index.json";
export const MCP_VENDOR_INDEX_SCHEMA = "lockstep.mcp-vendor-index/1" as const;

/** What the build's walk found: the package lookups in order, the counts, and each vendored file's sha256. */
export interface McpVendorIndex {
  schema: typeof MCP_VENDOR_INDEX_SCHEMA;
  lookups: Lookup[];
  packages: VendoredPackage[];
  runtimeBytes: number;
  /** Path under the vendor folder to the sha256 of its text, sorted by path. */
  files: Record<string, string>;
}

const sha256 = (text: string): string => createHash("sha256").update(text).digest("hex");

/** The index of the closure installed under `root`: the walk, with its file texts replaced by their sha256. */
export function mcpVendorIndex(root: string = packageRoot()): McpVendorIndex {
  const { server, lookups } = walk(root);
  const files = Object.fromEntries(Object.entries(server.files).map(([path, text]) => [path, sha256(text)]));
  return { schema: MCP_VENDOR_INDEX_SCHEMA, lookups, packages: server.packages, runtimeBytes: server.runtimeBytes, files };
}

/**
 * The vendored server an index names, read from the packages installed under `root`, or undefined when the index
 * does not hold there: a package that does not resolve, a file that is missing, or a file whose bytes are not the
 * ones the build walked. Every file of the result is checked, so a result is the build's closure byte for byte.
 */
export function vendorFromIndex(index: McpVendorIndex, root: string = packageRoot()): VendoredServer | undefined {
  if (index.schema !== MCP_VENDOR_INDEX_SCHEMA) return undefined;
  const dirs = new Map<string, string>();
  for (const { name, from } of index.lookups) {
    const fromDir = from === null ? root : dirs.get(from);
    if (fromDir === undefined) return undefined;
    try {
      dirs.set(name, findPackage(name, fromDir).dir);
    } catch {
      return undefined;
    }
  }
  const files: Record<string, string> = {};
  for (const path of Object.keys(index.files).sort()) {
    const name = [...dirs.keys()].find((candidate) => path.startsWith(`${candidate}/`));
    const rest = name === undefined ? [] : path.slice(name.length + 1).split("/");
    if (name === undefined || rest.some((part) => part === "" || part === "." || part === "..")) return undefined;
    let text: string;
    try {
      text = readFileSync(join(dirs.get(name)!, ...rest), "utf8");
    } catch {
      return undefined;
    }
    if (sha256(text) !== index.files[path]) return undefined;
    files[path] = text;
  }
  return { files, packages: index.packages, runtimeBytes: index.runtimeBytes };
}

/** What `pnpm build` does after tsc (scripts/build-kit-runtime.mjs): writes dist/mcp-vendor-index.json under `root`, through a temporary file. */
export function writeMcpVendorIndex(root: string = packageRoot()): McpVendorIndex {
  const index = mcpVendorIndex(root);
  const out = join(root, MCP_VENDOR_INDEX_FILE);
  mkdirSync(dirname(out), { recursive: true });
  const temp = `${out}.${process.pid}.tmp`;
  writeFileSync(temp, `${JSON.stringify(index, null, 2)}\n`);
  renameSync(temp, out);
  return index;
}

/** The index under `root`, or undefined when there is none or it does not parse as one. */
function readMcpVendorIndex(root: string): McpVendorIndex | undefined {
  const path = join(root, MCP_VENDOR_INDEX_FILE);
  if (!existsSync(path)) return undefined;
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8")) as Partial<McpVendorIndex>;
    const valid = parsed.schema === MCP_VENDOR_INDEX_SCHEMA && Array.isArray(parsed.lookups) && Array.isArray(parsed.packages)
      && typeof parsed.runtimeBytes === "number" && parsed.files !== null && typeof parsed.files === "object";
    return valid ? (parsed as McpVendorIndex) : undefined;
  } catch {
    return undefined;
  }
}

const cached = new Map<string, VendoredServer>();
let ownRoot: string | undefined;

/**
 * The vendored server, once per process and package root: from the build's index when it holds under the root,
 * else from the walk. The default root is looked up once, so a cached call reads no file.
 */
export function vendoredMcpServer(root?: string): VendoredServer {
  const at = root ?? (ownRoot ??= packageRoot());
  let found = cached.get(at);
  if (!found) {
    const index = readMcpVendorIndex(at);
    found = (index && vendorFromIndex(index, at)) ?? vendorMcpServer(at);
    cached.set(at, found);
  }
  return found;
}
