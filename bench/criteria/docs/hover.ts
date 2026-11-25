// What an editor shows: the TypeScript language service over a consumer file that imports the shipped
// SDK, asked for the hover (quick info) of each expression. A method's hover carries its doc comment
// and its tags (@deprecated); a field's hover carries the field's doc comment. No file of the SDK is
// read by name: the compiler resolves every symbol from the package's own declarations.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { repoRoot } from "../../core/paths.js";
import { runProcess } from "../../core/proc.js";

export interface HoverResult {
  /** The expression asked about. */
  expr: string;
  found: boolean;
  doc: string;
  tags: Array<{ name: string; text: string }>;
  display: string;
}

const SCRIPT = String.raw`// bench docs hover: the language service's quick info for marked expressions.
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
const [tsPath, file, markersPath] = process.argv.slice(2);
const require = createRequire(import.meta.url);
const ts = require(tsPath);
const markers = JSON.parse(readFileSync(markersPath, "utf8"));
const text = readFileSync(file, "utf8");
const options = { strict: true, module: ts.ModuleKind.NodeNext, moduleResolution: ts.ModuleResolutionKind.NodeNext, target: ts.ScriptTarget.ES2022, skipLibCheck: true, noEmit: true, allowJs: false, types: [] };
const host = {
  getScriptFileNames: () => [file],
  getScriptVersion: () => "1",
  getScriptSnapshot: (name) => { try { return ts.ScriptSnapshot.fromString(name === file ? text : readFileSync(name, "utf8")); } catch { return undefined; } },
  getCurrentDirectory: () => process.cwd(),
  getCompilationSettings: () => options,
  getDefaultLibFileName: (o) => ts.getDefaultLibFilePath(o),
  fileExists: ts.sys.fileExists,
  readFile: ts.sys.readFile,
  readDirectory: ts.sys.readDirectory,
  directoryExists: ts.sys.directoryExists,
  getDirectories: ts.sys.getDirectories,
};
const service = ts.createLanguageService(host, ts.createDocumentRegistry());
const out = [];
for (const marker of markers) {
  const position = text.indexOf(marker.needle) + marker.offset;
  const info = position >= marker.offset ? service.getQuickInfoAtPosition(file, position) : undefined;
  out.push({
    expr: marker.expr,
    found: Boolean(info) && /\((method|property|getter|accessor|alias|function)\)/.test(ts.displayPartsToString(info.displayParts ?? [])),
    doc: info ? ts.displayPartsToString(info.documentation ?? []) : "",
    tags: info ? (info.tags ?? []).map((tag) => ({ name: tag.name, text: ts.displayPartsToString(tag.text ?? []) })) : [],
    display: info ? ts.displayPartsToString(info.displayParts ?? []).slice(0, 400) : "",
  });
}
process.stdout.write(JSON.stringify(out));
`;

/**
 * Hover each expression. `prelude` declares what the expressions use (an import and a `declare const`);
 * each expression is written on its own line as `void (<expr>);` and the hover is taken on its last
 * identifier.
 */
export async function hover(scratch: string, prelude: string, exprs: readonly string[]): Promise<{ results?: HoverResult[]; error?: string }> {
  const dir = join(scratch, `hover-${Math.random().toString(16).slice(2, 8)}`);
  mkdirSync(dir, { recursive: true });
  const lines = exprs.map((expr, index) => `void (${expr}); // bench-marker-${index}`);
  const source = `${prelude}\n${lines.join("\n")}\n`;
  const file = join(dir, "consumer.mts");
  writeFileSync(file, source);
  const markers = exprs.map((expr, index) => {
    const line = lines[index]!;
    const last = /([A-Za-z_$][\w$]*)\s*\)?\s*$/.exec(expr);
    const offset = last ? `void (`.length + expr.lastIndexOf(last[1]!) : `void (`.length;
    return { expr, needle: line, offset };
  });
  const markersPath = join(dir, "markers.json");
  writeFileSync(markersPath, JSON.stringify(markers));
  const script = join(dir, "hover.mjs");
  writeFileSync(script, SCRIPT);
  const tsPath = join(repoRoot(), "node_modules", "typescript", "lib", "typescript.js");
  const run = await runProcess(process.execPath, [script, tsPath, file, markersPath], { cwd: dir, timeoutMs: 180_000 });
  if (run.exit !== 0) return { error: `the language service exited ${run.exit}: ${run.stderr.trim().split("\n").slice(-2).join(" ").slice(0, 300)}` };
  try {
    return { results: JSON.parse(run.stdout) as HoverResult[] };
  } catch {
    return { error: "the language service printed no JSON" };
  }
}

/** A consumer prelude that types `client` as an instance of the SDK's client class. */
export function clientPrelude(entry: string, clientExport: string): string {
  return `import { ${clientExport} as BenchClient } from ${JSON.stringify(entry)};\ndeclare const client: InstanceType<typeof BenchClient>;\ntype BenchAwaited<T> = T extends PromiseLike<infer U> ? BenchAwaited<U> : T;\n`;
}

/** Text that is not a description: empty, or a generator's placeholder. */
export function filler(doc: string): boolean {
  const text = doc.replace(/\s+/g, " ").trim();
  return !text || /^(ok|path parameter\.?|query parameter\.?|request body\.?|the (\w+ )?in the path\.?|returns? ok\.?|todo\.?|no description\.?)$/i.test(text);
}

export interface UntypedSlot {
  /** The operation's method path on the client. */
  method: string;
  /** Where the `any` sits: param 0, the response, then property names. */
  path: string;
}

const WALK_SCRIPT = String.raw`// bench docs types: every any a caller meets in the params and the resolved response of each bound method.
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
const [tsPath, file, slotsPath] = process.argv.slice(2);
const require = createRequire(import.meta.url);
const ts = require(tsPath);
const slots = JSON.parse(readFileSync(slotsPath, "utf8"));
const options = { strict: true, module: ts.ModuleKind.NodeNext, moduleResolution: ts.ModuleResolutionKind.NodeNext, target: ts.ScriptTarget.ES2022, skipLibCheck: true, noEmit: true, types: [] };
const program = ts.createProgram([file], options);
const checker = program.getTypeChecker();
const source = program.getSourceFile(file);
const aliases = new Map();
ts.forEachChild(source, (node) => { if (ts.isTypeAliasDeclaration(node)) aliases.set(node.name.text, node); });
const LIB = /node_modules[\\/](typescript|@types)[\\/]|[\\/]lib\.[\w.]+\.d\.ts$/;
const out = [];
let visited = 0;
function hidden(prop) {
  if (prop.name.startsWith("#") || prop.name.startsWith("__")) return true;
  const decl = prop.valueDeclaration ?? (prop.declarations ?? [])[0];
  return Boolean(decl && (ts.getCombinedModifierFlags(decl) & (ts.ModifierFlags.Private | ts.ModifierFlags.Protected)));
}
function walk(type, method, path, depth, seen, anchor) {
  if (type.flags & ts.TypeFlags.Any) { out.push({ method, path }); return; }
  if (depth > 8 || seen.has(type)) return;
  seen.add(type);
  if (type.isUnion() || type.isIntersection()) { for (const part of type.types) walk(part, method, path, depth, seen, anchor); return; }
  if (!(type.flags & ts.TypeFlags.Object)) return;
  if (checker.isArrayType(type) || checker.isTupleType(type)) { for (const part of checker.getTypeArguments(type)) walk(part, method, path + "[]", depth + 1, seen, anchor); return; }
  const symbol = type.aliasSymbol ?? type.getSymbol();
  const decl = symbol && (symbol.declarations ?? [])[0];
  if (decl && LIB.test(decl.getSourceFile().fileName)) return;
  for (const prop of checker.getPropertiesOfType(type)) {
    if (hidden(prop)) continue;
    const propType = checker.getTypeOfSymbolAtLocation(prop, anchor);
    if (!(propType.flags & ts.TypeFlags.Any) && propType.getCallSignatures().length) continue;
    visited += 1;
    walk(propType, method, path + "." + prop.name, depth + 1, seen, anchor);
  }
}
const unresolved = [];
for (const slot of slots) {
  const params = aliases.get(slot.params);
  const result = aliases.get(slot.result);
  const fn = aliases.get(slot.fn);
  if (!params || !result || !fn) continue;
  // A method whose own type is any did not resolve (the client import failed): nothing to judge.
  if (checker.getTypeAtLocation(fn.name).flags & ts.TypeFlags.Any) { unresolved.push(slot.method); continue; }
  const tuple = checker.getTypeAtLocation(params.name);
  const elements = checker.isTupleType(tuple) ? checker.getTypeArguments(tuple) : [];
  elements.slice(0, slot.count).forEach((element, index) => walk(element, slot.method, "param " + index, 0, new Set(), params));
  walk(checker.getTypeAtLocation(result.name), slot.method, "response", 0, new Set(), result);
}
const diagnostics = ts.getPreEmitDiagnostics(program, source).filter((d) => d.category === ts.DiagnosticCategory.Error).map((d) => ts.flattenDiagnosticMessageText(d.messageText, " ").slice(0, 200));
process.stdout.write(JSON.stringify({ untyped: out, diagnostics, visited, unresolved }));
`;

/**
 * Every `any` a caller meets in the operation params (the first `count` parameters, the ones the API
 * defines; a trailing request-options parameter is the SDK's own) and in the resolved response of each
 * method, walked through public properties, arrays and unions, stopping at the standard library.
 */
export async function untypedSlots(scratch: string, entry: string, clientExport: string, methods: ReadonlyArray<{ path: readonly string[]; count: number }>): Promise<{ slots?: UntypedSlot[]; diagnostics?: string[]; visited?: number; unresolved?: string[]; error?: string }> {
  const dir = join(scratch, `types-${Math.random().toString(16).slice(2, 8)}`);
  mkdirSync(dir, { recursive: true });
  const access = (path: readonly string[]): string => `client${path.map((part) => (/^[A-Za-z_$][\w$]*$/.test(part) ? `.${part}` : `[${JSON.stringify(part)}]`)).join("")}`;
  const lines = methods.map((method, index) => `export type BenchF${index} = typeof ${access(method.path)};\nexport type BenchP${index} = Parameters<typeof ${access(method.path)}>;\nexport type BenchR${index} = BenchAwaited<ReturnType<typeof ${access(method.path)}>>;`);
  const file = join(dir, "consumer.mts");
  writeFileSync(file, `${clientPrelude(entry, clientExport)}${lines.join("\n")}\n`);
  const slotsPath = join(dir, "slots.json");
  writeFileSync(slotsPath, JSON.stringify(methods.map((method, index) => ({ method: method.path.join("."), fn: `BenchF${index}`, params: `BenchP${index}`, result: `BenchR${index}`, count: method.count }))));
  const script = join(dir, "walk.mjs");
  writeFileSync(script, WALK_SCRIPT);
  const tsPath = join(repoRoot(), "node_modules", "typescript", "lib", "typescript.js");
  const run = await runProcess(process.execPath, [script, tsPath, file, slotsPath], { cwd: dir, timeoutMs: 300_000 });
  if (run.exit !== 0) return { error: `the type walk exited ${run.exit}: ${run.stderr.trim().split("\n").slice(-2).join(" ").slice(0, 300)}` };
  try {
    const parsed = JSON.parse(run.stdout) as { untyped: UntypedSlot[]; diagnostics: string[]; visited: number; unresolved: string[] };
    return { slots: parsed.untyped, diagnostics: parsed.diagnostics, visited: parsed.visited, unresolved: parsed.unresolved };
  } catch {
    return { error: "the type walk printed no JSON" };
  }
}
