// The declared entry of a package: what a consumer imports and how it builds the client. For
// TypeScript and JavaScript it is read from the package's shipped .d.ts files (package.json types,
// typings and exports map) with the TypeScript checker; nothing is imported and no constructor runs.
// entryOf() then picks the client among the lowered program facts, preferring what the declarations
// say and falling back to the facts alone (a repository checkout ships no .d.ts).
//
// This file holds declarationPathsForPackage, packageTypesEntry and hasDeclarations (and the helpers
// test/adapt.test.ts imports), ported from the deleted src/adapt-declarations.ts; src/adapt.ts and
// src/adapt/command.ts read them here. The walks are iterative and keep the old order.
//
// Other languages plug in through DECLARED_READERS, keyed by LanguageId (Python: __init__ exports and
// the client class signature, design 2.12; built by the Python stage).
import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import type * as TS from "typescript";
import { typescript } from "../../typescript-lazy.js";
// The compiler on first use, not when the read worker starts: only a TypeScript or JavaScript package's
// declarations need it. typescript() takes it through require, which skips the ESM export scan of the 9 MB
// CommonJS file.
const ts = new Proxy({} as typeof TS, { get: (_target, key) => Reflect.get(typescript(), key) });
import type { LanguageId } from "../../lang.js";
import type { ClassIR, Expr, FnIR, ProgramFacts } from "../facts.js";
import { isSkippedDir } from "../files.js";
import { pythonPackageInit } from "../frontends/python.js";
import type { EntryPlan } from "../model.js";

type CtorArg = NonNullable<EntryPlan["ctor"]>[number];
type Keywords = NonNullable<EntryPlan["keywords"]>;

export interface DeclaredSurface {
  exports: string[];
  callPaths: string[];
  ctor?: EntryPlan["ctor"];
  keywords?: EntryPlan["keywords"];
  /** The export the call paths and the constructor were read from (addition to design 2.12). */
  root?: string;
}

export interface DeclaredOptions {
  /** An install folder whose node_modules holds the packages the declarations import (adapt's sandbox). */
  sandbox?: string;
}

// ---- the port of adapt-declarations.ts -------------------------------------------------------

const SKIP_DIRS = new Set(["node_modules", "net", "crypto", "platform", "internal", "test", "tests", "fixtures", "response", "__tests__", ".git"]);

const SKIP_METHODS = new Set([
  "constructor", "toString", "valueOf", "inspect", "then", "catch", "finally", "on", "off", "once", "emit", "addListener",
  "removeListener", "setMaxListeners", "listeners", "rawListeners", "prependListener", "listenerCount", "eventNames",
  "request", "rawRequest", "paginate", "defaults", "endpoint",
]);

// Plumbing the root client exposes next to its resources. Only skipped at the root: `get` on a
// sub-resource is a real operation, `client.get(path)` is not.
const ROOT_PLUMBING = new Set([
  "get", "post", "put", "patch", "delete", "head", "options", "trace", "fetch", "buildurl", "buildrequest", "withoptions",
  "withrawresponse", "getapilist", "requestapilist", "passthrough", "credentials", "logger", "log",
]);

const FILE_PREFIX_SKIP = new Set(["esm", "cjs", "dist", "dist-types", "lib", "src", "types", "resources", "generated", "rest", "request", "index"]);

/** A path walk past this many call paths stops; the bound is on output, not on depth. */
const MAX_PATHS = 4000;

function pascalToCamel(raw: string): string {
  if (!raw) return raw;
  return raw[0]!.toLowerCase() + raw.slice(1);
}

function isIdent(name: TS.PropertyName | TS.DeclarationName | undefined): name is TS.Identifier {
  return Boolean(name && ts.isIdentifier(name));
}

function typeRefName(node: TS.TypeNode | undefined): string {
  if (!node) return "";
  if (ts.isTypeReferenceNode(node) && ts.isIdentifier(node.typeName)) return node.typeName.text;
  if (ts.isTypeReferenceNode(node) && ts.isQualifiedName(node.typeName)) return node.typeName.right.text;
  return "";
}

function hasCallSignature(node: TS.TypeNode | undefined): boolean {
  let current = node;
  while (current && ts.isParenthesizedTypeNode(current)) current = current.type;
  if (!current) return false;
  if (ts.isFunctionTypeNode(current) || ts.isConstructorTypeNode(current)) return true;
  if (ts.isTypeLiteralNode(current)) return current.members.some((member) => ts.isCallSignatureDeclaration(member));
  if (ts.isUnionTypeNode(current) || ts.isIntersectionTypeNode(current)) return current.types.some((item) => hasCallSignature(item));
  return /Method|Callback|Handler|Endpoint/i.test(typeRefName(current));
}

function typeLiteral(node: TS.TypeNode | undefined): TS.TypeLiteralNode | undefined {
  let current = node;
  while (current && ts.isParenthesizedTypeNode(current)) current = current.type;
  return current && ts.isTypeLiteralNode(current) ? current : undefined;
}

export function fileNamespace(rel: string): string {
  const parts = rel
    .replace(/\\/g, "/")
    .replace(/\.d\.ts$/i, "")
    .split("/")
    .filter((part) => part && !FILE_PREFIX_SKIP.has(part.toLowerCase()) && !/^v\d/i.test(part) && part !== "index");
  const camel: string[] = [];
  for (const part of parts) {
    const next = pascalToCamel(part);
    if (camel.at(-1)?.toLowerCase() === next.toLowerCase()) continue;
    camel.push(next);
  }
  return camel.join(".");
}

function classNamespace(name: string): string {
  if (/^(Methods|RestEndpointMethods)$/i.test(name)) return "";
  return pascalToCamel(name.replace(/(Resource|ListInstance|Context|Instance|Client)$/g, "") || name);
}

function pushPath(out: string[], prefix: string, leaf: string): void {
  if (!leaf || leaf.startsWith("_") || SKIP_METHODS.has(leaf)) return;
  out.push(prefix ? `${prefix}.${leaf}` : leaf);
}

/** Call paths of nested type members, in member order. Iterative (frames keep the old order). */
function walkTypeMembers(members: readonly TS.TypeElement[], prefix: string, out: string[]): void {
  const frames: Array<{ members: readonly TS.TypeElement[]; prefix: string; index: number }> = [{ members, prefix, index: 0 }];
  while (frames.length > 0) {
    const frame = frames[frames.length - 1]!;
    if (frame.index >= frame.members.length) {
      frames.pop();
      continue;
    }
    const member = frame.members[frame.index]!;
    frame.index += 1;
    if (ts.isMethodSignature(member) && isIdent(member.name)) {
      pushPath(out, frame.prefix, member.name.text);
      continue;
    }
    if (!ts.isPropertySignature(member) || !isIdent(member.name)) continue;
    const name = member.name.text;
    if (hasCallSignature(member.type)) {
      pushPath(out, frame.prefix, name);
      continue;
    }
    const literal = typeLiteral(member.type);
    if (literal) frames.push({ members: literal.members, prefix: frame.prefix ? `${frame.prefix}.${name}` : name, index: 0 });
  }
}

export function declarationPathsFromText(text: string, fileName = "types.d.ts"): string[] {
  const source = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const fileNs = fileNamespace(fileName);
  const useFileNs = !/methods\.d\.ts$|method-types\.d\.ts$/i.test(fileName.replace(/\\/g, "/"));
  const out: string[] = [];
  // Pre-order over the tree, children in source order: the stack takes them reversed.
  const stack: TS.Node[] = [source];
  while (stack.length > 0) {
    const node = stack.pop()!;
    if (ts.isClassDeclaration(node) && node.name) {
      const classNs = useFileNs && fileNs ? fileNs : classNamespace(node.name.text);
      for (const member of node.members) {
        if (ts.isMethodDeclaration(member) && isIdent(member.name)) {
          pushPath(out, classNs, member.name.text);
        } else if (ts.isPropertyDeclaration(member) && isIdent(member.name)) {
          const literal = typeLiteral(member.type);
          if (hasCallSignature(member.type)) pushPath(out, classNs, member.name.text);
          else if (literal) walkTypeMembers(literal.members, `${classNs}.${member.name.text}`, out);
        }
      }
    } else if (ts.isInterfaceDeclaration(node) || (ts.isTypeAliasDeclaration(node) && ts.isTypeLiteralNode(node.type))) {
      const members = ts.isInterfaceDeclaration(node) ? node.members : (node.type as TS.TypeLiteralNode).members;
      const skipFile = /Methods|RestEndpoint/i.test(node.name.text) || !useFileNs;
      walkTypeMembers(members, skipFile ? "" : fileNs, out);
    }
    const children: TS.Node[] = [];
    ts.forEachChild(node, (child) => {
      children.push(child);
    });
    for (let index = children.length - 1; index >= 0; index -= 1) stack.push(children[index]!);
  }
  const aliases = out.filter((path) => path.startsWith("methods.")).map((path) => path.slice("methods.".length));
  return [...new Set([...out, ...aliases])];
}

/** Every .d.ts under root, depth-first in directory order, at most 8 levels and about 800 files. */
function collectDts(root: string, hasEsm: boolean): string[] {
  const out: string[] = [];
  const listing = (dir: string): string[] => {
    try {
      return readdirSync(dir);
    } catch {
      return [];
    }
  };
  const open = (dir: string, esm: boolean, depth: number): { dir: string; entries: string[]; index: number; esm: boolean; depth: number } | undefined => {
    if (depth > 8 || out.length > 800) return undefined;
    const entries = listing(dir);
    return { dir, entries, index: 0, esm: esm || entries.includes("esm"), depth };
  };
  const first = open(root, hasEsm, 0);
  const frames = first ? [first] : [];
  while (frames.length > 0) {
    const frame = frames[frames.length - 1]!;
    if (frame.index >= frame.entries.length) {
      frames.pop();
      continue;
    }
    const name = frame.entries[frame.index]!;
    frame.index += 1;
    if (SKIP_DIRS.has(name) || (name === "cjs" && frame.esm)) continue;
    const path = join(frame.dir, name);
    let stat;
    try {
      // lstat: a symbolic link is never followed, so the walk stays inside the folder it was given.
      stat = lstatSync(path);
    } catch {
      continue;
    }
    if (stat.isSymbolicLink()) continue;
    if (stat.isDirectory()) {
      const next = open(path, frame.esm, frame.depth + 1);
      if (next) frames.push(next);
    } else if (name.endsWith(".d.ts") && !name.endsWith(".d.ts.map")) {
      out.push(path);
    }
  }
  return out;
}

function importedPackages(pkgDir: string): string[] {
  const names = new Set<string>();
  const dts = collectDts(pkgDir, existsSync(join(pkgDir, "esm"))).slice(0, 20);
  for (const file of dts) {
    const text = readFileSync(file, "utf8").slice(0, 20_000);
    for (const match of text.matchAll(/from\s+["'](@?[^"']+)["']/g)) {
      const spec = match[1] ?? "";
      if (spec.startsWith(".") || spec.startsWith("node:")) continue;
      names.add(spec.split("/").slice(0, spec.startsWith("@") ? 2 : 1).join("/"));
    }
  }
  return [...names];
}

export function declarationPathsFromPackage(pkgDir: string, extraRoots: string[] = []): string[] {
  const roots = [pkgDir, ...extraRoots].filter((dir) => existsSync(dir));
  const paths: string[] = [];
  for (const root of roots) {
    for (const file of collectDts(root, existsSync(join(root, "esm")))) {
      if (file.includes(`${root}/node_modules/`)) continue;
      const rel = relative(root, file);
      if (/\/response\//i.test(rel) || /error/i.test(rel.split("/").pop() ?? "")) continue;
      try {
        for (const path of declarationPathsFromText(readFileSync(file, "utf8"), rel)) paths.push(path);
      } catch {
        continue;
      }
    }
  }
  return [...new Set(paths)];
}

function manifestTypeCandidates(value: unknown, out: string[]): void {
  const stack: unknown[] = [value];
  while (stack.length > 0) {
    const current = stack.pop();
    if (typeof current === "string") {
      if (current.endsWith(".d.ts") || current.endsWith(".d.mts") || current.endsWith(".d.cts")) out.push(current);
      continue;
    }
    if (typeof current !== "object" || current === null || Array.isArray(current)) continue;
    const record = current as Record<string, unknown>;
    const keys = ["types", "typings", "require", "import", "node", "default"].filter((key) => key in record);
    for (let index = keys.length - 1; index >= 0; index -= 1) stack.push(record[keys[index]!]);
  }
}

/**
 * True when `path` names a file inside `root` with no symbolic link on the way, so its real path is
 * the lexical one. The source being read is untrusted: a package.json `types` of "../outside.d.ts",
 * an absolute path or a link out of the tree must never make the reader open a file outside it.
 */
export function insideRoot(root: string, path: string, options: { links?: boolean; realRoots?: Map<string, string | null> } = {}): boolean {
  const rel = relative(resolve(root), resolve(path));
  if (rel === "" || rel.startsWith("..") || isAbsolute(rel)) return false;
  let realRoot: string | null | undefined = options.realRoots?.get(root);
  let real: string;
  try {
    // The native call: one realpath(3), where the JavaScript one lstats every component of the path (it was a
    // third of reading a package's declarations: segmentio public-api-sdk-typescript, 770 files). A caller that
    // asks about many paths under one root passes `realRoots`, so the root is resolved once.
    if (realRoot === undefined) {
      try {
        realRoot = realpathSync.native(root);
      } catch {
        realRoot = null;
      }
      options.realRoots?.set(root, realRoot);
    }
    if (realRoot === null) return false;
    real = realpathSync.native(path);
  } catch {
    return false;
  }
  if (options.links) return real.startsWith(realRoot + sep);
  return real === join(realRoot, rel);
}

/** The declaration file a consumer's compiler would load for `import pkg from "pkg"`, never one outside pkgDir. */
export function packageTypesEntry(pkgDir: string): string | undefined {
  const candidates: string[] = [];
  try {
    const manifest = JSON.parse(readFileSync(join(pkgDir, "package.json"), "utf8")) as Record<string, unknown>;
    const exportsField = manifest.exports;
    if (exportsField && typeof exportsField === "object" && !Array.isArray(exportsField)) {
      const root = (exportsField as Record<string, unknown>)["."] ?? exportsField;
      manifestTypeCandidates(root, candidates);
    }
    manifestTypeCandidates(manifest.types, candidates);
    manifestTypeCandidates(manifest.typings, candidates);
  } catch {
    /* no manifest: fall through to the conventional entries */
  }
  candidates.push("index.d.ts", "dist/index.d.ts", "dist/cjs/index.d.ts", "dist/esm/index.d.ts");
  for (const candidate of candidates) {
    const path = resolve(pkgDir, candidate);
    if (existsSync(path) && insideRoot(pkgDir, path)) return path;
  }
  return undefined;
}

let entryOptions: TS.CompilerOptions | undefined;

/** Built on first use: the enum values come from the compiler, which loads only when declarations are read. */
function entryCompilerOptions(): TS.CompilerOptions {
  return (entryOptions ??= {
    noEmit: true,
    skipLibCheck: true,
    skipDefaultLibCheck: true,
    target: ts.ScriptTarget.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    module: ts.ModuleKind.ESNext,
    types: [],
  });
}

interface RootSurface {
  name: string;
  aliased: boolean;
  paths: string[];
  symbol: TS.Symbol;
}

interface EntryRead {
  exports: string[];
  roots: RootSurface[];
  checker: TS.TypeChecker;
}

/**
 * A compiler host that serves only the default library files of the TypeScript package Lockstep runs
 * and files inside the allowed roots. The declarations are untrusted input: imports, `/// <reference>`
 * paths, symbolic links and an ancestor node_modules must not make the checker read anything outside
 * the package (or adapt's own install folder, whose packages are linked by npm, so links that stay
 * inside it are allowed there).
 */
function containedHost(roots: ReadonlyArray<{ dir: string; links: boolean }>): TS.CompilerHost {
  const base = ts.createCompilerHost(entryCompilerOptions(), true);
  const libDir = dirname(ts.getDefaultLibFilePath(entryCompilerOptions()));
  const cache = new Map<string, boolean>();
  const dirCache = new Map<string, boolean>();
  const realRoots = new Map<string, string | null>();
  const allowed = (fileName: string): boolean => {
    const path = resolve(fileName);
    const known = cache.get(path);
    if (known !== undefined) return known;
    const ok = dirname(path) === libDir || roots.some((root) => insideRoot(root.dir, path, { links: root.links, realRoots }));
    cache.set(path, ok);
    return ok;
  };
  const allowedDir = (dir: string): boolean => {
    const path = resolve(dir);
    const known = dirCache.get(path);
    if (known !== undefined) return known;
    const ok = path === libDir || roots.some((root) => path === resolve(root.dir) || insideRoot(root.dir, path, { links: root.links, realRoots }));
    dirCache.set(path, ok);
    return ok;
  };
  return {
    ...base,
    fileExists: (fileName) => allowed(fileName) && base.fileExists(fileName),
    readFile: (fileName) => (allowed(fileName) ? base.readFile(fileName) : undefined),
    getSourceFile: (fileName, languageVersion, onError, shouldCreate) => (allowed(fileName) ? base.getSourceFile(fileName, languageVersion, onError, shouldCreate) : undefined),
    directoryExists: (dir) => allowedDir(dir) && (base.directoryExists?.(dir) ?? existsSync(dir)),
    getDirectories: (dir) => (allowedDir(dir) ? (base.getDirectories?.(dir) ?? []) : []),
    // realpath is the identity: a link is never resolved to a target outside the roots.
    realpath: (path) => path,
  };
}

/** Every export of the entry that constructs something, with its call paths, best first. */
function readEntry(entry: string, allowedRoots: ReadonlyArray<{ dir: string; links: boolean }>): EntryRead | undefined {
  const program = ts.createProgram({ rootNames: [entry], options: entryCompilerOptions(), host: containedHost(allowedRoots) });
  const checker = program.getTypeChecker();
  const source = program.getSourceFile(entry);
  const moduleSymbol = source ? checker.getSymbolAtLocation(source) : undefined;
  if (!moduleSymbol) return undefined;

  const shipped = (symbol: TS.Symbol): boolean => (symbol.declarations ?? []).some((decl) => !program.isSourceFileDefaultLibrary(decl.getSourceFile()));
  const instanceTypeOf = (symbol: TS.Symbol): TS.Type | undefined => {
    if (symbol.flags & ts.SymbolFlags.Class) return checker.getDeclaredTypeOfSymbol(symbol);
    // `export = StripeConstructor` and other `new (): Client` factory shapes.
    const decl = symbol.valueDeclaration ?? symbol.declarations?.[0];
    if (!decl) return undefined;
    const ctors = checker.getSignaturesOfType(checker.getTypeOfSymbolAtLocation(symbol, decl), ts.SignatureKind.Construct);
    return ctors[0]?.getReturnType();
  };

  const exported = checker.getExportsOfModule(moduleSymbol);
  const roots = new Map<TS.Symbol, RootSurface>();
  for (const item of exported) {
    const symbol = item.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(item) : item;
    if (roots.has(symbol) || !shipped(symbol)) continue;
    const instance = instanceTypeOf(symbol);
    if (!instance) continue;
    const exportName = item.getName();
    roots.set(symbol, { name: exportName, aliased: exportName === "default" || exportName === "export=", paths: walkInstance(program, checker, instance, shipped), symbol });
  }
  const ranked = [...roots.values()].sort((a, b) => b.paths.length - a.paths.length || Number(b.aliased) - Number(a.aliased) || a.name.localeCompare(b.name));
  return { exports: exported.map((item) => item.getName()), roots: ranked, checker };
}

/**
 * The call paths of an instance type. No depth cap: the path stack breaks cycles, so the walk always
 * ends, and a silent depth limit is exactly the quiet truncation that drops real operations. The path
 * budget bounds output, not depth. Iterative; frames keep the order the recursive walk had.
 */
function walkInstance(program: TS.Program, checker: TS.TypeChecker, instance: TS.Type, shipped: (symbol: TS.Symbol) => boolean): string[] {
  const paths: string[] = [];
  const onPath = new Set<TS.Symbol>();
  const frames: Array<{ props: TS.Symbol[]; index: number; prefix: string; depth: number; symbol?: TS.Symbol }> = [{ props: checker.getPropertiesOfType(instance), index: 0, prefix: "", depth: 0 }];
  while (frames.length > 0) {
    const frame = frames[frames.length - 1]!;
    if (frame.index >= frame.props.length) {
      frames.pop();
      if (frame.symbol) onPath.delete(frame.symbol);
      continue;
    }
    const prop = frame.props[frame.index]!;
    frame.index += 1;
    const name = prop.getName();
    if (name.startsWith("_") || SKIP_METHODS.has(name)) continue;
    if (frame.depth === 0 && ROOT_PLUMBING.has(name.toLowerCase())) continue;
    const decl = prop.valueDeclaration ?? prop.declarations?.[0];
    if (!decl) continue;
    if (ts.getCombinedModifierFlags(decl) & (ts.ModifierFlags.Private | ts.ModifierFlags.Protected)) continue;
    if (program.isSourceFileDefaultLibrary(decl.getSourceFile())) continue;
    const propType = checker.getTypeOfSymbolAtLocation(prop, decl);
    const next = frame.prefix ? `${frame.prefix}.${name}` : name;
    if (checker.getSignaturesOfType(propType, ts.SignatureKind.Call).length > 0) {
      paths.push(next);
      continue;
    }
    // Descend only into types the package itself declares: a `number` or a `Headers` resolves into
    // the default library, and walking one invents methods the API never had. The descent path, not
    // a global set: a shared sub-client type under two properties is walked under both.
    const propSymbol = propType.getSymbol();
    if (!propSymbol || onPath.has(propSymbol) || !shipped(propSymbol)) continue;
    if (paths.length > MAX_PATHS) continue;
    onPath.add(propSymbol);
    frames.push({ props: checker.getPropertiesOfType(propType), index: 0, prefix: next, depth: frame.depth + 1, symbol: propSymbol });
  }
  return paths;
}

/**
 * Reads the client surface out of a package's shipped declarations. Nothing is imported and no
 * constructor runs: prototype getters that lazily build a sub-client are just typed members here,
 * which an instantiated object hides.
 */
export function declarationPathsFromEntry(entry: string, roots: ReadonlyArray<{ dir: string; links: boolean }> = [{ dir: dirname(entry), links: false }]): string[] {
  return readEntry(entry, roots)?.roots[0]?.paths ?? [];
}

/** The folders a package's declarations may be read from: the package, and adapt's install folder when there is one. */
function entryRoots(pkgDir: string, sandbox?: string): Array<{ dir: string; links: boolean }> {
  return [{ dir: pkgDir, links: false }, ...(sandbox ? [{ dir: sandbox, links: true }] : [])];
}

export function declarationPathsForPackage(pkgDir: string, sandbox?: string): string[] {
  const entry = packageTypesEntry(pkgDir);
  if (entry) {
    const fromEntry = declarationPathsFromEntry(entry, entryRoots(pkgDir, sandbox));
    if (fromEntry.length > 0) return fromEntry;
  }
  const extras: string[] = [];
  if (sandbox) for (const name of importedPackages(pkgDir)) extras.push(join(sandbox, "node_modules", ...name.split("/")));
  return declarationPathsFromPackage(pkgDir, extras);
}

/** True when the package ships any .d.ts, so a failure is a read problem and not an absence. */
export function hasDeclarations(pkgDir: string): boolean {
  if (packageTypesEntry(pkgDir)) return true;
  return collectDts(pkgDir, existsSync(join(pkgDir, "esm"))).length > 0;
}

// ---- constructor plan ------------------------------------------------------------------------

const BASE_URL_KEY = /^(baseUrl|baseURL|base_url|apiUrl|apiURL|host|endpoint|serverUrl|url)$/;
const TOKEN_KEY = /^(apiKey|api_key|token|accessToken|bearerToken|key|auth|secret|authToken)$/;
const HEADERS_KEY = /^(headers|defaultHeaders)$/;
const OPTIONS_NAME = /^(options|opts|config|clientOptions|init|settings)$/i;

/**
 * One constructor argument from its parameter name and the keys an options object would carry: the
 * rules adapt's reader has always applied to a constructor, shared by the declaration and fact paths.
 * `packageKeys` are option keys the package reads elsewhere, used only for a bare options parameter.
 */
export function ctorArgOf(name: string, keys: ReadonlySet<string>, packageKeys: ReadonlySet<string> = new Set()): CtorArg {
  const pick = (pattern: RegExp, from: ReadonlySet<string>): string | undefined => [...from].find((key) => pattern.test(key));
  const baseUrl = pick(BASE_URL_KEY, keys);
  const token = pick(TOKEN_KEY, keys);
  const headers = pick(HEADERS_KEY, keys);
  if (baseUrl || (token && keys.size > 0 && !/key|token/i.test(name))) {
    return { kind: "options", keys: { ...(token ? { token } : {}), ...(baseUrl ? { baseUrl } : {}), ...(headers ? { headers } : {}) } };
  }
  if (/^(base_?url|baseURL|host|endpoint|url|server)$/i.test(name)) return { kind: "baseUrl" };
  if (/key|token|secret|auth|credential/i.test(name)) return { kind: "token" };
  if (keys.size > 0) return { kind: "options", keys: { ...(token ? { token } : {}), ...(headers ? { headers } : {}) } };
  // constructor(options = {}) { this._options = normalize(options) }: the keys live elsewhere in the package.
  if (OPTIONS_NAME.test(name)) {
    const fromPackage = {
      baseUrl: pick(/^(baseUrl|baseURL|base_url|apiUrl|serverUrl|endpoint)$/, packageKeys),
      token: pick(/^(apiKey|token|accessToken|bearerToken|authToken)$/, packageKeys),
      headers: pick(HEADERS_KEY, packageKeys),
    };
    if (fromPackage.baseUrl || fromPackage.token) {
      return { kind: "options", keys: { ...(fromPackage.token ? { token: fromPackage.token } : {}), ...(fromPackage.baseUrl ? { baseUrl: fromPackage.baseUrl } : {}), ...(fromPackage.headers ? { headers: fromPackage.headers } : {}) } };
    }
  }
  return { kind: "none" };
}

/** The names under which the options object carries the token and the base URL. */
function keywordsOf(ctor: readonly CtorArg[]): Keywords | undefined {
  const options = ctor.find((arg): arg is Extract<CtorArg, { kind: "options" }> => arg.kind === "options");
  if (!options || (options.keys.token === undefined && options.keys.baseUrl === undefined)) return undefined;
  return { ...(options.keys.token !== undefined ? { token: options.keys.token } : {}), ...(options.keys.baseUrl !== undefined ? { baseUrl: options.keys.baseUrl } : {}) };
}

/** Property names of a parameter type; a union contributes the keys of each object member. */
function optionKeys(checker: TS.TypeChecker, type: TS.Type): Set<string> {
  const keys = new Set<string>();
  const members = type.isUnion() ? type.types : [type];
  for (const member of members) {
    if (member.flags & (ts.TypeFlags.Undefined | ts.TypeFlags.Null | ts.TypeFlags.StringLike | ts.TypeFlags.NumberLike | ts.TypeFlags.BooleanLike)) continue;
    for (const prop of checker.getPropertiesOfType(member).slice(0, 200)) keys.add(prop.getName());
  }
  return keys;
}

/** The constructor of the root export read from its declaration: the signature with the most parameters. */
function declaredCtor(checker: TS.TypeChecker, symbol: TS.Symbol): CtorArg[] | undefined {
  const decl = symbol.valueDeclaration ?? symbol.declarations?.[0];
  if (!decl) return undefined;
  const signatures = checker.getSignaturesOfType(checker.getTypeOfSymbolAtLocation(symbol, decl), ts.SignatureKind.Construct);
  if (signatures.length === 0) return undefined;
  const widest = signatures.reduce((best, signature) => (signature.parameters.length > best.parameters.length ? signature : best));
  return widest.parameters.map((parameter) => {
    const at = parameter.valueDeclaration ?? decl;
    return ctorArgOf(parameter.getName(), optionKeys(checker, checker.getTypeOfSymbolAtLocation(parameter, at)));
  });
}

function typescriptDeclared(root: string, options: DeclaredOptions): DeclaredSurface | undefined {
  const entry = packageTypesEntry(root);
  const read = entry ? readEntry(entry, entryRoots(root, options.sandbox)) : undefined;
  const best = read?.roots[0];
  if (read && best && best.paths.length > 0) {
    const ctor = declaredCtor(read.checker, best.symbol);
    const keywords = ctor ? keywordsOf(ctor) : undefined;
    return { exports: read.exports, callPaths: best.paths, root: best.name, ...(ctor ? { ctor } : {}), ...(keywords ? { keywords } : {}) };
  }
  if (!hasDeclarations(root)) return undefined;
  const extras: string[] = [];
  if (options.sandbox) for (const name of importedPackages(root)) extras.push(join(options.sandbox, "node_modules", ...name.split("/")));
  const callPaths = declarationPathsFromPackage(root, extras);
  const ctor = read && best ? declaredCtor(read.checker, best.symbol) : undefined;
  const keywords = ctor ? keywordsOf(ctor) : undefined;
  return { exports: read?.exports ?? [], callPaths, ...(best ? { root: best.name } : {}), ...(ctor ? { ctor } : {}), ...(keywords ? { keywords } : {}) };
}

// ---- Python: the package __init__ and the client class signature ------------------------------

/** A folder that cannot be the importable package: one the source walk skips, or a build output. */
function notPackageDir(name: string): boolean {
  return name.startsWith(".") || isSkippedDir(name) || name === "build" || name === "dist";
}

function readText(path: string): string | undefined {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return undefined;
  }
}

/** The importable package folder: the pyproject name under the root or src/, else the first folder with an __init__.py. */
function pythonPackageDir(root: string): string | undefined {
  const named = /^\s*name\s*=\s*["']([^"']+)["']/m.exec(readText(join(root, "pyproject.toml")) ?? "")?.[1];
  const bases = [root, join(root, "src")];
  if (named) {
    const module = named.toLowerCase().replace(/[-.]+/g, "_");
    for (const base of bases) if (existsSync(join(base, module, "__init__.py"))) return join(base, module);
  }
  for (const base of bases) {
    let entries: string[];
    try {
      entries = readdirSync(base).sort();
    } catch {
      continue;
    }
    for (const name of entries) if (!notPackageDir(name) && existsSync(join(base, name, "__init__.py"))) return join(base, name);
  }
  return existsSync(join(root, "__init__.py")) ? root : undefined;
}

/** Names an __init__.py exports: its imports and definitions, filtered by __all__ when it has one; with the module each import names. */
function pythonExports(text: string): { names: string[]; from: Map<string, string> } {
  const code = text.replace(/#[^\n]*/g, "");
  const from = new Map<string, string>();
  const names: string[] = [];
  const add = (name: string, module?: string): void => {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name) || names.includes(name)) return;
    names.push(name);
    if (module) from.set(name, module);
  };
  for (const match of code.matchAll(/^[ \t]*from\s+([.\w]+)\s+import\s+(\([^)]*\)|[^\n]+)/gm)) {
    for (const part of match[2]!.replace(/[()\\]/g, " ").split(",")) {
      const words = part.trim().split(/\s+/);
      const name = words[2] && words[1] === "as" ? words[2] : words[0];
      if (name && name !== "*") add(name, match[1]!);
    }
  }
  for (const match of code.matchAll(/^(?:class|def)\s+([A-Za-z_]\w*)/gm)) add(match[1]!);
  const all = /^__all__\s*(?::[^=]*)?=\s*[[(]([^\])]*)[\])]/m.exec(code)?.[1];
  if (all) {
    const listed = new Set([...all.matchAll(/["']([^"']+)["']/g)].map((match) => match[1]!));
    return { names: names.filter((name) => listed.has(name)), from };
  }
  return { names, from };
}

/** The file a relative or package-absolute module of the package names. */
function pythonModuleFile(packageDir: string, module: string): string | undefined {
  const top = packageDir.split(/[\\/]/).pop() ?? "";
  let base = packageDir;
  let rest = module;
  if (module.startsWith(".")) {
    const dots = /^\.+/.exec(module)![0].length;
    for (let up = 1; up < dots; up += 1) base = join(base, "..");
    rest = module.slice(dots);
  } else if (module === top || module.startsWith(`${top}.`)) {
    rest = module.slice(top.length + 1);
  } else {
    return undefined;
  }
  const path = rest ? join(base, ...rest.split(".")) : base;
  return [`${path}.py`, join(path, "__init__.py")].find((file) => existsSync(file));
}

/** The parameters of `def __init__(self, ...)` of a class in a file, as written (names after self, no splats). */
function pythonInitParams(text: string, className: string): string[] | undefined {
  const start = new RegExp(`^class\\s+${className}\\b[^\\n]*:`, "m").exec(text);
  if (!start) return undefined;
  const after = text.slice(start.index + start[0].length);
  const end = /^\S/m.exec(after);
  const body = end ? after.slice(0, end.index) : after;
  const init = /def\s+__init__\s*\(/.exec(body);
  if (!init) return undefined;
  let depth = 1;
  let at = init.index + init[0].length;
  const from = at;
  for (; at < body.length && depth > 0; at += 1) {
    if (body[at] === "(" || body[at] === "[" || body[at] === "{") depth += 1;
    else if (body[at] === ")" || body[at] === "]" || body[at] === "}") depth -= 1;
  }
  const inside = body.slice(from, at - 1).replace(/#[^\n]*/g, "");
  const params: string[] = [];
  let level = 0;
  let current = "";
  for (const char of inside) {
    if (char === "(" || char === "[" || char === "{") level += 1;
    if (char === ")" || char === "]" || char === "}") level -= 1;
    if (char === "," && level === 0) {
      params.push(current);
      current = "";
    } else current += char;
  }
  params.push(current);
  return params
    .map((param) => /^\s*([A-Za-z_]\w*)/.exec(param)?.[1])
    .filter((name): name is string => name !== undefined && name !== "self" && name !== "cls");
}

/** A transport class an SDK exports next to its client (stripe-python AIOHTTPClient, RequestsClient, HTTPXClient). */
const PYTHON_TRANSPORT_CLASS = /^(?:Default)?(?:Async|Sync|Base|Abstract)?(?:HTTP|Http|HTTPX2?|Httpx2?|AIOHTTP|Aiohttp|Requests|Urllib[23]?|Pycurl|Curl|Socket)(?:Async)?Client$/;

/**
 * Exported names that may be the client class, best first: the package's own name (openai OpenAI,
 * stripe StripeClient), then other names ending in Client, API or SDK; the async twin after the sync one;
 * export order breaks ties. A transport class (resend RequestsClient, stripe AIOHTTPClient) is never the
 * client: a module SDK such as resend-python then has no declared root and entryOf reads it as a module.
 */
function pythonClientCandidates(names: readonly string[], packageDir: string): string[] {
  const pkg = (packageDir.split(/[\\/]/).pop() ?? "").toLowerCase().replace(/_/g, "");
  const rank = (name: string): number => {
    const lower = name.toLowerCase();
    const asyncTwin = /^async/.test(lower) ? 1 : 0;
    if (pkg && (lower === pkg || lower === `${pkg}client`)) return 0;
    if (pkg && lower.replace(/^(async|sync)/, "").includes(pkg)) return 1 + asyncTwin;
    return 3 + asyncTwin;
  };
  return names
    .filter((name) => /^[A-Z]/.test(name) && !PYTHON_TRANSPORT_CLASS.test(name) && (/(Client|API|Api|Sdk|SDK)$/.test(name) || name.toLowerCase().replace(/_/g, "") === pkg))
    .map((name, order) => ({ name, order, rank: rank(name) }))
    .sort((a, b) => a.rank - b.rank || a.order - b.order)
    .map((entry) => entry.name);
}

/** Python: the package __init__ exports and the client class's __init__ signature, read as text. Nothing is imported. */
function pythonDeclared(root: string): DeclaredSurface | undefined {
  const packageDir = pythonPackageDir(root);
  const init = packageDir ? readText(join(packageDir, "__init__.py")) : undefined;
  if (!packageDir || init === undefined) return undefined;
  const { names, from } = pythonExports(init);
  for (const name of pythonClientCandidates(names, packageDir)) {
    const module = from.get(name);
    const file = module ? pythonModuleFile(packageDir, module) : join(packageDir, "__init__.py");
    const text = file ? readText(file) : undefined;
    const params = text ? pythonInitParams(text, name) : undefined;
    if (!params) continue;
    const ctor = params.map((param) => ctorArgOf(param, new Set()));
    const token = params.find((param) => TOKEN_KEY.test(param) || /^(api_key|token|access_token|bearer_token|auth_token)$/.test(param));
    const baseUrl = params.find((param) => BASE_URL_KEY.test(param) || /^(base_url|api_url|server_url|host)$/.test(param));
    const keywords = token || baseUrl ? { ...(token ? { token } : {}), ...(baseUrl ? { baseUrl } : {}) } : undefined;
    return { exports: names, callPaths: [], root: name, ctor, ...(keywords ? { keywords } : {}) };
  }
  return { exports: names, callPaths: [] };
}

/** Declared-surface readers by language. Landing B adds its languages here. */
const DECLARED_READERS: Partial<Record<LanguageId, (root: string, options: DeclaredOptions) => DeclaredSurface | undefined>> = {
  ts: typescriptDeclared,
  js: typescriptDeclared,
  python: (root) => pythonDeclared(root),
};

/** TypeScript and JavaScript: from the package's .d.ts entry. Python: __init__ exports and the client class signature. Undefined when nothing is declared or no reader exists for the language. */
export function declaredSurface(root: string, language: LanguageId, options: DeclaredOptions = {}): DeclaredSurface | undefined {
  const reader = DECLARED_READERS[language];
  if (!reader) return undefined;
  try {
    return statSync(root).isDirectory() ? reader(root, options) : undefined;
  } catch {
    return undefined;
  }
}

// ---- entryOf: the client among the program facts ---------------------------------------------

/** Every Expr reachable from the roots, iteratively (the client graph reads it too). */
export function* exprsOf(roots: readonly Expr[]): Generator<Expr> {
  const stack = [...roots];
  while (stack.length > 0) {
    const expr = stack.pop()!;
    yield expr;
    switch (expr.k) {
      case "concat":
        stack.push(...expr.parts);
        break;
      case "fmt":
        stack.push(expr.template, ...expr.args.map((arg) => arg.value));
        break;
      case "field":
        stack.push(expr.obj);
        break;
      case "call":
        stack.push(expr.callee, ...expr.args.map((arg) => arg.value));
        break;
      case "new":
        stack.push(...expr.args.map((arg) => arg.value));
        break;
      case "cond":
        stack.push(...expr.branches);
        break;
      case "obj":
        stack.push(...expr.entries.map((entry) => entry.value), ...expr.spreads);
        break;
      case "arr":
        stack.push(...expr.items);
        break;
      case "loopJoin":
        stack.push(expr.seed, expr.each, expr.over);
        break;
      default:
        break;
    }
  }
}

function fnExprs(fn: FnIR): Expr[] {
  return [...fn.assigns.map((assign) => assign.value), ...fn.calls.map((call) => call.expr), ...fn.returns];
}

/** The base expression of a field chain is the given parameter, or a local assigned from it. */
function readsParam(expr: Expr, index: number, aliases: ReadonlySet<string>): boolean {
  return (expr.k === "param" && expr.index === index) || (expr.k === "var" && aliases.has(expr.name));
}

/** Keys the constructor reads off its options parameter: options.baseUrl, const { apiKey } = options. */
function factKeys(ctor: FnIR, index: number, name: string): Set<string> {
  const keys = new Set<string>();
  const aliases = new Set<string>([name]);
  for (const assign of ctor.assigns) if (assign.value.k === "param" && assign.value.index === index) aliases.add(assign.target);
  for (const expr of exprsOf(fnExprs(ctor))) if (expr.k === "field" && readsParam(expr.obj, index, aliases)) keys.add(expr.name);
  return keys;
}

/** Option keys read anywhere in the package off an options-like object (this._options.baseUrl, opts.apiKey). */
function packageOptionKeys(facts: ProgramFacts): Set<string> {
  const keys = new Set<string>();
  const optionsLike = (expr: Expr): boolean =>
    (expr.k === "var" && /^_?(options|opts|clientOptions|config)$/.test(expr.name)) ||
    (expr.k === "field" && /^_?(options|opts|clientOptions|config)$/.test(expr.name) && expr.obj.k === "var" && expr.obj.name === "this");
  for (const fn of facts.fns) {
    for (const expr of exprsOf(fnExprs(fn))) {
      if (expr.k === "field" && optionsLike(expr.obj)) keys.add(expr.name);
      // options[TOKEN_PARAM] with `const TOKEN_PARAM = "token"` in the same module (Fern's normalizeClientOptionsWithAuth).
      const computed = expr.k === "unknown" ? /^_?(?:options|opts|clientOptions|config)\[([A-Za-z_$][\w$]*)\]$/.exec(expr.text.trim()) : null;
      const constant = computed ? facts.constants[`${fn.file}#${computed[1]}`] : undefined;
      if (constant?.k === "lit") keys.add(constant.v);
    }
  }
  return keys;
}

/** The constructor of a class or of the nearest base that has one: constructor, Python __init__, a same-named function. */
function constructorOf(facts: ProgramFacts, cls: ClassIR): FnIR | undefined {
  const fns = new Map(facts.fns.map((fn) => [fn.id, fn]));
  const byName = new Map(facts.classes.map((item) => [item.name, item]));
  let current: ClassIR | undefined = cls;
  const seen = new Set<string>();
  while (current && !seen.has(current.id)) {
    seen.add(current.id);
    const owner: ClassIR = current;
    const ctor = owner.methods.map((id) => fns.get(id)).find((fn) => fn?.name === "constructor" || fn?.name === "__init__" || (fn?.name === owner.name && fn.owner === undefined));
    if (ctor && ctor.params.length > 0) return ctor;
    const base: string | undefined = owner.bases[0];
    current = base ? byName.get(base.split(".").pop()!) : undefined;
  }
  return undefined;
}

function factCtor(facts: ProgramFacts, cls: ClassIR): CtorArg[] | undefined {
  const ctor = constructorOf(facts, cls);
  if (!ctor) return undefined;
  const packageKeys = packageOptionKeys(facts);
  return ctor.params.map((param) => ctorArgOf(param.name.startsWith("$") ? "options" : param.name, factKeys(ctor, param.index, param.name), packageKeys));
}

/** Python passes the token and the base URL by keyword: the __init__ parameter names that take them. */
function pythonKeywords(facts: ProgramFacts, cls: ClassIR, ctor: readonly CtorArg[]): Keywords | undefined {
  const init = constructorOf(facts, cls);
  if (!init) return undefined;
  let token: string | undefined;
  let baseUrl: string | undefined;
  init.params.forEach((param, index) => {
    const arg = ctor[index];
    if (arg?.kind === "token" && token === undefined) token = param.name;
    if (arg?.kind === "baseUrl" && baseUrl === undefined) baseUrl = param.name;
  });
  return token || baseUrl ? { ...(token ? { token } : {}), ...(baseUrl ? { baseUrl } : {}) } : undefined;
}

/** The object entries a factory function returns that build a class (`forms: new Forms(http)`), by key. */
export function factoryResources(fn: FnIR | undefined): Array<{ key: string; type: string }> {
  if (!fn) return [];
  const out: Array<{ key: string; type: string }> = [];
  for (const value of fn.returns) {
    if (value.k !== "obj") continue;
    for (const entry of value.entries) if (entry.value.k === "new") out.push({ key: entry.key, type: entry.value.type });
  }
  return out;
}

/** Classes another class constructs in a field or a getter are resources, not the client. */
function constructedClasses(facts: ProgramFacts): Set<string> {
  const out = new Set<string>();
  for (const cls of facts.classes) {
    const roots = [...cls.fields.flatMap((field) => (field.value ? [field.value] : [])), ...cls.getters.flatMap((getter) => getter.returns)];
    for (const expr of exprsOf(roots)) if (expr.k === "new") out.add(expr.type.split(".").pop()!);
  }
  return out;
}

function classPlan(facts: ProgramFacts, cls: ClassIR, exportName: string, declared: DeclaredSurface | undefined): EntryPlan {
  const fromDeclared = declared?.ctor && (declared.root === exportName || declared.root === cls.name || (declared.root === "default" && exportName === "default"));
  const ctor = fromDeclared ? declared!.ctor! : factCtor(facts, cls);
  const keywords = fromDeclared ? declared!.keywords : ctor ? (keywordsOf(ctor) ?? (facts.language === "python" ? pythonKeywords(facts, cls, ctor) : undefined)) : undefined;
  return { kind: "class", exportName, ...(ctor ? { ctor } : {}), ...(keywords ? { keywords } : {}) };
}

/** An exception or error class is never the client a consumer constructs (jikanpy exports APIException). */
function isErrorClass(cls: ClassIR): boolean {
  return /(Error|Exception|Warning)$/.test(cls.name) || cls.bases.some((base) => /(^|\.)(Exception|BaseException|Error|[A-Za-z]*Error|[A-Za-z]*Exception)$/.test(base));
}

/**
 * A module entry. Python: the token and base URL are module attributes the user sets (resend.api_key,
 * resend.api_url), read from the package __init__'s own assignments.
 */
function modulePlan(facts: ProgramFacts): EntryPlan {
  if (facts.language !== "python") return { kind: "module" };
  const init = pythonPackageInit(facts.files);
  const names = init ? Object.keys(facts.constants).filter((key) => key.startsWith(`${init}#`)).map((key) => key.slice(init.length + 1)) : [];
  const token = names.find((name) => TOKEN_KEY.test(name) || /^(access_token|bearer_token|auth_token)$/.test(name));
  const baseUrl = names.find((name) => BASE_URL_KEY.test(name) || /^(api_url|api_base|server_url)$/.test(name));
  return token || baseUrl ? { kind: "module", keywords: { ...(token ? { token } : {}), ...(baseUrl ? { baseUrl } : {}) } } : { kind: "module" };
}

/**
 * The client a consumer constructs, or the module or functions it calls. Order: the hint, then the
 * declared root, then the exported class that is not constructed by another class and reaches the
 * most (fields, getters, methods). With no class: "functions" when the entry exports functions,
 * "module" when it exports objects.
 */
export function entryOf(facts: ProgramFacts, declared: DeclaredSurface | undefined, hint: { exportName?: string } = {}): EntryPlan | undefined {
  const classById = new Map(facts.classes.map((cls) => [cls.id, cls]));
  const fnById = new Map(facts.fns.map((fn) => [fn.id, fn]));
  const exportOf = (cls: ClassIR): string => Object.entries(facts.entry.names).find(([name, id]) => id === cls.id && name !== "default")?.[0] ?? cls.name;
  const named = (name: string): ClassIR | undefined => {
    const id = facts.entry.names[name];
    return (id ? classById.get(id) : undefined) ?? facts.classes.find((cls) => cls.name === name);
  };
  const wanted = hint.exportName ?? declared?.root;
  if (wanted !== undefined) {
    const cls = named(wanted);
    if (cls) return classPlan(facts, cls, wanted === "default" || wanted === "export=" ? exportOf(cls) : wanted, declared);
    if (hint.exportName === undefined && declared?.ctor) return { kind: "class", exportName: wanted, ctor: declared.ctor, ...(declared.keywords ? { keywords: declared.keywords } : {}) };
  }
  const exportedIds = new Set(Object.values(facts.entry.names));
  const constructed = constructedClasses(facts);
  const fromEntry = facts.classes.filter((cls) => exportedIds.has(cls.id));
  // typeform js-api-client: the entry exports createClient(), which returns { forms: new Forms(http), ... }
  // and no class. The factory is the client; a resource class it builds is not the entry.
  if (fromEntry.length === 0 && [...exportedIds].some((id) => factoryResources(fnById.get(id)).length >= 2)) return { kind: "functions" };
  const pool = (fromEntry.length > 0 ? fromEntry : facts.classes.filter((cls) => cls.exported)).filter((cls) => !constructed.has(cls.name) && !isErrorClass(cls));
  const reach = (cls: ClassIR): number => cls.fields.filter((field) => field.value?.k === "new").length + cls.getters.length;
  // A Python SDK that ships Whop and AsyncWhop is entered by the sync class: the async one is its twin, called with await.
  const names = new Set(pool.map((cls) => cls.name));
  const asyncTwin = (cls: ClassIR): number => Number(facts.language === "python" && /^Async[A-Z]/.test(cls.name) && names.has(cls.name.slice(5)));
  const ranked = [...pool].sort(
    (a, b) =>
      reach(b) - reach(a) ||
      asyncTwin(a) - asyncTwin(b) ||
      Number(/client|api|sdk/i.test(b.name)) - Number(/client|api|sdk/i.test(a.name)) ||
      b.methods.length - a.methods.length ||
      a.file.length - b.file.length ||
      a.name.localeCompare(b.name),
  );
  const best = ranked[0];
  // A module SDK (resend-python: resend.Emails.send) exports resource classes called on the class itself;
  // a client class that builds nothing is then one export among them, not the entry.
  const staticResources = fromEntry.filter((cls) => {
    const methods = cls.methods.map((id) => fnById.get(id)).filter((fn): fn is FnIR => fn !== undefined && fn.visibility === "public" && fn.name !== "constructor" && fn.name !== "__init__");
    return methods.length > 0 && methods.every((fn) => fn.isStatic);
  });
  if (best && reach(best) === 0 && (staticResources.length >= 2 || (facts.language === "python" && staticResources.length >= 1))) return modulePlan(facts);
  if (best && (reach(best) > 0 || best.methods.length > 1)) return classPlan(facts, best, exportOf(best), declared);
  const exportedFns = [...exportedIds].filter((id) => fnById.get(id)?.visibility === "public");
  if (exportedFns.length > 0) return { kind: "functions" };
  if ([...exportedIds].some((id) => id in facts.constants)) return modulePlan(facts);
  if (best) return classPlan(facts, best, exportOf(best), declared);
  return facts.fns.some((fn) => fn.visibility === "public" && fn.owner === undefined) ? { kind: "functions" } : undefined;
}
