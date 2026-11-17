import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import ts from "typescript";
import type { CallIssue } from "./check-http.js";
import { nearestName } from "./spec.js";
import { parseBodyText, splitUrl, type HttpCall } from "./shell.js";
import type { FindingKind, TextEdit } from "./types.js";

/** A TypeScript or JavaScript SDK on disk: its package name and the file `import "name"` resolves to. */
export interface TsSdk {
  name: string;
  dir: string;
  entry: string;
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
  return { name, dir, entry };
}

export interface TsExampleInput {
  id: string;
  code: string;
  language: "typescript" | "javascript";
}

export interface TsExampleOutcome {
  sdk?: string;
  sdkCalls: number;
  httpCalls: HttpCall[];
  issues: CallIssue[];
  skipped?: string;
  imported: string[];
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
}

function collectBindings(sf: ts.SourceFile, sdkNames: string[]): Bindings {
  const sdk = new Set<string>();
  const imported: string[] = [];
  const importSpecifiers: ts.Node[] = [];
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
  return { sdk, results, imported, sdkName, importSpecifiers };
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

/** `JSON.stringify({...})`, a JSON string literal, or a const holding an object literal. */
function literalValue(node: ts.Expression, consts: Map<string, ts.Expression>, depth = 0): unknown {
  const expr = stripWrappers(node);
  if (depth > 12) return "<expr>";
  if (ts.isStringLiteralLike(expr)) return expr.text;
  if (ts.isNumericLiteral(expr)) return Number(expr.text);
  if (expr.kind === ts.SyntaxKind.TrueKeyword) return true;
  if (expr.kind === ts.SyntaxKind.FalseKeyword) return false;
  if (expr.kind === ts.SyntaxKind.NullKeyword) return null;
  if (ts.isPrefixUnaryExpression(expr) && expr.operator === ts.SyntaxKind.MinusToken && ts.isNumericLiteral(expr.operand)) return -Number(expr.operand.text);
  if (ts.isArrayLiteralExpression(expr)) return expr.elements.map((element) => (ts.isSpreadElement(element) ? "<expr>" : literalValue(element, consts, depth + 1)));
  if (ts.isObjectLiteralExpression(expr)) {
    const out: Record<string, unknown> = {};
    for (const property of expr.properties) {
      if (ts.isPropertyAssignment(property)) {
        const name = ts.isIdentifier(property.name) || ts.isStringLiteralLike(property.name) || ts.isNumericLiteral(property.name) ? property.name.text : undefined;
        if (name !== undefined) out[name] = literalValue(property.initializer, consts, depth + 1);
      } else if (ts.isShorthandPropertyAssignment(property)) {
        out[property.name.text] = consts.has(property.name.text) ? literalValue(consts.get(property.name.text)!, consts, depth + 1) : "<expr>";
      } else if (ts.isSpreadAssignment(property)) {
        return "<expr>";
      }
    }
    return out;
  }
  if (ts.isIdentifier(expr) && consts.has(expr.text)) return literalValue(consts.get(expr.text)!, consts, depth + 1);
  return "<expr>";
}

function urlText(node: ts.Expression, consts: Map<string, ts.Expression>, sf: ts.SourceFile, depth = 0): string | undefined {
  const expr = stripWrappers(node);
  if (ts.isStringLiteralLike(expr)) return expr.text;
  if (ts.isTemplateExpression(expr)) {
    let out = expr.head.text;
    for (const span of expr.templateSpans) {
      const inner = urlText(span.expression, consts, sf, depth + 1);
      out += (inner && depth < 4 ? inner : `{${span.expression.getText(sf).replace(/[^\w]/g, "_")}}`) + span.literal.text;
    }
    return out;
  }
  if (ts.isBinaryExpression(expr) && expr.operatorToken.kind === ts.SyntaxKind.PlusToken) {
    const left = urlText(expr.left, consts, sf, depth + 1) ?? `{${expr.left.getText(sf).replace(/[^\w]/g, "_")}}`;
    const right = urlText(expr.right, consts, sf, depth + 1) ?? `{${expr.right.getText(sf).replace(/[^\w]/g, "_")}}`;
    return left + right;
  }
  if (ts.isIdentifier(expr) && consts.has(expr.text) && depth < 4) return urlText(consts.get(expr.text)!, consts, sf, depth + 1);
  return undefined;
}

function objectProperty(object: ts.ObjectLiteralExpression, name: string): ts.Expression | undefined {
  for (const property of object.properties) {
    if (ts.isPropertyAssignment(property) && (ts.isIdentifier(property.name) || ts.isStringLiteralLike(property.name)) && property.name.text === name) return property.initializer;
    if (ts.isShorthandPropertyAssignment(property) && property.name.text === name) return property.name;
  }
  return undefined;
}

function headerPairs(node: ts.Expression | undefined, consts: Map<string, ts.Expression>): [string, string][] {
  if (!node) return [];
  const value = literalValue(node, consts);
  if (!value || typeof value !== "object" || Array.isArray(value)) return [];
  return Object.entries(value as Record<string, unknown>).map(([key, raw]) => [key, typeof raw === "string" ? raw : "<expr>"]);
}

function lineOf(sf: ts.SourceFile, position: number): number {
  return sf.getLineAndCharacterOfPosition(position).line;
}

function bodyFrom(node: ts.Expression | undefined, consts: Map<string, ts.Expression>, sf: ts.SourceFile): { body?: HttpCall["body"]; span?: { start: number; end: number; quote: "none" } } {
  if (!node) return {};
  let expr = stripWrappers(node);
  if (ts.isCallExpression(expr) && ts.isPropertyAccessExpression(expr.expression) && expr.expression.getText(sf) === "JSON.stringify" && expr.arguments[0]) {
    expr = stripWrappers(expr.arguments[0]);
  } else if (ts.isStringLiteralLike(expr)) {
    return { body: parseBodyText(expr.text), span: { start: expr.getStart(sf), end: expr.getEnd(), quote: "none" } };
  } else if (ts.isNewExpression(expr) && ts.isIdentifier(expr.expression) && expr.expression.text === "URLSearchParams" && expr.arguments?.[0]) {
    const value = literalValue(expr.arguments[0], consts);
    if (value && typeof value === "object") return { body: { kind: "form", fields: Object.entries(value as Record<string, unknown>).map(([k, v]) => [k, String(v)]) } };
    return {};
  }
  let target = expr;
  if (ts.isIdentifier(target) && consts.has(target.text)) target = stripWrappers(consts.get(target.text)!);
  const value = literalValue(expr, consts);
  if (value === "<expr>") return { body: { kind: "unparsed", text: expr.getText(sf), reason: "body is built at runtime" } };
  return { body: { kind: "json", value, text: expr.getText(sf) }, span: { start: target.getStart(sf), end: target.getEnd(), quote: "none" } };
}

const AXIOS_VERBS = new Set(["get", "post", "put", "patch", "delete", "head", "options", "request"]);

/** fetch() and axios calls in a TS or JS example, as HTTP requests. */
export function httpCallsInScript(sf: ts.SourceFile): HttpCall[] {
  const consts = new Map<string, ts.Expression>();
  const calls: HttpCall[] = [];
  const collect = (node: ts.Node): void => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) consts.set(node.name.text, node.initializer);
    ts.forEachChild(node, collect);
  };
  collect(sf);
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node)) {
      const callee = node.expression;
      const calleeText = callee.getText(sf);
      const isFetch = calleeText === "fetch" || calleeText === "globalThis.fetch" || calleeText === "window.fetch";
      const axiosVerb = ts.isPropertyAccessExpression(callee) && callee.expression.getText(sf) === "axios" && AXIOS_VERBS.has(callee.name.text) ? callee.name.text : calleeText === "axios" ? "request" : undefined;
      if (isFetch || axiosVerb) {
        let urlNode: ts.Expression | undefined;
        let init: ts.ObjectLiteralExpression | undefined;
        let method = isFetch ? "GET" : axiosVerb!.toUpperCase();
        let methodExplicit = !isFetch && axiosVerb !== "request";
        let methodNode: ts.Node | undefined;
        let bodyNode: ts.Expression | undefined;
        let paramsNode: ts.Expression | undefined;
        if (axiosVerb === "request") {
          const config = node.arguments[0] && stripWrappers(node.arguments[0]);
          if (config && ts.isObjectLiteralExpression(config)) init = config;
          urlNode = init ? objectProperty(init, "url") : undefined;
          bodyNode = init ? objectProperty(init, "data") : undefined;
          paramsNode = init ? objectProperty(init, "params") : undefined;
        } else {
          urlNode = node.arguments[0];
          const second = node.arguments[1] && stripWrappers(node.arguments[1]);
          const third = node.arguments[2] && stripWrappers(node.arguments[2]);
          if (isFetch) {
            if (second && ts.isObjectLiteralExpression(second)) init = second;
            bodyNode = init ? objectProperty(init, "body") : undefined;
          } else if (["post", "put", "patch"].includes(axiosVerb!)) {
            bodyNode = node.arguments[1];
            if (third && ts.isObjectLiteralExpression(third)) paramsNode = objectProperty(third, "params");
          } else if (second && ts.isObjectLiteralExpression(second)) {
            paramsNode = objectProperty(second, "params");
            bodyNode = objectProperty(second, "data");
          }
        }
        const methodExpr = init ? objectProperty(init, "method") : undefined;
        if (methodExpr && ts.isStringLiteralLike(stripWrappers(methodExpr))) {
          method = (stripWrappers(methodExpr) as ts.StringLiteralLike).text.toUpperCase();
          methodExplicit = true;
          methodNode = stripWrappers(methodExpr);
        }
        const url = urlNode ? urlText(urlNode, consts, sf) : undefined;
        if (url && urlNode) {
          const parts = splitUrl(url);
          if (paramsNode) {
            const params = literalValue(paramsNode, consts);
            if (params && typeof params === "object") for (const [key, value] of Object.entries(params as Record<string, unknown>)) parts.query.push([key, typeof value === "string" ? value : JSON.stringify(value)]);
          }
          const { body, span } = bodyFrom(bodyNode, consts, sf);
          const headers = headerPairs(init ? objectProperty(init, "headers") : undefined, consts);
          const contentType = headers.find(([key]) => key.toLowerCase() === "content-type")?.[1];
          const finalBody = body?.kind === "unparsed" && contentType && /json/.test(contentType) ? body : body;
          calls.push({
            via: isFetch ? "fetch" : "axios",
            method,
            methodExplicit,
            url,
            ...parts,
            headers,
            body: finalBody,
            line: lineOf(sf, node.getStart(sf)),
            spans: {
              method: methodNode ? { start: methodNode.getStart(sf), end: methodNode.getEnd(), quote: (methodNode.getText(sf).startsWith('"') ? "double" : "single") } : undefined,
              url: { start: stripWrappers(urlNode).getStart(sf), end: stripWrappers(urlNode).getEnd(), quote: "none" },
              body: span,
            },
          });
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return calls;
}

function hasJsx(code: string): boolean {
  return /<[A-Z][\w.]*(\s[^<>]*)?\/?>/.test(code);
}

const VIRTUAL_ROOT = "/__lockstep_docs__";

/**
 * Typecheck every TS and JS example against the SDK sources in one program.
 * Only diagnostics inside an SDK call (or on a field read from an SDK result)
 * are kept, so a snippet's unrelated loose ends (an undeclared `req`, a JSX
 * component) never count as drift.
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
    const httpCalls = httpCallsInScript(sf);
    const syntax = (sf as unknown as { parseDiagnostics?: ts.Diagnostic[] }).parseDiagnostics ?? [];
    const outcome: TsExampleOutcome = { sdk: bindings.sdkName, sdkCalls: 0, httpCalls, issues: [], imported: bindings.imported };
    if (syntax.length && !httpCalls.length) outcome.skipped = "fragment does not parse as a script";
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
    if (!sdkCalls) {
      if (!outcome.httpCalls.length) outcome.skipped = `imports ${bindings.sdkName} but calls nothing on it`;
      continue;
    }
    if (anyRoot) {
      outcome.skipped = `the ${bindings.sdkName} client type resolved to any, so its calls cannot be checked`;
      continue;
    }
    for (const diagnostic of diagnostics) {
      if (!SDK_CODES.has(diagnostic.code) || diagnostic.start === undefined) continue;
      const text = flatten(diagnostic.messageText);
      const node = nodeAt(sf, diagnostic.start);
      if (!node) continue;
      const inImport = bindings.importSpecifiers.length && ts.findAncestor(node, (n) => ts.isImportDeclaration(n));
      const sdkCall = enclosingSdkCall(node, bindings);
      const access = !sdkCall ? resultAccess(node, bindings) : undefined;
      if (!sdkCall && !access && !inImport) continue;
      if (access && !(diagnostic.code === 2339 || diagnostic.code === 2551)) continue;
      const kind: FindingKind = access ? "unknown-response-field" : inImport ? "unknown-sdk-method" : classify(diagnostic.code, text, sdkCall!.inCallee);
      const { edits, expected } = editsFor(kind, text, node, sf, checker);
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
