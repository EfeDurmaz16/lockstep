// The TypeScript compile tier of the SDK judge (design PR 9 section 4.5, stage E1). Moved from
// the v1 docs-check ts-check.ts: every TS and JS example is typechecked
// against the SDK sources in one program, nothing runs, and only diagnostics on an SDK import, inside an SDK call,
// or on a field read or destructured from an SDK result are kept. Evidence class "compiled".
// Changes from the original: the fetch and axios reader moved to the lowering (stage D1 lowerSdkCalls returns
// wire calls), so it is not here; an import of a subpath the package's export map does not declare is
// unknown-sdk-import (the Vercel README case) instead of a skip; the issues become DocsIssues in sdkTsJudge.
import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import type * as TS from "typescript";
import { typescript } from "../../typescript-lazy.js";
import type { Evidence } from "../../findings/types.js";
import type { OperationKey } from "../../match/key.js";
import { docFieldPaths, isSuccess, type ArtifactClaim } from "../../triangulate/claims.js";
import type { DocBlock, SdkCall } from "../types.js";
import { nearestName } from "../names.js";
import { blockEvidence, outsideReason } from "./common.js";
import type { DocsIssue, Judge, JudgeInput, Observation } from "./types.js";

// The compiler through typescript-lazy (require), not `import ts from "typescript"`: an ES module that imports
// the compiler makes Node scan its 9 MB source for export names first, about 30 ms of every docs-check with a
// TypeScript SDK. The namespace below names the compiler's types this file uses.
const ts = typescript();
declare namespace ts {
  export type BindingElement = TS.BindingElement;
  export type BindingName = TS.BindingName;
  export type CallExpression = TS.CallExpression;
  export type CompilerOptions = TS.CompilerOptions;
  export type Diagnostic = TS.Diagnostic;
  export type DiagnosticMessageChain = TS.DiagnosticMessageChain;
  export type Expression = TS.Expression;
  export type Identifier = TS.Identifier;
  export type ImportDeclaration = TS.ImportDeclaration;
  export type JsxEmit = TS.JsxEmit;
  export type ModuleKind = TS.ModuleKind;
  export type ModuleResolutionKind = TS.ModuleResolutionKind;
  export type NamespaceImport = TS.NamespaceImport;
  export type NewExpression = TS.NewExpression;
  export type Node = TS.Node;
  export type ObjectBindingPattern = TS.ObjectBindingPattern;
  export type PropertyAccessExpression = TS.PropertyAccessExpression;
  export type ScriptKind = TS.ScriptKind;
  export type ScriptTarget = TS.ScriptTarget;
  export type SourceFile = TS.SourceFile;
  export type StringLiteral = TS.StringLiteral;
  export type Type = TS.Type;
  export type TypeChecker = TS.TypeChecker;
  export type TypeFlags = TS.TypeFlags;
  export type TypeReference = TS.TypeReference;
  export type VariableDeclaration = TS.VariableDeclaration;
}

/** The kinds this check reports (v1 names, plus unknown-sdk-import). */
export type TsIssueKind =
  | "unknown-sdk-method"
  | "unknown-sdk-argument"
  | "missing-sdk-argument"
  | "invalid-sdk-value"
  | "unknown-response-field"
  | "unknown-sdk-import";
type FindingKind = TsIssueKind;

/** A replacement inside the example's code. */
export interface TextEdit {
  start: number;
  end: number;
  text: string;
}

/** One problem in one example, before it is pinned to a block. */
export interface CallIssue {
  kind: TsIssueKind;
  severity: "error" | "warning";
  message: string;
  /** Offset inside the example's code. */
  offset?: number;
  /** 0-based line inside the example. */
  line: number;
  found?: string;
  expected?: string;
  edits?: TextEdit[];
}

/** A TypeScript or JavaScript SDK on disk: its package name and the file `import "name"` resolves to. */
export interface TsSdk {
  name: string;
  dir: string;
  entry: string;
  /** The keys of package.json `exports` when it is a subpath map ("." , "./server", "./*"); absent when there is none. */
  exports?: string[];
  /** The package.json `exports` subpath map itself, so a pattern's targets can be checked on disk. */
  exportMap?: Record<string, unknown>;
}

/** The subpath keys of a package.json `exports` field, or undefined when it does not declare subpaths. */
function exportKeys(pkg: Record<string, unknown>): string[] | undefined {
  const field = pkg.exports;
  if (!field || typeof field !== "object" || Array.isArray(field)) return undefined;
  const keys = Object.keys(field);
  return keys.length && keys.every((key) => key.startsWith(".")) ? keys : undefined;
}

/**
 * Whether `import "<name>/<subpath>"` resolves through the export map: an exact key or a "./x/*" pattern.
 * Undefined when the package has no subpath map (then the files decide, as before).
 */
export function subpathExported(sdk: TsSdk, specifier: string): boolean | undefined {
  if (!sdk.exports || !specifier.startsWith(`${sdk.name}/`)) return undefined;
  const wanted = `./${specifier.slice(sdk.name.length + 1)}`;
  const matches = sdk.exports.flatMap((key): Array<{ key: string; fill?: string }> => {
    if (key === wanted) return [{ key }];
    const star = key.indexOf("*");
    if (star === -1 || !wanted.startsWith(key.slice(0, star)) || !wanted.endsWith(key.slice(star + 1)) || wanted.length < key.length - 1) return [];
    return [{ key, fill: wanted.slice(star, wanted.length - (key.length - star - 1)) }];
  });
  if (!matches.length) return false;
  // A pattern key matches by text, but Node then loads its target file: "./*.js" with "models/x.js.js" points at
  // src/models/x.js.ts, which does not exist (ERR_MODULE_NOT_FOUND). A match counts when one of its targets exists.
  if (!sdk.exportMap) return true;
  return matches.some(({ key, fill }) => exportTargets(sdk.exportMap![key]).some((target) => existsSync(join(sdk.dir, fill === undefined ? target : target.replace(/\*/g, fill)))));
}

/** The file targets of one export map entry: a string, or the string leaves of a condition object. */
function exportTargets(value: unknown): string[] {
  if (typeof value === "string") return [value];
  if (Array.isArray(value)) return value.flatMap(exportTargets);
  if (value && typeof value === "object") return Object.values(value as Record<string, unknown>).flatMap(exportTargets);
  return [];
}

function packageEntryCandidates(dir: string, pkg: Record<string, unknown>): string[] {
  const out: string[] = [];
  const push = (value: unknown) => {
    if (typeof value === "string") out.push(join(dir, value));
  };
  push(pkg.types);
  push(pkg.typings);
  const exportsField = pkg.exports as Record<string, unknown> | string | undefined;
  const dot = typeof exportsField === "object" && exportsField ? (exportsField["."] ?? exportsField) : exportsField;
  if (typeof dot === "string") push(dot);
  else if (dot && typeof dot === "object") {
    const record = dot as Record<string, unknown>;
    push(record.types);
    for (const key of ["import", "require", "default"]) {
      const branch = record[key];
      if (typeof branch === "string") push(branch);
      else if (branch && typeof branch === "object") push((branch as Record<string, unknown>).types);
    }
  }
  push(pkg.module);
  push(pkg.main);
  return out;
}

/** Find the package name and entry file of a TS or JS SDK folder (a source checkout, an unpacked npm package, or a Lockstep kit). */
export function resolveTsSdk(path: string, nameOverride?: string): TsSdk {
  const dir = resolve(path);
  if (existsSync(dir) && statSync(dir).isFile()) {
    return { name: nameOverride ?? dir.replace(/^.*\//, "").replace(/\.(d\.)?[cm]?[jt]s$/, ""), dir: dirname(dir), entry: dir };
  }
  const pkgPath = join(dir, "package.json");
  const pkg = existsSync(pkgPath) ? (JSON.parse(readFileSync(pkgPath, "utf8")) as Record<string, unknown>) : {};
  const name = nameOverride ?? (typeof pkg.name === "string" ? pkg.name : dir.replace(/^.*\//, ""));
  const fallbacks = ["src/index.ts", "index.ts", "sdk.ts", "src/index.mts", "lib/index.ts", "index.d.ts", "dist/index.d.ts", "src/index.js", "index.js", "lib/index.js"].map((file) => join(dir, file));
  const entry = [...packageEntryCandidates(dir, pkg), ...fallbacks].find((file) => existsSync(file) && statSync(file).isFile());
  if (!entry) throw new Error(`no TypeScript or JavaScript entry found in ${path}; pass a file or a folder with package.json types, src/index.ts, or sdk.ts`);
  const exports = exportKeys(pkg);
  return { name, dir, entry, ...(exports ? { exports, exportMap: pkg.exports as Record<string, unknown> } : {}) };
}

export interface TsExampleInput {
  id: string;
  code: string;
  language: "typescript" | "javascript";
  /** Response field paths (dotted, arrays looked through) to look up on the type the example's one SDK call returns. */
  probeFields?: readonly string[];
}

export interface TsExampleOutcome {
  sdk?: string;
  sdkCalls: number;
  issues: CallIssue[];
  skipped?: string;
  imported: string[];
  /** For each probed field: whether the SDK's declared result type has it. A field the type cannot decide is left out. */
  responseFields?: Record<string, boolean>;
}

const SDK_CODES = new Set([2305, 2724, 2339, 2551, 2353, 2561, 2345, 2322, 2741, 2739, 2740, 2554, 2555, 2349, 2351, 2769, 2559]);

function stripWrappers(node: ts.Expression): ts.Expression {
  let current = node;
  for (;;) {
    if (ts.isAwaitExpression(current) || ts.isParenthesizedExpression(current) || ts.isAsExpression(current) || ts.isNonNullExpression(current) || ts.isSatisfiesExpression(current)) {
      current = current.expression;
      continue;
    }
    return current;
  }
}

/** The identifier an expression chain starts from: `resend` in `new Resend().emails.send()`, `Resend` in `new Resend()`. */
function rootIdentifier(node: ts.Expression): ts.Identifier | undefined {
  let current: ts.Expression = stripWrappers(node);
  for (;;) {
    if (ts.isIdentifier(current)) return current;
    if (ts.isPropertyAccessExpression(current) || ts.isElementAccessExpression(current)) current = stripWrappers(current.expression);
    else if (ts.isCallExpression(current) || ts.isNewExpression(current)) current = stripWrappers(current.expression);
    else return undefined;
  }
}

function requireTarget(node: ts.Expression | undefined): string | undefined {
  if (!node) return undefined;
  let current = stripWrappers(node);
  while (ts.isCallExpression(current) && !(ts.isIdentifier(current.expression) && current.expression.text === "require")) current = stripWrappers(current.expression);
  if (ts.isCallExpression(current) && ts.isIdentifier(current.expression) && current.expression.text === "require") {
    const arg = current.arguments[0];
    if (arg && ts.isStringLiteralLike(arg)) return arg.text;
  }
  return undefined;
}

function bindingNames(name: ts.BindingName): string[] {
  if (ts.isIdentifier(name)) return [name.text];
  const out: string[] = [];
  for (const element of name.elements) {
    if (ts.isOmittedExpression(element)) continue;
    out.push(...bindingNames(element.name));
  }
  return out;
}

interface Bindings {
  sdk: Set<string>;
  results: Set<string>;
  imported: string[];
  sdkName?: string;
  importSpecifiers: ts.Node[];
  /** `import ... from "sdk"` declarations. */
  importDecls: ts.ImportDeclaration[];
  /** `const { X } = require("sdk")` declarations. */
  requireDecls: ts.VariableDeclaration[];
}

function collectBindings(sf: ts.SourceFile, sdkNames: string[]): Bindings {
  const sdk = new Set<string>();
  const imported: string[] = [];
  const importSpecifiers: ts.Node[] = [];
  const importDecls: ts.ImportDeclaration[] = [];
  const requireDecls: ts.VariableDeclaration[] = [];
  let sdkName: string | undefined;
  const isSdk = (spec: string) => sdkNames.find((name) => spec === name || spec.startsWith(`${name}/`));
  const declarations: ts.VariableDeclaration[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      const spec = node.moduleSpecifier.text;
      imported.push(spec);
      const matched = isSdk(spec);
      if (matched) {
        sdkName = matched;
        importSpecifiers.push(node.moduleSpecifier);
        importDecls.push(node);
        const clause = node.importClause;
        if (clause?.name) sdk.add(clause.name.text);
        if (clause?.namedBindings && ts.isNamespaceImport(clause.namedBindings)) sdk.add(clause.namedBindings.name.text);
        if (clause?.namedBindings && ts.isNamedImports(clause.namedBindings)) for (const element of clause.namedBindings.elements) sdk.add(element.name.text);
      }
    }
    if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference) && ts.isStringLiteral(node.moduleReference.expression)) {
      const spec = node.moduleReference.expression.text;
      imported.push(spec);
      const matched = isSdk(spec);
      if (matched) {
        sdkName = matched;
        sdk.add(node.name.text);
      }
    }
    if (ts.isVariableDeclaration(node)) {
      declarations.push(node);
      const spec = requireTarget(node.initializer);
      if (spec) {
        imported.push(spec);
        const matched = isSdk(spec);
        if (matched) {
          sdkName = matched;
          requireDecls.push(node);
          for (const name of bindingNames(node.name)) sdk.add(name);
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  const results = new Set<string>();
  let changed = true;
  while (changed) {
    changed = false;
    for (const declaration of declarations) {
      if (!declaration.initializer) continue;
      const init = stripWrappers(declaration.initializer);
      const root = rootIdentifier(init);
      if (!root || !sdk.has(root.text)) continue;
      const isCall = ts.isCallExpression(init) && !ts.isNewExpression(init) && ts.isPropertyAccessExpression(init.expression);
      for (const name of bindingNames(declaration.name)) {
        if (isCall && declaration.initializer && ts.isAwaitExpression(declaration.initializer)) {
          if (!results.has(name)) {
            results.add(name);
            changed = true;
          }
          continue;
        }
        if (isCall && !ts.isAwaitExpression(declaration.initializer)) {
          // A sync call result may still be a client (factory) or a promise of a result.
          if (!sdk.has(name)) {
            sdk.add(name);
            changed = true;
          }
          continue;
        }
        if (!sdk.has(name)) {
          sdk.add(name);
          changed = true;
        }
      }
    }
  }
  return { sdk, results, imported, sdkName, importSpecifiers, importDecls, requireDecls };
}

function nodeAt(sf: ts.SourceFile, position: number): ts.Node | undefined {
  let found: ts.Node | undefined;
  const visit = (node: ts.Node) => {
    if (position >= node.getStart(sf) && position < node.getEnd()) {
      found = node;
      ts.forEachChild(node, visit);
    }
  };
  visit(sf);
  return found;
}

function enclosingSdkCall(node: ts.Node, bindings: Bindings): { call: ts.CallExpression | ts.NewExpression; inCallee: boolean } | undefined {
  let child: ts.Node = node;
  let current: ts.Node | undefined = node.parent;
  while (current) {
    if (ts.isCallExpression(current) || ts.isNewExpression(current)) {
      const root = rootIdentifier(current.expression);
      if (root && bindings.sdk.has(root.text)) {
        const inCallee = child === current.expression;
        return { call: current, inCallee };
      }
    }
    child = current;
    current = current.parent;
  }
  return undefined;
}

function resultAccess(node: ts.Node, bindings: Bindings): ts.PropertyAccessExpression | undefined {
  let current: ts.Node | undefined = node;
  while (current && !ts.isPropertyAccessExpression(current)) current = current.parent;
  if (!current || !ts.isPropertyAccessExpression(current)) return undefined;
  const root = rootIdentifier(current);
  return root && bindings.results.has(root.text) ? current : undefined;
}

/**
 * A name destructured from an SDK value: `const { data, eror } = await resend.emails.send()`,
 * `const { has_more } = page` where `page` holds an SDK result, or `const { emails } = resend`.
 * Returns the binding element and what kind of drift a missing name there is.
 */
function destructuredField(node: ts.Node, bindings: Bindings): { element: ts.BindingElement; kind: FindingKind } | undefined {
  if (!ts.isIdentifier(node) || !ts.isBindingElement(node.parent)) return undefined;
  const element = node.parent;
  if (element.propertyName ? element.propertyName !== node : element.name !== node) return undefined;
  let pattern: ts.Node = element.parent;
  while (ts.isObjectBindingPattern(pattern) && ts.isBindingElement(pattern.parent)) pattern = pattern.parent.parent;
  if (!ts.isObjectBindingPattern(pattern) || !ts.isVariableDeclaration(pattern.parent) || !pattern.parent.initializer) return undefined;
  if (requireTarget(pattern.parent.initializer)) return undefined;
  const init = stripWrappers(pattern.parent.initializer);
  const root = rootIdentifier(init);
  if (!root) return undefined;
  if (bindings.results.has(root.text)) return { element, kind: "unknown-response-field" };
  if (!bindings.sdk.has(root.text)) return undefined;
  const isCall = ts.isCallExpression(init) && ts.isPropertyAccessExpression(init.expression);
  return { element, kind: isCall ? "unknown-response-field" : "unknown-sdk-method" };
}

/** Diagnostic codes TypeScript gives an import of a name the module does not export. */
const IMPORT_CODES = new Set([2305, 2724, 2613, 2614, 1192, 2459, 2460]);

function within(node: ts.Node, sf: ts.SourceFile, position: number): boolean {
  return position >= node.getStart(sf) && position < node.getEnd();
}

/** Every identifier in the file that names the same symbol as `name`, so a renamed import is renamed where it is used too. */
function renameEverywhere(sf: ts.SourceFile, checker: ts.TypeChecker, name: ts.Identifier, to: string): TextEdit[] {
  const symbol = checker.getSymbolAtLocation(name);
  const edits: TextEdit[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isIdentifier(node) && node.text === name.text && (node === name || (symbol && checker.getSymbolAtLocation(node) === symbol))) {
      edits.push({ start: node.getStart(sf), end: node.getEnd(), text: to });
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return edits;
}

/**
 * Imports of names the SDK does not export. These make the client `any`, so
 * without this pass the block would be skipped and a renamed SDK class would
 * exit 0. Each one is an unknown-sdk-method with the export it most likely meant.
 */
function importIssues(sf: ts.SourceFile, checker: ts.TypeChecker, diagnostics: readonly ts.Diagnostic[], bindings: Bindings): { issues: CallIssue[]; positions: Set<number> } {
  const issues: CallIssue[] = [];
  const positions = new Set<number>();
  const reported = new Set<number>();
  const exportsOf = (decl: ts.ImportDeclaration): string[] => {
    const moduleSymbol = checker.getSymbolAtLocation(decl.moduleSpecifier);
    return moduleSymbol ? checker.getExportsOfModule(moduleSymbol).map((symbol) => symbol.getName()).filter((name) => name !== "default") : [];
  };
  for (const diagnostic of diagnostics) {
    if (diagnostic.start === undefined) continue;
    const start = diagnostic.start;
    const text = flatten(diagnostic.messageText);
    const at = nodeAt(sf, start);
    // `import Parcel from "sdk"` when the SDK has no default export: with synthetic defaults TypeScript
    // types `Parcel` as the module namespace and only complains where it is constructed or called.
    if ((diagnostic.code === 2351 || diagnostic.code === 2349) && at && ts.isIdentifier(at)) {
      const decl = bindings.importDecls.find((item) => item.importClause?.name?.text === at.text || (item.importClause?.namedBindings && ts.isNamespaceImport(item.importClause.namedBindings) && item.importClause.namedBindings.name.text === at.text));
      if (!decl) continue;
      positions.add(start);
      const clause = decl.importClause!;
      const local = clause.name?.text === at.text ? clause.name : (clause.namedBindings as ts.NamespaceImport).name;
      const exports = exportsOf(decl);
      const named = exports.includes(local.text) ? local.text : nearestName(local.text, exports);
      const expected = named ? (named === local.text ? `{ ${named} }` : `{ ${named} as ${local.text} }`) : undefined;
      const position = local.getStart(sf);
      if (reported.has(position)) continue;
      reported.add(position);
      const replace = local === clause.name ? (clause.namedBindings ? undefined : clause.name) : clause.namedBindings;
      issues.push({
        kind: "unknown-sdk-method",
        severity: "error",
        message: `${bindings.sdkName}: ${local === clause.name ? "has no default export" : "the namespace import is not constructable or callable"}; import the named export${expected ? ` ${expected}` : ""}`,
        offset: position,
        line: lineOf(sf, position),
        found: local === clause.name ? "default" : `* as ${local.text}`,
        expected,
        edits: expected && replace ? [{ start: replace.getStart(sf), end: replace.getEnd(), text: expected }] : undefined,
      });
      continue;
    }
    const decl = bindings.importDecls.find((item) => within(item, sf, start));
    const requireDecl = !decl ? bindings.requireDecls.find((item) => within(item.name, sf, start)) : undefined;
    if (decl ? !IMPORT_CODES.has(diagnostic.code) : !(requireDecl && (IMPORT_CODES.has(diagnostic.code) || diagnostic.code === 2339 || diagnostic.code === 2551))) continue;
    const node = at;
    if (!node || !ts.isIdentifier(node)) continue;
    const exports = decl ? exportsOf(decl) : propertyNamesOf(checker, checker.getTypeAtLocation(requireDecl!.initializer!));
    const isDefault = Boolean(decl?.importClause?.name === node) && (diagnostic.code === 1192 || diagnostic.code === 2613);
    const didYouMean = /Did you mean '([\w$]+)'\?/.exec(text)?.[1];
    let edits: TextEdit[] | undefined;
    let expected: string | undefined;
    if (isDefault) {
      const named = exports.includes(node.text) ? node.text : nearestName(node.text, exports);
      if (named) {
        expected = named === node.text ? `{ ${named} }` : `{ ${named} as ${node.text} }`;
        if (!decl!.importClause!.namedBindings) edits = [{ start: node.getStart(sf), end: node.getEnd(), text: expected }];
      }
    } else {
      expected = didYouMean && exports.includes(didYouMean) ? didYouMean : nearestName(node.text, exports);
      const specifier = node.parent;
      const local = ts.isImportSpecifier(specifier) && specifier.propertyName === node ? undefined : ts.isBindingElement(specifier) && specifier.propertyName === node ? undefined : node;
      if (expected) edits = local ? renameEverywhere(sf, checker, local, expected) : [{ start: node.getStart(sf), end: node.getEnd(), text: expected }];
    }
    positions.add(start);
    if (reported.has(start)) continue;
    reported.add(start);
    issues.push({
      kind: "unknown-sdk-method",
      severity: "error",
      message: `${bindings.sdkName}: ${text.split("\n").slice(0, 3).join(" ")}`,
      offset: start,
      line: lineOf(sf, start),
      found: isDefault ? "default" : node.text,
      expected,
      edits,
    });
  }
  return { issues, positions };
}

function flatten(message: string | ts.DiagnosticMessageChain): string {
  return ts.flattenDiagnosticMessageText(message, "\n");
}

function classify(code: number, text: string, inCallee: boolean): FindingKind {
  if (code === 2305 || code === 2724 || code === 2349 || code === 2351) return "unknown-sdk-method";
  if ((code === 2339 || code === 2551) && inCallee) return "unknown-sdk-method";
  if (code === 2353 || code === 2561 || code === 2559) return "unknown-sdk-argument";
  if (code === 2741 || code === 2739 || code === 2740) return "missing-sdk-argument";
  if (code === 2554 || code === 2555) return /but got 0\b|Expected (at least )?(\d+) arguments, but got (\d+)/.test(text) && Number(/but got (\d+)/.exec(text)?.[1]) < Number(/Expected (?:at least )?(\d+)/.exec(text)?.[1]) ? "missing-sdk-argument" : "unknown-sdk-argument";
  if (/is missing in type|missing the following properties/.test(text)) return "missing-sdk-argument";
  if (/may only specify known properties|does not exist in type/.test(text)) return "unknown-sdk-argument";
  if (code === 2339 || code === 2551) return "unknown-sdk-argument";
  return "invalid-sdk-value";
}

function propertyNamesOf(checker: ts.TypeChecker, type: ts.Type | undefined): string[] {
  if (!type) return [];
  const apparent = checker.getApparentType(type);
  const types = apparent.isUnion() ? apparent.types : [apparent];
  const out = new Set<string>();
  for (const member of types) for (const symbol of checker.getPropertiesOfType(member)) out.add(symbol.getName());
  return [...out].filter((name) => !name.startsWith("_") && !name.startsWith("#"));
}

function sampleFor(checker: ts.TypeChecker, objectType: ts.Type | undefined, name: string): string {
  const symbol = objectType ? checker.getPropertyOfType(checker.getApparentType(objectType), name) : undefined;
  const type = symbol?.valueDeclaration ? checker.getTypeOfSymbolAtLocation(symbol, symbol.valueDeclaration) : undefined;
  if (type) {
    const nonNull = checker.getNonNullableType(type);
    const members = nonNull.isUnion() ? nonNull.types : [nonNull];
    const literal = members.find((member) => member.isStringLiteral());
    if (literal && literal.isStringLiteral()) return JSON.stringify(literal.value);
    if (members.every((member) => member.flags & ts.TypeFlags.NumberLike)) return "1";
    if (members.every((member) => member.flags & ts.TypeFlags.BooleanLike)) return "true";
    if (members.some((member) => checker.isArrayType(member))) return "[]";
  }
  return `'<${name}>'`;
}

function editsFor(
  kind: FindingKind,
  text: string,
  node: ts.Node,
  sf: ts.SourceFile,
  checker: ts.TypeChecker,
): { edits?: TextEdit[]; expected?: string } {
  const didYouMean = /Did you mean (?:to write )?'([^']+)'\?/.exec(text)?.[1];
  const ident = ts.isIdentifier(node) || ts.isPrivateIdentifier(node) ? node : undefined;
  if (didYouMean && ident) return { edits: [{ start: ident.getStart(sf), end: ident.getEnd(), text: didYouMean }], expected: didYouMean };
  if (kind === "unknown-sdk-argument" && ident && ts.isPropertyAssignment(ident.parent) || (kind === "unknown-sdk-argument" && ident && ts.isShorthandPropertyAssignment(ident.parent))) {
    const literal = ident.parent.parent;
    if (ts.isObjectLiteralExpression(literal)) {
      const contextual = checker.getContextualType(literal);
      const present = new Set(literal.properties.map((property) => property.name?.getText(sf)));
      const suggestion = nearestName(ident.text, propertyNamesOf(checker, contextual).filter((name) => !present.has(name)));
      if (suggestion && ts.isPropertyAssignment(ident.parent)) return { edits: [{ start: ident.getStart(sf), end: ident.getEnd(), text: suggestion }], expected: suggestion };
      return { expected: suggestion };
    }
  }
  if (kind === "unknown-sdk-method" && ident && ts.isPropertyAccessExpression(ident.parent)) {
    const owner = checker.getTypeAtLocation(ident.parent.expression);
    const suggestion = nearestName(ident.text, propertyNamesOf(checker, owner));
    if (suggestion) return { edits: [{ start: ident.getStart(sf), end: ident.getEnd(), text: suggestion }], expected: suggestion };
  }
  if (kind === "missing-sdk-argument") {
    const missing = [...text.matchAll(/Property '([^']+)' is missing in type/g)].map((match) => match[1]!);
    const listed = /missing the following properties from type '[^']+': ([^\n.]+)/.exec(text)?.[1]?.split(/,\s*/).map((name) => name.trim()).filter((name) => /^[\w$]+$/.test(name)) ?? [];
    const names = [...new Set([...missing, ...listed])];
    let literal: ts.Node | undefined = node;
    while (literal && !ts.isObjectLiteralExpression(literal) && !ts.isCallExpression(literal)) literal = literal.parent;
    if (literal && ts.isObjectLiteralExpression(literal) && names.length) {
      const contextual = checker.getContextualType(literal);
      const open = literal.getStart(sf) + 1;
      const multiline = /^\{\s*\n/.test(literal.getText(sf));
      const indent = multiline ? (/\n(\s*)/.exec(literal.getText(sf))?.[1] ?? "  ") : "";
      const pairs = names.map((name) => `${name}: ${sampleFor(checker, contextual, name)}`);
      const text = multiline ? pairs.map((pair) => `\n${indent}${pair},`).join("") : ` ${pairs.join(", ")},`;
      return { edits: [{ start: open, end: open, text }], expected: names.join(", ") };
    }
    return { expected: names.join(", ") || undefined };
  }
  return {};
}

/**
 * The fix for a destructured name the result lacks. `{ state: current }` becomes
 * `{ status: current }`; a shorthand `{ hasMore }` becomes `{ has_more: hasMore }`
 * so the local name the rest of the example uses stays the same.
 */
function destructureEdits(text: string, ident: ts.Identifier, element: ts.BindingElement, sf: ts.SourceFile, checker: ts.TypeChecker): { edits?: TextEdit[]; expected?: string } {
  const pattern = element.parent as ts.ObjectBindingPattern;
  const taken = new Set(pattern.elements.map((item) => (item.propertyName ?? item.name).getText(sf)));
  const fromTs = /Did you mean '([^']+)'\?/.exec(text)?.[1];
  const suggestion = fromTs ?? nearestName(ident.text, propertyNamesOf(checker, checker.getTypeAtLocation(pattern)).filter((name) => !taken.has(name)));
  if (!suggestion) return {};
  const replacement = element.propertyName ? suggestion : `${/^[A-Za-z_$][\w$]*$/.test(suggestion) ? suggestion : JSON.stringify(suggestion)}: ${ident.text}`;
  return { edits: [{ start: ident.getStart(sf), end: ident.getEnd(), text: replacement }], expected: suggestion };
}

/** `JSON.stringify({...})`, a JSON string literal, or a const holding an object literal. */
function lineOf(sf: ts.SourceFile, position: number): number {
  return sf.getLineAndCharacterOfPosition(position).line;
}

function hasJsx(code: string): boolean {
  return /<[A-Z][\w.]*(\s[^<>]*)?\/?>/.test(code);
}

const VIRTUAL_ROOT = "/__lockstep_docs__";

/**
 * Typecheck every TS and JS example against the SDK sources in one program.
 * Only diagnostics on an SDK import, inside an SDK call, or on a field read or
 * destructured from an SDK result are kept, so a snippet's unrelated loose ends
 * (an undeclared `req`, a JSX component) never count as drift.
 */
export function checkScriptExamples(inputs: TsExampleInput[], sdks: TsSdk[]): Map<string, TsExampleOutcome> {
  const out = new Map<string, TsExampleOutcome>();
  const sdkNames = sdks.map((sdk) => sdk.name);
  const files = new Map<string, { input: TsExampleInput; text: string }>();
  const parsed = new Map<string, { sf: ts.SourceFile; bindings: Bindings }>();
  inputs.forEach((input, i) => {
    const jsx = hasJsx(input.code);
    const ext = input.language === "typescript" ? (jsx ? ".tsx" : ".ts") : jsx ? ".jsx" : ".js";
    const fileName = `${VIRTUAL_ROOT}/example_${i}${ext}`;
    const text = `${input.code}\nexport {};\n`;
    const kind = ext === ".tsx" ? ts.ScriptKind.TSX : ext === ".ts" ? ts.ScriptKind.TS : ext === ".jsx" ? ts.ScriptKind.JSX : ts.ScriptKind.JS;
    const sf = ts.createSourceFile(fileName, text, ts.ScriptTarget.ES2022, true, kind);
    const bindings = collectBindings(sf, sdkNames);
    parsed.set(input.id, { sf, bindings });
    const syntax = (sf as unknown as { parseDiagnostics?: ts.Diagnostic[] }).parseDiagnostics ?? [];
    const outcome: TsExampleOutcome = { sdk: bindings.sdkName, sdkCalls: 0, issues: [], imported: bindings.imported };
    if (syntax.length) outcome.skipped = "fragment does not parse as a script";
    out.set(input.id, outcome);
    if (bindings.sdkName && !outcome.skipped) files.set(fileName, { input, text });
  });
  if (!files.size) return out;

  const paths: Record<string, string[]> = {};
  for (const sdk of sdks) {
    paths[sdk.name] = [sdk.entry];
    paths[`${sdk.name}/*`] = [`${sdk.dir}/*`, `${sdk.dir}/src/*`];
  }
  const options: ts.CompilerOptions = {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    strict: true,
    noEmit: true,
    skipLibCheck: true,
    allowJs: true,
    checkJs: true,
    jsx: ts.JsxEmit.Preserve,
    esModuleInterop: true,
    allowSyntheticDefaultImports: true,
    resolveJsonModule: true,
    types: [],
    lib: ["lib.es2022.d.ts", "lib.dom.d.ts"],
    baseUrl: "/",
    paths,
  };
  const host = ts.createCompilerHost(options, true);
  const baseGetSourceFile = host.getSourceFile.bind(host);
  host.getSourceFile = (fileName, languageVersion, onError, shouldCreate) => {
    const virtual = files.get(fileName);
    if (virtual) {
      const ext = fileName.slice(fileName.lastIndexOf("."));
      const kind = ext === ".tsx" ? ts.ScriptKind.TSX : ext === ".ts" ? ts.ScriptKind.TS : ext === ".jsx" ? ts.ScriptKind.JSX : ts.ScriptKind.JS;
      return ts.createSourceFile(fileName, virtual.text, languageVersion, true, kind);
    }
    return baseGetSourceFile(fileName, languageVersion, onError, shouldCreate);
  };
  const baseFileExists = host.fileExists.bind(host);
  host.fileExists = (fileName) => files.has(fileName) || baseFileExists(fileName);
  const baseReadFile = host.readFile.bind(host);
  host.readFile = (fileName) => files.get(fileName)?.text ?? baseReadFile(fileName);
  const program = ts.createProgram({ rootNames: [...files.keys()], options, host });
  const checker = program.getTypeChecker();

  for (const [fileName, { input }] of files) {
    const sf = program.getSourceFile(fileName);
    const outcome = out.get(input.id)!;
    if (!sf) {
      outcome.skipped = "example could not be loaded";
      continue;
    }
    const bindings = collectBindings(sf, sdkNames);
    const diagnostics = program.getSemanticDiagnostics(sf);
    const sdkOf = (spec: string) => sdks.find((sdk) => spec === sdk.name || spec.startsWith(`${sdk.name}/`));
    const notExported = bindings.importSpecifiers.filter((node): node is ts.StringLiteral => ts.isStringLiteral(node) && (() => {
      const sdk = sdkOf(node.text);
      return sdk !== undefined && subpathExported(sdk, node.text) === false;
    })());
    if (notExported.length) {
      for (const node of notExported) {
        const sdk = sdkOf(node.text)!;
        const subpaths = (sdk.exports ?? []).filter((key) => key !== "." && !key.includes("*")).map((key) => `${sdk.name}/${key.slice(2)}`);
        // A doubled extension (x.js.js) is the usual slip: the single form is suggested when it resolves.
        const single = node.text.replace(/(\.[cm]?js)+$/, "$1");
        const expected = single !== node.text && subpathExported(sdk, single) ? single : (nearestName(node.text, [sdk.name, ...subpaths]) ?? sdk.name);
        const start = node.getStart(sf) + 1;
        outcome.issues.push({
          kind: "unknown-sdk-import",
          severity: "error",
          message: `${sdk.name} does not export ${node.text}; its package exports ${(sdk.exports ?? []).slice(0, 8).join(", ")}`,
          offset: start,
          line: lineOf(sf, start),
          found: node.text,
          expected,
          edits: [{ start, end: start + node.text.length, text: expected }],
        });
      }
      outcome.sdkCalls = Math.max(outcome.sdkCalls, 1);
      continue;
    }
    const unresolved = diagnostics.find((diagnostic) => (diagnostic.code === 2307 || diagnostic.code === 2792) && bindings.importSpecifiers.some((node) => diagnostic.start !== undefined && diagnostic.start >= node.getStart(sf) && diagnostic.start < node.getEnd()));
    if (unresolved) {
      outcome.skipped = `SDK module ${bindings.sdkName} did not resolve from the --sdk folder`;
      continue;
    }
    let sdkCalls = 0;
    let anyRoot = false;
    const countCalls = (node: ts.Node): void => {
      if ((ts.isCallExpression(node) || ts.isNewExpression(node))) {
        const root = rootIdentifier(node.expression);
        if (root && bindings.sdk.has(root.text)) {
          sdkCalls += 1;
          const type = checker.getTypeAtLocation(root);
          if (type.flags & ts.TypeFlags.Any) anyRoot = true;
        }
      }
      ts.forEachChild(node, countCalls);
    };
    countCalls(sf);
    outcome.sdkCalls = sdkCalls;
    // A name the SDK does not export makes the client `any`: report the import before any skip below.
    const imports = importIssues(sf, checker, diagnostics, bindings);
    outcome.issues.push(...imports.issues);
    if (imports.issues.length) outcome.sdkCalls = Math.max(sdkCalls, 1);
    if (!sdkCalls) {
      if (!imports.issues.length) outcome.skipped = `imports ${bindings.sdkName} but calls nothing on it`;
      continue;
    }
    if (anyRoot) {
      if (!imports.issues.length) outcome.skipped = `the ${bindings.sdkName} client type resolved to any, so its calls cannot be checked`;
      continue;
    }
    if (input.probeFields?.length) {
      const fields = probeResponseFields(sf, checker, bindings, input.probeFields);
      if (fields) outcome.responseFields = fields;
    }
    for (const diagnostic of diagnostics) {
      if (!SDK_CODES.has(diagnostic.code) || diagnostic.start === undefined || imports.positions.has(diagnostic.start)) continue;
      const text = flatten(diagnostic.messageText);
      const node = nodeAt(sf, diagnostic.start);
      if (!node) continue;
      const sdkCall = enclosingSdkCall(node, bindings);
      const access = !sdkCall ? resultAccess(node, bindings) : undefined;
      const destructured = !sdkCall && !access && (diagnostic.code === 2339 || diagnostic.code === 2551) ? destructuredField(node, bindings) : undefined;
      if (!sdkCall && !access && !destructured) continue;
      if (access && !(diagnostic.code === 2339 || diagnostic.code === 2551)) continue;
      const kind: FindingKind = destructured ? destructured.kind : access ? "unknown-response-field" : classify(diagnostic.code, text, sdkCall!.inCallee);
      const { edits, expected } = destructured ? destructureEdits(text, node as ts.Identifier, destructured.element, sf, checker) : editsFor(kind, text, node, sf, checker);
      const found = ts.isIdentifier(node) ? node.text : undefined;
      outcome.issues.push({
        kind,
        severity: "error",
        message: `${bindings.sdkName}: ${text.split("\n").slice(0, 3).join(" ")}`,
        offset: diagnostic.start,
        line: lineOf(sf, diagnostic.start),
        found,
        expected,
        edits,
      });
    }
  }
  return out;
}

/* ------------------------------------------------------------------------------------------------------------
 * Response fields on the SDK's declared result type: the SDK's own voice on a documented response.
 * ---------------------------------------------------------------------------------------------------------- */

/** The SDK calls of an example that are method calls on a client (not the constructor). */
function clientCalls(sf: ts.SourceFile, bindings: Bindings): ts.CallExpression[] {
  const out: ts.CallExpression[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
      const root = rootIdentifier(node.expression);
      if (root && bindings.sdk.has(root.text)) out.push(node);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  // A chained call (resend.emails.list().then(...)) counts once, as the SDK method: a call whose callee holds
  // another SDK call is the chain on its result, not a call into the API.
  return out.filter((call) => !out.some((other) => other !== call && other.pos >= call.expression.pos && other.end <= call.expression.end));
}

type Lookup = { kind: "type"; types: ts.Type[] } | { kind: "absent" } | { kind: "open" };

/** A type with null, undefined and arrays looked through; the members of a union kept. */
function members(checker: ts.TypeChecker, type: ts.Type): ts.Type[] {
  const out: ts.Type[] = [];
  const add = (item: ts.Type, depth: number): void => {
    if (depth > 6) return;
    if (item.isUnion()) {
      for (const part of item.types) add(part, depth + 1);
      return;
    }
    if (item.flags & (ts.TypeFlags.Null | ts.TypeFlags.Undefined | ts.TypeFlags.Void | ts.TypeFlags.Never)) return;
    if (checker.isArrayType(item) || checker.isTupleType(item)) {
      for (const argument of checker.getTypeArguments(item as ts.TypeReference)) add(argument, depth + 1);
      return;
    }
    out.push(item);
  };
  add(type, 0);
  return out;
}

/**
 * One property on a type. It is there when any union member declares it; absent only when every member is a
 * closed object or intersection (no any, no unknown, no index signature, not a primitive) that lacks it;
 * otherwise open.
 */
function property(checker: ts.TypeChecker, types: readonly ts.Type[], name: string, at: ts.Node): Lookup {
  const parts = types.flatMap((type) => members(checker, type));
  if (!parts.length) return { kind: "open" };
  const found: ts.Type[] = [];
  let closed = true;
  for (const part of parts) {
    if (part.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown) || !(part.flags & (ts.TypeFlags.Object | ts.TypeFlags.Intersection))) {
      closed = false;
      continue;
    }
    if (part.getStringIndexType() || checker.getIndexInfosOfType(part).length) closed = false;
    const symbol = part.getProperty(name);
    if (symbol) found.push(checker.getTypeOfSymbolAtLocation(symbol, at));
  }
  if (found.length) return { kind: "type", types: found };
  return closed ? { kind: "absent" } : { kind: "open" };
}

function lookupPath(checker: ts.TypeChecker, types: readonly ts.Type[], path: readonly string[], at: ts.Node): boolean | undefined {
  let current = types;
  for (const name of path) {
    const hit = property(checker, current, name, at);
    if (hit.kind === "absent") return false;
    if (hit.kind === "open") return undefined;
    current = hit.types;
  }
  return true;
}

/**
 * Whether the type the example's one SDK call resolves to declares each response field. The documented sample is
 * the result itself, or its `data` when the SDK wraps results ({ data, error }): of the two, the one that declares
 * more of the sample's top-level names is read, once for the whole sample (a list sample's own `data` field must
 * not pick the wrapper). An example with more than one SDK call is not probed.
 */
function probeResponseFields(sf: ts.SourceFile, checker: ts.TypeChecker, bindings: Bindings, fields: readonly string[]): Record<string, boolean> | undefined {
  const calls = clientCalls(sf, bindings);
  if (calls.length !== 1) return undefined;
  const call = calls[0]!;
  const returned = checker.getTypeAtLocation(call);
  const result = [checker.getAwaitedType(returned) ?? returned];
  const data = property(checker, result, "data", call);
  const top = fields.filter((field) => !field.includes("."));
  const declared = (types: readonly ts.Type[]) => top.filter((name) => property(checker, types, name, call).kind === "type").length;
  const base = data.kind === "type" && declared(data.types) > declared(result) ? data.types : result;
  const out: Record<string, boolean> = {};
  for (const field of fields) {
    const value = lookupPath(checker, base, field.split("."), call);
    if (value !== undefined) out[field] = value;
  }
  return out;
}

/* ------------------------------------------------------------------------------------------------------------
 * The judge: TypeScript and JavaScript blocks against the TypeScript SDKs given with a local root.
 * ---------------------------------------------------------------------------------------------------------- */

function tsLanguage(block: DocBlock): "typescript" | "javascript" | undefined {
  if (block.language === "ts") return "typescript";
  if (block.language === "js") return "javascript";
  return undefined;
}

/** The TypeScript SDKs of the input that have a local root, each resolved once. */
function tsSdksOf(input: JudgeInput): Array<{ artifact: string; sdk: TsSdk }> {
  const out: Array<{ artifact: string; sdk: TsSdk }> = [];
  for (const entry of input.sdks) {
    if ((entry.language !== "ts" && entry.language !== "js") || !entry.root) continue;
    try {
      const name = entry.read?.model.package?.name;
      out.push({ artifact: entry.artifact, sdk: resolveTsSdk(entry.root, name) });
    } catch {
      // No entry file: the SDK cannot be compiled against; the static judge still reads its model.
    }
  }
  return out;
}

/**
 * The response fields to look up for a TypeScript block: the fields of the success samples of its group, when the
 * block's one SDK call resolves to the group's operation. The SDK's declared result type is then a voice of its own
 * on each field, so a field the docs and the SDK show and the spec lacks blames the spec (Resend scheduled_at).
 */
function probeOf(input: JudgeInput, block: DocBlock, names: readonly string[]): { operation: OperationKey; fields: string[] } | undefined {
  const calls = block.lowered.filter((item): item is SdkCall => item.kind === "sdk" && names.some((name) => item.package === name || item.package.startsWith(`${name}/`)));
  const operation = calls.length === 1 ? calls[0]!.resolved?.operation : undefined;
  if (!operation) return undefined;
  const group = input.model.groups.find((item) => item.operation === operation && item.requests.some((request) => request.id === block.id));
  if (!group) return undefined;
  const fields = new Set<string>();
  for (const response of group.responses) {
    for (const lowered of response.lowered) if (lowered.kind === "response" && isSuccess(lowered.status)) for (const name of docFieldPaths(lowered.value)) fields.add(name);
  }
  return fields.size ? { operation, fields: [...fields].sort() } : undefined;
}

/** The SDK's claims on the response fields it was asked about: there (true) or declared absent (false). */
function resultClaims(artifact: string, operation: OperationKey, fields: Readonly<Record<string, boolean>>, block: DocBlock): ArtifactClaim[] {
  const evidence: Evidence = { class: "compiled", source: artifact, excerpt: `the result type of the SDK call in ${block.anchor.page}${block.anchor.line !== undefined ? `:${block.anchor.line}` : ""}` };
  return Object.entries(fields).map(([name, value]) => ({ artifact: artifact as ArtifactClaim["artifact"], operation, aspect: "response-field", name, value, evidenceClass: "compiled", evidence, lineage: artifact }));
}

export const sdkTsJudge: Judge = {
  id: "sdk-ts",
  async run(input: JudgeInput): Promise<Observation> {
    const observation: Observation = { judge: "sdk-ts", judged: [], notJudged: [], issues: [], claims: [] };
    const sdks = tsSdksOf(input);
    if (!sdks.length) return observation;
    const names = sdks.map(({ sdk }) => sdk.name);
    const blocks = new Map<string, DocBlock>();
    const inputs: TsExampleInput[] = [];
    const probes = new Map<string, OperationKey>();
    for (const block of input.model.blocks) {
      const language = tsLanguage(block);
      if (!language) continue;
      const calls = block.lowered.some((item): item is SdkCall => item.kind === "sdk" && names.some((name) => item.package === name || item.package.startsWith(`${name}/`)));
      const imports = names.some((name) => block.code.includes(`"${name}`) || block.code.includes(`'${name}`));
      if (!calls && !imports) continue;
      const outside = outsideReason(block);
      if (outside) {
        observation.notJudged.push({ block: block.id, reason: outside });
        continue;
      }
      blocks.set(block.id, block);
      const probe = probeOf(input, block, names);
      inputs.push({ id: block.id, code: block.code, language, ...(probe ? { probeFields: probe.fields } : {}) });
      if (probe) probes.set(block.id, probe.operation);
    }
    if (!inputs.length) return observation;
    for (const [id, outcome] of checkScriptExamples(inputs, sdks.map(({ sdk }) => sdk))) {
      const block = blocks.get(id)!;
      if (!outcome.sdk) continue;
      if (outcome.skipped && !outcome.issues.length) {
        observation.notJudged.push({ block: id, reason: "sdk-not-runnable", detail: outcome.skipped });
        continue;
      }
      observation.judged.push(id);
      const artifact = sdks.find(({ sdk }) => sdk.name === outcome.sdk)?.artifact ?? `sdk:${outcome.sdk}`;
      const operation = probes.get(id);
      if (operation && outcome.responseFields) observation.claims.push(...resultClaims(artifact, operation, outcome.responseFields, block));
      for (const issue of outcome.issues) {
        const span = issue.offset !== undefined ? { start: issue.offset, end: issue.offset + (issue.found?.length ?? 1) } : undefined;
        const sdkEvidence: Evidence = { class: "compiled", source: artifact, excerpt: issue.message.slice(0, 240) };
        const edit = issue.edits?.length === 1 ? issue.edits[0] : undefined;
        const done: DocsIssue = {
          kind: issue.kind,
          blocks: [id],
          ...(issue.found !== undefined ? { found: issue.found } : {}),
          ...(issue.expected !== undefined ? { expected: issue.expected } : {}),
          evidence: [blockEvidence(block, "compiled", span), sdkEvidence],
          severity: issue.severity === "error" ? "high" : "medium",
          ...(edit ? { edit: { block: id, ...edit } } : {}),
        };
        observation.issues.push(done);
      }
    }
    return observation;
  },
};
