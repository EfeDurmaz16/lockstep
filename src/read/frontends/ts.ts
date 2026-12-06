// TypeScript and JavaScript lowered to ProgramFacts with the TypeScript compiler's parser (design
// 2.11, step 4a.2). One pass per file: functions with their parameters, assignments in source order,
// calls, returns and decorators; classes with fields, getters, static members and bases; enums and
// frozen literal objects; imports; and the exports of the package entry. Nothing is type-checked and
// nothing runs: the parser reads text. A file that does not parse lands in `errors` with its line,
// and one bad file never stops the others. Walks over statements and expressions are iterative where
// real code nests without bound (operator chains, else-if chains, nested functions); everything else
// carries a depth cap that turns the rest into an `unknown` part, never a stack overflow.
//
// Encodings the evaluator and the client graph rely on (facts.ts leaves them open):
// - `this` and `super` are { k: "var", name: "this" | "super" }; `undefined` and `void 0` are null.
// - A reference to a parameter the function never reassigns is { k: "param" }. Once a parameter is
//   reassigned anywhere in the function its references are { k: "var" }; the assigns say what it holds.
// - A destructured parameter is named "$<index>", and its bindings become assigns of field reads:
//   ({ path, method = "get" }) gives path = $0.path and method = cond($0.method, "get").
// - Assignment targets are dotted text: "url", "this.baseUrl", "options.method".
// - `branch` is an arm id, unique inside one function. Each arm of an if/else-if chain or a switch has
//   its own id; an if with no else and a switch with no default get one more id for the arm that does
//   nothing. Every target assigned in some arm of a conditional is assigned in every arm of it: an arm
//   that leaves the target alone carries a synthetic `T = T` at the last line of the conditional. So
//   the value after a conditional is the cond of each arm's last value, each read in source order.
// - `x += e` is an append; `parts.push(a, b)` is one append per argument. Inside `for (const s of
//   segs)`, `path += "/" + s` is path = loopJoin(seed path, each s, over segs, sep "/").
// - Template literals and tagged templates are concat (the tag is dropped: stainless path`/x/${id}`);
//   `a || b` and `a ?? b` are cond with `short` "or" or "nullish" (a destructuring default is nullish);
//   `t ? a : b` is cond with `test`; `a && b` is b; `(0, f)(x)` (compiled imports) calls f.
// - A regular expression literal is new RegExp(source, flags), not recorded as a call.
// - Every call and assignment carries `seq`, the order it was recorded in, which is the order it runs in.
// - A loop body (for, for-of, for-in, while) is one arm of a conditional with no else: it may not run. A
//   loop join stays a plain assignment. A do-while body runs at least once and is plain.
// - `export { a as b } from`, `export * from` and `export * as ns from` are also ImportIRs with `reexport`.
// - A field set to a lambda (or `x ?? lambda`) in any method is a field value, not only in the constructor.
// - Downlevelled async (return __awaiter(this, ..., function* () { body })) is read as the body.
// - ImportIR.from is the rel path of the imported file when the specifier resolves to a lowered file
//   (./x.js meaning x.ts, a folder's index, the package's own name), else the specifier as written.
//   A type-only import is recorded too: field-declared-type resolution needs it.
// - Module-level code runs in a function "<module>" of the file, kept only when it calls something.
//   Module-level declarations are both its assigns and `constants` ("<rel>#NAME").
// - ES5 classes (function X() {} with X.prototype.m = function () {}) become a ClassIR X.
// - EntryExports.names maps an export name of the package entry to a class, function or enum id, or a
//   constant key "<rel>#NAME"; a namespace re-export (export * as ns) maps to "<rel>#*". `reexports`
//   lists the files `export *` reaches; `lazy` maps a getter export that requires a module to its file.
import { readFileSync } from "node:fs";
import { posix } from "node:path";
import type * as TS from "typescript";
import { typescript } from "../../typescript-lazy.js";
// The compiler is loaded when a TypeScript or JavaScript program is lowered, not when the read worker starts:
// a worker reading Go, Python, Java, PHP or Ruby never needs it (about 65 ms and 40 MB). typescript() takes it
// through require, which skips the ESM export scan of the 9 MB CommonJS file. Every use below runs inside
// lowerTypeScript, which sets it first.
let ts: typeof TS;
import type { LanguageId } from "../../lang.js";
import type { Arg, CallGuard, ClassIR, EntryExports, EnumIR, Expr, FnIR, Frontend, ImportIR, ParamIR, ProgramFacts } from "../facts.js";
import { readText, type SourceFile } from "../files.js";
import type { SourceRef } from "../model.js";
import { clip } from "../text.js";

/** Files this frontend reads; any other file handed to it is ignored. */
export const TS_EXTENSIONS: readonly string[] = [".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"];
/** Expression nesting past this depth is an unknown part with reason "depth". */
export const MAX_EXPR_DEPTH = 200;
/** Statement nesting past this depth is not read; the file gets an error entry. */
export const MAX_STMT_DEPTH = 200;
/** Parse diagnostics kept per file. */
const MAX_ERRORS_PER_FILE = 20;
const UNKNOWN_TEXT = 80;

type Call = Extract<Expr, { k: "call" | "new" }>;
type FnNode = TS.FunctionDeclaration | TS.MethodDeclaration | TS.ConstructorDeclaration | TS.GetAccessorDeclaration | TS.SetAccessorDeclaration | TS.ArrowFunction | TS.FunctionExpression;

interface Arm {
  id: number;
  targets: Set<string>;
}

interface FnState {
  ir: FnIR;
  /** Owner-qualified path used to name nested functions: "Client.send", "createClient". */
  qual: string;
  isModule: boolean;
  params: Map<string, number>;
  reassigned: Set<string>;
  branches: number;
  /** Current arm, and the arms that enclose it (innermost last). */
  branch: number | undefined;
  arms: Arm[];
  loop: { name: string; over: Expr } | undefined;
  /** The next FnIR seq: calls and assigns numbered in the order they are recorded, the order they run in. */
  seq: number;
  /** The conditions the statement being lowered runs under (facts.ts CallGuard), outermost first. */
  guards: CallGuard[];
}

interface Work {
  fn: FnState;
  node: FnNode;
}

interface FileState {
  rel: string;
  sf: TS.SourceFile;
  /** Local name to the id it declares: a class, function, enum, or constant key. */
  decls: Map<string, string>;
  importsByLocal: Map<string, ImportIR>;
  /** Export name to the local name it exports. */
  exportsLocal: Map<string, string>;
  /** Export name to the module and name it re-exports. */
  exportsFrom: Map<string, { from: string; imported: string }>;
  stars: string[];
  lazy: Map<string, string>;
  /** ES5 classes: constructor name to the prototype methods assigned to it. */
  protoMethods: Map<string, string[]>;
  classes: ClassIR[];
  /** Module-level functions, made public at the end when the file exports them. */
  topFns: FnIR[];
  getters: Array<{ cls: ClassIR; fn: FnIR }>;
  moduleFn: FnState | undefined;
  work: Work[];
}

interface Program {
  language: LanguageId;
  fileSet: ReadonlySet<string>;
  packageName: string | undefined;
  ids: Set<string>;
  fns: FnIR[];
  classes: ClassIR[];
  enums: EnumIR[];
  imports: ImportIR[];
  constants: Record<string, Expr>;
  errors: ProgramFacts["errors"];
}

interface Cx {
  p: Program;
  f: FileState;
  /** The function calls and assigns are recorded in; undefined for decorator arguments. */
  fn: FnState | undefined;
}

interface Hint {
  name?: string;
  owner?: string;
  /** "module": a named module-level function; "method": a member of an object or ES5 class. */
  role?: "module" | "method";
}

function scriptKind(rel: string): TS.ScriptKind {
  if (rel.endsWith(".tsx")) return ts.ScriptKind.TSX;
  if (rel.endsWith(".jsx")) return ts.ScriptKind.JSX;
  return /\.[cm]?ts$/.test(rel) ? ts.ScriptKind.TS : ts.ScriptKind.JS;
}

function isTsFile(rel: string): boolean {
  return !/\.d\.[cm]?ts$/.test(rel) && TS_EXTENSIONS.some((extension) => rel.endsWith(extension));
}

function lineOf(f: FileState, node: TS.Node): number {
  return f.sf.getLineAndCharacterOfPosition(node.getStart(f.sf)).line + 1;
}

function refOf(f: FileState, node: TS.Node): SourceRef {
  return { file: f.rel, line: lineOf(f, node) };
}

function textOf(f: FileState, node: TS.Node): string {
  return clip(node.getText(f.sf).replace(/\s+/g, " "), UNKNOWN_TEXT);
}

function unknownOf(f: FileState, node: TS.Node, why?: string): Expr {
  return { k: "unknown", text: why ? `${why}: ${textOf(f, node)}` : textOf(f, node), at: refOf(f, node) };
}

function uniqueId(p: Program, base: string): string {
  if (!p.ids.has(base)) {
    p.ids.add(base);
    return base;
  }
  for (let n = 2; ; n += 1) {
    const id = `${base}~${n}`;
    if (!p.ids.has(id)) {
      p.ids.add(id);
      return id;
    }
  }
}

/** Parentheses, casts, non-null assertions, await, `Page<T>` used as a value, and the compiled-import comma `(0, f)`. */
function unwrap(node: TS.Expression): TS.Expression {
  let current = node;
  for (;;) {
    if (ts.isParenthesizedExpression(current) || ts.isAsExpression(current) || ts.isSatisfiesExpression(current) || ts.isNonNullExpression(current) || ts.isTypeAssertionExpression(current) || ts.isAwaitExpression(current) || ts.isExpressionWithTypeArguments(current)) {
      current = current.expression;
    } else if (ts.isBinaryExpression(current) && current.operatorToken.kind === ts.SyntaxKind.CommaToken && ts.isNumericLiteral(unwrap(current.left))) {
      current = current.right;
    } else {
      return current;
    }
  }
}

function hasModifier(node: TS.Node, kind: TS.SyntaxKind): boolean {
  return ts.canHaveModifiers(node) && (ts.getModifiers(node) ?? []).some((modifier) => modifier.kind === kind);
}

function propName(name: TS.PropertyName | TS.BindingName | undefined): string | undefined {
  if (!name) return undefined;
  if (ts.isIdentifier(name) || ts.isPrivateIdentifier(name) || ts.isStringLiteral(name) || ts.isNumericLiteral(name) || ts.isNoSubstitutionTemplateLiteral(name)) return name.text;
  if (ts.isComputedPropertyName(name)) {
    const inner = unwrap(name.expression);
    if (ts.isStringLiteralLike(inner) || ts.isNumericLiteral(inner)) return inner.text;
  }
  return undefined;
}

/** Dotted name of an identifier chain: "Core.APIResource", "this._client", "emails_1.Emails". */
function dottedName(node: TS.Expression): string | undefined {
  const parts: string[] = [];
  let current: TS.Expression = unwrap(node);
  for (;;) {
    if (ts.isIdentifier(current) || ts.isPrivateIdentifier(current)) {
      parts.push(current.text);
      break;
    }
    if (current.kind === ts.SyntaxKind.ThisKeyword) {
      parts.push("this");
      break;
    }
    if (ts.isPropertyAccessExpression(current)) {
      parts.push(current.name.text);
      current = unwrap(current.expression);
      continue;
    }
    if (ts.isElementAccessExpression(current) && ts.isStringLiteralLike(current.argumentExpression)) {
      parts.push(current.argumentExpression.text);
      current = unwrap(current.expression);
      continue;
    }
    return undefined;
  }
  return parts.reverse().join(".");
}

function entityName(name: TS.EntityName): string {
  const parts: string[] = [];
  let current: TS.EntityName = name;
  while (ts.isQualifiedName(current)) {
    parts.push(current.right.text);
    current = current.left;
  }
  parts.push(current.text);
  return parts.reverse().join(".");
}

/** A type annotation reduced to the name the call graph resolves: Foo<T> | undefined is "Foo". */
function typeText(f: FileState, node: TS.TypeNode | undefined): string | undefined {
  if (!node) return undefined;
  if (ts.isTypeReferenceNode(node)) return entityName(node.typeName);
  if (ts.isUnionTypeNode(node)) {
    const kept = node.types.filter((item) => item.kind !== ts.SyntaxKind.UndefinedKeyword && !(ts.isLiteralTypeNode(item) && item.literal.kind === ts.SyntaxKind.NullKeyword));
    return kept.length === 1 ? typeText(f, kept[0]) : textOf(f, node);
  }
  if (ts.isParenthesizedTypeNode(node)) return typeText(f, node.type);
  if (ts.isArrayTypeNode(node)) return `${typeText(f, node.elementType) ?? "unknown"}[]`;
  return textOf(f, node);
}

function isFnValue(node: TS.Expression | undefined): node is TS.ArrowFunction | TS.FunctionExpression {
  if (!node) return false;
  const inner = unwrap(node);
  return ts.isArrowFunction(inner) || ts.isFunctionExpression(inner);
}

function isRequireCall(node: TS.Expression): boolean {
  const inner = unwrap(node);
  return ts.isCallExpression(inner) && ts.isIdentifier(inner.expression) && inner.expression.text === "require" && inner.arguments.length === 1 && ts.isStringLiteralLike(inner.arguments[0]!);
}

/** require("x"), __importDefault(require("x")), require("x").y: the specifier and the name read off it. */
function requireOf(node: TS.Expression): { spec: string; imported: string } | undefined {
  let inner = unwrap(node);
  let imported = "*";
  if (ts.isPropertyAccessExpression(inner) && isRequireCall(inner.expression)) {
    imported = inner.name.text;
    inner = unwrap(inner.expression);
  }
  if (ts.isCallExpression(inner) && !isRequireCall(inner) && inner.arguments.length === 1 && /__import(Default|Star)$/.test(dottedName(inner.expression) ?? "")) inner = unwrap(inner.arguments[0]!);
  if (!ts.isCallExpression(inner) || !isRequireCall(inner)) return undefined;
  return { spec: (inner.arguments[0] as TS.StringLiteralLike).text, imported };
}

const RESOLVE_EXTENSIONS = [".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"];

/** The lowered file a specifier names: ./x.js meaning x.ts, a folder's index, the package's own name. */
function resolveSpec(p: Program, from: string, spec: string): string | undefined {
  let base: string;
  if (spec.startsWith(".")) {
    base = posix.normalize(posix.join(posix.dirname(from), spec));
  } else if (p.packageName && (spec === p.packageName || spec.startsWith(`${p.packageName}/`))) {
    const rest = spec.slice(p.packageName.length + 1);
    for (const prefix of ["", "src/"]) {
      const hit = resolveBase(p, `${prefix}${rest || "index"}`);
      if (hit) return hit;
    }
    return undefined;
  } else {
    return undefined;
  }
  return resolveBase(p, base);
}

function resolveBase(p: Program, base: string): string | undefined {
  if (p.fileSet.has(base)) return base;
  const stem = base.replace(/\.(m|c)?[jt]sx?$/, "");
  for (const extension of RESOLVE_EXTENSIONS) if (p.fileSet.has(`${stem}${extension}`)) return `${stem}${extension}`;
  for (const extension of RESOLVE_EXTENSIONS) if (p.fileSet.has(`${base}/index${extension}`)) return `${base}/index${extension}`;
  return undefined;
}

function addImport(cx: Cx, local: string, spec: string, imported: string): void {
  const ir: ImportIR = { file: cx.f.rel, local, from: resolveSpec(cx.p, cx.f.rel, spec) ?? spec, imported };
  cx.p.imports.push(ir);
  cx.f.importsByLocal.set(local, ir);
}

/** A re-export as an ImportIR the program index follows: `export { a as b } from "./x"`, `export * from "./x"`. */
function addReexport(cx: Cx, exported: string, from: string, imported: string): void {
  cx.p.imports.push({ file: cx.f.rel, local: exported, from, imported, reexport: true });
}

// ---- functions -------------------------------------------------------------------------------

function newFn(cx: Cx, init: { name: string; owner?: string; qual: string; node: TS.Node; visibility: FnIR["visibility"]; isStatic?: boolean; isAsync?: boolean; isModule?: boolean }): FnState {
  const end = cx.f.sf.getLineAndCharacterOfPosition(init.node.getEnd()).line + 1;
  const ir: FnIR = {
    id: uniqueId(cx.p, `${cx.f.rel}#${init.qual}`),
    name: init.name,
    ...(init.owner !== undefined ? { owner: init.owner } : {}),
    file: cx.f.rel,
    at: refOf(cx.f, init.node),
    endLine: end,
    visibility: init.visibility,
    isStatic: init.isStatic ?? false,
    isAsync: init.isAsync ?? false,
    params: [],
    assigns: [],
    calls: [],
    returns: [],
    annotations: [],
  };
  cx.p.fns.push(ir);
  return { ir, qual: init.qual, isModule: init.isModule ?? false, params: new Map(), reassigned: new Set(), branches: 0, branch: undefined, arms: [], loop: undefined, seq: 0, guards: [] };
}

function moduleFn(cx: Cx): FnState {
  if (!cx.f.moduleFn) cx.f.moduleFn = newFn(cx, { name: "<module>", qual: "<module>", node: cx.f.sf, visibility: "private", isModule: true });
  return cx.f.moduleFn;
}

function annotationsOf(cx: Cx, node: TS.Node): FnIR["annotations"] {
  if (!ts.canHaveDecorators(node)) return [];
  const out: FnIR["annotations"] = [];
  const bare: Cx = { ...cx, fn: undefined };
  for (const decorator of ts.getDecorators(node) ?? []) {
    const expression = unwrap(decorator.expression);
    const callee = ts.isCallExpression(expression) ? expression.expression : expression;
    const args = ts.isCallExpression(expression) ? lowerArgs(bare, expression.arguments, 0) : [];
    out.push({ name: dottedName(callee) ?? textOf(cx.f, callee), args, at: refOf(cx.f, decorator) });
  }
  return out;
}

/** A function value (arrow, function expression, object method) becomes its own FnIR. */
function lambdaOf(cx: Cx, node: TS.ArrowFunction | TS.FunctionExpression | TS.MethodDeclaration | TS.GetAccessorDeclaration | TS.SetAccessorDeclaration, hint: Hint = {}): Expr {
  const own = ts.isFunctionExpression(node) && node.name ? node.name.text : undefined;
  const name = hint.name ?? own ?? `<lambda@${lineOf(cx.f, node)}>`;
  const parent = cx.fn && !cx.fn.isModule ? cx.fn : undefined;
  const owner = hint.owner ?? parent?.ir.owner;
  const qual = parent && hint.role === undefined ? `${parent.qual}.${name}` : owner ? `${owner}.${name}` : name;
  const visible = hint.role !== undefined && !name.startsWith("_") && !name.startsWith("#");
  const fn = newFn(cx, { name, ...(owner !== undefined ? { owner } : {}), qual, node, visibility: visible ? "public" : "private", isAsync: hasModifier(node, ts.SyntaxKind.AsyncKeyword) });
  if (hint.role === "module") cx.f.topFns.push(fn.ir);
  if (hint.role === "module" && hint.owner === undefined) cx.f.decls.set(name, fn.ir.id);
  if (hint.role === "method" && owner !== undefined && cx.f.protoMethods.has(owner)) cx.f.protoMethods.get(owner)!.push(fn.ir.id);
  cx.f.work.push({ fn, node });
  return { k: "lambda", fn: fn.ir.id };
}

/** Names assigned anywhere in the body, nested functions left out. Iterative. */
function assignedNames(body: TS.Node): Set<string> {
  const out = new Set<string>();
  const stack: TS.Node[] = [body];
  while (stack.length > 0) {
    const node = stack.pop()!;
    if (node !== body && (ts.isFunctionLike(node) || ts.isClassLike(node))) continue;
    if (ts.isBinaryExpression(node) && node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment && node.operatorToken.kind <= ts.SyntaxKind.LastAssignment && ts.isIdentifier(node.left)) out.add(node.left.text);
    if ((ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) && ts.isIdentifier(node.operand) && (node.operator === ts.SyntaxKind.PlusPlusToken || node.operator === ts.SyntaxKind.MinusMinusToken)) out.add(node.operand.text);
    ts.forEachChild(node, (child) => {
      stack.push(child);
    });
  }
  return out;
}

/** return __awaiter(this, void 0, void 0, function* () { ... }): the generator's statements. */
function awaiterBody(statements: readonly TS.Statement[]): readonly TS.Statement[] | undefined {
  if (statements.length !== 1) return undefined;
  const only = statements[0]!;
  if (!ts.isReturnStatement(only) || !only.expression) return undefined;
  const call = unwrap(only.expression);
  if (!ts.isCallExpression(call) || !/__awaiter$/.test(dottedName(call.expression) ?? "")) return undefined;
  const last = call.arguments[call.arguments.length - 1];
  return last && ts.isFunctionExpression(last) ? last.body.statements : undefined;
}

function lowerBody(cx: Cx, item: Work): void {
  const { fn, node } = item;
  const fcx: Cx = { ...cx, fn };
  const body = node.body;
  fn.reassigned = body ? assignedNames(body) : new Set();
  let index = 0;
  const bound: Array<{ pattern: TS.BindingPattern; index: number; name: string }> = [];
  const initializers: Array<{ param: ParamIR; init: TS.Expression }> = [];
  for (const parameter of node.parameters) {
    if (ts.isIdentifier(parameter.name) && parameter.name.text === "this") continue;
    const name = ts.isIdentifier(parameter.name) ? parameter.name.text : `$${index}`;
    const type = typeText(cx.f, parameter.type);
    const param: ParamIR = { name, index, ...(parameter.questionToken ? { optional: true as const } : {}), variadic: parameter.dotDotDotToken !== undefined, keyword: false, ...(type !== undefined ? { type } : {}) };
    fn.ir.params.push(param);
    if (ts.isIdentifier(parameter.name)) fn.params.set(name, index);
    else bound.push({ pattern: parameter.name, index, name });
    if (parameter.initializer) initializers.push({ param, init: parameter.initializer });
    if (ts.isConstructorDeclaration(node) && ts.isIdentifier(parameter.name) && (ts.getModifiers(parameter) ?? []).length > 0) {
      recordAssign(fcx, `this.${name}`, paramRef(fn, name, index), refOf(cx.f, parameter), false, false);
    }
    index += 1;
  }
  for (const { param, init } of initializers) param.default = lowerExpr(fcx, init, 0);
  for (const { pattern, index: at, name } of bound) destructure(fcx, pattern, { k: "param", index: at, name }, 0, true);
  if (!body) return;
  if (!ts.isBlock(body)) {
    fn.ir.returns.push(lowerExpr(fcx, body, 0));
    return;
  }
  const unwrapped = awaiterBody(body.statements);
  if (unwrapped) fn.ir.isAsync = true;
  for (const statement of unwrapped ?? body.statements) lowerStatement(fcx, statement, 0);
}

function paramRef(fn: FnState, name: string, index: number): Expr {
  return fn.reassigned.has(name) ? { k: "var", name, at: fn.ir.at } : { k: "param", index, name };
}

// ---- assignments -----------------------------------------------------------------------------

function recordAssign(cx: Cx, target: string, value: Expr, at: SourceRef, append: boolean, declaration: boolean): void {
  const fn = cx.fn;
  if (!fn) return;
  fn.ir.assigns.push({ target, value, at, ...(fn.branch !== undefined ? { branch: fn.branch } : {}), ...(append ? { append: true } : {}), seq: fn.seq++ });
  if (!declaration) for (const arm of fn.arms) arm.targets.add(target);
}

/** The value a dotted target holds before an assignment: "this.x" is field(this, x), "options.x" reads the parameter. */
function targetExpr(fn: FnState | undefined, target: string, at: SourceRef): Expr {
  const [head = target, ...rest] = target.split(".");
  const index = fn?.params.get(head);
  let expr: Expr = fn && index !== undefined ? paramRef(fn, head, index) : { k: "var", name: head, at };
  for (const name of rest) expr = { k: "field", obj: expr, name, at };
  return expr;
}

function destructure(cx: Cx, pattern: TS.BindingPattern | TS.ObjectLiteralExpression | TS.ArrayLiteralExpression, source: Expr, depth: number, declaration: boolean): void {
  const at = refOf(cx.f, pattern);
  if (depth > 16) return;
  const bind = (name: TS.Node, value: Expr): void => {
    if (ts.isIdentifier(name)) recordAssign(cx, name.text, value, refOf(cx.f, name), false, declaration);
    else if (ts.isObjectBindingPattern(name) || ts.isArrayBindingPattern(name) || ts.isObjectLiteralExpression(name) || ts.isArrayLiteralExpression(name)) destructure(cx, name, value, depth + 1, declaration);
    else {
      const target = dottedName(name as TS.Expression);
      if (target) recordAssign(cx, target, value, refOf(cx.f, name), false, declaration);
    }
  };
  // A destructuring default applies when the value is undefined: nullish.
  const withDefault = (value: Expr, init: TS.Expression | undefined): Expr => (init ? { k: "cond", branches: [value, lowerExpr(cx, init, depth + 1)], short: "nullish" } : value);
  if (ts.isObjectBindingPattern(pattern)) {
    for (const element of pattern.elements) {
      if (element.dotDotDotToken) {
        bind(element.name, source);
        continue;
      }
      const key = propName(element.propertyName ?? element.name);
      if (key === undefined) continue;
      bind(element.name, withDefault({ k: "field", obj: source, name: key, at }, element.initializer));
    }
  } else if (ts.isArrayBindingPattern(pattern)) {
    pattern.elements.forEach((element, index) => {
      if (ts.isOmittedExpression(element)) return;
      bind(element.name, element.dotDotDotToken ? source : withDefault({ k: "field", obj: source, name: String(index), at }, element.initializer));
    });
  } else if (ts.isObjectLiteralExpression(pattern)) {
    for (const property of pattern.properties) {
      if (ts.isShorthandPropertyAssignment(property)) bind(property.name, withDefault({ k: "field", obj: source, name: property.name.text, at }, property.objectAssignmentInitializer));
      else if (ts.isPropertyAssignment(property)) {
        const key = propName(property.name);
        if (key === undefined) continue;
        const inner = property.initializer;
        if (ts.isBinaryExpression(inner) && inner.operatorToken.kind === ts.SyntaxKind.EqualsToken) bind(inner.left, withDefault({ k: "field", obj: source, name: key, at }, inner.right));
        else bind(inner, { k: "field", obj: source, name: key, at });
      } else if (ts.isSpreadAssignment(property)) bind(property.expression, source);
    }
  } else {
    pattern.elements.forEach((element, index) => {
      if (ts.isOmittedExpression(element)) return;
      if (ts.isSpreadElement(element)) bind(element.expression, source);
      else bind(element, { k: "field", obj: source, name: String(index), at });
    });
  }
}

function mentions(node: TS.Node, name: string): boolean {
  const stack: TS.Node[] = [node];
  while (stack.length > 0) {
    const current = stack.pop()!;
    if (ts.isIdentifier(current) && current.text === name) return true;
    ts.forEachChild(current, (child) => {
      stack.push(child);
    });
  }
  return false;
}

function lowerAssignment(cx: Cx, node: TS.BinaryExpression, depth: number): Expr {
  const op = node.operatorToken.kind;
  const left = unwrap(node.left);
  const at = refOf(cx.f, node);
  if (op === ts.SyntaxKind.EqualsToken && (ts.isObjectLiteralExpression(left) || ts.isArrayLiteralExpression(left))) {
    const value = lowerExpr(cx, node.right, depth + 1);
    destructure(cx, left, value, depth + 1, false);
    return value;
  }
  const target = dottedName(left);
  const right = unwrap(node.right);
  if (target && op === ts.SyntaxKind.EqualsToken && cx.fn?.isModule && commonJsExport(cx, target, right)) return { k: "null" };
  const proto = target ? /^([\w$]+)\.prototype(?:\.([\w$]+))?$/.exec(target) : null;
  if (proto && op === ts.SyntaxKind.EqualsToken) {
    const owner = proto[1]!;
    if (!cx.f.protoMethods.has(owner)) cx.f.protoMethods.set(owner, []);
    if (proto[2] && isFnValue(right)) return lambdaOf(cx, right as TS.ArrowFunction | TS.FunctionExpression, { name: proto[2], owner, role: "method" });
    if (!proto[2] && ts.isObjectLiteralExpression(right)) return lowerObject(cx, right, depth + 1, { owner, role: "method" });
  }
  const leaf = target?.split(".").pop();
  const owner = target && leaf && target !== leaf ? target.slice(0, target.length - leaf.length - 1) : undefined;
  const nested = cx.fn !== undefined && !cx.fn.isModule;
  const hint: Hint | undefined = leaf && isFnValue(right) ? (nested ? { name: leaf } : owner === undefined ? { name: leaf, role: "module" } : { name: leaf, owner, role: "method" }) : undefined;
  const value = hint ? lambdaOf(cx, right as TS.ArrowFunction | TS.FunctionExpression, hint) : lowerExpr(cx, node.right, depth + 1);
  if (!target) {
    // result[fields[key]] = config[key]: a key computed at run time. Recorded as `result[]`, so the object is
    // known to hold keys the reader cannot name instead of looking empty.
    const holder = ts.isElementAccessExpression(left) ? dottedName(unwrap(left.expression)) : undefined;
    if (holder && !holder.includes(".")) recordAssign(cx, `${holder}[]`, value, at, false, false);
    return value;
  }
  // OpenAI.Chat = Chat after the class: a static member of a class of this file.
  const staticOf = !nested && owner !== undefined && leaf !== undefined ? cx.f.classes.find((cls) => cls.name === owner) : undefined;
  if (staticOf && op === ts.SyntaxKind.EqualsToken) staticOf.constants[leaf!] = value;
  if (op === ts.SyntaxKind.EqualsToken) {
    recordAssign(cx, target, value, at, false, false);
    return value;
  }
  if (op === ts.SyntaxKind.PlusEqualsToken) {
    const loop = cx.fn?.loop;
    if (loop && mentions(node.right, loop.name)) {
      const parts = value.k === "concat" ? value.parts : [value];
      const first = parts[0];
      const sep = first?.k === "lit" && parts.length > 1 ? first.v : "";
      const rest = sep ? parts.slice(1) : parts;
      const each: Expr = rest.length === 1 ? rest[0]! : { k: "concat", parts: rest };
      recordAssign(cx, target, { k: "loopJoin", seed: targetExpr(cx.fn, target, at), each, over: loop.over, sep }, at, false, false);
    } else {
      recordAssign(cx, target, value, at, true, false);
    }
    return value;
  }
  if (op === ts.SyntaxKind.QuestionQuestionEqualsToken || op === ts.SyntaxKind.BarBarEqualsToken) {
    const merged: Expr = { k: "cond", branches: [targetExpr(cx.fn, target, at), value], short: op === ts.SyntaxKind.QuestionQuestionEqualsToken ? "nullish" : "or" };
    recordAssign(cx, target, merged, at, false, false);
    return merged;
  }
  recordAssign(cx, target, unknownOf(cx.f, node), at, false, false);
  return value;
}

/** module.exports = X, exports.X = Y, module.exports.X = Y. True when the assignment was an export. */
function commonJsExport(cx: Cx, target: string, right: TS.Expression): boolean {
  const f = cx.f;
  if (target === "module.exports") {
    if (ts.isObjectLiteralExpression(right)) {
      for (const property of right.properties) {
        if (ts.isShorthandPropertyAssignment(property)) f.exportsLocal.set(property.name.text, property.name.text);
        else if (ts.isPropertyAssignment(property) && ts.isIdentifier(unwrap(property.initializer))) {
          const key = propName(property.name);
          if (key !== undefined) f.exportsLocal.set(key, (unwrap(property.initializer) as TS.Identifier).text);
        }
      }
    }
    exportValue(cx, "default", right);
    return true;
  }
  const named = /^(?:module\.)?exports\.([\w$]+)$/.exec(target);
  if (!named) return false;
  if (ts.isVoidExpression(right)) return true;
  exportValue(cx, named[1]!, right);
  return true;
}

function exportValue(cx: Cx, name: string, value: TS.Expression): void {
  const f = cx.f;
  if (ts.isIdentifier(value)) {
    f.exportsLocal.set(name, value.text);
    return;
  }
  const required = requireOf(value);
  if (required) {
    const from = resolveSpec(cx.p, f.rel, required.spec);
    if (from) {
      f.exportsFrom.set(name, { from, imported: required.imported === "*" ? "default" : required.imported });
      addReexport(cx, name, from, required.imported === "*" ? "default" : required.imported);
    }
    return;
  }
  if (ts.isClassExpression(value)) {
    const cls = lowerClass(cx, value, value.name?.text ?? name);
    f.exportsLocal.set(name, cls.name);
    return;
  }
  if (isFnValue(value)) {
    lambdaOf(cx, value as TS.ArrowFunction | TS.FunctionExpression, { name, role: "module" });
    f.exportsLocal.set(name, name);
    return;
  }
  const key = `${f.rel}#${name}`;
  const lowered = ts.isObjectLiteralExpression(value) ? lowerObject(cx, value, 0, { owner: name, role: "method" }) : lowerExpr(cx, value, 0);
  cx.p.constants[key] = lowered;
  recordAssign(cx, name === "default" ? "module.exports" : `exports.${name}`, lowered, refOf(f, value), false, false);
  if (!f.decls.has(name)) f.decls.set(name, key);
  f.exportsLocal.set(name, name);
}

// ---- expressions -----------------------------------------------------------------------------

function lowerArgs(cx: Cx, args: readonly TS.Expression[] | undefined, depth: number): Arg[] {
  return (args ?? []).map((arg): Arg => (ts.isSpreadElement(arg) ? { value: lowerExpr(cx, arg.expression, depth + 1), spread: true } : { value: lowerExpr(cx, arg, depth + 1) }));
}

function lowerObject(cx: Cx, node: TS.ObjectLiteralExpression, depth: number, hint?: Hint): Expr {
  const entries: Array<{ key: string; value: Expr }> = [];
  const spreads: Expr[] = [];
  for (const property of node.properties) {
    if (ts.isSpreadAssignment(property)) {
      spreads.push(lowerExpr(cx, property.expression, depth + 1));
      continue;
    }
    const key = propName(property.name) ?? (property.name ? `[${textOf(cx.f, property.name)}]` : undefined);
    if (key === undefined) continue;
    const member: Hint = { name: key, ...(hint?.owner !== undefined ? { owner: hint.owner, role: hint.role ?? "method" } : {}) };
    if (ts.isShorthandPropertyAssignment(property)) entries.push({ key, value: identifier(cx, property.name) });
    else if (ts.isPropertyAssignment(property)) entries.push({ key, value: isFnValue(property.initializer) ? lambdaOf(cx, unwrap(property.initializer) as TS.ArrowFunction | TS.FunctionExpression, member) : lowerExpr(cx, property.initializer, depth + 1) });
    else if (ts.isMethodDeclaration(property) || ts.isGetAccessorDeclaration(property) || ts.isSetAccessorDeclaration(property)) entries.push({ key, value: lambdaOf(cx, property, member) });
  }
  return { k: "obj", entries, spreads };
}

function identifier(cx: Cx, node: TS.Identifier): Expr {
  if (node.text === "undefined") return { k: "null" };
  const fn = cx.fn;
  const index = fn?.params.get(node.text);
  if (fn && index !== undefined) return paramRef(fn, node.text, index);
  return { k: "var", name: node.text, at: refOf(cx.f, node) };
}

/** Operands of a left- or right-nested chain of one operator, in source order. Iterative. */
function chain(node: TS.BinaryExpression, kinds: readonly TS.SyntaxKind[]): TS.Expression[] {
  const out: TS.Expression[] = [];
  const stack: TS.Expression[] = [node];
  while (stack.length > 0) {
    const current = stack.pop()!;
    if (ts.isBinaryExpression(current) && kinds.includes(current.operatorToken.kind)) {
      stack.push(current.right, current.left);
    } else {
      out.push(current);
    }
  }
  return out;
}

function concatOf(parts: Expr[], at: SourceRef): Expr {
  const merged: Expr[] = [];
  for (const part of parts) {
    const flat = part.k === "concat" ? part.parts : [part];
    for (const item of flat) {
      const last = merged[merged.length - 1];
      if (item.k === "lit" && last?.k === "lit") merged[merged.length - 1] = { k: "lit", v: last.v + item.v, at: last.at };
      else if (!(item.k === "lit" && item.v === "")) merged.push(item);
    }
  }
  if (merged.length === 0) return { k: "lit", v: "", at };
  return merged.length === 1 ? merged[0]! : { k: "concat", parts: merged };
}

function templateOf(cx: Cx, node: TS.TemplateLiteral, depth: number): Expr {
  const at = refOf(cx.f, node);
  if (ts.isNoSubstitutionTemplateLiteral(node)) return { k: "lit", v: node.text, at };
  const parts: Expr[] = [{ k: "lit", v: node.head.text, at }];
  for (const span of node.templateSpans) {
    parts.push(lowerExpr(cx, span.expression, depth + 1), { k: "lit", v: span.literal.text, at });
  }
  return concatOf(parts, at);
}

function recordCall(cx: Cx, call: Call): Call {
  if (cx.fn) cx.fn.ir.calls.push({ expr: call, at: call.at, seq: cx.fn.seq++, ...(cx.fn.guards.length > 0 ? { guard: [...cx.fn.guards] } : {}) });
  return call;
}

/** A name or a chain of names (`method`, `options.method`): lowering it records no call. */
function isNameChain(node: TS.Expression): boolean {
  if (ts.isIdentifier(node)) return true;
  return ts.isPropertyAccessExpression(node) && ts.isIdentifier(node.name) && (isNameChain(node.expression) || node.expression.kind === ts.SyntaxKind.ThisKeyword);
}

/** The guards of a condition: `x === "A"`, `x !== "A"`, `a && b`, parentheses (facts.ts CallGuard). */
function guardsOfCondition(cx: Cx, node: TS.Expression): CallGuard[] | undefined {
  if (ts.isParenthesizedExpression(node)) return guardsOfCondition(cx, node.expression);
  if (!ts.isBinaryExpression(node)) return undefined;
  const op = node.operatorToken.kind;
  if (op === ts.SyntaxKind.AmpersandAmpersandToken) {
    const out = [...(guardsOfCondition(cx, node.left) ?? []), ...(guardsOfCondition(cx, node.right) ?? [])];
    return out.length > 0 ? out : undefined;
  }
  const negate = op === ts.SyntaxKind.ExclamationEqualsEqualsToken || op === ts.SyntaxKind.ExclamationEqualsToken;
  if (!negate && op !== ts.SyntaxKind.EqualsEqualsEqualsToken && op !== ts.SyntaxKind.EqualsEqualsToken) return undefined;
  const literal = (side: TS.Expression): side is TS.StringLiteral | TS.NoSubstitutionTemplateLiteral => ts.isStringLiteral(side) || ts.isNoSubstitutionTemplateLiteral(side);
  const [subject, value] = literal(node.right) ? [node.left, node.right] : literal(node.left) ? [node.right, node.left] : [undefined, undefined];
  if (!subject || !value || !isNameChain(subject)) return undefined;
  return [{ test: lowerExpr(cx, subject, 0), eq: [value.text], ...(negate ? { negate: true } : {}) }];
}

/** Guards per arm of an if/else-if chain: its own, and the negation of each earlier single comparison. */
function ifArmGuards(cx: Cx, conditions: ReadonlyArray<TS.Expression | undefined>): CallGuard[][] {
  const earlier: CallGuard[] = [];
  return conditions.map((condition) => {
    const own = condition ? guardsOfCondition(cx, condition) : undefined;
    const arm = [...earlier, ...(own ?? [])];
    if (own && own.length === 1) earlier.push(own[0]!.negate ? { test: own[0]!.test, eq: own[0]!.eq } : { ...own[0]!, negate: true });
    return arm;
  });
}

/** Calls the module code makes to declare exports: defineProperty getters and __exportStar. */
function moduleCall(cx: Cx, node: TS.CallExpression): boolean {
  const callee = dottedName(node.expression) ?? "";
  const [first, second, third] = node.arguments;
  if (/(^|\.)__exportStar$|(^|\.)__export$/.test(callee) && first) {
    const required = requireOf(first);
    const from = required ? resolveSpec(cx.p, cx.f.rel, required.spec) : undefined;
    if (from) {
      cx.f.stars.push(from);
      addReexport(cx, "*", from, "*");
    }
    return Boolean(required);
  }
  if (callee === "Object.defineProperty" && first && ts.isIdentifier(unwrap(first)) && (unwrap(first) as TS.Identifier).text === "exports" && second && ts.isStringLiteralLike(second) && third && ts.isObjectLiteralExpression(unwrap(third))) {
    if (second.text === "__esModule") return true;
    const getter = (unwrap(third) as TS.ObjectLiteralExpression).properties.find((property) => propName(property.name) === "get");
    const fnNode = getter && ts.isPropertyAssignment(getter) ? unwrap(getter.initializer) : getter;
    const ret = fnNode && (ts.isFunctionExpression(fnNode) || ts.isMethodDeclaration(fnNode) || ts.isArrowFunction(fnNode)) ? returned(fnNode) : undefined;
    if (!ret) return false;
    const inner = unwrap(ret);
    const required = requireOf(inner);
    if (required) {
      const from = resolveSpec(cx.p, cx.f.rel, required.spec) ?? required.spec;
      cx.f.lazy.set(second.text, from);
      if (cx.p.fileSet.has(from)) {
        cx.f.exportsFrom.set(second.text, { from, imported: required.imported === "*" ? "default" : required.imported });
        addReexport(cx, second.text, from, required.imported === "*" ? "default" : required.imported);
      }
      return true;
    }
    if (ts.isPropertyAccessExpression(inner) && ts.isIdentifier(inner.expression)) {
      const imported = cx.f.importsByLocal.get(inner.expression.text);
      if (imported) {
        cx.f.exportsFrom.set(second.text, { from: imported.from, imported: inner.name.text });
        addReexport(cx, second.text, imported.from, inner.name.text);
      } else cx.f.exportsLocal.set(second.text, inner.name.text);
      return true;
    }
    if (ts.isIdentifier(inner)) {
      cx.f.exportsLocal.set(second.text, inner.text);
      return true;
    }
  }
  return false;
}

function returned(node: TS.FunctionExpression | TS.MethodDeclaration | TS.ArrowFunction): TS.Expression | undefined {
  const body = node.body;
  if (!body) return undefined;
  if (!ts.isBlock(body)) return body;
  const statement = body.statements.find(ts.isReturnStatement);
  return statement?.expression;
}

function lowerExpr(cx: Cx, input: TS.Expression, depth: number, hint?: Hint): Expr {
  const f = cx.f;
  const node = unwrap(input);
  if (depth > MAX_EXPR_DEPTH) return unknownOf(f, node, "depth");
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return { k: "lit", v: node.text, at: refOf(f, node) };
  if (ts.isNumericLiteral(node)) return { k: "num", v: Number(node.text) };
  if (ts.isIdentifier(node)) return identifier(cx, node);
  switch (node.kind) {
    case ts.SyntaxKind.TrueKeyword:
      return { k: "bool", v: true };
    case ts.SyntaxKind.FalseKeyword:
      return { k: "bool", v: false };
    case ts.SyntaxKind.NullKeyword:
      return { k: "null" };
    case ts.SyntaxKind.ThisKeyword:
      return { k: "var", name: "this", at: refOf(f, node) };
    case ts.SyntaxKind.SuperKeyword:
      return { k: "var", name: "super", at: refOf(f, node) };
    default:
      break;
  }
  if (ts.isTemplateExpression(node)) return templateOf(cx, node, depth);
  if (ts.isTaggedTemplateExpression(node)) return templateOf(cx, node.template, depth);
  if (ts.isPropertyAccessExpression(node)) return { k: "field", obj: lowerExpr(cx, node.expression, depth + 1), name: node.name.text, at: refOf(f, node) };
  if (ts.isElementAccessExpression(node)) {
    const key = unwrap(node.argumentExpression);
    const obj = lowerExpr(cx, node.expression, depth + 1);
    if (ts.isStringLiteralLike(key) || ts.isNumericLiteral(key)) return { k: "field", obj, name: key.text, at: refOf(f, node) };
    lowerExpr(cx, key, depth + 1);
    return unknownOf(f, node);
  }
  if (ts.isCallExpression(node)) {
    if (cx.fn?.isModule && moduleCall(cx, node)) return { k: "null" };
    const callee = node.expression.kind === ts.SyntaxKind.ImportKeyword ? ({ k: "var", name: "import", at: refOf(f, node) } as Expr) : lowerExpr(cx, node.expression, depth + 1);
    const args = lowerArgs(cx, node.arguments, depth);
    const call = recordCall(cx, { k: "call", callee, args, at: refOf(f, node) });
    if (ts.isPropertyAccessExpression(unwrap(node.expression)) && (unwrap(node.expression) as TS.PropertyAccessExpression).name.text === "push") {
      const target = dottedName((unwrap(node.expression) as TS.PropertyAccessExpression).expression);
      if (target) for (const arg of args) recordAssign(cx, target, arg.value, call.at, true, false);
    }
    return call;
  }
  if (ts.isNewExpression(node)) {
    const type = dottedName(node.expression) ?? textOf(f, node.expression);
    return recordCall(cx, { k: "new", type, args: lowerArgs(cx, node.arguments, depth), at: refOf(f, node) });
  }
  if (ts.isBinaryExpression(node)) {
    const op = node.operatorToken.kind;
    if (op >= ts.SyntaxKind.FirstAssignment && op <= ts.SyntaxKind.LastAssignment) return lowerAssignment(cx, node, depth);
    if (op === ts.SyntaxKind.PlusToken) return concatOf(chain(node, [ts.SyntaxKind.PlusToken]).map((part) => lowerExpr(cx, part, depth + 1)), refOf(f, node));
    if (op === ts.SyntaxKind.BarBarToken || op === ts.SyntaxKind.QuestionQuestionToken) {
      // a || b || c and a ?? b ?? c keep their operator; a chain that mixes them is a plain cond.
      const or = chain(node, [ts.SyntaxKind.BarBarToken]);
      const nullish = chain(node, [ts.SyntaxKind.QuestionQuestionToken]);
      const mixed = chain(node, [ts.SyntaxKind.BarBarToken, ts.SyntaxKind.QuestionQuestionToken]);
      const short = mixed.length === or.length ? "or" : mixed.length === nullish.length ? "nullish" : undefined;
      return { k: "cond", branches: mixed.map((part) => lowerExpr(cx, part, depth + 1)), ...(short ? { short } : {}) };
    }
    if (op === ts.SyntaxKind.AmpersandAmpersandToken) {
      lowerExpr(cx, node.left, depth + 1);
      return lowerExpr(cx, node.right, depth + 1);
    }
    if (op === ts.SyntaxKind.CommaToken) {
      const parts = chain(node, [ts.SyntaxKind.CommaToken]).map((part) => lowerExpr(cx, part, depth + 1));
      return parts[parts.length - 1]!;
    }
    lowerExpr(cx, node.left, depth + 1);
    lowerExpr(cx, node.right, depth + 1);
    return unknownOf(f, node);
  }
  if (ts.isConditionalExpression(node)) {
    const test = lowerExpr(cx, node.condition, depth + 1);
    return { k: "cond", branches: [lowerExpr(cx, node.whenTrue, depth + 1), lowerExpr(cx, node.whenFalse, depth + 1)], test };
  }
  if (ts.isObjectLiteralExpression(node)) return lowerObject(cx, node, depth, hint);
  if (ts.isArrayLiteralExpression(node)) return { k: "arr", items: node.elements.map((item) => (ts.isSpreadElement(item) ? lowerExpr(cx, item.expression, depth + 1) : lowerExpr(cx, item, depth + 1))) };
  if (ts.isArrowFunction(node) || ts.isFunctionExpression(node)) return lambdaOf(cx, node, hint);
  if (ts.isClassExpression(node)) return { k: "var", name: lowerClass(cx, node, hint?.name ?? node.name?.text).name, at: refOf(f, node) };
  if (ts.isVoidExpression(node)) {
    lowerExpr(cx, node.expression, depth + 1);
    return { k: "null" };
  }
  if (ts.isPrefixUnaryExpression(node) && node.operator === ts.SyntaxKind.MinusToken && ts.isNumericLiteral(node.operand)) return { k: "num", v: -Number(node.operand.text) };
  // /\/$/g is new RegExp("\\/$", "g"): the evaluator applies it in replace(). Not a call of the program.
  if (ts.isRegularExpressionLiteral(node)) {
    const match = /^\/(.*)\/([a-z]*)$/s.exec(node.text);
    if (match) return { k: "new", type: "RegExp", args: [{ value: { k: "lit", v: match[1]!, at: refOf(f, node) } }, { value: { k: "lit", v: match[2]!, at: refOf(f, node) } }], at: refOf(f, node) };
  }
  if (ts.isYieldExpression(node)) return node.expression ? lowerExpr(cx, node.expression, depth + 1) : { k: "null" };
  if (ts.isSpreadElement(node)) return lowerExpr(cx, node.expression, depth + 1);
  // Anything else (typeof, delete, ++, comparisons, JSX, regular expressions): its calls still count.
  ts.forEachChild(node, (child) => {
    if (ts.isExpression(child)) lowerExpr(cx, child, depth + 1);
  });
  return unknownOf(f, node);
}

// ---- statements ------------------------------------------------------------------------------

function lowerDeclaration(cx: Cx, declaration: TS.VariableDeclaration, isModule: boolean, exported: boolean): void {
  const f = cx.f;
  const init = declaration.initializer;
  if (!init) return;
  const at = refOf(f, declaration);
  const required = requireOf(init);
  if (ts.isIdentifier(declaration.name)) {
    const name = declaration.name.text;
    if (isModule && isCompilerHelper(name, init)) return;
    if (exported) f.exportsLocal.set(name, name);
    if (required) {
      addImport(cx, name, required.spec, required.imported);
      return;
    }
    const inner = unwrap(init);
    if (isFnValue(inner)) {
      const value = lambdaOf(cx, inner as TS.ArrowFunction | TS.FunctionExpression, isModule ? { name, role: "module" } : { name });
      recordAssign(cx, name, value, at, false, true);
      return;
    }
    if (ts.isClassExpression(inner)) {
      lowerClass(cx, inner, name);
      return;
    }
    const frozen = ts.isCallExpression(inner) && dottedName(inner.expression) === "Object.freeze" && inner.arguments[0] ? unwrap(inner.arguments[0]) : inner;
    const value = ts.isObjectLiteralExpression(frozen) ? lowerObject(cx, frozen, 0, isModule ? { owner: name, role: "method" } : undefined) : lowerExpr(cx, init, 0);
    recordAssign(cx, name, value, at, false, true);
    if (isModule) {
      const key = `${f.rel}#${name}`;
      cx.p.constants[key] = value;
      if (!f.decls.has(name)) f.decls.set(name, key);
      if (ts.isObjectLiteralExpression(frozen)) literalEnum(cx, name, frozen);
    }
    return;
  }
  if (required && ts.isObjectBindingPattern(declaration.name)) {
    for (const element of declaration.name.elements) {
      const imported = propName(element.propertyName ?? element.name);
      if (imported !== undefined && ts.isIdentifier(element.name)) addImport(cx, element.name.text, required.spec, required.imported === "*" ? imported : required.imported);
    }
    return;
  }
  const value = lowerExpr(cx, init, 0);
  destructure(cx, declaration.name, value, 0, true);
  if (isModule && ts.isObjectBindingPattern(declaration.name)) {
    for (const element of declaration.name.elements) {
      if (!ts.isIdentifier(element.name)) continue;
      const key = propName(element.propertyName ?? element.name);
      if (key === undefined) continue;
      cx.p.constants[`${f.rel}#${element.name.text}`] = { k: "field", obj: value, name: key, at };
      if (!f.decls.has(element.name.text)) f.decls.set(element.name.text, `${f.rel}#${element.name.text}`);
      if (exported) f.exportsLocal.set(element.name.text, element.name.text);
    }
  }
}

/** var __awaiter = (this && this.__awaiter) || function () {...}: a helper tsc or tslib emits, not SDK code. */
function isCompilerHelper(name: string, init: TS.Expression): boolean {
  if (!/^__[A-Za-z]+$/.test(name)) return false;
  const inner = unwrap(init);
  return ts.isBinaryExpression(inner) && inner.operatorToken.kind === ts.SyntaxKind.BarBarToken;
}

/** A module-level object whose every value is a string or number literal reads like an enum. */
function literalEnum(cx: Cx, name: string, node: TS.ObjectLiteralExpression): void {
  const members: Record<string, string | number> = {};
  for (const property of node.properties) {
    if (!ts.isPropertyAssignment(property)) return;
    const key = propName(property.name);
    const value = unwrap(property.initializer);
    if (key === undefined) return;
    if (ts.isStringLiteralLike(value)) members[key] = value.text;
    else if (ts.isNumericLiteral(value)) members[key] = Number(value.text);
    else return;
  }
  if (Object.keys(members).length === 0) return;
  cx.p.enums.push({ id: uniqueId(cx.p, `${cx.f.rel}#${name}`), name, file: cx.f.rel, members });
}

function lowerEnum(cx: Cx, node: TS.EnumDeclaration): void {
  const members: Record<string, string | number> = {};
  let next = 0;
  for (const member of node.members) {
    const key = propName(member.name);
    if (key === undefined) continue;
    const init = member.initializer ? unwrap(member.initializer) : undefined;
    if (!init) members[key] = next;
    else if (ts.isStringLiteralLike(init)) members[key] = init.text;
    else if (ts.isNumericLiteral(init)) members[key] = Number(init.text);
    else if (ts.isPrefixUnaryExpression(init) && init.operator === ts.SyntaxKind.MinusToken && ts.isNumericLiteral(init.operand)) members[key] = -Number(init.operand.text);
    else continue;
    const value = members[key];
    if (typeof value === "number") next = value + 1;
  }
  const id = uniqueId(cx.p, `${cx.f.rel}#${node.name.text}`);
  cx.p.enums.push({ id, name: node.name.text, file: cx.f.rel, members });
  cx.f.decls.set(node.name.text, id);
  if (hasModifier(node, ts.SyntaxKind.ExportKeyword)) cx.f.exportsLocal.set(node.name.text, node.name.text);
}

/**
 * A loop body may run zero times: one arm of a conditional with no else, so a name it reassigns keeps its
 * earlier value as an alternative (`req = await hook(req)` in a loop over hooks). A loop join
 * (`path += "/" + s` over a list) stays a plain assignment: it already reads every element and the empty list.
 */
function lowerLoopBody(cx: Cx, body: TS.Statement, end: TS.Node, depth: number): void {
  lowerArms(cx, [statementsOf(body)], false, end, depth, true);
}

/** Arms of one conditional, each lowered under its own branch id, then the synthetic T = T assigns. */
function lowerArms(cx: Cx, arms: ReadonlyArray<readonly TS.Statement[]>, exhaustive: boolean, end: TS.Node, depth: number, loop = false, guards: ReadonlyArray<readonly CallGuard[]> = []): void {
  const fn = cx.fn;
  if (!fn) return;
  const saved = { branch: fn.branch, arms: fn.arms, guards: fn.guards };
  const states: Arm[] = [];
  for (const [index, statements] of arms.entries()) {
    fn.branches += 1;
    const arm: Arm = { id: fn.branches, targets: new Set() };
    states.push(arm);
    fn.branch = arm.id;
    fn.arms = [...saved.arms, arm];
    fn.guards = [...saved.guards, ...(guards[index] ?? [])];
    const first = fn.ir.assigns.length;
    for (const statement of statements) lowerStatement(cx, statement, depth + 1);
    if (loop) {
      for (const assign of fn.ir.assigns.slice(first)) {
        if (assign.value.k !== "loopJoin" || assign.branch !== arm.id) continue;
        delete assign.branch;
        arm.targets.delete(assign.target);
      }
    }
  }
  if (!exhaustive) {
    fn.branches += 1;
    states.push({ id: fn.branches, targets: new Set() });
  }
  fn.branch = saved.branch;
  fn.arms = saved.arms;
  fn.guards = saved.guards;
  const targets = new Set(states.flatMap((arm) => [...arm.targets]));
  const at: SourceRef = { file: cx.f.rel, line: cx.f.sf.getLineAndCharacterOfPosition(end.getEnd()).line + 1 };
  for (const arm of states) {
    for (const target of targets) {
      if (!arm.targets.has(target)) fn.ir.assigns.push({ target, value: targetExpr(cx.fn, target, at), at, branch: arm.id, seq: fn.seq++ });
    }
  }
}

function statementsOf(statement: TS.Statement): readonly TS.Statement[] {
  return ts.isBlock(statement) ? statement.statements : [statement];
}

function lowerStatement(cx: Cx, statement: TS.Statement, depth: number): void {
  const f = cx.f;
  if (depth > MAX_STMT_DEPTH) {
    cx.p.errors.push({ file: f.rel, line: lineOf(f, statement), reason: `statements nested deeper than ${MAX_STMT_DEPTH} were not read` });
    return;
  }
  const fn = cx.fn;
  if (ts.isBlock(statement)) {
    for (const inner of statement.statements) lowerStatement(cx, inner, depth + 1);
  } else if (ts.isVariableStatement(statement)) {
    if (hasModifier(statement, ts.SyntaxKind.DeclareKeyword)) return;
    const exported = hasModifier(statement, ts.SyntaxKind.ExportKeyword);
    for (const declaration of statement.declarationList.declarations) lowerDeclaration(cx, declaration, fn?.isModule ?? false, exported);
  } else if (ts.isExpressionStatement(statement)) {
    lowerExpr(cx, statement.expression, 0);
  } else if (ts.isReturnStatement(statement)) {
    if (statement.expression) fn?.ir.returns.push(lowerExpr(cx, statement.expression, 0));
  } else if (ts.isIfStatement(statement)) {
    const arms: Array<readonly TS.Statement[]> = [];
    const conditions: Array<TS.Expression | undefined> = [];
    let current: TS.IfStatement = statement;
    let exhaustive = false;
    for (;;) {
      lowerExpr(cx, current.expression, 0);
      arms.push(statementsOf(current.thenStatement));
      conditions.push(current.expression);
      const next = current.elseStatement;
      if (!next) break;
      if (ts.isIfStatement(next)) {
        current = next;
        continue;
      }
      arms.push(statementsOf(next));
      conditions.push(undefined);
      exhaustive = true;
      break;
    }
    lowerArms(cx, arms, exhaustive, statement, depth, false, ifArmGuards(cx, conditions));
  } else if (ts.isSwitchStatement(statement)) {
    lowerExpr(cx, statement.expression, 0);
    const clauses = statement.caseBlock.clauses;
    for (const clause of clauses) if (ts.isCaseClause(clause)) lowerExpr(cx, clause.expression, 0);
    const arms = clauses.filter((clause) => clause.statements.length > 0).map((clause) => clause.statements);
    // `switch (method) { case "GET": case "HEAD": ... }`: an arm runs for its own label and those of the empty
    // clauses that fall into it. Guarded only when every label so far is a string and no arm falls through
    // into the next (each ends in return, break or throw); a default arm gets no guard.
    const subject = isNameChain(statement.expression) ? statement.expression : undefined;
    const ends = (list: readonly TS.Statement[]): boolean => {
      const last = list[list.length - 1];
      return last !== undefined && (ts.isReturnStatement(last) || ts.isBreakStatement(last) || ts.isThrowStatement(last));
    };
    const guards: CallGuard[][] = [];
    let labels: string[] | undefined = [];
    for (const clause of clauses) {
      if (ts.isDefaultClause(clause)) labels = undefined;
      else if (labels && (ts.isStringLiteral(clause.expression) || ts.isNoSubstitutionTemplateLiteral(clause.expression))) labels.push(clause.expression.text);
      else labels = undefined;
      if (clause.statements.length === 0) continue;
      guards.push(subject && labels && labels.length > 0 && ends(clause.statements) ? [{ test: lowerExpr(cx, subject, 0), eq: labels }] : []);
      // An arm that falls through runs the next arm too: that one cannot be guarded by its own labels.
      labels = ends(clause.statements) ? [] : undefined;
    }
    lowerArms(cx, arms, clauses.some(ts.isDefaultClause), statement, depth, false, guards);
  } else if (ts.isForOfStatement(statement) || ts.isForInStatement(statement)) {
    const over = lowerExpr(cx, statement.expression, 0);
    const init = statement.initializer;
    const declared = ts.isVariableDeclarationList(init) && init.declarations.length === 1 && ts.isIdentifier(init.declarations[0]!.name) ? init.declarations[0]!.name.text : undefined;
    const saved = fn?.loop;
    if (fn && declared && ts.isForOfStatement(statement)) {
      fn.loop = { name: declared, over };
      // for (const email of payload): the variable is each element, the field "[]" of the list (eval reads it so).
      recordAssign(cx, declared, { k: "field", obj: over, name: "[]", at: refOf(cx.f, init) }, refOf(cx.f, init), false, true);
    }
    lowerLoopBody(cx, statement.statement, statement, depth);
    if (fn) fn.loop = saved;
  } else if (ts.isForStatement(statement)) {
    const init = statement.initializer;
    if (init && ts.isVariableDeclarationList(init)) for (const declaration of init.declarations) lowerDeclaration(cx, declaration, false, false);
    else if (init) lowerExpr(cx, init, 0);
    if (statement.condition) lowerExpr(cx, statement.condition, 0);
    if (statement.incrementor) lowerExpr(cx, statement.incrementor, 0);
    lowerLoopBody(cx, statement.statement, statement, depth);
  } else if (ts.isWhileStatement(statement)) {
    lowerExpr(cx, statement.expression, 0);
    lowerLoopBody(cx, statement.statement, statement, depth);
  } else if (ts.isDoStatement(statement)) {
    // A do-while body runs at least once: its assignments are plain.
    lowerExpr(cx, statement.expression, 0);
    lowerStatement(cx, statement.statement, depth + 1);
  } else if (ts.isTryStatement(statement)) {
    lowerStatement(cx, statement.tryBlock, depth + 1);
    if (statement.catchClause) lowerStatement(cx, statement.catchClause.block, depth + 1);
    if (statement.finallyBlock) lowerStatement(cx, statement.finallyBlock, depth + 1);
  } else if (ts.isThrowStatement(statement)) {
    lowerExpr(cx, statement.expression, 0);
  } else if (ts.isLabeledStatement(statement)) {
    lowerStatement(cx, statement.statement, depth + 1);
  } else if (ts.isWithStatement(statement)) {
    lowerExpr(cx, statement.expression, 0);
    lowerStatement(cx, statement.statement, depth + 1);
  } else if (ts.isFunctionDeclaration(statement)) {
    lowerFunctionDeclaration(cx, statement);
  } else if (ts.isClassDeclaration(statement)) {
    lowerClass(cx, statement, statement.name?.text);
  } else if (ts.isEnumDeclaration(statement)) {
    lowerEnum(cx, statement);
  } else if (ts.isModuleDeclaration(statement)) {
    const body = statement.body;
    if (body && ts.isModuleBlock(body)) for (const inner of body.statements) lowerStatement(cx, inner, depth + 1);
  } else if (ts.isImportDeclaration(statement) || ts.isExportDeclaration(statement) || ts.isExportAssignment(statement) || ts.isImportEqualsDeclaration(statement)) {
    lowerModuleStatement(cx, statement);
  }
  // Interfaces, type aliases, empty statements, break, continue and debugger hold no value.
}

function lowerFunctionDeclaration(cx: Cx, node: TS.FunctionDeclaration): void {
  if (!node.body) return;
  const parent = cx.fn && !cx.fn.isModule ? cx.fn : undefined;
  const isDefault = hasModifier(node, ts.SyntaxKind.DefaultKeyword);
  const name = node.name?.text ?? (isDefault ? "default" : `<function@${lineOf(cx.f, node)}>`);
  const es5 = cx.f.protoMethods.has(name);
  const fn = newFn(cx, {
    name: es5 ? "constructor" : name,
    ...(es5 ? { owner: name } : parent?.ir.owner !== undefined ? { owner: parent.ir.owner } : {}),
    qual: es5 ? `${name}.constructor` : parent ? `${parent.qual}.${name}` : name,
    node,
    visibility: es5 ? "public" : "private",
    isAsync: hasModifier(node, ts.SyntaxKind.AsyncKeyword),
  });
  if (es5) cx.f.protoMethods.get(name)!.unshift(fn.ir.id);
  fn.ir.annotations = annotationsOf(cx, node);
  if (!parent) {
    cx.f.topFns.push(fn.ir);
    cx.f.decls.set(name, fn.ir.id);
    if (hasModifier(node, ts.SyntaxKind.ExportKeyword)) cx.f.exportsLocal.set(isDefault ? "default" : name, name);
  } else {
    recordAssign(cx, name, { k: "lambda", fn: fn.ir.id }, fn.ir.at, false, true);
  }
  cx.f.work.push({ fn, node });
}

function lowerModuleStatement(cx: Cx, statement: TS.ImportDeclaration | TS.ExportDeclaration | TS.ExportAssignment | TS.ImportEqualsDeclaration): void {
  const f = cx.f;
  if (ts.isImportDeclaration(statement)) {
    if (!ts.isStringLiteralLike(statement.moduleSpecifier)) return;
    const spec = statement.moduleSpecifier.text;
    const clause = statement.importClause;
    if (!clause) return;
    if (clause.name) addImport(cx, clause.name.text, spec, "default");
    const bindings = clause.namedBindings;
    if (bindings && ts.isNamespaceImport(bindings)) addImport(cx, bindings.name.text, spec, "*");
    if (bindings && ts.isNamedImports(bindings)) for (const element of bindings.elements) addImport(cx, element.name.text, spec, (element.propertyName ?? element.name).text);
  } else if (ts.isImportEqualsDeclaration(statement)) {
    const reference = statement.moduleReference;
    if (ts.isExternalModuleReference(reference) && ts.isStringLiteralLike(reference.expression)) addImport(cx, statement.name.text, reference.expression.text, "*");
  } else if (ts.isExportDeclaration(statement)) {
    const spec = statement.moduleSpecifier && ts.isStringLiteralLike(statement.moduleSpecifier) ? statement.moduleSpecifier.text : undefined;
    const from = spec !== undefined ? resolveSpec(cx.p, f.rel, spec) ?? spec : undefined;
    const clause = statement.exportClause;
    if (!clause) {
      if (from !== undefined) {
        f.stars.push(from);
        addReexport(cx, "*", from, "*");
      }
    } else if (ts.isNamespaceExport(clause)) {
      if (from !== undefined) {
        f.exportsFrom.set(clause.name.text, { from, imported: "*" });
        addReexport(cx, clause.name.text, from, "*");
      }
    } else {
      for (const element of clause.elements) {
        const local = (element.propertyName ?? element.name).text;
        if (from !== undefined) {
          f.exportsFrom.set(element.name.text, { from, imported: local });
          addReexport(cx, element.name.text, from, local);
        } else f.exportsLocal.set(element.name.text, local);
      }
    }
  } else {
    const value = unwrap(statement.expression);
    if (ts.isIdentifier(value)) f.exportsLocal.set("default", value.text);
    else exportValue({ ...cx, fn: moduleFn(cx) }, "default", value);
  }
}

// ---- classes ---------------------------------------------------------------------------------

function lowerClass(cx: Cx, node: TS.ClassLikeDeclaration, nameHint: string | undefined): ClassIR {
  const f = cx.f;
  const isDefault = hasModifier(node, ts.SyntaxKind.DefaultKeyword);
  const name = nameHint ?? (isDefault ? "default" : `<class@${lineOf(f, node)}>`);
  const bases: string[] = [];
  for (const clause of node.heritageClauses ?? []) {
    if (clause.token !== ts.SyntaxKind.ExtendsKeyword) continue;
    for (const type of clause.types) {
      const base = unwrap(type.expression);
      bases.push(dottedName(base) ?? (ts.isCallExpression(base) ? dottedName(base.expression) ?? textOf(f, base) : textOf(f, base)));
    }
  }
  const cls: ClassIR = { id: uniqueId(cx.p, `${f.rel}#${name}`), name, file: f.rel, at: refOf(f, node), bases, exported: false, fields: [], getters: [], constants: {}, methods: [] };
  cx.p.classes.push(cls);
  f.classes.push(cls);
  f.decls.set(name, cls.id);
  if (hasModifier(node, ts.SyntaxKind.ExportKeyword)) f.exportsLocal.set(isDefault ? "default" : name, name);
  const outer: Cx = { ...cx, fn: moduleFn(cx) };
  const ctorNode = node.members.find((member): member is TS.ConstructorDeclaration => ts.isConstructorDeclaration(member) && member.body !== undefined);
  let ctor: FnState | undefined;
  const ctorFn = (): FnState => {
    if (!ctor) {
      ctor = newFn(cx, { name: "constructor", owner: name, qual: `${name}.constructor`, node: ctorNode ?? node, visibility: ctorNode && (hasModifier(ctorNode, ts.SyntaxKind.PrivateKeyword) || hasModifier(ctorNode, ts.SyntaxKind.ProtectedKeyword)) ? "private" : "public" });
      cls.methods.push(ctor.ir.id);
    }
    return ctor;
  };
  const member = (fnNode: FnNode, memberName: string, decl: TS.ClassElement): FnIR => {
    const isPrivate = hasModifier(decl, ts.SyntaxKind.PrivateKeyword) || hasModifier(decl, ts.SyntaxKind.ProtectedKeyword) || memberName.startsWith("#") || memberName.startsWith("_");
    const fn = newFn(cx, { name: memberName, owner: name, qual: `${name}.${memberName}`, node: decl, visibility: isPrivate ? "private" : "public", isStatic: hasModifier(decl, ts.SyntaxKind.StaticKeyword), isAsync: hasModifier(fnNode, ts.SyntaxKind.AsyncKeyword) });
    fn.ir.annotations = annotationsOf(cx, decl);
    cls.methods.push(fn.ir.id);
    f.work.push({ fn, node: fnNode });
    return fn.ir;
  };
  if (ctorNode) {
    for (const parameter of ctorNode.parameters) {
      const isProperty = (ts.getModifiers(parameter) ?? []).length > 0;
      if (!isProperty || !ts.isIdentifier(parameter.name)) continue;
      const type = typeText(f, parameter.type);
      cls.fields.push({ name: parameter.name.text, ...(type !== undefined ? { type } : {}) });
    }
  }
  for (const element of node.members) {
    const elementName = propName(element.name);
    if (ts.isPropertyDeclaration(element)) {
      if (elementName === undefined || hasModifier(element, ts.SyntaxKind.DeclareKeyword)) continue;
      const init = element.initializer;
      const isStatic = hasModifier(element, ts.SyntaxKind.StaticKeyword);
      if (init && isFnValue(init)) {
        member(unwrap(init) as TS.ArrowFunction | TS.FunctionExpression, elementName, element);
      } else if (isStatic) {
        if (init) cls.constants[elementName] = lowerExpr(outer, init, 0);
      } else {
        const type = typeText(f, element.type);
        const field: ClassIR["fields"][number] = { name: elementName, ...(type !== undefined ? { type } : {}) };
        if (init) {
          const fcx: Cx = { ...cx, fn: ctorFn() };
          field.value = lowerExpr(fcx, init, 0);
          recordAssign(fcx, `this.${elementName}`, field.value, refOf(f, element), false, false);
        }
        cls.fields.push(field);
      }
    } else if ((ts.isMethodDeclaration(element) || ts.isGetAccessorDeclaration(element) || ts.isSetAccessorDeclaration(element)) && element.body && elementName !== undefined) {
      const fn = member(element, elementName, element);
      if (ts.isGetAccessorDeclaration(element)) f.getters.push({ cls, fn });
    }
  }
  if (ctorNode) f.work.push({ fn: ctorFn(), node: ctorNode });
  return cls;
}

/** Fields assigned in the constructor (this.x = new X(this)) and lazily elsewhere (this.x ??= new X()). */
function finishClasses(p: Program, f: FileState, fileFns: readonly FnIR[]): void {
  const byId = new Map(fileFns.map((fn) => [fn.id, fn]));
  for (const [owner, methods] of f.protoMethods) {
    if (f.classes.some((cls) => cls.name === owner)) {
      const cls = f.classes.find((item) => item.name === owner)!;
      for (const id of methods) if (!cls.methods.includes(id)) cls.methods.push(id);
      continue;
    }
    const ctor = byId.get(methods[0] ?? "");
    const cls: ClassIR = { id: uniqueId(p, `${f.rel}#${owner}`), name: owner, file: f.rel, at: ctor?.at ?? { file: f.rel, line: 1 }, bases: [], exported: false, fields: [], getters: [], constants: {}, methods: [...methods] };
    p.classes.push(cls);
    f.classes.push(cls);
    f.decls.set(owner, cls.id);
  }
  for (const { cls, fn } of f.getters) cls.getters.push({ name: fn.name, returns: fn.returns });
  for (const cls of f.classes) {
    for (const id of cls.methods) {
      const fn = byId.get(id);
      if (!fn) continue;
      const constructing = fn.name === "constructor";
      for (const assign of fn.assigns) {
        const match = /^this\.([\w$#]+)$/.exec(assign.target);
        if (!match || assign.append) continue;
        const lazyNew = assign.value.k === "new" || (assign.value.k === "cond" && assign.value.branches.some((branch) => branch.k === "new"));
        // this.client = options.fetch ?? ((input, init) => fetch(input, init)), set in an init method.
        const lambda = assign.value.k === "lambda" || (assign.value.k === "cond" && assign.value.branches.some((branch) => branch.k === "lambda"));
        if (!constructing && !lazyNew && !lambda) continue;
        const existing = cls.fields.find((field) => field.name === match[1]);
        if (!existing) cls.fields.push({ name: match[1]!, value: assign.value });
        else if (existing.value === undefined) existing.value = assign.value;
      }
    }
  }
  const exported = new Set(f.exportsLocal.values());
  for (const cls of f.classes) if (exported.has(cls.name)) cls.exported = true;
  for (const fn of f.topFns) if (exported.has(fn.name) || (fn.owner !== undefined && exported.has(fn.owner))) fn.visibility = "public";
}

// ---- files and the entry ---------------------------------------------------------------------

/** Polyfills patch these prototypes; they are not classes of the SDK. */
const BUILTINS = new Set(["Array", "Object", "String", "Number", "Boolean", "Function", "Promise", "Error", "Date", "RegExp", "Map", "Set", "Symbol", "Buffer"]);

function newFileState(rel: string, sf: TS.SourceFile): FileState {
  return { rel, sf, decls: new Map(), importsByLocal: new Map(), exportsLocal: new Map(), exportsFrom: new Map(), stars: [], lazy: new Map(), protoMethods: new Map(), classes: [], topFns: [], getters: [], moduleFn: undefined, work: [] };
}

function lowerFile(p: Program, f: FileState): void {
  const cx: Cx = { p, f, fn: undefined };
  const start = p.fns.length;
  // ES5 constructors (X.prototype.m = ..., also inside an IIFE) are known before any body is read,
  // so `function X() {}` is lowered as the constructor of class X and its methods are owned by X.
  for (const match of f.sf.text.matchAll(/\b([A-Za-z_$][\w$]*)\.prototype(?:\.[\w$]+)?\s*=[^=]/g)) {
    if (!BUILTINS.has(match[1]!) && !f.protoMethods.has(match[1]!)) f.protoMethods.set(match[1]!, []);
  }
  for (const statement of f.sf.statements) {
    if (ts.isFunctionDeclaration(statement) || ts.isClassDeclaration(statement) || ts.isEnumDeclaration(statement) || ts.isImportDeclaration(statement) || ts.isExportDeclaration(statement) || ts.isImportEqualsDeclaration(statement) || ts.isInterfaceDeclaration(statement) || ts.isTypeAliasDeclaration(statement)) {
      lowerStatement(cx, statement, 0);
    } else {
      lowerStatement({ ...cx, fn: moduleFn(cx) }, statement, 0);
    }
  }
  // Function bodies, nested functions and lambdas: a work list, never recursion.
  for (let index = 0; index < f.work.length; index += 1) lowerBody(cx, f.work[index]!);
  const moduleState = f.moduleFn;
  if (moduleState && moduleState.ir.calls.length === 0 && moduleState.ir.returns.length === 0) {
    const at = p.fns.indexOf(moduleState.ir, start);
    if (at >= 0) p.fns.splice(at, 1);
  }
  finishClasses(p, f, p.fns.slice(start));
}

const ENTRY_DIRS = /^(?:(?:dist|build|lib|out|esm|cjs|es|es6|module|commonjs|mjs|umd|types|dist-types|src)\/)+/;

/** The package's entry file among the lowered ones, from package.json, then the usual names. */
function entryFile(fileSet: ReadonlySet<string>, manifest: Record<string, unknown> | undefined): string | undefined {
  const candidates: string[] = [];
  const add = (value: unknown): void => {
    if (typeof value === "string") candidates.push(value.replace(/^\.\//, ""));
    else if (value && typeof value === "object" && !Array.isArray(value)) {
      const record = value as Record<string, unknown>;
      for (const key of ["source", "import", "module", "node", "require", "default", "types"]) if (key in record) add(record[key]);
    }
  };
  const exportsField = manifest?.exports;
  if (typeof exportsField === "string") add(exportsField);
  else if (exportsField && typeof exportsField === "object" && !Array.isArray(exportsField)) add((exportsField as Record<string, unknown>)["."] ?? exportsField);
  for (const key of ["source", "module", "main", "types", "typings"]) add(manifest?.[key]);
  const tryBase = (base: string): string | undefined => {
    const stem = base.replace(/\.d\.[cm]?ts$/, "").replace(/\.(m|c)?[jt]sx?$/, "");
    for (const extension of RESOLVE_EXTENSIONS) if (fileSet.has(`${stem}${extension}`)) return `${stem}${extension}`;
    for (const extension of RESOLVE_EXTENSIONS) if (fileSet.has(`${stem}/index${extension}`)) return `${stem}/index${extension}`;
    return undefined;
  };
  for (const candidate of candidates) {
    if (fileSet.has(candidate)) return candidate;
    const rest = candidate.replace(ENTRY_DIRS, "");
    for (const base of [candidate, `src/${rest}`, rest, `lib/${rest}`]) {
      const hit = tryBase(base);
      if (hit) return hit;
    }
  }
  for (const base of ["src/index", "index", "lib/index", "src/main", "main"]) {
    const hit = tryBase(base);
    if (hit) return hit;
  }
  return fileSet.size === 1 ? [...fileSet][0] : undefined;
}

/** Keys one search may see before it stops looking further. */
const EXPORT_SEARCH_CAP = 4000;

/**
 * The names a file can export under their own name: its own, and those of every file it re-exports with
 * `export *`, however deep. One walk per file, kept: an entry file that stars 735 model files asks for each.
 */
function starNames(states: ReadonlyMap<string, FileState>, known: Map<string, Set<string>>, file: string): Set<string> {
  let names = known.get(file);
  if (names) return names;
  names = new Set<string>();
  const seen = new Set<string>([file]);
  const queue = [file];
  for (let at = 0; at < queue.length; at += 1) {
    const state = states.get(queue[at]!);
    if (!state) continue;
    for (const name of state.exportsLocal.keys()) names.add(name);
    for (const name of state.exportsFrom.keys()) names.add(name);
    for (const star of state.stars) {
      if (seen.has(star)) continue;
      seen.add(star);
      queue.push(star);
    }
  }
  known.set(file, names);
  return names;
}

/** What resolveExport may leave out: the names each file can export through its stars, and how many files a search can see. */
interface StarIndex {
  names: Map<string, Set<string>>;
  files: number;
}

function starIndex(states: ReadonlyMap<string, FileState>): StarIndex {
  const outside = new Set<string>();
  for (const state of states.values()) for (const star of state.stars) if (!states.has(star)) outside.add(star);
  return { names: new Map(), files: states.size + outside.size };
}

/**
 * The id an export name of a file stands for, through re-exports and imports. Iterative. With `stars`, a star
 * whose files cannot export the name is not walked: walking it finds nothing and only fills `seen`, and with
 * 735 starred files the walk was the square of them (segmentio public-api-sdk-typescript, a fifth of its
 * read). The search stops looking further after EXPORT_SEARCH_CAP keys; a search that could have reached
 * that cap with every star walked (files times the names it went through) is run again with every star.
 */
function resolveExport(states: ReadonlyMap<string, FileState>, file: string, name: string, stars?: StarIndex): string | undefined {
  const stack = [{ file, name }];
  const seen = new Set<string>();
  const names = new Set<string>([name]);
  let found: string | undefined;
  while (stack.length > 0) {
    const current = stack.pop()!;
    const key = `${current.file}\0${current.name}`;
    if (seen.has(key) || seen.size > EXPORT_SEARCH_CAP) continue;
    seen.add(key);
    const state = states.get(current.file);
    if (!state) continue;
    const local = state.exportsLocal.get(current.name);
    if (local !== undefined) {
      const declared = state.decls.get(local);
      if (declared) {
        found = declared;
        break;
      }
      const imported = state.importsByLocal.get(local);
      if (imported && states.has(imported.from)) {
        if (imported.imported === "*") {
          found = `${imported.from}#*`;
          break;
        }
        names.add(imported.imported);
        stack.push({ file: imported.from, name: imported.imported });
      }
      continue;
    }
    const via = state.exportsFrom.get(current.name);
    if (via) {
      if (!states.has(via.from)) continue;
      if (via.imported === "*") {
        found = `${via.from}#*`;
        break;
      }
      names.add(via.imported);
      stack.push({ file: via.from, name: via.imported });
      continue;
    }
    if (current.name !== "default") for (const star of state.stars) if (!stars || starNames(states, stars.names, star).has(current.name)) stack.push({ file: star, name: current.name });
  }
  if (stars && stars.files * names.size > EXPORT_SEARCH_CAP) return resolveExport(states, file, name);
  return found;
}

function entryExports(states: ReadonlyMap<string, FileState>, entry: string | undefined): EntryExports {
  const out: EntryExports = { names: {}, reexports: [], lazy: {} };
  if (!entry || !states.has(entry)) return out;
  const names = new Set<string>();
  const queue = [entry];
  const seen = new Set<string>([entry]);
  for (let index = 0; index < queue.length; index += 1) {
    const state = states.get(queue[index]!);
    if (!state) continue;
    for (const name of state.exportsLocal.keys()) if (index === 0 || name !== "default") names.add(name);
    for (const name of state.exportsFrom.keys()) if (index === 0 || name !== "default") names.add(name);
    for (const [name, file] of state.lazy) if (!(name in out.lazy)) out.lazy[name] = file;
    for (const star of state.stars) {
      if (seen.has(star) || !states.has(star)) continue;
      seen.add(star);
      queue.push(star);
      out.reexports.push(star);
    }
  }
  const stars = starIndex(states);
  for (const name of [...names].sort()) {
    const id = resolveExport(states, entry, name, stars);
    if (id) out.names[name] = id;
  }
  return out;
}

function syntaxErrors(p: Program, states: readonly FileState[]): void {
  const byName = new Map(states.map((state) => [`/${state.rel}`, state.sf]));
  const host: TS.CompilerHost = {
    getSourceFile: (fileName) => byName.get(fileName),
    getDefaultLibFileName: () => "/lib.d.ts",
    writeFile: () => undefined,
    getCurrentDirectory: () => "/",
    getCanonicalFileName: (fileName) => fileName,
    useCaseSensitiveFileNames: () => true,
    getNewLine: () => "\n",
    fileExists: (fileName) => byName.has(fileName),
    readFile: () => undefined,
  };
  // A TypeScript file's syntactic diagnostics are its parse diagnostics; only a JavaScript file has more (the
  // TypeScript-only syntax checks), and those need a program. Without a JavaScript file no program is built.
  const isJs = (sf: TS.SourceFile): boolean => (sf.flags & ts.NodeFlags.JavaScriptFile) !== 0;
  let program: TS.Program | undefined;
  if (states.some((state) => isJs(state.sf))) {
    try {
      program = ts.createProgram({ rootNames: [...byName.keys()], options: { noLib: true, noResolve: true, allowJs: true, noEmit: true, types: [] }, host });
    } catch (error) {
      p.errors.push({ file: states[0]?.rel ?? "", line: 0, reason: `parse diagnostics failed: ${(error as Error).message}` });
      return;
    }
  }
  for (const state of states) {
    let diagnostics: readonly TS.Diagnostic[];
    try {
      diagnostics = program ? program.getSyntacticDiagnostics(state.sf) : ((state.sf as unknown as { parseDiagnostics?: readonly TS.Diagnostic[] }).parseDiagnostics ?? []);
    } catch (error) {
      p.errors.push({ file: state.rel, line: 0, reason: `parse diagnostics failed: ${(error as Error).message}` });
      continue;
    }
    // 8000 to 8999 are TypeScript-only syntax inside a .js file: the parser read it fine.
    const kept = diagnostics.filter((diagnostic) => diagnostic.category === ts.DiagnosticCategory.Error && !(diagnostic.code >= 8000 && diagnostic.code < 9000));
    for (const diagnostic of kept.slice(0, MAX_ERRORS_PER_FILE)) {
      const line = diagnostic.start !== undefined ? state.sf.getLineAndCharacterOfPosition(diagnostic.start).line + 1 : 0;
      p.errors.push({ file: state.rel, line, reason: ts.flattenDiagnosticMessageText(diagnostic.messageText, " ") });
    }
  }
}

function rootOf(file: SourceFile): string | undefined {
  const path = file.path.replace(/\\/g, "/");
  return path.endsWith(`/${file.rel}`) ? path.slice(0, path.length - file.rel.length) : undefined;
}

function readManifest(root: string | undefined): Record<string, unknown> | undefined {
  if (root === undefined) return undefined;
  try {
    const parsed = JSON.parse(readFileSync(`${root}package.json`, "utf8")) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}

/** Lowers every TypeScript and JavaScript file of `files` (others are ignored) into one ProgramFacts. */
export function lowerTypeScript(files: readonly SourceFile[], language: "ts" | "js" = "ts"): ProgramFacts {
  ts ??= typescript();
  const wanted = files.filter((file) => isTsFile(file.rel));
  const root = wanted[0] ? rootOf(wanted[0]) : undefined;
  const manifest = readManifest(root);
  const p: Program = {
    language,
    fileSet: new Set(wanted.map((file) => file.rel)),
    packageName: typeof manifest?.name === "string" ? manifest.name : undefined,
    ids: new Set(),
    fns: [],
    classes: [],
    enums: [],
    imports: [],
    constants: {},
    errors: [],
  };
  const states = new Map<string, FileState>();
  for (const file of wanted) {
    let text: string;
    try {
      text = readText(file);
    } catch (error) {
      p.errors.push({ file: file.rel, line: 0, reason: `unreadable: ${(error as Error).message}` });
      continue;
    }
    let sf: TS.SourceFile;
    try {
      sf = ts.createSourceFile(`/${file.rel}`, text, ts.ScriptTarget.Latest, false, scriptKind(file.rel));
    } catch (error) {
      p.errors.push({ file: file.rel, line: 0, reason: `not parsed: ${(error as Error).message}` });
      continue;
    }
    const state = newFileState(file.rel, sf);
    const before = { fns: p.fns.length, classes: p.classes.length, enums: p.enums.length, imports: p.imports.length, errors: p.errors.length };
    try {
      lowerFile(p, state);
      states.set(file.rel, state);
    } catch (error) {
      // One file that the lowering cannot read leaves nothing half-written behind.
      p.fns.length = before.fns;
      p.classes.length = before.classes;
      p.enums.length = before.enums;
      p.imports.length = before.imports;
      p.errors.length = before.errors;
      for (const key of Object.keys(p.constants)) if (key.startsWith(`${file.rel}#`)) delete p.constants[key];
      p.errors.push({ file: file.rel, line: 0, reason: `not lowered: ${(error as Error).message}` });
      states.set(file.rel, newFileState(file.rel, sf));
    }
  }
  syntaxErrors(p, [...states.values()]);
  namedDefaultImports(p.imports, p.classes, states);
  return {
    language,
    files: [...states.keys()],
    fns: p.fns,
    classes: p.classes,
    enums: p.enums,
    imports: p.imports,
    constants: p.constants,
    entry: entryExports(states, entryFile(p.fileSet, manifest)),
    errors: p.errors,
  };
}

/**
 * `import Request from "./request"` where request.ts says `export default class CIORequest`: the import names
 * the class it binds (imported "CIORequest"), so `this.request = new Request(...)` and `request: Request` are
 * instances of CIORequest (customerio-node). Only a default export that is a class of that file.
 */
function namedDefaultImports(imports: ImportIR[], classes: readonly ClassIR[], states: ReadonlyMap<string, FileState>): void {
  for (const imp of imports) {
    if (imp.imported !== "default" || imp.reexport) continue;
    const local = states.get(imp.from)?.exportsLocal.get("default");
    // Under the class's own name the import already binds it (and other rules read "default" as a module object).
    if (local && local !== "default" && local !== imp.local && classes.some((cls) => cls.file === imp.from && cls.name === local)) imp.imported = local;
  }
}

export const tsFrontend: Frontend = { language: "ts", lower: async (files) => lowerTypeScript(files, "ts") };
export const jsFrontend: Frontend = { language: "js", lower: async (files) => lowerTypeScript(files, "js") };
