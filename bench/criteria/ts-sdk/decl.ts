// A reader over the shipped TypeScript declarations, through the TypeScript compiler itself (the repo's
// own typescript package): call signatures of bound methods (N3), every exported type name (N4), and the
// type at a property path of an exported class or of a method's resolved result (E4, T5). It writes a
// consumer that imports the client the way its declarations export it (clientImport), so it reads what a
// user's editor reads. Nothing here names an operation; callers pass manifest bindings and paths.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { RunContext } from "../../core/criterion.js";
import { repoRoot } from "../../core/paths.js";
import { runProcess, tail } from "../../core/proc.js";
import { clientImport } from "./support.js";

export interface ParamShape {
  name: string;
  optional: boolean;
  rest: boolean;
  /** primitive: string, number, bigint, boolean, enum or literal (null and undefined stripped). */
  kind: "primitive" | "object" | "function" | "other";
  type: string;
  /** Property names, for an object parameter (at most 80). */
  props: string[];
}
export interface SignatureShape {
  params: ParamShape[];
  returns: string;
}
export interface PropQuery {
  key: string;
  /** Find an exported class, interface or type alias with this name anywhere in the export tree. */
  typeName?: string;
  /** Or: the awaited result of the method at this path on the client. */
  resultOf?: string[];
  /** Property paths to read ("0" steps into an array element). */
  paths: string[][];
}
export interface PropAnswer {
  found: boolean;
  note?: string;
  results: Array<{ path: string[]; type?: string; loose?: boolean; kind?: string }>;
}
export interface DeclQuery {
  signatures?: Array<{ key: string; path: string[] }>;
  exports?: { depth: number; limit: number };
  props?: PropQuery[];
}
export interface DeclAnswer {
  signatures: Record<string, SignatureShape[] | { error: string }>;
  exports?: { names: Array<{ name: string; kind: string; container: string }>; truncated: boolean };
  props: Record<string, PropAnswer>;
}

const READER = String.raw`// bench ts-sdk declaration reader (written by bench/criteria/ts-sdk/decl.ts)
import { createRequire } from "node:module";
import { readFileSync, writeFileSync } from "node:fs";
const [, , requestPath, outPath] = process.argv;
const request = JSON.parse(readFileSync(requestPath, "utf8"));
const ts = createRequire(request.repoPackage)("typescript");
const options = { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.NodeNext, moduleResolution: ts.ModuleResolutionKind.NodeNext, strict: true, skipLibCheck: true, noEmit: true, types: ["node"], typeRoots: [request.typeRoots] };
const program = ts.createProgram([request.consumer], options);
const checker = program.getTypeChecker();
const source = program.getSourceFile(request.consumer);
const out = { signatures: {}, props: {} };
let moduleSymbol;
let clientType;
for (const statement of source.statements) {
  if (ts.isImportDeclaration(statement) && !moduleSymbol) moduleSymbol = checker.getSymbolAtLocation(statement.moduleSpecifier);
  if (ts.isVariableStatement(statement)) for (const decl of statement.declarationList.declarations) if (decl.name.getText(source) === "client") clientType = checker.getTypeAtLocation(decl.name);
}
const str = (type) => checker.typeToString(type, undefined, ts.TypeFormatFlags.NoTruncation).slice(0, 240);
function loose(type) {
  if (type.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) return true;
  const text = checker.typeToString(type);
  return text === "Object" || text === "{}" || text === "object";
}
function members(type) {
  const t = checker.getNonNullableType(type);
  return t.isUnion() ? t.types : [t];
}
function propType(type, name) {
  for (const part of members(type)) {
    if (/^\d+$/.test(name)) {
      const element = checker.getIndexTypeOfType(part, ts.IndexKind.Number);
      if (element) return element;
      continue;
    }
    const symbol = checker.getPropertyOfType(part, name);
    if (symbol) return checker.getTypeOfSymbolAtLocation(symbol, source);
  }
  return undefined;
}
function kindOf(type) {
  const parts = members(type);
  if (parts.length === 0) return "other";
  const primitive = ts.TypeFlags.StringLike | ts.TypeFlags.NumberLike | ts.TypeFlags.BigIntLike | ts.TypeFlags.BooleanLike | ts.TypeFlags.EnumLike;
  if (parts.every((part) => part.flags & primitive)) return "primitive";
  if (parts.some((part) => part.getCallSignatures().length > 0)) return "function";
  if (parts.every((part) => part.flags & (ts.TypeFlags.Object | ts.TypeFlags.Intersection | ts.TypeFlags.NonPrimitive))) return "object";
  return "other";
}
function propsOf(type) {
  const names = new Set();
  for (const part of members(type)) for (const symbol of checker.getPropertiesOfType(part)) { names.add(symbol.name); if (names.size >= 80) break; }
  return [...names];
}
function at(path) {
  let type = clientType;
  for (const part of path) { if (!type) return undefined; type = propType(type, part); }
  return type;
}
function awaited(type) {
  if (typeof checker.getAwaitedType === "function") { const result = checker.getAwaitedType(type); if (result) return result; }
  return type;
}
for (const query of request.signatures ?? []) {
  const type = clientType ? at(query.path) : undefined;
  if (!type) { out.signatures[query.key] = { error: query.path.join(".") + " does not resolve on the client type" }; continue; }
  const signatures = checker.getNonNullableType(type).getCallSignatures();
  if (!signatures.length) { out.signatures[query.key] = { error: query.path.join(".") + " is not callable" }; continue; }
  out.signatures[query.key] = signatures.map((signature) => ({
    params: signature.getParameters().map((symbol) => {
      const decl = symbol.valueDeclaration;
      const isParam = decl && ts.isParameter(decl);
      const type = checker.getTypeOfSymbolAtLocation(symbol, source);
      const kind = kindOf(type);
      return { name: symbol.name, optional: Boolean(isParam && (decl.questionToken || decl.initializer || checker.isOptionalParameter(decl))), rest: Boolean(isParam && decl.dotDotDotToken), kind, type: str(type), props: kind === "object" ? propsOf(type) : [] };
    }),
    returns: str(signature.getReturnType()),
  }));
}
const named = new Map();
const exported = [];
let truncated = false;
const seen = new Set();
const NAMESPACE = ts.SymbolFlags.Namespace | ts.SymbolFlags.ValueModule | ts.SymbolFlags.NamespaceModule;
function visit(symbol, container, depth, limits) {
  const target = symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
  const key = target;
  const kind = target.flags & ts.SymbolFlags.Class ? "class" : target.flags & ts.SymbolFlags.Interface ? "interface" : target.flags & ts.SymbolFlags.TypeAlias ? "type" : target.flags & ts.SymbolFlags.Enum ? "enum" : target.flags & NAMESPACE ? "namespace" : "value";
  if (symbol.name !== "default" && kind !== "namespace" && kind !== "value") {
    if (exported.length < limits.limit) exported.push({ name: symbol.name, kind, container });
    else truncated = true;
    if (!named.has(symbol.name)) named.set(symbol.name, target);
  }
  if (seen.has(key)) return;
  seen.add(key);
  if (depth < limits.depth && target.flags & NAMESPACE) {
    let children = [];
    try { children = checker.getExportsOfModule(target); } catch { children = []; }
    for (const child of children) visit(child, container ? container + "." + symbol.name : symbol.name, depth + 1, limits);
  }
}
if (moduleSymbol) {
  const limits = request.exports ?? { depth: 3, limit: 20000 };
  for (const symbol of checker.getExportsOfModule(moduleSymbol)) visit(symbol, "", 0, limits);
}
if (request.exports) out.exports = { names: exported, truncated };
for (const query of request.props ?? []) {
  let base;
  let note;
  if (query.typeName) {
    const symbol = named.get(query.typeName);
    if (symbol) base = checker.getDeclaredTypeOfSymbol(symbol);
    else note = query.typeName + " is not exported";
  } else if (query.resultOf) {
    const type = clientType ? at(query.resultOf) : undefined;
    const signature = type ? checker.getNonNullableType(type).getCallSignatures().slice(-1)[0] : undefined;
    if (signature) base = awaited(signature.getReturnType());
    else note = query.resultOf.join(".") + " is not a method of the client";
  }
  if (!base) { out.props[query.key] = { found: false, note, results: [] }; continue; }
  out.props[query.key] = {
    found: true,
    results: query.paths.map((path) => {
      let type = base;
      for (const part of path) { if (!type) break; type = propType(type, part); }
      return type ? { path, type: str(type), loose: loose(type), kind: kindOf(type) } : { path };
    }),
  };
}
writeFileSync(outPath, JSON.stringify(out));
`;

let seq = 0;

/** Ask the TypeScript compiler about the subject's declarations. */
export async function readDeclarations(ctx: RunContext, query: DeclQuery): Promise<DeclAnswer | { failed: string }> {
  seq += 1;
  const dir = join(ctx.scratch, `decl-${seq}`);
  mkdirSync(dir, { recursive: true });
  const imported = await clientImport(dir, ctx.subject, "Client");
  if (!imported) return { failed: "the client class cannot be imported from the declarations, by name or as the default export" };
  const consumer = join(dir, "consumer.mts");
  writeFileSync(consumer, `${imported.line}\nexport declare const client: InstanceType<typeof Client>;\n`);
  const root = repoRoot();
  const script = join(dir, "reader.mjs");
  writeFileSync(script, READER);
  const requestPath = join(dir, "request.json");
  const outPath = join(dir, "answer.json");
  writeFileSync(requestPath, JSON.stringify({ ...query, consumer, repoPackage: join(root, "package.json"), typeRoots: join(root, "node_modules", "@types") }));
  const result = await runProcess(process.execPath, [script, requestPath, outPath], { cwd: dir, timeoutMs: 240_000 });
  if (result.exit !== 0) return { failed: `the declaration reader exited ${result.exit}: ${tail(result.stderr || result.stdout, 4)}` };
  try {
    return JSON.parse(readFileSync(outPath, "utf8")) as DeclAnswer;
  } catch (error) {
    return { failed: `the declaration reader wrote no answer: ${error instanceof Error ? error.message : String(error)}` };
  }
}

/** The signature with the most parameters (the full form of an overloaded method). */
export function fullest(signatures: SignatureShape[]): SignatureShape {
  return [...signatures].sort((a, b) => b.params.length - a.params.length)[0]!;
}

/** Request-option keys across the exemplars and Lockstep kits: an object parameter with two of them is the options argument. */
export const OPTION_KEYS = ["timeout", "maxRetries", "maxNetworkRetries", "signal", "idempotencyKey", "headers", "fetchOptions", "apiKey", "apiVersion", "stripeAccount", "maxElapsedTime"];

export function isOptionsParam(param: ParamShape): boolean {
  return param.kind === "object" && param.props.filter((name) => OPTION_KEYS.includes(name)).length >= 2;
}

/**
 * The argument index of the request-options parameter of the method at `path`, read from its fullest
 * declared signature; undefined when the declarations cannot be read or no parameter looks like options.
 */
export async function optionsIndex(ctx: RunContext, path: string[]): Promise<number | undefined> {
  const answer = await readDeclarations(ctx, { signatures: [{ key: "options", path }] });
  if ("failed" in answer) return undefined;
  const read = answer.signatures.options;
  if (!read || "error" in read || read.length === 0) return undefined;
  const index = fullest(read).params.findIndex(isOptionsParam);
  return index >= 0 ? index : undefined;
}
