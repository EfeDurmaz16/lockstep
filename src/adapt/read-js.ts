// Read a JavaScript or TypeScript SDK into callable methods with the routes they send.
//
// Three passes over source text, nothing imported or run:
//   1. src/routes finds every HTTP call site and the class method that holds it.
//   2. A class graph from constructors (this.emails = new Emails(this), this.audiences =
//      this.segments) turns Emails.send into the call path emails.send.
//   3. Each call site is traced back to the method's parameters, so the adapter knows which
//      argument fills which path hole, which one is the body and which one the query.
import { readFileSync } from "node:fs";
import { posix } from "node:path";
import ts from "typescript";
import { extractRoutes, sourceFiles } from "../routes/extract.js";
import { cleanPath, pathShape, routeShape } from "../match/route.js";
import { isBareVerb, isTransportName } from "../routes/normalize.js";
import type { CallSite, HttpVerb, RouteExtraction } from "../routes/types.js";
import type { BodyField, BodySource, CtorArg, MethodParam, ParamRef, RouteBinding, SdkEntry, SdkMethod, SdkRoute, UnreadSite } from "./types.js";

interface ClassInfo {
  name: string;
  file: string;
  source: ts.SourceFile;
  node: ts.ClassLikeDeclaration;
  methods: Map<string, ts.FunctionLikeDeclaration>;
  /** Every instance method with a body, private and underscore ones included: delegation reaches the wire through them. */
  allFns: Map<string, ts.FunctionLikeDeclaration>;
  /** Properties that hold another class: emails -> Emails, completions -> API.Completions. */
  children: Map<string, ClassRef>;
  /** Properties that are another property under a second name: audiences -> segments. */
  aliases: Map<string, string>;
  exported: boolean;
  /** The name a consumer imports it by, when the module renames it on export. */
  exportedAs?: string;
}

/** A class named at a `new`: `new Emails(...)` or `new API.Completions(...)` (ns is the namespace import). */
interface ClassRef {
  name: string;
  ns?: string;
}

/** What one file imports and re-exports, to tell two classes with one name apart (openai has two Completions). */
interface ModuleTable {
  /** local name -> module specifier and the name imported ("*" for a namespace, "default"). */
  imports: Map<string, { spec: string; imported: string }>;
  /** exported name -> where it comes from: a local name, or another module. */
  exports: Map<string, { local?: string; spec?: string; imported?: string }>;
  /** export * from "spec" */
  stars: string[];
}

interface Helper {
  fn: ts.FunctionLikeDeclaration;
  source: ts.SourceFile;
  /** First return that reads as a path, or as an object literal (body helpers). */
  pathReturn?: ts.Expression;
  objectReturn?: ts.ObjectLiteralExpression;
  /** Every return expression, for helpers that return attachments?.map((a) => ({ ... })). */
  returns: ts.Expression[];
}

type Env = Map<string, { argument: ts.Expression; ctx: Ctx }>;

interface Ctx {
  fn: ts.FunctionLikeDeclaration;
  source: ts.SourceFile;
  env?: Env;
}

type Piece = string | { ref?: ParamRef };

const VALUE_WRAPPERS = new Set(["encodeURIComponent", "encodeURI", "String", "Number", "escape"]);
const VALUE_METHODS = new Set(["toString", "trim", "toLowerCase", "valueOf"]);
const CONFIG_BODY_KEYS = ["body", "data", "json", "form", "payload"];
const CONFIG_KEYS = new Set([...CONFIG_BODY_KEYS, "method", "headers", "params", "query", "searchParams", "qs", "signal", "timeout"]);

function className(node: ts.ClassLikeDeclaration): string | undefined {
  if (node.name) return node.name.text;
  const parent = node.parent;
  if (parent && ts.isVariableDeclaration(parent) && ts.isIdentifier(parent.name)) return parent.name.text;
  return undefined;
}

function isPrivateMember(member: ts.ClassElement): boolean {
  if (member.name && ts.isPrivateIdentifier(member.name)) return true;
  const modifiers = ts.canHaveModifiers(member) ? ts.getModifiers(member) ?? [] : [];
  return modifiers.some((modifier) => modifier.kind === ts.SyntaxKind.PrivateKeyword || modifier.kind === ts.SyntaxKind.ProtectedKeyword);
}

function isStaticMember(member: ts.ClassElement): boolean {
  const modifiers = ts.canHaveModifiers(member) ? ts.getModifiers(member) ?? [] : [];
  return modifiers.some((modifier) => modifier.kind === ts.SyntaxKind.StaticKeyword);
}

function unwrap(node: ts.Expression): ts.Expression {
  let current = node;
  while (ts.isParenthesizedExpression(current) || ts.isAsExpression(current) || ts.isNonNullExpression(current) || ts.isAwaitExpression(current) || ts.isTypeAssertionExpression(current) || ts.isSatisfiesExpression(current)) {
    current = current.expression;
  }
  return current;
}

/** `this.x` with optional chaining: returns x. */
function thisProperty(node: ts.Expression): string | undefined {
  const value = unwrap(node);
  if (ts.isPropertyAccessExpression(value) && value.expression.kind === ts.SyntaxKind.ThisKeyword) return value.name.text;
  return undefined;
}

/**
 * The class a property is built from. Generators hide the `new` in many shapes:
 *   new Emails(this)                          hand-written
 *   new API.Completions(this)                 Stainless (openai), through a namespace import
 *   this._emails ??= new Emails(this)         lazy, ES2021
 *   (_a = this._users) !== null && _a !== void 0 ? _a : (this._users = new UsersClient(o))
 *                                             lazy, compiled for older targets (Fern, @whop/sdk)
 */
function newClassName(node: ts.Expression, depth = 0): ClassRef | undefined {
  if (depth > 6) return undefined;
  const value = unwrap(node);
  if (ts.isNewExpression(value)) {
    if (ts.isIdentifier(value.expression)) return { name: value.expression.text };
    if (ts.isPropertyAccessExpression(value.expression) && ts.isIdentifier(value.expression.expression)) return { name: value.expression.name.text, ns: value.expression.expression.text };
    return undefined;
  }
  if (ts.isConditionalExpression(value)) return newClassName(value.whenFalse, depth + 1) ?? newClassName(value.whenTrue, depth + 1);
  if (ts.isBinaryExpression(value)) {
    const kind = value.operatorToken.kind;
    if (kind === ts.SyntaxKind.EqualsToken || kind === ts.SyntaxKind.QuestionQuestionEqualsToken || kind === ts.SyntaxKind.BarBarEqualsToken || kind === ts.SyntaxKind.QuestionQuestionToken || kind === ts.SyntaxKind.BarBarToken || kind === ts.SyntaxKind.CommaToken) {
      return newClassName(value.right, depth + 1) ?? newClassName(value.left, depth + 1);
    }
  }
  return undefined;
}

function moduleTable(source: ts.SourceFile): ModuleTable {
  const table: ModuleTable = { imports: new Map(), exports: new Map(), stars: [] };
  for (const statement of source.statements) {
    if (ts.isImportDeclaration(statement) && ts.isStringLiteral(statement.moduleSpecifier) && statement.importClause) {
      const spec = statement.moduleSpecifier.text;
      const clause = statement.importClause;
      if (clause.name) table.imports.set(clause.name.text, { spec, imported: "default" });
      if (clause.namedBindings && ts.isNamespaceImport(clause.namedBindings)) table.imports.set(clause.namedBindings.name.text, { spec, imported: "*" });
      if (clause.namedBindings && ts.isNamedImports(clause.namedBindings)) {
        for (const element of clause.namedBindings.elements) table.imports.set(element.name.text, { spec, imported: (element.propertyName ?? element.name).text });
      }
    }
    if (ts.isExportDeclaration(statement)) {
      const spec = statement.moduleSpecifier && ts.isStringLiteral(statement.moduleSpecifier) ? statement.moduleSpecifier.text : undefined;
      if (!statement.exportClause && spec) table.stars.push(spec);
      if (statement.exportClause && ts.isNamedExports(statement.exportClause)) {
        for (const element of statement.exportClause.elements) {
          const local = (element.propertyName ?? element.name).text;
          table.exports.set(element.name.text, spec ? { spec, imported: local } : { local });
        }
      }
      if (statement.exportClause && ts.isNamespaceExport(statement.exportClause) && spec) table.exports.set(statement.exportClause.name.text, { spec, imported: "*" });
    }
    // const API = require("./resources/index.js"), and tslib's __importStar(require(...)).
    if (ts.isVariableStatement(statement)) {
      for (const declaration of statement.declarationList.declarations) {
        const text = declaration.initializer?.getText(source) ?? "";
        const required = /\brequire\((['"])([^'"]+)\1\)/.exec(text);
        if (required && ts.isIdentifier(declaration.name)) table.imports.set(declaration.name.text, { spec: required[2]!, imported: "*" });
      }
    }
  }
  return table;
}

/** Classes keyed by file#name: two files may each declare a class with the same name. */
function collectClasses(files: { rel: string; source: ts.SourceFile; text: string }[]): Map<string, ClassInfo> {
  const classes = new Map<string, ClassInfo>();
  for (const { rel, source, text } of files) {
    const exportedNames = new Set<string>();
    const renamed = new Map<string, string>();
    const visitExports = (node: ts.Node): void => {
      if (ts.isExportDeclaration(node) && node.exportClause && ts.isNamedExports(node.exportClause)) {
        for (const element of node.exportClause.elements) {
          const local = (element.propertyName ?? element.name).text;
          exportedNames.add(local);
          if (element.propertyName) renamed.set(local, element.name.text);
        }
      }
      if (ts.isExportAssignment(node) && ts.isIdentifier(node.expression)) exportedNames.add(node.expression.text);
      ts.forEachChild(node, visitExports);
    };
    visitExports(source);
    // CommonJS: module.exports = { NotesClient }, exports.Client = Client, module.exports = Client.
    for (const match of text.matchAll(/(?:module\.)?exports(?:\.(\w+))?\s*=\s*(\{[^}]*\}|\w+)/g)) {
      if (match[1]) exportedNames.add(match[1]);
      const rhs = match[2] ?? "";
      if (rhs.startsWith("{")) for (const name of rhs.slice(1, -1).split(",")) exportedNames.add((name.split(":").pop() ?? "").trim());
      else exportedNames.add(rhs);
    }
    const visit = (node: ts.Node): void => {
      if (ts.isClassDeclaration(node) || ts.isClassExpression(node)) {
        const name = className(node);
        if (name) {
          const info: ClassInfo = {
            name,
            file: rel,
            source,
            node,
            methods: new Map(),
            allFns: new Map(),
            children: new Map(),
            aliases: new Map(),
            exported: exportedNames.has(name) || (ts.isClassDeclaration(node) && (ts.getModifiers(node) ?? []).some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword)),
            ...(renamed.has(name) ? { exportedAs: renamed.get(name)! } : {}),
          };
          for (const member of node.members) {
            if (ts.isMethodDeclaration(member) && member.name && !isStaticMember(member) && member.body) info.allFns.set(member.name.getText(source), member);
            if (ts.isMethodDeclaration(member) && member.name && !isPrivateMember(member) && !isStaticMember(member) && member.body) {
              const memberName = member.name.getText(source);
              if (!memberName.startsWith("_") && !memberName.startsWith("#")) info.methods.set(memberName, member);
            }
            if (ts.isPropertyDeclaration(member) && member.name && member.initializer && !isPrivateMember(member)) {
              const child = newClassName(member.initializer);
              if (child) info.children.set(member.name.getText(source), child);
              if (ts.isArrowFunction(member.initializer) || ts.isFunctionExpression(member.initializer)) {
                const memberName = member.name.getText(source);
                if (!memberName.startsWith("_")) info.methods.set(memberName, member.initializer);
              }
            }
            if (ts.isGetAccessorDeclaration(member) && member.body && !isPrivateMember(member)) {
              for (const statement of member.body.statements) {
                if (ts.isReturnStatement(statement) && statement.expression) {
                  const child = newClassName(statement.expression);
                  if (child) info.children.set(member.name.getText(source), child);
                }
              }
            }
            if (ts.isConstructorDeclaration(member) && member.body) {
              const walk = (inner: ts.Node): void => {
                if (ts.isBinaryExpression(inner) && inner.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
                  const property = thisProperty(inner.left);
                  if (property && !property.startsWith("_")) {
                    const child = newClassName(inner.right);
                    const alias = thisProperty(inner.right);
                    if (child) info.children.set(property, child);
                    else if (alias) info.aliases.set(property, alias);
                  }
                }
                ts.forEachChild(inner, walk);
              };
              walk(member.body);
            }
          }
          // The first declaration of a name in a file wins.
          if (!classes.has(`${rel}#${name}`)) classes.set(`${rel}#${name}`, info);
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  return classes;
}

function collectHelpers(files: { source: ts.SourceFile }[]): Map<string, Helper> {
  const helpers = new Map<string, Helper>();
  for (const { source } of files) {
    const visit = (node: ts.Node): void => {
      let name: string | undefined;
      let fn: ts.FunctionLikeDeclaration | undefined;
      if (ts.isFunctionDeclaration(node) && node.name) {
        name = node.name.text;
        fn = node;
      } else if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer && (ts.isArrowFunction(node.initializer) || ts.isFunctionExpression(node.initializer))) {
        name = node.name.text;
        fn = node.initializer;
      }
      if (name && fn && fn.body && !helpers.has(name)) {
        const returns: ts.Expression[] = [];
        if (!ts.isBlock(fn.body)) returns.push(fn.body);
        else {
          const walk = (inner: ts.Node): void => {
            if (inner !== fn!.body && ts.isFunctionLike(inner)) return;
            if (ts.isReturnStatement(inner) && inner.expression) returns.push(inner.expression);
            ts.forEachChild(inner, walk);
          };
          walk(fn.body);
        }
        const pathReturn = returns.find((expression) => ts.isStringLiteralLike(expression) || ts.isTemplateExpression(expression) || ts.isBinaryExpression(expression) || ts.isConditionalExpression(expression));
        const objectReturn = returns.map(unwrap).find((expression): expression is ts.ObjectLiteralExpression => ts.isObjectLiteralExpression(expression));
        helpers.set(name, { fn, source, returns, ...(pathReturn ? { pathReturn } : {}), ...(objectReturn ? { objectReturn } : {}) });
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  return helpers;
}

function calleeName(node: ts.CallExpression): string | undefined {
  if (ts.isIdentifier(node.expression)) return node.expression.text;
  if (ts.isPropertyAccessExpression(node.expression)) return node.expression.name.text;
  return undefined;
}

/** Tracer that turns expressions inside one SDK method into references to its parameters. */
class Tracer {
  constructor(private readonly helpers: Map<string, Helper>) {}

  private enclosing(node: ts.Node): ts.FunctionLikeDeclaration | undefined {
    for (let current = node.parent; current; current = current.parent) {
      if (ts.isFunctionLike(current) && "body" in current) return current as ts.FunctionLikeDeclaration;
    }
    return undefined;
  }

  /** The declaration of `id` that is in scope at the use, inside the function of ctx. */
  private declarationOf(id: ts.Identifier, ctx: Ctx): ts.VariableDeclaration | ts.BindingElement | undefined {
    const use = id.getStart(ctx.source);
    let found: ts.VariableDeclaration | ts.BindingElement | undefined;
    let foundDepth = -1;
    const blockOf = (node: ts.Node): ts.Node => {
      for (let current = node.parent; current; current = current.parent) {
        if (ts.isBlock(current) || ts.isSourceFile(current) || ts.isFunctionLike(current)) return current;
      }
      return ctx.source;
    };
    const depthOf = (node: ts.Node): number => {
      let depth = 0;
      for (let current = node.parent; current; current = current.parent) depth += 1;
      return depth;
    };
    const consider = (decl: ts.VariableDeclaration | ts.BindingElement): void => {
      let holder: ts.Node = decl;
      while (holder.parent && !ts.isVariableDeclarationList(holder.parent) && !ts.isParameter(holder)) holder = holder.parent;
      const block = blockOf(holder);
      if (block.getStart(ctx.source) <= use && use <= block.getEnd() && decl.getStart(ctx.source) <= use) {
        const depth = depthOf(block);
        if (depth >= foundDepth) {
          found = decl;
          foundDepth = depth;
        }
      }
    };
    const search = (node: ts.Node): void => {
      // A nested function is another scope, unless the use is inside it: compiled async code runs the
      // whole body in __awaiter(this, void 0, void 0, function* () { ... }).
      if (node !== ctx.fn && ts.isFunctionLike(node) && !(node.getStart(ctx.source) <= use && use <= node.getEnd())) return;
      if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.name.text === id.text) consider(node);
      if (ts.isBindingElement(node) && ts.isIdentifier(node.name) && node.name.text === id.text && !ts.isParameter(node.parent.parent)) consider(node);
      ts.forEachChild(node, search);
    };
    if (ctx.fn.body) search(ctx.fn.body);
    return found;
  }

  /** A parameter of the function, possibly a field of a destructured one: ({ id }) gives { param, path: [id] }. */
  private paramRef(id: ts.Identifier, ctx: Ctx): ParamRef | undefined {
    for (const [index, parameter] of ctx.fn.parameters.entries()) {
      if (ts.isIdentifier(parameter.name) && parameter.name.text === id.text) return { param: index, path: [] };
      if (ts.isObjectBindingPattern(parameter.name)) {
        for (const element of parameter.name.elements) {
          if (ts.isIdentifier(element.name) && element.name.text === id.text) {
            const key = element.propertyName && ts.isIdentifier(element.propertyName) ? element.propertyName.text : element.name.text;
            return element.dotDotDotToken ? { param: index, path: [] } : { param: index, path: [key] };
          }
        }
      }
    }
    return undefined;
  }

  /** Trace a value back to a parameter of the method. */
  ref(node: ts.Expression, ctx: Ctx, depth = 0): ParamRef | undefined {
    if (depth > 12) return undefined;
    const value = unwrap(node);
    if (ts.isIdentifier(value)) {
      const bound = ctx.env?.get(value.text);
      if (bound) return this.ref(bound.argument, bound.ctx, depth + 1);
      const decl = this.declarationOf(value, ctx);
      if (decl && ts.isVariableDeclaration(decl) && decl.initializer) return this.ref(decl.initializer, ctx, depth + 1);
      // for (const email of payload): each element of the parameter. "[]" in a path means "every element".
      if (decl && ts.isVariableDeclaration(decl) && ts.isVariableDeclarationList(decl.parent) && ts.isForOfStatement(decl.parent.parent)) {
        const base = this.ref(decl.parent.parent.expression, ctx, depth + 1);
        return base ? { param: base.param, path: [...base.path, "[]"] } : undefined;
      }
      if (decl && ts.isBindingElement(decl)) {
        // const { inboxId, ...content } = payload
        const pattern = decl.parent;
        const declaration = pattern.parent;
        if (ts.isVariableDeclaration(declaration) && declaration.initializer) {
          const base = this.ref(declaration.initializer, ctx, depth + 1);
          if (!base) return undefined;
          if (decl.dotDotDotToken) return base;
          const key = decl.propertyName && ts.isIdentifier(decl.propertyName) ? decl.propertyName.text : value.text;
          return { param: base.param, path: [...base.path, key] };
        }
        return undefined;
      }
      return this.paramRef(value, ctx);
    }
    if (ts.isPropertyAccessExpression(value)) {
      const base = this.ref(value.expression, ctx, depth + 1);
      return base ? { param: base.param, path: [...base.path, value.name.text] } : undefined;
    }
    if (ts.isElementAccessExpression(value) && ts.isStringLiteralLike(value.argumentExpression)) {
      const base = this.ref(value.expression, ctx, depth + 1);
      return base ? { param: base.param, path: [...base.path, value.argumentExpression.text] } : undefined;
    }
    if (ts.isCallExpression(value)) {
      const name = calleeName(value);
      // encodeURIComponent(id), Fern's core.url.encodePathParam(id), quote(id): the value is still the argument.
      if (name && (VALUE_WRAPPERS.has(name) || /^(encode|escape|quote)\w*$/i.test(name)) && value.arguments[0]) return this.ref(value.arguments[0], ctx, depth + 1);
      if (name && VALUE_METHODS.has(name) && ts.isPropertyAccessExpression(value.expression)) return this.ref(value.expression.expression, ctx, depth + 1);
      return undefined;
    }
    if (ts.isBinaryExpression(value) && (value.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken || value.operatorToken.kind === ts.SyntaxKind.BarBarToken)) {
      return this.ref(value.left, ctx, depth + 1) ?? this.ref(value.right, ctx, depth + 1);
    }
    if (ts.isConditionalExpression(value)) return this.ref(value.whenFalse, ctx, depth + 1) ?? this.ref(value.whenTrue, ctx, depth + 1);
    // const body = { ...payload }: a copy is still the parameter.
    if (ts.isObjectLiteralExpression(value) && value.properties.length === 1 && ts.isSpreadAssignment(value.properties[0]!)) {
      return this.ref(value.properties[0].expression, ctx, depth + 1);
    }
    return undefined;
  }

  /** Mirror of the route reader's path resolution, keeping a parameter reference for every hole. */
  pieces(node: ts.Expression, ctx: Ctx, depth = 0, queries?: ParamRef[]): Piece[] | undefined {
    if (depth > 12) return undefined;
    const value = ts.isAwaitExpression(node) || ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isNonNullExpression(node) ? unwrap(node) : node;
    if (ts.isIdentifier(value)) {
      const bound = ctx.env?.get(value.text);
      if (bound) return this.pieces(bound.argument, bound.ctx, depth + 1, queries);
      const decl = this.declarationOf(value, ctx);
      if (decl && ts.isVariableDeclaration(decl) && decl.initializer) return this.pieces(decl.initializer, ctx, depth + 1, queries);
      return undefined;
    }
    if (ts.isConditionalExpression(value)) return this.pieces(value.whenFalse, ctx, depth + 1, queries) ?? this.pieces(value.whenTrue, ctx, depth + 1, queries);
    if (ts.isStringLiteral(value) || ts.isNoSubstitutionTemplateLiteral(value)) return [value.text];
    if (ts.isTaggedTemplateExpression(value) && ts.isIdentifier(value.tag) && /^(path|url|urlPath|encodePath)$/i.test(value.tag.text)) return this.pieces(value.template, ctx, depth + 1, queries);
    if (ts.isTemplateExpression(value)) {
      const out: Piece[] = [value.head.text];
      for (const span of value.templateSpans) {
        const expression = span.expression;
        const inner = this.isHelperCall(expression) || ts.isIdentifier(expression) ? this.pieces(expression, ctx, depth + 1, queries) : undefined;
        const text = inner ? textOf(inner) : undefined;
        if (inner && text !== undefined && /^\/|^https?:/.test(text)) out.push(...inner);
        else out.push({ ref: this.ref(expression, ctx) });
        out.push(span.literal.text);
      }
      return out;
    }
    if (ts.isBinaryExpression(value) && value.operatorToken.kind === ts.SyntaxKind.PlusToken) {
      const left = this.pieces(value.left, ctx, depth + 1, queries) ?? [{ ref: this.ref(value.left, ctx) }];
      const right = this.pieces(value.right, ctx, depth + 1, queries) ?? [{ ref: this.ref(value.right, ctx) }];
      return [...left, ...right];
    }
    if (ts.isCallExpression(value)) {
      const helper = this.helperFor(value);
      if (helper?.pathReturn) {
        const env: Env = new Map();
        helper.fn.parameters.forEach((parameter, index) => {
          const argument = value.arguments[index];
          if (argument && ts.isIdentifier(parameter.name)) env.set(parameter.name.text, { argument, ctx });
        });
        // Arguments after the base path of a URL builder carry the query: buildPaginationUrl("/x", options).
        if (queries) {
          for (const argument of value.arguments.slice(1)) {
            const ref = this.ref(argument, ctx) ?? this.objectRef(argument, ctx);
            if (ref) queries.push(ref);
          }
        }
        return this.pieces(helper.pathReturn, { fn: helper.fn, source: helper.source, env }, depth + 1, queries);
      }
      // Fern: core.url.join(baseUrl, `users/${encodePathParam(id)}`). The base is the client's; the path is the last argument.
      const joinName = calleeName(value);
      if (joinName && /^(join|urlJoin|joinUrl|joinPath)$/i.test(joinName) && value.arguments.length >= 2) {
        const tail = this.pieces(value.arguments[value.arguments.length - 1]!, ctx, depth + 1, queries);
        if (tail) return typeof tail[0] === "string" && tail[0].startsWith("/") ? tail : ["/", ...tail];
      }
      if (ts.isPropertyAccessExpression(value.expression) && value.expression.name.text === "concat") {
        const head = this.pieces(value.expression.expression, ctx, depth + 1, queries);
        if (!head) return undefined;
        return [...head, ...value.arguments.flatMap((argument) => this.pieces(argument, ctx, depth + 1, queries) ?? [{ ref: this.ref(argument, ctx) }])];
      }
    }
    return undefined;
  }

  /** An object literal whose fields all come from one parameter: { limit, after } from options. */
  objectRef(node: ts.Expression, ctx: Ctx): ParamRef | undefined {
    const value = unwrap(node);
    if (!ts.isObjectLiteralExpression(value)) return undefined;
    const refs = value.properties.map((property) => {
      if (ts.isShorthandPropertyAssignment(property)) return this.ref(property.name, ctx);
      if (ts.isPropertyAssignment(property)) return this.ref(property.initializer, ctx);
      if (ts.isSpreadAssignment(property)) return this.ref(property.expression, ctx);
      return undefined;
    });
    const params = new Set(refs.filter((ref): ref is ParamRef => ref !== undefined).map((ref) => ref.param));
    return params.size === 1 ? { param: [...params][0]!, path: [] } : undefined;
  }

  private isHelperCall(node: ts.Expression): boolean {
    return ts.isCallExpression(node) && this.helperFor(node)?.pathReturn !== undefined;
  }

  helperFor(node: ts.CallExpression): Helper | undefined {
    const name = calleeName(node);
    return name ? this.helpers.get(name) : undefined;
  }

  /** The argument of the first name.push(arg) in the method. */
  private pushedInto(name: string, ctx: Ctx): ts.Expression | undefined {
    let found: ts.Expression | undefined;
    const visit = (node: ts.Node): void => {
      if (found) return;
      if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === "push" && ts.isIdentifier(node.expression.expression) && node.expression.expression.text === name && node.arguments[0]) {
        found = node.arguments[0];
        return;
      }
      ts.forEachChild(node, visit);
    };
    if (ctx.fn.body) visit(ctx.fn.body);
    return found;
  }

  /** What a call site sends as the body. */
  body(node: ts.Expression, ctx: Ctx, depth = 0): BodySource | undefined {
    const value = unwrap(node);
    if (value.kind === ts.SyntaxKind.VoidExpression || value.kind === ts.SyntaxKind.UndefinedKeyword || value.kind === ts.SyntaxKind.NullKeyword) return undefined;
    if (ts.isIdentifier(value) && value.text === "undefined") return undefined;
    if (ts.isCallExpression(value) && /JSON\.stringify$/.test(value.expression.getText(ctx.source)) && value.arguments[0]) return this.body(value.arguments[0], ctx);
    const direct = this.ref(value, ctx);
    if (direct) return { kind: "param", ref: direct };
    if (ts.isObjectLiteralExpression(value)) return this.fields(value, ctx);
    if (ts.isIdentifier(value) && depth < 4) {
      const decl = this.declarationOf(value, ctx);
      const init = decl && ts.isVariableDeclaration(decl) && decl.initializer ? unwrap(decl.initializer) : undefined;
      // const emails = []; for (...) emails.push(parseEmailToApiOptions(body)): the body is the pushed element, each time.
      if (init && ts.isArrayLiteralExpression(init) && init.elements.length === 0) {
        const pushed = this.pushedInto(value.text, ctx);
        return pushed ? this.body(pushed, ctx, depth + 1) : undefined;
      }
      // const apiOptions = parseContactPropertyToApiOptions(options)
      if (init) return this.body(init, ctx, depth + 1);
    }
    if (ts.isCallExpression(value)) {
      const helper = this.helperFor(value);
      const argument = value.arguments[0];
      const ref = argument ? this.ref(argument, ctx) : undefined;
      if (helper?.objectReturn && ref && ts.isIdentifier(helper.fn.parameters[0]?.name ?? value)) {
        const inner = this.fields(helper.objectReturn, { fn: helper.fn, source: helper.source });
        if (inner && inner.kind === "fields") return { ...inner, ref: { param: ref.param, path: [...ref.path, ...inner.ref.path] } };
      }
      if (ref) return { kind: "opaque", ref };
    }
    return undefined;
  }

  /**
   * The inner keys of one body value, when the SDK reshapes them: parseAttachments(email.attachments)
   * returning attachments?.map((a) => ({ content_type: a.contentType })), steps.map(parseStepConfig).
   * A call the reader cannot see into is opaque; a value passed as it is has no inner keys to rename.
   */
  private nested(node: ts.Expression, ctx: Ctx, depth = 0): Pick<BodyField, "inner" | "opaque"> {
    if (depth > 5) return {};
    const value = unwrap(node);
    if (ts.isConditionalExpression(value)) {
      const yes = this.nested(value.whenTrue, ctx, depth + 1);
      return yes.inner || yes.opaque ? yes : this.nested(value.whenFalse, ctx, depth + 1);
    }
    if (ts.isObjectLiteralExpression(value)) {
      const inner = this.fields(value, ctx, depth + 1);
      return inner?.kind === "fields" ? { inner: inner.fields } : {};
    }
    if (ts.isArrowFunction(value) || ts.isFunctionExpression(value)) {
      const body = ts.isBlock(value.body) ? value.body.statements.find(ts.isReturnStatement)?.expression : value.body;
      return body ? this.nested(body, { fn: value, source: ctx.source }, depth + 1) : {};
    }
    if (!ts.isCallExpression(value)) return {};
    const name = calleeName(value);
    if (!name || VALUE_WRAPPERS.has(name) || VALUE_METHODS.has(name) || /^(join|split|slice|concat|toISOString|filter)$/.test(name)) return {};
    // x.steps.map(parseStepConfig) or x.items?.map((item) => ({ ... })): the shape of each element.
    if (name === "map" && value.arguments[0]) {
      const mapper = unwrap(value.arguments[0]);
      if (ts.isIdentifier(mapper)) {
        const helper = this.helpers.get(mapper.text);
        if (!helper) return { opaque: mapper.text };
        return this.helperShape(helper, depth);
      }
      return this.nested(mapper, ctx, depth + 1);
    }
    const helper = this.helpers.get(name);
    if (helper && value.arguments.length >= 1) return this.helperShape(helper, depth);
    return { opaque: name };
  }

  private helperShape(helper: Helper, depth: number): Pick<BodyField, "inner" | "opaque"> {
    const ctx: Ctx = { fn: helper.fn, source: helper.source };
    if (helper.objectReturn) {
      const inner = this.fields(helper.objectReturn, ctx, depth + 1);
      return inner?.kind === "fields" ? { inner: inner.fields } : {};
    }
    const first = helper.returns[0];
    if (!first) return {};
    const value = unwrap(first);
    // A helper that returns its argument transformed in place (content.toString("base64")) has no keys.
    if (ts.isIdentifier(value) && helper.fn.parameters.some((parameter) => ts.isIdentifier(parameter.name) && parameter.name.text === value.text)) return {};
    if (ts.isIdentifier(value)) return { opaque: ts.isFunctionDeclaration(helper.fn) && helper.fn.name ? helper.fn.name.text : "a helper" };
    return this.nested(value, ctx, depth + 1);
  }

  private fields(object: ts.ObjectLiteralExpression, ctx: Ctx, depth = 0): BodySource | undefined {
    const fields: { wire: string; from: string; ref: ParamRef; inner?: BodyField[]; opaque?: string }[] = [];
    let rest = false;
    let restRef: ParamRef | undefined;
    for (const property of object.properties) {
      if (ts.isSpreadAssignment(property)) {
        rest = true;
        restRef ??= this.ref(property.expression, ctx);
        continue;
      }
      if (!property.name) continue;
      const wire = ts.isIdentifier(property.name) || ts.isStringLiteral(property.name) ? property.name.text : undefined;
      if (!wire) continue;
      const ref = ts.isShorthandPropertyAssignment(property) ? this.ref(property.name, ctx) : ts.isPropertyAssignment(property) ? this.fieldRef(property.initializer, ctx) : undefined;
      const shape = ts.isPropertyAssignment(property) && depth < 4 ? this.nested(property.initializer, ctx, depth) : {};
      if (ref && ref.path.length > 0) fields.push({ wire, from: ref.path[ref.path.length - 1]!, ref, ...(shape.inner?.length ? { inner: shape.inner } : {}), ...(shape.opaque ? { opaque: shape.opaque } : {}) });
    }
    const owners = new Map<string, number>();
    for (const field of [...fields.map((entry) => entry.ref), ...(restRef ? [restRef] : [])]) {
      const key = `${field.param}:${field.path.slice(0, -1).join(".")}`;
      owners.set(key, (owners.get(key) ?? 0) + 1);
    }
    const owner = [...owners.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
    if (!owner) return restRef ? { kind: "param", ref: restRef } : undefined;
    const [param, prefix] = owner.split(":");
    const path = prefix ? prefix.split(".") : [];
    return {
      kind: "fields",
      ref: { param: Number(param), path },
      fields: fields.filter((entry) => entry.ref.param === Number(param)).map(({ wire, from, inner, opaque }) => ({ wire, from, ...(inner ? { inner } : {}), ...(opaque ? { opaque } : {}) })),
      rest,
    };
  }

  /** A body field value: payload.firstName, payload.attachments?.map(...), String(x). */
  private fieldRef(node: ts.Expression, ctx: Ctx): ParamRef | undefined {
    const value = unwrap(node);
    const direct = this.ref(value, ctx);
    if (direct) return direct;
    // payload.attachments?.map(fn) or payload.tags.join(","): the field is still payload.attachments.
    if (ts.isCallExpression(value) && ts.isPropertyAccessExpression(value.expression)) {
      const inner = this.ref(value.expression.expression, ctx);
      if (inner) return inner;
    }
    // parseAttachments(email.attachments), renameFields(step.config, TABLE): a transform of one field.
    if (ts.isCallExpression(value)) {
      for (const argument of value.arguments) {
        const found = this.ref(argument, ctx);
        if (found) return found;
      }
    }
    // email.template ? { ... } : void 0
    if (ts.isConditionalExpression(value)) return this.ref(value.condition, ctx);
    return undefined;
  }

  enclosingOf(node: ts.Node): ts.FunctionLikeDeclaration | undefined {
    return this.enclosing(node);
  }
}

function textOf(pieces: Piece[]): string {
  return pieces.map((piece) => (typeof piece === "string" ? piece : "{}")).join("");
}

/** Render pieces with numbered holes, clean them like the route reader, and return refs in path order. */
export function holesFromPieces(pieces: Piece[], expectedShape: string): (ParamRef | undefined)[] | undefined {
  const refs: (ParamRef | undefined)[] = [];
  const raw = pieces.map((piece) => {
    if (typeof piece === "string") return piece;
    refs.push(piece.ref);
    return `{h${refs.length - 1}}`;
  }).join("");
  const cleaned = cleanPath(raw);
  if (!cleaned) return undefined;
  if (pathShape(cleaned.path) !== expectedShape) return undefined;
  return [...cleaned.path.matchAll(/\{h(\d+)\}/g)].map((match) => refs[Number(match[1])]);
}

function paramsOf(fn: ts.FunctionLikeDeclaration, source: ts.SourceFile): MethodParam[] {
  return fn.parameters.map((parameter) => ({
    name: ts.isIdentifier(parameter.name) ? parameter.name.text : parameter.name.getText(source).replace(/\s+/g, " ").slice(0, 40),
    optional: Boolean(parameter.questionToken || parameter.initializer),
    ...(parameter.dotDotDotToken ? { rest: true } : {}),
  }));
}

function findCall(fn: ts.FunctionLikeDeclaration, source: ts.SourceFile, line: number, callee: string): ts.CallExpression | ts.NewExpression | undefined {
  let found: ts.CallExpression | ts.NewExpression | undefined;
  const lastName = callee.split(".").pop() ?? callee;
  const visit = (node: ts.Node): void => {
    if (found) return;
    if ((ts.isCallExpression(node) || ts.isNewExpression(node)) && source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1 === line) {
      const name = ts.isPropertyAccessExpression(node.expression) ? node.expression.name.text : ts.isIdentifier(node.expression) ? node.expression.text : "";
      if (name === lastName) {
        found = node;
        return;
      }
    }
    ts.forEachChild(node, visit);
  };
  if (fn.body) visit(fn.body);
  return found;
}

/** Path holes, and where the path was, from one call's arguments. */
function holesOfCall(tracer: Tracer, call: ts.CallExpression | ts.NewExpression, ctx: Ctx, expected: string, queries: ParamRef[]): { holes: (ParamRef | undefined)[]; pathIndex: number; inConfig: boolean } | undefined {
  const args = [...(call.arguments ?? [])];
  for (const [index, argument] of args.entries()) {
    let target: ts.Expression = argument;
    let inConfig = false;
    if (ts.isObjectLiteralExpression(argument)) {
      const url = argument.properties.find((property): property is ts.PropertyAssignment => ts.isPropertyAssignment(property) && /^(url|path|endpoint)$/.test(property.name.getText(ctx.source)));
      if (!url) continue;
      target = url.initializer;
      inConfig = true;
    }
    const pieces = tracer.pieces(target, ctx, 0, queries);
    if (!pieces) continue;
    const holes = holesFromPieces(pieces, expected);
    if (holes) return { holes, pathIndex: index, inConfig };
  }
  return undefined;
}

function bindSite(tracer: Tracer, fn: ts.FunctionLikeDeclaration, source: ts.SourceFile, site: CallSite, env?: Env): RouteBinding {
  const unknown: RouteBinding = { holes: site.pathParams.map(() => undefined) };
  let call = findCall(fn, source, site.line, site.callee);
  if (!call) return unknown;
  const ctx: Ctx = { fn, source, ...(env ? { env } : {}) };
  const expected = pathShape(site.path);
  let queries: ParamRef[] = [];
  let found = holesOfCall(tracer, call, ctx, expected, queries);
  // The site may be a literal echo of the route (Fern's handleNonStatusCodeError(e, r, "GET",
  // "/users/{id}")) while the request itself is another call in the method (core.fetcher({ url })).
  // Holes from a literal say nothing about the parameters, so look for the call that builds the path.
  const traced = (result: typeof found): boolean => Boolean(result && (site.pathParams.length === 0 || result.holes.some((hole) => hole !== undefined)));
  if (!traced(found) && fn.body) {
    const others: (ts.CallExpression | ts.NewExpression)[] = [];
    const visit = (node: ts.Node): void => {
      if ((ts.isCallExpression(node) || ts.isNewExpression(node)) && node !== call) others.push(node);
      ts.forEachChild(node, visit);
    };
    visit(fn.body);
    for (const other of others) {
      const otherQueries: ParamRef[] = [];
      const result = holesOfCall(tracer, other, ctx, expected, otherQueries);
      if (traced(result)) {
        call = other;
        found = result;
        queries = otherQueries;
        break;
      }
    }
  }
  const args = [...(call.arguments ?? [])];
  const binding: RouteBinding = { holes: found?.holes ?? unknown.holes };
  if (queries[0]) binding.query = queries[0];
  if (!found) return binding;
  const pathIndex = found.pathIndex;
  const isConfig = (node: ts.ObjectLiteralExpression): boolean => node.properties.some((property) => property.name && CONFIG_KEYS.has(property.name.getText(source).replace(/['"]/g, "")));
  // Request options, also when a helper builds them: Stainless passes
  // resolveResourceRequestOptions(options, (options) => withBodyFinalization({ body, ...options })).
  const configIn = (node: ts.Expression, depth = 0): ts.ObjectLiteralExpression | undefined => {
    const value = unwrap(node);
    if (ts.isObjectLiteralExpression(value)) return isConfig(value) ? value : undefined;
    if (depth > 4) return undefined;
    if (ts.isCallExpression(value)) {
      for (const argument of value.arguments) {
        const inner = configIn(argument, depth + 1);
        if (inner) return inner;
      }
    }
    if (ts.isArrowFunction(value) && !ts.isBlock(value.body)) return configIn(value.body, depth + 1);
    return undefined;
  };
  const config = found.inConfig
    ? args[pathIndex]
    : args.map((argument, index) => (index !== pathIndex ? configIn(argument) : undefined)).find((entry) => entry !== undefined);
  if (config && ts.isObjectLiteralExpression(config)) {
    for (const property of config.properties) {
      if (!ts.isPropertyAssignment(property) && !ts.isShorthandPropertyAssignment(property)) continue;
      const key = property.name.getText(source).replace(/['"]/g, "");
      const value = ts.isPropertyAssignment(property) ? property.initializer : property.name;
      if (CONFIG_BODY_KEYS.includes(key) && site.verb !== "GET") binding.body = tracer.body(value, ctx);
      if (/^(params|query|searchParams|qs|queryString)$/.test(key)) binding.query ??= tracer.ref(value, ctx) ?? tracer.objectRef(value, ctx);
    }
    // post("/emails/batch", emails, { ...requestOptions, headers }): options hold the headers, the body is positional.
    const positional = args[pathIndex + 1];
    if (!binding.body && site.verb !== "GET" && site.verb !== "HEAD" && positional && positional !== config && !found.inConfig) binding.body = tracer.body(positional, ctx);
    return binding;
  }
  if (site.verb !== "GET" && site.verb !== "HEAD") {
    const next = args[pathIndex + 1];
    if (next) binding.body = tracer.body(next, ctx);
  }
  return binding;
}

const VERBS = new Set(["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD"]);

/** A literal HTTP verb, directly or through the caller's argument: this.call("GET", id) into call(verb, id). */
function literalVerb(node: ts.Expression, env: Env | undefined, depth = 0): HttpVerb | undefined {
  if (depth > 4) return undefined;
  const value = unwrap(node);
  if (ts.isStringLiteralLike(value) && VERBS.has(value.text.toUpperCase())) return value.text.toUpperCase() as HttpVerb;
  if (ts.isIdentifier(value)) {
    const bound = env?.get(value.text);
    if (bound) return literalVerb(bound.argument, bound.ctx.env, depth + 1);
  }
  if (ts.isObjectLiteralExpression(value)) {
    const method = value.properties.find((property): property is ts.PropertyAssignment => ts.isPropertyAssignment(property) && /^(method|verb)$/.test(property.name.getText()));
    if (method) return literalVerb(method.initializer, env, depth + 1);
  }
  return undefined;
}

/** Render traced pieces as a path template; holes are named after the caller's parameter they came from. */
function renderPieces(pieces: Piece[], params: MethodParam[]): string | undefined {
  const names: string[] = [];
  const raw = pieces.map((piece) => {
    if (typeof piece === "string") return piece;
    names.push(piece.ref ? piece.ref.path[piece.ref.path.length - 1] ?? params[piece.ref.param]?.name ?? "id" : "id");
    return `{h${names.length - 1}}`;
  }).join("");
  const cleaned = cleanPath(raw);
  if (!cleaned) return undefined;
  return cleaned.path.replace(/\{h(\d+)\}/g, (_, index: string) => `{${names[Number(index)]!.replace(/[^A-Za-z0-9_]/g, "_")}}`);
}

/** Same-class methods this method calls, with the first call to each: send() { return this.create(...) }. */
function delegations(fn: ts.FunctionLikeDeclaration, methods: Map<string, ts.FunctionLikeDeclaration>): { name: string; call: ts.CallExpression }[] {
  const out = new Map<string, ts.CallExpression>();
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && node.expression.expression.kind === ts.SyntaxKind.ThisKeyword) {
      const name = node.expression.name.text;
      if (methods.has(name) && !out.has(name)) out.set(name, node);
    }
    ts.forEachChild(node, visit);
  };
  if (fn.body) visit(fn.body);
  return [...out.entries()].map(([name, call]) => ({ name, call }));
}

/**
 * A binding read inside a delegate is in the delegate's parameters. Restate it in the caller's:
 * retrieve(request) { return this.__retrieve(request, opts) } keeps request at 0, but
 * get(id) { return this.fetch({ id }) } turns the delegate's param 0 path [id] into the caller's id.
 */
function remapBinding(binding: RouteBinding, call: ts.CallExpression, tracer: Tracer, ctx: Ctx): RouteBinding {
  const remap = (ref: ParamRef | undefined): ParamRef | undefined => {
    if (!ref) return undefined;
    const argument = call.arguments[ref.param];
    if (!argument) return undefined;
    const value = unwrap(argument);
    // An object literal argument: the delegate's field is the caller's value for that key.
    if (ts.isObjectLiteralExpression(value) && ref.path.length) {
      const property = value.properties.find((entry) => entry.name && (ts.isIdentifier(entry.name) || ts.isStringLiteral(entry.name)) && entry.name.text === ref.path[0]);
      const inner = property && ts.isShorthandPropertyAssignment(property) ? tracer.ref(property.name, ctx) : property && ts.isPropertyAssignment(property) ? tracer.ref(property.initializer, ctx) : undefined;
      return inner ? { param: inner.param, path: [...inner.path, ...ref.path.slice(1)] } : undefined;
    }
    const base = tracer.ref(argument, ctx);
    return base ? { param: base.param, path: [...base.path, ...ref.path] } : undefined;
  };
  const body = binding.body;
  let nextBody: BodySource | undefined;
  if (body?.kind === "params") {
    const fields = body.fields.map((field) => ({ wire: field.wire, ref: remap({ param: field.param, path: [] }) })).filter((field) => field.ref && field.ref.path.length === 0).map((field) => ({ wire: field.wire, param: field.ref!.param }));
    nextBody = fields.length ? { kind: "params", fields } : undefined;
  } else if (body) {
    const ref = remap(body.ref);
    nextBody = ref ? { ...body, ref } : undefined;
  }
  const query = remap(binding.query);
  return { holes: binding.holes.map(remap), ...(nextBody ? { body: nextBody } : {}), ...(query ? { query } : {}) };
}

/**
 * Option keys the package reads anywhere: this._options.baseUrl, options?.apiKey, and Fern's
 * const TOKEN_PARAM = "token". A generated client often hands its options to a normalizer, so the
 * class alone does not say which keys exist.
 */
function packageOptionKeys(texts: string[]): Set<string> {
  const keys = new Set<string>();
  for (const text of texts) {
    for (const match of text.matchAll(/\b_?(?:options|opts|clientOptions|config)\??\.(\w+)/g)) keys.add(match[1]!);
    for (const match of text.matchAll(/\bconst\s+[A-Z_]*(?:TOKEN|KEY|URL)[A-Z_]*\s*=\s*["'](\w+)["']/g)) keys.add(match[1]!);
  }
  return keys;
}

/** Constructor arguments that point the client at a base URL and give it a token. */
function ctorPlan(info: ClassInfo, packageKeys: Set<string> = new Set()): CtorArg[] {
  const ctor = info.node.members.find((member): member is ts.ConstructorDeclaration => ts.isConstructorDeclaration(member));
  if (!ctor) return [];
  const source = info.source;
  const classText = info.node.getText(source);
  return ctor.parameters.map((parameter): CtorArg => {
    const name = ts.isIdentifier(parameter.name) ? parameter.name.text : "";
    const keys = new Set<string>();
    if (ts.isObjectBindingPattern(parameter.name)) {
      for (const element of parameter.name.elements) keys.add((element.propertyName ?? element.name).getText(source));
    } else if (name) {
      // const { baseURL = readEnv(...), apiKey, ...opts } = clientOptions (openai's constructor).
      const visit = (node: ts.Node): void => {
        if (ts.isVariableDeclaration(node) && ts.isObjectBindingPattern(node.name) && node.initializer && ts.isIdentifier(unwrap(node.initializer)) && (unwrap(node.initializer) as ts.Identifier).text === name) {
          for (const element of node.name.elements) if (!element.dotDotDotToken) keys.add((element.propertyName ?? element.name).getText(source));
        }
        ts.forEachChild(node, visit);
      };
      if (ctor.body) visit(ctor.body);
      const used = new RegExp(`(?:\\b|this\\.)${name}\\??\\.(\\w+)`, "g");
      for (const match of classText.matchAll(used)) keys.add(match[1]!);
      if (parameter.type && ts.isTypeLiteralNode(parameter.type)) {
        for (const member of parameter.type.members) if (member.name) keys.add(member.name.getText(source));
      }
    }
    const pick = (pattern: RegExp): string | undefined => [...keys].find((key) => pattern.test(key));
    const baseUrl = pick(/^(baseUrl|baseURL|base_url|apiUrl|apiURL|host|endpoint|serverUrl|url)$/);
    const token = pick(/^(apiKey|api_key|token|accessToken|bearerToken|key|auth|secret|authToken)$/);
    const headers = pick(/^(headers|defaultHeaders)$/);
    if (baseUrl || (token && keys.size > 0 && !/key|token/i.test(name))) {
      return { kind: "options", keys: { ...(token ? { token } : {}), ...(baseUrl ? { baseUrl } : {}), ...(headers ? { headers } : {}) } };
    }
    if (/^(base_?url|baseURL|host|endpoint|url|server)$/i.test(name)) return { kind: "baseUrl" };
    if (/key|token|secret|auth|credential/i.test(name)) return { kind: "token" };
    if (keys.size > 0) return { kind: "options", keys: { ...(token ? { token } : {}), ...(headers ? { headers } : {}) } };
    // constructor(options = {}) { this._options = normalize(options) }: the keys live elsewhere in the package.
    if (/^(options|opts|config|clientOptions|init|settings)$/i.test(name) || (parameter.initializer && ts.isObjectLiteralExpression(parameter.initializer))) {
      const pickFrom = (pattern: RegExp): string | undefined => [...packageKeys].find((key) => pattern.test(key));
      const fromPackage = {
        baseUrl: pickFrom(/^(baseUrl|baseURL|base_url|apiUrl|serverUrl|endpoint)$/),
        token: pickFrom(/^(apiKey|token|accessToken|bearerToken|authToken)$/),
        headers: pickFrom(/^(headers|defaultHeaders)$/),
      };
      if (fromPackage.baseUrl || fromPackage.token) {
        return { kind: "options", keys: { ...(fromPackage.token ? { token: fromPackage.token } : {}), ...(fromPackage.baseUrl ? { baseUrl: fromPackage.baseUrl } : {}), ...(fromPackage.headers ? { headers: fromPackage.headers } : {}) } };
      }
    }
    return { kind: "none" };
  });
}

export interface JsSurfaceRead {
  methods: SdkMethod[];
  entry: SdkEntry;
  /** File that declares the client class, relative to the root that was read. */
  classFile?: string;
  extraction: RouteExtraction;
  notes: string[];
}

/** Read a JS or TS SDK folder (an installed package or a checkout) into callable methods. */
export function readJsSurface(root: string, options: { exportName?: string; declared?: Set<string>; rootExports?: Set<string> } = {}): JsSurfaceRead {
  const extraction = extractRoutes(root, { languages: ["ts", "js"] });
  const files = sourceFiles(root, ["ts", "js"]).map((file) => {
    const text = readFileSync(file.path, "utf8");
    const kind = /\.(ts|mts|cts)$/.test(file.rel) ? ts.ScriptKind.TS : ts.ScriptKind.JS;
    return { rel: file.rel, text, source: ts.createSourceFile(file.rel, text, ts.ScriptTarget.Latest, true, kind) };
  });
  const classes = collectClasses(files);
  const keyOf = (info: ClassInfo): string => `${info.file}#${info.name}`;
  const fileSet = new Set(files.map((file) => file.rel));
  const tables = new Map(files.map((file) => [file.rel, moduleTable(file.source)]));
  const byName = new Map<string, ClassInfo[]>();
  for (const info of classes.values()) byName.set(info.name, [...(byName.get(info.name) ?? []), info]);
  /** The file a relative import names: ./resources/index, ./x.js meaning x.ts, a folder's index. */
  const resolveSpec = (from: string, spec: string): string | undefined => {
    if (!spec.startsWith(".")) return undefined;
    const base = posix.normalize(posix.join(posix.dirname(from), spec));
    const stem = base.replace(/\.(m|c)?[jt]s$/, "");
    const candidates = [base, ...[".ts", ".mts", ".tsx", ".mjs", ".js", ".cjs"].map((ext) => `${stem}${ext}`), ...["index.ts", "index.mts", "index.mjs", "index.js", "index.cjs"].map((name) => `${base}/${name}`)];
    return candidates.find((candidate) => fileSet.has(candidate));
  };
  /** The class a module exports under `name`, following re-exports (export { X } from, export *). */
  const exportedFrom = (file: string, name: string, depth = 0): ClassInfo | undefined => {
    if (depth > 6) return undefined;
    const table = tables.get(file);
    const entry = table?.exports.get(name);
    if (entry?.spec) {
      const target = resolveSpec(file, entry.spec);
      return target ? exportedFrom(target, entry.imported ?? name, depth + 1) : undefined;
    }
    const local = entry?.local ?? name;
    const declared = classes.get(`${file}#${local}`);
    if (declared) return declared;
    const imported = table?.imports.get(local);
    if (imported && imported.imported !== "*") {
      const target = resolveSpec(file, imported.spec);
      if (target) return exportedFrom(target, imported.imported, depth + 1);
    }
    for (const star of table?.stars ?? []) {
      const target = resolveSpec(file, star);
      const found = target ? exportedFrom(target, name, depth + 1) : undefined;
      if (found) return found;
    }
    return undefined;
  };
  /** The class a `new` in `from` builds: its own file, then its imports, then any class of that name. */
  const resolveRef = (from: ClassInfo, ref: ClassRef): ClassInfo | undefined => {
    const table = tables.get(from.file);
    if (ref.ns) {
      const imported = table?.imports.get(ref.ns);
      const target = imported ? resolveSpec(from.file, imported.spec) : undefined;
      const found = target ? exportedFrom(target, ref.name) : undefined;
      if (found) return found;
    } else {
      const same = classes.get(`${from.file}#${ref.name}`);
      if (same) return same;
      const imported = table?.imports.get(ref.name);
      const target = imported ? resolveSpec(from.file, imported.spec) : undefined;
      const found = target ? exportedFrom(target, imported!.imported) : undefined;
      if (found) return found;
    }
    const named = byName.get(ref.name) ?? [];
    return named.find((info) => info.file === from.file) ?? named[0];
  };
  const tracer = new Tracer(collectHelpers(files));
  const notes: string[] = [];
  // Keyed by file too: Completions.create in resources/completions.ts is not the one in resources/chat/.
  const sitesByImpl = new Map<string, CallSite[]>();
  for (const site of extraction.callSites) {
    const key = `${site.file}#${site.method}`;
    sitesByImpl.set(key, [...(sitesByImpl.get(key) ?? []), site]);
  }
  const unreadByImpl = new Map<string, UnreadSite[]>();
  for (const site of extraction.unparsed) {
    const key = `${site.file}#${site.method}`;
    unreadByImpl.set(key, [...(unreadByImpl.get(key) ?? []), { file: site.file, line: site.line, reason: site.reason, snippet: site.snippet }]);
  }

  const routeCache = new Map<string, SdkRoute[]>();
  const ownRoutes = (info: ClassInfo, method: string, fn: ts.FunctionLikeDeclaration): SdkRoute[] => {
    const key = `${info.file}#${info.name}.${method}`;
    const cached = routeCache.get(key);
    if (cached) return cached;
    const routes = (sitesByImpl.get(key) ?? []).map((site): SdkRoute => ({
      verb: site.verb,
      path: site.path,
      shape: site.shape,
      file: site.file,
      line: site.line,
      binding: bindSite(tracer, fn, info.source, site),
      via: [],
    }));
    routeCache.set(key, routes);
    return routes;
  };
  const routesOf = (info: ClassInfo, method: string, seen: Set<string> = new Set()): SdkRoute[] => {
    const fn = info.allFns.get(method) ?? info.methods.get(method);
    if (!fn || seen.has(method)) return [];
    seen.add(method);
    const own = ownRoutes(info, method, fn);
    // Underscore methods too: Fern's retrieve() only calls this.__retrieve(), which sends.
    const delegated = delegations(fn, new Map([...info.allFns, ...info.methods]))
      .filter(({ name }) => name !== method)
      .flatMap(({ name, call }) => routesOf(info, name, seen).map((route) => ({ ...route, binding: remapBinding(route.binding, call, tracer, { fn, source: info.source }), via: [name, ...route.via] })));
    return [...own, ...delegated];
  };

  /**
   * Routes a method sends through a same-class helper whose own call could not be read alone,
   * because its verb or path is a parameter: get(id) { return this.call("GET", id) } with
   * call(verb, id) { return this.http.request(verb, `/orders/${id}`) }. The helper is read
   * with its parameters bound to this call's arguments.
   */
  const inlinedRoutes = (info: ClassInfo, name: string, fn: ts.FunctionLikeDeclaration): SdkRoute[] => {
    const out: SdkRoute[] = [];
    const callerParams = paramsOf(fn, info.source);
    const visit = (node: ts.Node): void => {
      if (node !== fn && ts.isFunctionLike(node) && node !== fn.body) {
        // Nested callbacks still run as part of this method.
      }
      if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && node.expression.expression.kind === ts.SyntaxKind.ThisKeyword) {
        const helperName = node.expression.name.text;
        const helper = info.allFns.get(helperName);
        if (helper && helperName !== name) {
          const env: Env = new Map();
          helper.parameters.forEach((parameter, index) => {
            const argument = node.arguments[index];
            if (argument && ts.isIdentifier(parameter.name)) env.set(parameter.name.text, { argument, ctx: { fn, source: info.source } });
          });
          const key = `${info.name}.${helperName}`;
          const sites = [
            ...extraction.unparsed.filter((site) => site.method === key && site.file === info.file && (site.reason === "verb-unknown" || site.reason === "dynamic-path")).map((site) => ({ line: site.line, callee: site.callee, verb: undefined as HttpVerb | undefined })),
            ...(sitesByImpl.get(`${info.file}#${key}`) ?? []).map((site) => ({ line: site.line, callee: site.callee, verb: site.verb as HttpVerb | undefined })),
          ];
          for (const site of sites) {
            const inner = findCall(helper, info.source, site.line, site.callee);
            if (!inner || !ts.isCallExpression(inner)) continue;
            const ctx: Ctx = { fn: helper, source: info.source, env };
            const verb = site.verb ?? inner.arguments.map((argument) => literalVerb(argument, env)).find((found) => found !== undefined);
            if (!verb) continue;
            let path: string | undefined;
            for (const argument of inner.arguments) {
              if (literalVerb(argument, env)) continue;
              const target = ts.isObjectLiteralExpression(argument)
                ? argument.properties.find((property): property is ts.PropertyAssignment => ts.isPropertyAssignment(property) && /^(url|path|endpoint)$/.test(property.name.getText(info.source)))?.initializer
                : argument;
              const pieces = target ? tracer.pieces(target, ctx) : undefined;
              path = pieces ? renderPieces(pieces, callerParams) : undefined;
              if (path) break;
            }
            if (!path) continue;
            const pseudo: CallSite = {
              verb, verbFrom: "literal", path, shape: routeShape(verb, path), pathParams: [...path.matchAll(/\{([^}]+)\}/g)].map((match) => match[1]!), query: [], body: [],
              paramsEvidence: "none", paramsOpen: true, file: info.file, line: site.line, method: key, callee: site.callee, confidence: "medium", language: "js",
            };
            out.push({ verb, path, shape: pseudo.shape, file: info.file, line: site.line, binding: bindSite(tracer, helper, info.source, pseudo, env), via: [helperName] });
          }
        }
      }
      ts.forEachChild(node, visit);
    };
    if (fn.body) visit(fn.body);
    return out;
  };

  const plumbing = (name: string): boolean => isBareVerb(name) || /^(request|fetch\w*|send(Request)?|call|execute|perform)$/i.test(name) || (isTransportName(name) && /request|fetch/i.test(name));

  const build = (info: ClassInfo, prefix: string, trail: Set<string>, out: SdkMethod[]): void => {
    if (trail.has(keyOf(info)) || trail.size > 5) return;
    const nextTrail = new Set([...trail, keyOf(info)]);
    for (const [name, fn] of info.methods) {
      let routes = routesOf(info, name);
      let unread = unreadByImpl.get(`${info.file}#${info.name}.${name}`) ?? [];
      if (routes.length === 0) {
        const inlined = inlinedRoutes(info, name, fn);
        if (inlined.length) {
          routes = inlined;
          unread = [];
        }
      }
      // Transport plumbing on the client (get, post, request, fetchRequest, call(verb, id)) is how methods send, not a method a caller uses.
      if (routes.length === 0 && plumbing(name) && unread.every((site) => site.reason === "verb-unknown")) continue;
      if (routes.length === 0 && (sitesByImpl.has(`${info.file}#${info.name}.${name}`) === false) && extraction.wrappers.includes(`${info.name}.${name}`)) continue;
      out.push({
        path: prefix ? `${prefix}.${name}` : name,
        impl: `${info.name}.${name}`,
        params: paramsOf(fn, info.source),
        ...((ts.getModifiers(fn as ts.MethodDeclaration) ?? []).some((modifier) => modifier.kind === ts.SyntaxKind.AsyncKeyword) ? { isAsync: true } : {}),
        routes,
        unread,
      });
    }
    for (const [property, child] of info.children) {
      const childInfo = resolveRef(info, child);
      if (childInfo) build(childInfo, prefix ? `${prefix}.${property}` : property, nextTrail, out);
    }
    for (const [property, target] of info.aliases) {
      const child = info.children.get(target);
      const childInfo = child ? resolveRef(info, child) : undefined;
      if (!childInfo) continue;
      const aliased: SdkMethod[] = [];
      build(childInfo, prefix ? `${prefix}.${property}` : property, nextTrail, aliased);
      const aliasRoot = prefix ? `${prefix}.${target}` : target;
      out.push(...aliased.map((method) => ({ ...method, aliasOf: `${aliasRoot}.${method.path.split(".").slice((prefix ? prefix.split(".").length : 0) + 1).join(".")}` })));
    }
  };

  const instantiated = new Set([...classes.values()].flatMap((info) => [...info.children.values()].map((ref) => resolveRef(info, ref)).filter((child): child is ClassInfo => child !== undefined).map(keyOf)));
  const candidates = [...classes.values()].filter((info) => (options.exportName ? info.name === options.exportName : !instantiated.has(keyOf(info))));
  // The client is the class the package's entry exports (OpenAI, WhopClient) when one of them reaches
  // a send; the class with the most routes otherwise. A bundle has many classes nobody instantiates
  // (Usage, AccountsClient once its getter is missed), and none of them is the client.
  const exportedByRoot = (info: ClassInfo): boolean => options.rootExports?.has(info.exportedAs ?? info.name) ?? false;
  let best: { info: ClassInfo; methods: SdkMethod[]; score: number[] } | undefined;
  for (const info of candidates) {
    const methods: SdkMethod[] = [];
    build(info, "", new Set(), methods);
    const routed = methods.filter((method) => method.routes.length > 0).length;
    const sending = methods.filter((method) => method.routes.length > 0 || method.unread.length > 0).length;
    const score = [exportedByRoot(info) && sending > 0 ? 1 : 0, routed, info.exported ? 1 : 0, sending];
    const better = !best || score.findIndex((value, index) => value !== best!.score[index]) >= 0 && (() => {
      const index = score.findIndex((value, at) => value !== best!.score[at]);
      return score[index]! > best!.score[index]!;
    })();
    if (better) best = { info, methods, score };
  }
  if (!best) {
    notes.push(options.exportName ? `No class named ${options.exportName} was found.` : "No client class was found in the source.");
    return { methods: [], entry: { kind: "class", exportName: options.exportName ?? "Client", args: [] }, extraction, notes };
  }
  // The package's declarations are its public surface: a bundled helper such as templates.performCreate
  // is callable at run time but not part of the SDK a customer uses, so it never becomes a target.
  if (options.declared && options.declared.size > 0) {
    const before = best.methods.length;
    best.methods = best.methods.filter((method) => options.declared!.has(method.path));
    if (best.methods.length < before) notes.push(`${before - best.methods.length} bundled method(s) are not in the package's type declarations and were left out.`);
  }
  // Calls that live outside any class the client reaches (module functions) are not callable through it.
  const reached = new Set(best.methods.map((method) => method.impl));
  const stray = extraction.callSites.filter((site) => !reached.has(site.method) && ![...reached].some((impl) => impl.split(".")[0] === site.method.split(".")[0]));
  if (stray.length) notes.push(`${stray.length} call site(s) are in code the ${best.info.name} client does not reach (for example ${stray[0]!.method} at ${stray[0]!.file}:${stray[0]!.line}).`);
  if (!best.info.exported) notes.push(`${best.info.name} is not visibly exported; the adapter imports it by name.`);
  return {
    methods: best.methods,
    entry: { kind: "class", exportName: best.info.exportedAs ?? best.info.name, args: ctorPlan(best.info, packageOptionKeys(files.map((file) => file.text))) },
    classFile: best.info.file,
    extraction,
    notes,
  };
}
