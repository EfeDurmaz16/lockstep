/**
 * The static TypeScript check (row DM-04): the return type a TypeScript subject declares for a
 * bound method, against the success response schema, by property name, two levels deep.
 *
 * Static: nothing is run and no request is sent. It reads the subject's declaration files with
 * the TypeScript compiler and the contract. The same subject and contract give the same issues.
 *
 * Words:
 * - return type: what the method resolves to (`Promise<Customer>` is read as `Customer`).
 * - level one: the properties of the response body. Level two: the properties of each of those
 *   that is an object, or a list of objects.
 * - missing: the schema declares the property and the type has no member of that name.
 * - undeclared: the type has a member the schema, which declares its properties, does not name.
 *
 * Not judged, on purpose: a return type that is `any`, `unknown` or `void`; a type with a string
 * index signature (any name is allowed); a return type that shares no property name with the
 * schema (a pager or an envelope: another shape, not a wrong copy of this one).
 */
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { isAbsolute, join } from "node:path";
import type * as TypeScript from "typescript";
import type { Contract, ContractOperation } from "../contract/types.js";
import { isRecord } from "../source/json.js";
import type { SubjectSpec } from "../subjects/types.js";
import { readSurfaceManifest } from "../surface/manifest.js";
import type { OpBinding } from "../wirekit/protocol.js";
import { declaredProperties, itemSchema, rootSchema, type SchemaAt } from "./decode.js";
import type { RawIssue } from "./types.js";

/** Loaded on first use, as src/typecheck.ts does: the compiler is 9 MB of JavaScript. */
let compiler: typeof TypeScript | undefined;
function typescript(): typeof TypeScript {
  return (compiler ??= createRequire(import.meta.url)("typescript") as typeof TypeScript);
}

/** Where the declarations start and which export is the client. Exported for the test. */
export interface TsEntry {
  file: string;
  clientExport?: string;
}

function firstExisting(root: string, names: ReadonlyArray<string | undefined>): string | undefined {
  for (const name of names) {
    if (!name) continue;
    const file = isAbsolute(name) ? name : join(root, name);
    if (existsSync(file)) return file;
  }
  return undefined;
}

/** The `types` condition of an `exports` entry, at any nesting. */
function exportedTypes(entry: unknown, depth = 0): string | undefined {
  if (!isRecord(entry) || depth > 4) return undefined;
  if (typeof entry.types === "string") return entry.types;
  for (const key of [".", "import", "require", "default"]) {
    const found = exportedTypes(entry[key], depth + 1);
    if (found) return found;
  }
  return undefined;
}

/**
 * A Lockstep kit names its entry and client class in the surface manifest. A package names its
 * declarations in package.json (`types`, `typings`, the `types` condition of `exports`), else the
 * declaration file beside `main`, else index.d.ts.
 */
export function tsEntryOf(root: string): TsEntry | undefined {
  try {
    const ts = readSurfaceManifest(root).manifest.packages.ts;
    if (ts) {
      const file = firstExisting(root, [ts.entry.replace(/\.(m|c)?[jt]s$/, ".d.ts"), ts.entry]);
      if (file) return { file, clientExport: ts.clientExport };
    }
  } catch {
    // not a kit
  }
  let manifest: Record<string, unknown> = {};
  try {
    const parsed: unknown = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
    if (isRecord(parsed)) manifest = parsed;
  } catch {
    // no package.json: fall through to index.d.ts
  }
  const main = typeof manifest.main === "string" ? manifest.main.replace(/\.(m|c)?js$/, ".d.ts") : undefined;
  const file = firstExisting(root, [
    typeof manifest.types === "string" ? manifest.types : undefined,
    typeof manifest.typings === "string" ? manifest.typings : undefined,
    exportedTypes(manifest.exports),
    main,
    "index.d.ts",
    "index.ts",
  ]);
  return file ? { file } : undefined;
}

interface Reader {
  ts: typeof TypeScript;
  checker: TypeScript.TypeChecker;
  /** The client's instance type. */
  client: TypeScript.Type;
}

function instanceType(ts: typeof TypeScript, checker: TypeScript.TypeChecker, symbol: TypeScript.Symbol): TypeScript.Type | undefined {
  const target = symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
  if (target.flags & (ts.SymbolFlags.Class | ts.SymbolFlags.Interface)) return checker.getDeclaredTypeOfSymbol(target);
  const declaration = target.valueDeclaration ?? target.declarations?.[0];
  if (!declaration) return undefined;
  // `export declare const client: Client` or a factory function.
  const type = checker.getTypeOfSymbolAtLocation(target, declaration);
  const construct = type.getConstructSignatures()[0];
  if (construct) return checker.getReturnTypeOfSignature(construct);
  const call = type.getCallSignatures()[0];
  if (call) return awaited(checker, checker.getReturnTypeOfSignature(call));
  return type;
}

function awaited(checker: TypeScript.TypeChecker, type: TypeScript.Type): TypeScript.Type {
  return checker.getAwaitedType(type) ?? type;
}

function memberType(reader: Reader, type: TypeScript.Type, name: string): TypeScript.Type | undefined {
  const symbol = reader.checker.getPropertyOfType(reader.checker.getNonNullableType(type), name);
  const declaration = symbol?.valueDeclaration ?? symbol?.declarations?.[0];
  if (!symbol || !declaration) return undefined;
  return reader.checker.getTypeOfSymbolAtLocation(symbol, declaration);
}

/** How many of the bindings resolve to a member of the candidate client type. */
function resolved(reader: Omit<Reader, "client">, candidate: TypeScript.Type, bindings: ReadonlyArray<Extract<OpBinding, { kind: "ts" }>>): number {
  let count = 0;
  for (const binding of bindings) {
    let current: TypeScript.Type | undefined = candidate;
    for (const name of binding.path) current = current ? memberType({ ...reader, client: candidate }, current, name) : undefined;
    if (current) count += 1;
  }
  return count;
}

function openReader(entry: TsEntry, bindings: ReadonlyArray<Extract<OpBinding, { kind: "ts" }>>): Reader | undefined {
  const ts = typescript();
  const program = ts.createProgram([entry.file], {
    allowImportingTsExtensions: true,
    module: ts.ModuleKind.NodeNext,
    moduleResolution: ts.ModuleResolutionKind.NodeNext,
    noEmit: true,
    skipLibCheck: true,
    strict: true,
    target: ts.ScriptTarget.ES2022,
    // No ambient packages: only the subject's own declarations and the default library are read.
    types: [],
  });
  const source = program.getSourceFile(entry.file);
  if (!source) return undefined;
  const checker = program.getTypeChecker();
  const moduleSymbol = checker.getSymbolAtLocation(source);
  if (!moduleSymbol) return undefined;
  const exported = checker.getExportsOfModule(moduleSymbol);
  const named = entry.clientExport ? exported.find((symbol) => symbol.name === entry.clientExport) : undefined;
  const ordered = [...(named ? [named] : []), ...exported.filter((symbol) => symbol.name === "default"), ...exported.filter((symbol) => symbol !== named && symbol.name !== "default").sort((a, b) => a.name.localeCompare(b.name))];
  // The named client export when there is one, else the export on which most bindings resolve (the first of equals).
  let best: { client: TypeScript.Type; count: number } | undefined;
  for (const symbol of ordered) {
    const client = instanceType(ts, checker, symbol);
    if (!client) continue;
    if (symbol === named) return { ts, checker, client };
    const count = resolved({ ts, checker }, client, bindings);
    if (count > (best?.count ?? 0)) best = { client, count };
  }
  return best ? { ts, checker, client: best.client } : undefined;
}

interface Members {
  /** The type's own name, for the excerpt ("Customer"). */
  label: string;
  names: Map<string, TypeScript.Type>;
  /** A string index signature: any name is allowed. */
  open: boolean;
}

/** The property names of an object type: nullable and array wrappers removed, the members of a union joined. */
function membersOf(reader: Reader, type: TypeScript.Type, depth = 0): Members | undefined {
  const { ts, checker } = reader;
  const bare = checker.getNonNullableType(type);
  if (depth > 4 || bare.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown | ts.TypeFlags.Void | ts.TypeFlags.Never)) return undefined;
  if (checker.isArrayType(bare) || checker.isTupleType(bare)) {
    const element = checker.getTypeArguments(bare as TypeScript.TypeReference)[0];
    return element ? membersOf(reader, element, depth + 1) : undefined;
  }
  if (bare.isUnion()) {
    const parts = bare.types.map((part) => membersOf(reader, part, depth + 1)).filter((part): part is Members => part !== undefined);
    if (!parts.length) return undefined;
    const names = new Map<string, TypeScript.Type>();
    for (const part of parts) for (const [name, member] of part.names) if (!names.has(name)) names.set(name, member);
    return { label: checker.typeToString(bare), names, open: parts.some((part) => part.open) };
  }
  if (!(bare.flags & (ts.TypeFlags.Object | ts.TypeFlags.Intersection))) return undefined;
  const names = new Map<string, TypeScript.Type>();
  for (const symbol of checker.getPropertiesOfType(bare)) {
    const declaration = symbol.valueDeclaration ?? symbol.declarations?.[0];
    if (!declaration) continue;
    names.set(symbol.name, checker.getTypeOfSymbolAtLocation(symbol, declaration));
  }
  return { label: checker.typeToString(bare), names, open: checker.getIndexInfoOfType(bare, ts.IndexKind.String) !== undefined };
}

/** The schema of the lowest 2xx response that has a JSON schema. */
function successSchema(contract: Contract, operation: ContractOperation): SchemaAt | undefined {
  const success = operation.responses
    .filter((response) => typeof response.status === "number" && response.status >= 200 && response.status < 300)
    .sort((a, b) => (a.status as number) - (b.status as number));
  for (const response of [...success, ...operation.responses.filter((entry) => entry.status === "2XX")]) {
    const media = response.media.find((entry) => entry.kind === "json" && entry.schema);
    if (media?.schema) return rootSchema(contract, media.schema);
  }
  return undefined;
}

const normalKey = (key: string): string => key.toLowerCase().replace(/[_-]/g, "");

interface Level {
  operationKey: string;
  method: string;
  path: string[];
  normalized: boolean;
  issues: RawIssue[];
}

/** Compares one level and returns the pairs (schema property, member type) found on both sides. */
function compareLevel(level: Level, schema: SchemaAt, members: Members): Array<[name: string, at: SchemaAt, type: TypeScript.Type]> {
  // A list on the schema side is read through to its rows, as membersOf does on the type side.
  let node: SchemaAt | undefined = schema;
  let declared = declaredProperties(node);
  for (let hops = 0; !declared && node && hops < 4; hops += 1) {
    node = itemSchema(node);
    declared = declaredProperties(node);
  }
  if (!declared) return [];
  const key = (name: string): string => (level.normalized ? normalKey(name) : name);
  const byKey = new Map<string, [string, TypeScript.Type]>();
  for (const [name, type] of members.names) if (!byKey.has(key(name))) byKey.set(key(name), [name, type]);
  const both: Array<[string, SchemaAt, TypeScript.Type]> = [];
  for (const [name, at] of declared) {
    const found = byKey.get(key(name));
    if (found) both.push([name, at, found[1]]);
  }
  // No name in common at the top: another shape (a pager, an envelope), not judged.
  if (level.path.length === 0 && both.length === 0) return [];
  const pointer = (name: string): string => [...level.path, name].map((token) => `/${token.replace(/~/g, "~0").replace(/\//g, "~1")}`).join("");
  const where = level.path.length ? `${level.method} at ${level.path.join(".")}` : level.method;
  const base = { stage: "decode" as const, side: "result" as const, operationKey: level.operationKey };
  if (!members.open) {
    for (const [name, at] of declared) {
      if (byKey.has(key(name))) continue;
      level.issues.push({
        ...base, code: "LS-TYPE-FIELD-MISSING", kind: "type-field-missing", at: { in: "result", name, pointer: pointer(name) }, schemaPointer: at.pointer,
        expected: `a property "${name}" on the return type of ${where}`,
        observed: `${members.label} has no "${name}"`,
      });
    }
  }
  const declaredKeys = new Set([...declared.keys()].map(key));
  for (const [name, type] of [...members.names].sort(([a], [b]) => a.localeCompare(b))) {
    // A method and a private-looking member are the SDK's own, not a response field.
    if (declaredKeys.has(key(name)) || name.startsWith("_") || type.getCallSignatures().length > 0) continue;
    level.issues.push({
      ...base, code: "LS-TYPE-FIELD-UNDECLARED", kind: "type-field-undeclared", at: { in: "result", name, pointer: pointer(name) }, schemaPointer: schema.pointer,
      expected: `only the properties the response schema declares on the return type of ${where}`,
      observed: `${members.label} has "${name}", which the schema does not declare`,
    });
  }
  return both;
}

/**
 * Reads the declared return type of the bound method from the subject's .d.ts with the TypeScript
 * compiler and compares property names with the success response schema, two levels deep.
 * A subject that is not TypeScript, has no readable declarations or no client export gives [].
 */
export function judgeTsTypes(subject: SubjectSpec, bindings: Record<string, OpBinding>, contract: Contract): RawIssue[] {
  if (subject.target !== "ts" || !subject.root) return [];
  const bound = contract.keys().flatMap((key) => {
    const binding = bindings[key];
    return binding?.kind === "ts" ? [{ key, binding }] : [];
  });
  if (!bound.length) return [];
  const entry = tsEntryOf(subject.root);
  if (!entry) return [];
  const reader = openReader(entry, bound.map((row) => row.binding));
  if (!reader) return [];
  const normalized = subject.capabilities.responseMap === "key-normalized";
  const issues: RawIssue[] = [];
  for (const { key, binding } of bound) {
    const operation = contract.operation(key);
    const schema = operation ? successSchema(contract, operation) : undefined;
    if (!schema) continue;
    let current: TypeScript.Type | undefined = reader.client;
    for (const name of binding.path) current = current ? memberType(reader, current, name) : undefined;
    const signature = current?.getCallSignatures()[0];
    if (!signature) continue;
    const members = membersOf(reader, awaited(reader.checker, reader.checker.getReturnTypeOfSignature(signature)));
    if (!members) continue;
    const method = binding.path.join(".");
    const top = compareLevel({ operationKey: key, method, path: [], normalized, issues }, schema, members);
    for (const [name, at, type] of top) {
      const inner = membersOf(reader, type);
      if (inner) compareLevel({ operationKey: key, method, path: [name], normalized, issues }, at, inner);
    }
  }
  return issues;
}
