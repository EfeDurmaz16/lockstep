// The Python NodeMap for the tree-sitter walker (tree-sitter-python 0.25.0), plus the few lowerings
// only Python needs: f-strings, `%` and `.format` as fmt, if/elif assignments as branch groups,
// decorators as annotations, @property and @cached_property as getters, a string-keyed service table
// read by __getattr__ (stripe-python `_subservices`) as ClassIR.lazyTable, keyword and default
// parameters, *args and **kwargs, module-level constants, and the package __init__ as EntryExports.
//
// Lowering choices the evaluator relies on:
// - f"/x/{a}" is { fmt, style "brace", template "/x/{}" } with a as the argument: the same value as
//   "/x/{}".format(a). Literal braces stay doubled ({{ and }}), as .format reads them.
// - A call to a name that is a class of the package (directly, through an import or a module
//   attribute) is a { k: "new" }, so `self.v1 = V1Services(...)` is a constructed field.
// - X[T](...) with a type-like index (request.Request[Resp](...)) calls X: the index is a type argument.
// - d["key"] with a literal key reads as the field `key` of d.
// - ImportIR.from is the module as written (".core", "..utils.http", "stripe._v1_services",
//   "requests"); `import a.b` binds a with from "a.b". `from . import emails`, where emails is a module
//   of the package, binds the module: from ".emails", imported "*". @typing.overload stubs are skipped.
import type { Node } from "web-tree-sitter";
import type { Arg, ClassIR, EntryExports, Expr, FnIR, ImportIR, ParamIR, ProgramFacts } from "../facts.js";
import { armGuards, callToNew, isConstantName, joinConcat, loopAppend, named, typeTextOf, unescapeString, type GuardParts } from "./maps/kit.js";
import type { ClassSpec, ExprRule, FinishCx, FnSpec, LowerCx, NodeMap, StmtRule } from "./treesitter.js";

type Lit = Extract<Expr, { k: "lit" }>;

// ---- modules ----

interface PyModules {
  byDotted: Map<string, string>;
  bySuffix: Map<string, string>;
}

function dottedOf(rel: string): string {
  const path = rel.replace(/\.py$/, "").split("/");
  if (path[path.length - 1] === "__init__") path.pop();
  return path.join(".");
}

function modulesOf(cx: { files: readonly string[]; shared: Map<string, unknown> }): PyModules {
  const found = cx.shared.get("python.modules") as PyModules | undefined;
  if (found) return found;
  const byDotted = new Map<string, string>();
  const bySuffix = new Map<string, string>();
  // A folder that is itself a package (facts.ts rootPackage): its modules also go by their full names.
  const root = cx.shared.get("python.root") as string | undefined;
  for (const rel of cx.files) {
    const dotted = dottedOf(rel);
    if (!byDotted.has(dotted) || rel.endsWith("__init__.py")) byDotted.set(dotted, rel);
    if (root !== undefined) {
      const full = dotted ? `${root}.${dotted}` : root;
      if (!byDotted.has(full) || rel.endsWith("__init__.py")) byDotted.set(full, rel);
    }
  }
  for (const [dotted, rel] of byDotted) {
    const parts = dotted.split(".");
    for (let i = 1; i < parts.length; i++) {
      const suffix = parts.slice(i).join(".");
      const before = bySuffix.get(suffix);
      if (!before || dottedOf(before).length > dotted.length) bySuffix.set(suffix, rel);
    }
  }
  const modules = { byDotted, bySuffix };
  cx.shared.set("python.modules", modules);
  return modules;
}

/** The file of a module named absolutely ("stripe._v1_services") or relative to `from` (dots, then a name). */
function resolveModule(cx: { files: readonly string[]; shared: Map<string, unknown> }, from: string, dots: number, dotted: string): string | undefined {
  const modules = modulesOf(cx);
  if (dots === 0) return dotted ? modules.byDotted.get(dotted) ?? modules.bySuffix.get(dotted) : undefined;
  const dir = from.split("/");
  dir.pop();
  for (let i = 1; i < dots; i++) {
    if (dir.length === 0) return undefined;
    dir.pop();
  }
  const base = dir.join(".");
  const full = [base, dotted].filter((part) => part.length > 0).join(".");
  return modules.byDotted.get(full);
}

/** The package file an import specifier names (as written: ".core", "stripe._v1_services"), or undefined for a library. */
function fileOfSpecifier(cx: { files: readonly string[]; shared: Map<string, unknown> }, from: string, specifier: string): string | undefined {
  const dots = /^\.*/.exec(specifier)![0].length;
  return resolveModule(cx, from, dots, specifier.slice(dots));
}

// ---- strings ----

function stringPrefix(node: Node, cx: LowerCx): string {
  const start = node.namedChildren.find((child) => child?.type === "string_start");
  const text = start ? cx.text(start) : cx.text(node, 4);
  return /^[a-zA-Z]*/.exec(text)![0].toLowerCase();
}

function interpolations(node: Node): Node[] {
  const found: Node[] = [];
  for (const child of node.namedChildren) {
    if (child?.type !== "interpolation") continue;
    const expression = child.childForFieldName("expression");
    if (expression) found.push(expression);
  }
  return found;
}

/** A string node's value (no interpolation) or its brace template (an f-string). */
function stringValue(node: Node, cx: LowerCx): { value: string; template: boolean } {
  const prefix = stringPrefix(node, cx);
  const raw = prefix.includes("r");
  let value = "";
  let template = false;
  for (const child of node.namedChildren) {
    if (!child) continue;
    if (child.type === "string_content" || child.type === "escape_sequence") {
      const text = cx.text(child);
      value += raw ? text : unescapeString(text);
    } else if (child.type === "interpolation") {
      template = true;
      const conversion = child.childForFieldName("type_conversion");
      const spec = child.childForFieldName("format_specifier");
      value += `{${conversion ? cx.text(conversion) : ""}${spec ? cx.text(spec) : ""}}`;
    }
  }
  // An f-string with no interpolation is a plain value: its doubled braces are single ones.
  if (!template && prefix.includes("f")) value = value.replace(/\{\{/g, "{").replace(/\}\}/g, "}");
  return { value, template };
}

function isStringNode(node: Node | null | undefined): boolean {
  return node?.type === "string" || node?.type === "concatenated_string";
}

/** The literal value of a plain string node (no interpolation), or undefined. */
function plainString(node: Node | null | undefined, cx: LowerCx): string | undefined {
  if (!node) return undefined;
  if (node.type === "string") {
    const { value, template } = stringValue(node, cx);
    return template ? undefined : value;
  }
  if (node.type === "concatenated_string") {
    let out = "";
    for (const part of node.namedChildren) {
      const value = plainString(part, cx);
      if (value === undefined) return undefined;
      out += value;
    }
    return out;
  }
  return undefined;
}

// ---- calls ----

interface ArgPlan {
  node: Node;
  name?: string;
  spread?: boolean;
}

function argPlan(list: Node | null): ArgPlan[] {
  if (!list) return [];
  if (list.type === "generator_expression") return [{ node: list }];
  const plan: ArgPlan[] = [];
  for (const child of list.namedChildren) {
    if (!child || child.type === "comment") continue;
    if (child.type === "keyword_argument") {
      const name = child.childForFieldName("name");
      const value = child.childForFieldName("value");
      if (name && value) plan.push({ node: value, name: name.text });
    } else if (child.type === "list_splat") {
      const inner = child.namedChildren[0];
      if (inner) plan.push({ node: inner, spread: true });
    } else if (child.type === "dictionary_splat") {
      const inner = child.namedChildren[0];
      if (inner) plan.push({ node: inner, spread: true, name: "**" });
    } else {
      plan.push({ node: child });
    }
  }
  return plan;
}

function argsOf(plan: readonly ArgPlan[], values: readonly Expr[]): Arg[] {
  return plan.map((entry, index) => {
    const arg: Arg = { value: values[index] ?? { k: "null" } };
    if (entry.name !== undefined) arg.name = entry.name;
    if (entry.spread) arg.spread = true;
    return arg;
  });
}

/** Request[Resp], Request[_Private], Dict[str, Any], Optional["X"]: an index made of type names, not a value. */
function isTypeIndex(subscript: Node, cx: LowerCx): boolean {
  const value = subscript.childForFieldName("value");
  if (!value || isConstantName(cx.text(value).split(".").pop() ?? "")) return false;
  const index = subscript.childrenForFieldName("subscript");
  if (index.length === 0) return false;
  return index.every((part) => {
    if (part.type === "string") return true;
    const last = cx.text(part).split(/[.[]/).filter(Boolean);
    const head = part.type === "subscript" ? last[0] : last[last.length - 1];
    return (part.type === "identifier" || part.type === "attribute" || part.type === "subscript" || part.type === "none") && /^_*[A-Z]|^None$|^(str|int|float|bool|bytes|dict|list|object|Any)$/.test(head ?? "");
  });
}

type CallPlan =
  | { kind: "format"; template: Node; args: ArgPlan[] }
  | { kind: "case"; target: Node; upper: boolean }
  | { kind: "call"; callee: Node; args: ArgPlan[] };

function callPlan(node: Node, cx: LowerCx): CallPlan {
  let callee = node.childForFieldName("function")!;
  while (callee.type === "subscript" && isTypeIndex(callee, cx)) callee = callee.childForFieldName("value")!;
  const args = argPlan(node.childForFieldName("arguments"));
  if (callee.type === "attribute") {
    const object = callee.childForFieldName("object");
    const attribute = callee.childForFieldName("attribute")?.text;
    if (object && attribute === "format" && formatTemplate(object, cx)) return { kind: "format", template: object, args };
    if (object && (attribute === "upper" || attribute === "lower") && args.length === 0 && plainString(object, cx) !== undefined) return { kind: "case", target: object, upper: attribute === "upper" };
  }
  return { kind: "call", callee, args };
}

/** A receiver of .format that is a template: a string literal or a constant name (PATH, self.PATH). */
function formatTemplate(node: Node, cx: LowerCx): boolean {
  if (isStringNode(node)) return true;
  if (node.type === "identifier") return isConstantName(cx.text(node));
  if (node.type === "attribute") return isConstantName(node.childForFieldName("attribute")?.text ?? "");
  return false;
}

// ---- parameters and decorators ----

function paramsOf(list: Node | null, cx: LowerCx, skipReceiver: boolean): { params: ParamIR[]; receiver?: string } {
  const params: ParamIR[] = [];
  let receiver: string | undefined;
  let keywordOnly = false;
  let first = true;
  if (!list) return { params };
  for (const child of list.namedChildren) {
    if (!child || child.type === "comment") continue;
    if (child.type === "keyword_separator") {
      keywordOnly = true;
      continue;
    }
    if (child.type === "positional_separator") continue;
    let node: Node = child;
    let type: Node | null = null;
    let value: Node | null = null;
    if (child.type === "typed_parameter") {
      type = child.childForFieldName("type");
      node = child.namedChildren.find((part) => part !== null && part.type !== "type") ?? child;
    } else if (child.type === "default_parameter" || child.type === "typed_default_parameter") {
      node = child.childForFieldName("name") ?? child;
      type = child.childForFieldName("type");
      value = child.childForFieldName("value");
    }
    let variadic = false;
    let kwSplat = false;
    if (node.type === "list_splat_pattern" || node.type === "dictionary_splat_pattern") {
      variadic = true;
      kwSplat = node.type === "dictionary_splat_pattern";
      node = node.namedChildren[0] ?? node;
    }
    const name = cx.text(node);
    if (first && skipReceiver && !variadic) {
      first = false;
      receiver = name;
      continue;
    }
    first = false;
    const param: ParamIR = { name, index: params.length, variadic, keyword: keywordOnly || kwSplat };
    if (value) param.default = cx.expr(value);
    if (type) param.type = typeTextOf(cx.text(type));
    params.push(param);
    if (variadic && !kwSplat) keywordOnly = true;
  }
  return receiver === undefined ? { params } : { params, receiver };
}

function annotationOf(decorator: Node, cx: LowerCx): FnIR["annotations"][number] {
  const expression = decorator.namedChildren.find((child) => child !== null && child.type !== "comment") ?? decorator;
  if (expression.type === "call") {
    const callee = expression.childForFieldName("function");
    const plan = argPlan(expression.childForFieldName("arguments"));
    return { name: callee ? cx.text(callee) : cx.text(expression, 80), args: argsOf(plan, plan.map((entry) => cx.expr(entry.node))), at: cx.at(decorator) };
  }
  return { name: cx.text(expression), args: [], at: cx.at(decorator) };
}

const GETTERS = new Set(["property", "cached_property", "functools.cached_property", "abc.abstractproperty"]);
const OVERLOADS = new Set(["overload", "typing.overload", "typing_extensions.overload"]);

function isDunder(name: string): boolean {
  return name.length > 4 && name.startsWith("__") && name.endsWith("__");
}

interface LazyCandidate {
  classId?: string;
  file: string;
  loader: string;
  table: string;
}

function lazyCandidates(cx: { shared: Map<string, unknown> }): LazyCandidate[] {
  let list = cx.shared.get("python.lazy") as LazyCandidate[] | undefined;
  if (!list) {
    list = [];
    cx.shared.set("python.lazy", list);
  }
  return list;
}

/** The name a __getattr__ body indexes with its argument: `_subservices[name]`. */
function lazyTableName(body: Node, argument: string | undefined, cx: LowerCx): string | undefined {
  if (!argument) return undefined;
  const stack: Node[] = [body];
  while (stack.length > 0) {
    const node = stack.pop()!;
    if (node.type === "subscript") {
      const value = node.childForFieldName("value");
      const index = node.childrenForFieldName("subscript");
      if (value?.type === "identifier" && index.length === 1 && index[0]!.type === "identifier" && cx.text(index[0]!) === argument) return cx.text(value);
    }
    if (node.type === "function_definition" || node.type === "lambda") continue;
    for (const child of node.namedChildren) if (child) stack.push(child);
  }
  return undefined;
}

function defineFunction(node: Node, cx: LowerCx, decorators: readonly Node[]): void {
  const nameNode = node.childForFieldName("name");
  if (!nameNode) return;
  const name = cx.text(nameNode);
  const annotations = decorators.map((decorator) => annotationOf(decorator, cx));
  const names = new Set(annotations.map((annotation) => annotation.name));
  if ([...names].some((entry) => OVERLOADS.has(entry))) return;
  const inClass = cx.className !== undefined && !cx.inFunction;
  const isStaticMethod = names.has("staticmethod");
  const isClassMethod = names.has("classmethod");
  const { params, receiver } = paramsOf(node.childForFieldName("parameters"), cx, inClass && !isStaticMethod);
  const nested = cx.inFunction;
  const visibility = nested || (name.startsWith("_") && !isDunder(name)) ? "private" : "public";
  const spec: FnSpec = {
    name,
    node,
    params,
    visibility,
    isStatic: isStaticMethod || isClassMethod,
    isAsync: node.children[0]?.type === "async",
    annotations,
    body: node.childForFieldName("body"),
  };
  if (receiver !== undefined) spec.receiver = receiver;
  const returnType = node.childForFieldName("return_type");
  if (returnType) spec.returnType = typeTextOf(cx.text(returnType));
  const id = cx.defineFunction(spec);
  if (name === "__getattr__" && !nested && spec.body) {
    const table = lazyTableName(spec.body, params[0]?.name, cx);
    if (table) {
      const candidate: LazyCandidate = { file: cx.file, loader: id, table };
      if (inClass) candidate.classId = id.slice(0, id.lastIndexOf("."));
      lazyCandidates(cx).push(candidate);
    }
  }
}

function defineClass(node: Node, cx: LowerCx): void {
  const nameNode = node.childForFieldName("name");
  if (!nameNode) return;
  const name = cx.text(nameNode);
  const bases: string[] = [];
  const keywords: Record<string, string> = {};
  const superclasses = node.childForFieldName("superclasses");
  for (const base of superclasses?.namedChildren ?? []) {
    if (base?.type === "keyword_argument") {
      const key = base.childForFieldName("name");
      const value = base.childForFieldName("value");
      if (key && value) keywords[cx.text(key)] = cx.text(value, 200);
    }
    if (!base || base.type === "keyword_argument" || base.type === "comment") continue;
    const plain = base.type === "subscript" ? base.childForFieldName("value") ?? base : base;
    bases.push(cx.text(plain));
  }
  const spec: ClassSpec = { name, node, bases, exported: !cx.inFunction && cx.className === undefined && !name.startsWith("_"), body: node.childForFieldName("body") };
  if (Object.keys(keywords).length > 0) spec.keywords = keywords;
  cx.defineClass(spec);
}

// ---- statements ----

/** The Expr a target node writes to, or the plain name of an identifier. */
function targetOf(node: Node, cx: LowerCx): Expr | string | undefined {
  if (node.type === "identifier") return cx.text(node);
  if (node.type === "attribute" || node.type === "subscript") return cx.expr(node);
  return undefined;
}

const TUPLE_TARGETS = new Set(["pattern_list", "tuple_pattern", "list_pattern", "tuple", "list", "expression_list"]);

function assignTo(target: Node, value: Expr, node: Node, cx: LowerCx, append = false): void {
  if (TUPLE_TARGETS.has(target.type)) {
    // `url, headers, data = self._prepare(options)`: the value goes to a hidden local once, and each name reads
    // its position of it ($unpack_<offset>.0, .1, ...). A starred part (`first, *rest = xs`) and every part after
    // it are unknown, and so are the parts of an unpacked value the reader does not hold.
    const parts = target.namedChildren.filter((part): part is Node => part !== null);
    const known = value.k !== "unknown" && !append;
    const hidden = `$unpack_${target.startIndex}`;
    if (known) cx.assign(hidden, value, node);
    let starred = false;
    parts.forEach((part, position) => {
      if (part.type === "list_splat_pattern") starred = true;
      const at = cx.at(part);
      const item: Expr = known && !starred ? { k: "field", obj: { k: "var", name: hidden, at }, name: String(position), at } : cx.unknown(part, "unpacked");
      assignTo(part.type === "list_splat_pattern" ? (part.namedChildren[0] ?? part) : part, item, node, cx);
    });
    return;
  }
  const written = targetOf(target, cx);
  if (written !== undefined) cx.assign(written, value, node, append ? { append: true } : {});
}

const assignment: StmtRule = (node, cx) => {
  const targets: Node[] = [];
  let current = node;
  let value: Node | null = null;
  for (;;) {
    const left = current.childForFieldName("left");
    if (left) targets.push(left);
    const right = current.childForFieldName("right");
    if (right?.type === "assignment") {
      current = right;
      continue;
    }
    value = right;
    break;
  }
  const typeNode = node.childForFieldName("type");
  const declaredType = typeNode ? typeTextOf(cx.text(typeNode)) : undefined;
  const inClassBody = cx.className !== undefined && !cx.inFunction;
  if (!value) {
    if (inClassBody && declaredType !== undefined) for (const target of targets) if (target.type === "identifier") cx.field(cx.text(target), { type: declaredType });
    return;
  }
  const single = targets.length === 1 ? targets[0]! : undefined;
  if (single && TUPLE_TARGETS.has(single.type) && TUPLE_TARGETS.has(value.type)) {
    const lefts = single.namedChildren.filter((part): part is Node => part !== null);
    const rights = value.namedChildren.filter((part): part is Node => part !== null);
    if (lefts.length === rights.length) {
      lefts.forEach((left, index) => assignTo(left, cx.expr(rights[index]!), node, cx));
      return;
    }
  }
  const lowered = cx.expr(value);
  for (const target of targets) {
    if (inClassBody && target.type === "identifier" && declaredType !== undefined) cx.field(cx.text(target), { type: declaredType, value: lowered });
    assignTo(target, lowered, node, cx);
  }
};

const augmented: StmtRule = (node, cx) => {
  const left = node.childForFieldName("left");
  const right = node.childForFieldName("right");
  const operator = node.childForFieldName("operator");
  if (!left) return;
  const value = cx.expr(right);
  if (operator && cx.text(operator) === "+=") assignTo(left, value, node, cx, true);
  else assignTo(left, cx.unknown(node), node, cx);
};

/** x.append(v) and x.extend(v) as a statement: an append to x, not a call. */
function appendStatement(node: Node, cx: LowerCx): boolean {
  if (node.type !== "call") return false;
  const callee = node.childForFieldName("function");
  if (callee?.type !== "attribute") return false;
  const method = callee.childForFieldName("attribute")?.text;
  const object = callee.childForFieldName("object");
  if ((method !== "append" && method !== "extend") || !object || (object.type !== "identifier" && object.type !== "attribute")) return false;
  const plan = argPlan(node.childForFieldName("arguments"));
  if (plan.length !== 1 || plan[0]!.name !== undefined || plan[0]!.spread) return false;
  const written = targetOf(object, cx);
  if (written === undefined) return false;
  const value = cx.expr(plan[0]!.node);
  cx.assign(written, method === "append" ? { k: "arr", items: [value] } : value, node, { append: true });
  return true;
}

const expressionStatement: StmtRule = (node, cx) => {
  for (const child of node.namedChildren) {
    if (!child || child.type === "comment") continue;
    if (child.type === "assignment") assignment(child, cx);
    else if (child.type === "augmented_assignment") augmented(child, cx);
    else if (!appendStatement(child, cx)) cx.expr(child);
  }
};

/** The statements of a block, or the node itself when it is one statement. */
function statementsOf(node: Node | null): Node[] {
  if (!node) return [];
  if (node.type !== "block") return [node];
  return node.namedChildren.filter((child): child is Node => child !== null && child.type !== "comment");
}

const forStatement: StmtRule = (node, cx) => {
  const left = node.childForFieldName("left");
  const over = cx.expr(node.childForFieldName("right"));
  const loopVar = left?.type === "identifier" ? cx.text(left) : undefined;
  const rest: Node[] = [];
  for (const statement of statementsOf(node.childForFieldName("body"))) {
    if (!loopVar || !loopJoin(statement, loopVar, over, cx)) rest.push(statement);
  }
  const branch = cx.conditional();
  cx.visit(rest, { arm: { branch, arm: 0 } });
  const alternative = node.childForFieldName("alternative");
  if (alternative) cx.visit(alternative.childForFieldName("body") ?? alternative, { branch: true });
};

/** `name += <value>` or `name = name + <value>` in a loop body: one loopJoin assignment. */
function loopJoin(statement: Node, loopVar: string, over: Expr, cx: LowerCx): boolean {
  if (statement.type !== "expression_statement" || statement.namedChildCount !== 1) return false;
  const inner = statement.namedChildren[0]!;
  const left = inner.childForFieldName("left");
  const right = inner.childForFieldName("right");
  if (!left || left.type !== "identifier" || !right) return false;
  const name = cx.text(left);
  const compound = inner.type === "augmented_assignment";
  if (compound ? cx.text(inner.childForFieldName("operator") ?? inner) !== "+=" : inner.type !== "assignment") return false;
  const append = { at: inner, left, name, compound, right };
  return loopAppend(cx, append, loopVar, over, { binary: "binary_operator", isName: (head) => head.type === "identifier" && cx.text(head) === name });
}

const PY_STRING_SET = new Set(["tuple", "list", "set"]);

/** A Python condition split for kit.ts guardsOf: `x == "A"`, `x != "A"`, `x in ("A", "B")`, `a and b`, parentheses. */
function pythonGuardParts(node: Node): GuardParts {
  if (node.type === "parenthesized_expression") {
    const inner = named(node);
    return inner.length === 1 ? { kind: "and", sides: inner } : { kind: "other" };
  }
  if (node.type === "boolean_operator") {
    const left = node.childForFieldName("left");
    const right = node.childForFieldName("right");
    return node.childForFieldName("operator")?.type === "and" && left && right ? { kind: "and", sides: [left, right] } : { kind: "other" };
  }
  if (node.type !== "comparison_operator") return { kind: "other" };
  const operands = named(node);
  const operators = node.childrenForFieldName("operators").map((token) => token.type).join(" ");
  if (operands.length !== 2 || !["==", "!=", "in", "not in"].includes(operators)) return { kind: "other" };
  let [subject, other] = operands as [Node, Node];
  if (subject.type === "string" && other.type !== "string" && (operators === "==" || operators === "!=")) [subject, other] = [other, subject];
  const literals = other.type === "string" ? [other] : PY_STRING_SET.has(other.type) && (operators === "in" || operators === "not in") ? named(other) : [];
  if (literals.length === 0 || literals.some((literal) => literal.type !== "string")) return { kind: "other" };
  return { kind: "compare", op: operators as "==" | "!=" | "in" | "not in", subject, literals };
}

const ifStatement: StmtRule = (node, cx) => {
  const branch = cx.conditional();
  let arm = 0;
  const alternatives = node.childrenForFieldName("alternative");
  const conditions = [node.childForFieldName("condition"), ...alternatives.map((alternative) => (alternative.type === "elif_clause" ? alternative.childForFieldName("condition") : null))];
  const guards = armGuards(conditions, cx, pythonGuardParts);
  cx.expr(node.childForFieldName("condition"));
  cx.visit(node.childForFieldName("consequence"), { arm: { branch, arm: arm++ }, guards: guards[0] ?? [] });
  for (const [index, alternative] of alternatives.entries()) {
    if (alternative.type === "elif_clause") {
      cx.expr(alternative.childForFieldName("condition"));
      cx.visit(alternative.childForFieldName("consequence"), { arm: { branch, arm: arm++ }, guards: guards[index + 1] ?? [] });
    } else {
      cx.visit(alternative.childForFieldName("body") ?? alternative, { arm: { branch, arm: arm++ }, guards: guards[index + 1] ?? [] });
    }
  }
};

const whileStatement: StmtRule = (node, cx) => {
  cx.expr(node.childForFieldName("condition"));
  cx.visit(node.childForFieldName("body"), { branch: true });
  const alternative = node.childForFieldName("alternative");
  if (alternative) cx.visit(alternative.childForFieldName("body") ?? alternative, { branch: true });
};

const tryStatement: StmtRule = (node, cx) => {
  // The except clauses and the else clause are the arms of one conditional: one of them runs, or none.
  const branch = cx.conditional();
  let arm = 0;
  for (const child of node.namedChildren) {
    if (!child || child.type === "comment") continue;
    if (child.type === "block") cx.visit(child);
    else if (child.type === "except_clause" || child.type === "except_group_clause" || child.type === "else_clause") {
      cx.visit(child.namedChildren.filter((part): part is Node => part?.type === "block"), { arm: { branch, arm: arm++ } });
    } else if (child.type === "finally_clause") {
      cx.visit(child.namedChildren.filter((part): part is Node => part?.type === "block"));
    }
  }
};

const withStatement: StmtRule = (node, cx) => {
  for (const child of node.namedChildren) {
    if (!child) continue;
    if (child.type === "with_clause") {
      for (const item of child.namedChildren) {
        const value = item?.type === "with_item" ? item.childForFieldName("value") : null;
        if (!value) continue;
        if (value.type === "as_pattern") {
          const expression = value.namedChildren[0];
          const alias = value.childForFieldName("alias")?.namedChildren[0] ?? value.namedChildren[1]?.namedChildren[0];
          const lowered = cx.expr(expression);
          if (alias?.type === "identifier") cx.assign(cx.text(alias), lowered, value);
        } else {
          cx.expr(value);
        }
      }
    } else if (child.type === "block") {
      cx.visit(child);
    }
  }
};

const matchStatement: StmtRule = (node, cx) => {
  for (const subject of node.childrenForFieldName("subject")) cx.expr(subject);
  const body = node.childForFieldName("body");
  const branch = cx.conditional();
  let arm = 0;
  for (const clause of body?.namedChildren ?? []) {
    if (clause?.type !== "case_clause") continue;
    const guard = clause.childForFieldName("guard");
    if (guard) cx.expr(guard);
    cx.visit(clause.childForFieldName("consequence"), { arm: { branch, arm: arm++ } });
  }
};

const returnStatement: StmtRule = (node, cx) => {
  const value = node.namedChildren.find((child) => child !== null && child.type !== "comment");
  if (value) cx.ret(cx.expr(value));
};

const importStatement: StmtRule = (node, cx) => {
  for (const name of node.childrenForFieldName("name")) {
    if (name.type === "aliased_import") {
      const dotted = name.childForFieldName("name");
      const alias = name.childForFieldName("alias");
      if (!dotted || !alias) continue;
      cx.addImport({ local: cx.text(alias), from: cx.text(dotted), imported: "*" });
    } else {
      const module = cx.text(name);
      cx.addImport({ local: module.split(".")[0]!, from: module, imported: "*" });
    }
  }
};

const importFromStatement: StmtRule = (node, cx) => {
  const moduleNode = node.childForFieldName("module_name");
  if (!moduleNode) return;
  let dots = 0;
  let dotted = cx.text(moduleNode);
  if (moduleNode.type === "relative_import") {
    const prefix = moduleNode.namedChildren.find((child) => child?.type === "import_prefix");
    dots = prefix ? cx.text(prefix).length : 0;
    const name = moduleNode.namedChildren.find((child) => child?.type === "dotted_name");
    dotted = name ? cx.text(name) : "";
  }
  const from = cx.text(moduleNode).replace(/\s+/g, "");
  const moduleFile = resolveModule(cx, cx.file, dots, dotted);
  if (node.namedChildren.some((child) => child?.type === "wildcard_import")) {
    cx.addImport({ local: "*", from, imported: "*" });
    return;
  }
  for (const name of node.childrenForFieldName("name")) {
    const imported = name.type === "aliased_import" ? name.childForFieldName("name") : name;
    const alias = name.type === "aliased_import" ? name.childForFieldName("alias") : null;
    if (!imported) continue;
    const importedText = cx.text(imported);
    const local = alias ? cx.text(alias) : importedText.split(".").pop()!;
    const submodule = resolveModule(cx, cx.file, dots, [dotted, importedText].filter(Boolean).join("."));
    if (submodule && submodule !== moduleFile) cx.addImport({ local, from: from.endsWith(".") ? `${from}${importedText}` : `${from}.${importedText}`, imported: "*" });
    else cx.addImport({ local, from, imported: importedText });
  }
};

const decorated: StmtRule = (node, cx) => {
  const decorators = node.namedChildren.filter((child): child is Node => child?.type === "decorator");
  const definition = node.childForFieldName("definition");
  if (definition?.type === "function_definition") defineFunction(definition, cx, decorators);
  else if (definition?.type === "class_definition") defineClass(definition, cx);
};

const nothing: StmtRule = () => {};

// ---- expressions ----

const call: ExprRule = {
  kids(node, cx) {
    const plan = callPlan(node, cx);
    if (plan.kind === "format") return [plan.template, ...plan.args.map((arg) => arg.node)];
    if (plan.kind === "case") return [plan.target];
    return [plan.callee, ...plan.args.map((arg) => arg.node)];
  },
  build(node, kids, cx) {
    const plan = callPlan(node, cx);
    const at = cx.at(node);
    if (plan.kind === "format") return { k: "fmt", style: "brace", template: kids[0]!, args: argsOf(plan.args, kids.slice(1)) };
    if (plan.kind === "case") {
      const target = kids[0]!;
      if (target.k === "lit") return { k: "lit", v: plan.upper ? target.v.toUpperCase() : target.v.toLowerCase(), at };
      return cx.unknown(node);
    }
    return { k: "call", callee: kids[0]!, args: argsOf(plan.args, kids.slice(1)), at };
  },
};

const attribute: ExprRule = {
  kids: (node) => [node.childForFieldName("object")],
  build: (node, kids, cx) => ({ k: "field", obj: kids[0]!, name: node.childForFieldName("attribute")?.text ?? "", at: cx.at(node) }),
};

const subscript: ExprRule = {
  kids: (node) => [node.childForFieldName("value"), ...node.childrenForFieldName("subscript")],
  build(node, kids, cx) {
    const index = node.childrenForFieldName("subscript");
    const key = index.length === 1 ? plainString(index[0], cx) : undefined;
    if (key !== undefined) return { k: "field", obj: kids[0]!, name: key, at: cx.at(node) };
    return cx.unknown(node);
  },
};

const string: ExprRule = {
  kids: (node) => interpolations(node),
  build(node, kids, cx) {
    const { value, template } = stringValue(node, cx);
    const at = cx.at(node);
    if (!template) return { k: "lit", v: value, at };
    return { k: "fmt", style: "brace", template: { k: "lit", v: value, at }, args: kids.map((kid) => ({ value: kid })) };
  },
};

const concatenatedString: ExprRule = {
  kids: (node) => node.namedChildren.filter((child) => child?.type === "string"),
  build(node, kids, cx) {
    if (kids.every((kid) => kid.k === "lit")) return { k: "lit", v: kids.map((kid) => (kid as Lit).v).join(""), at: cx.at(node) };
    return { k: "concat", parts: [...kids] };
  },
};

function percentArgs(right: Node | null): ArgPlan[] {
  if (!right) return [];
  const inner = right.type === "parenthesized_expression" ? right.namedChildren[0] ?? right : right;
  if (inner.type === "tuple") return inner.namedChildren.filter((child): child is Node => child !== null && child.type !== "comment").map((node) => ({ node }));
  if (inner.type === "dictionary") {
    const plan: ArgPlan[] = [];
    for (const pair of inner.namedChildren) {
      if (pair?.type !== "pair") continue;
      const key = pair.childForFieldName("key");
      const value = pair.childForFieldName("value");
      const name = key?.type === "string" ? key.namedChildren.find((part) => part?.type === "string_content")?.text : undefined;
      if (value) plan.push(name === undefined ? { node: value } : { node: value, name });
    }
    return plan;
  }
  return [{ node: right }];
}

const PERCENT_TEMPLATES = new Set(["string", "concatenated_string", "identifier", "attribute"]);

function isPercentFormat(node: Node, cx: LowerCx): boolean {
  const operator = node.childForFieldName("operator");
  const left = node.childForFieldName("left");
  const right = node.childForFieldName("right");
  return operator !== null && cx.text(operator) === "%" && left !== null && PERCENT_TEMPLATES.has(left.type) && right !== null && right.type !== "integer" && right.type !== "float";
}

const binaryOperator: ExprRule = {
  kids(node, cx) {
    if (isPercentFormat(node, cx)) return [node.childForFieldName("left"), ...percentArgs(node.childForFieldName("right")).map((arg) => arg.node)];
    return [node.childForFieldName("left"), node.childForFieldName("right")];
  },
  build(node, kids, cx) {
    const operator = cx.text(node.childForFieldName("operator") ?? node);
    if (isPercentFormat(node, cx)) return { k: "fmt", style: "percent", template: kids[0]!, args: argsOf(percentArgs(node.childForFieldName("right")), kids.slice(1)) };
    if (operator === "+") return joinConcat(kids[0]!, kids[1]!);
    return cx.unknown(node);
  },
};

const booleanOperator: ExprRule = {
  kids: (node) => [node.childForFieldName("left"), node.childForFieldName("right")],
  build(node, kids, cx) {
    const operator = cx.text(node.childForFieldName("operator") ?? node);
    // `method or "GET"`: the left operand wins when it is known to be truthy, so a caller's "DELETE" is not also GET.
    return operator === "or" ? { k: "cond", branches: [kids[0]!, kids[1]!], short: "or" } : cx.unknown(node);
  },
};

/** `a if test else b`: the children are a, test, b; a known test picks its branch. */
const conditional: ExprRule = {
  kids: (node) => node.namedChildren.filter((child) => child !== null && child.type !== "comment"),
  build: (node, kids, cx) => (kids.length >= 3 ? { k: "cond", branches: [kids[0]!, kids[2]!], test: kids[1]! } : cx.unknown(node)),
};

const passThrough: ExprRule = {
  kids: (node) => [node.namedChildren.find((child) => child !== null && child.type !== "comment")],
  build: (_node, kids) => kids[0]!,
};

const sequence: ExprRule = {
  kids: (node) => node.namedChildren.filter((child) => child !== null && child.type !== "comment"),
  build(node, kids, cx) {
    const items = node.namedChildren.filter((child) => child !== null && child.type !== "comment");
    return { k: "arr", items: kids.map((kid, index) => (items[index]?.type === "list_splat" ? cx.unknown(items[index]!, "spread") : kid)) };
  },
};

const dictionary: ExprRule = {
  kids(node) {
    const kids: Array<Node | null> = [];
    for (const child of node.namedChildren) {
      if (child?.type === "pair") kids.push(child.childForFieldName("value"));
      else if (child?.type === "dictionary_splat") kids.push(child.namedChildren[0] ?? null);
    }
    for (const child of node.namedChildren) {
      if (child?.type !== "pair") continue;
      const key = child.childForFieldName("key");
      if (key && key.type !== "string") kids.push(key);
    }
    return kids;
  },
  build(node, kids, cx) {
    const entries: Array<{ key: string; value: Expr }> = [];
    const spreads: Expr[] = [];
    let index = 0;
    for (const child of node.namedChildren) {
      if (child?.type === "pair") {
        const value = kids[index++]!;
        const key = plainString(child.childForFieldName("key"), cx);
        if (key !== undefined) entries.push({ key, value });
        else spreads.push(cx.unknown(child, "computed key"));
      } else if (child?.type === "dictionary_splat") {
        spreads.push(kids[index++]!);
      }
    }
    return { k: "obj", entries, spreads };
  },
};

const lambda: ExprRule = {
  build(node, _kids, cx) {
    const { params } = paramsOf(node.childForFieldName("parameters"), cx, false);
    return cx.lambda({ node, params, body: node.childForFieldName("body"), bodyIsExpression: true });
  },
};

const namedExpression: ExprRule = {
  kids: (node) => [node.childForFieldName("value")],
  build(node, kids, cx) {
    const name = node.childForFieldName("name");
    if (name) cx.assign(cx.text(name), kids[0]!, node);
    return kids[0]!;
  },
};

function numberOf(text: string): number | undefined {
  const value = Number(text.replace(/_/g, "").replace(/[lLjJ]$/, ""));
  return Number.isFinite(value) ? value : undefined;
}

const number: ExprRule = {
  build(node, _kids, cx) {
    const value = numberOf(cx.text(node));
    return value === undefined ? cx.unknown(node) : { k: "num", v: value };
  },
};

const unaryOperator: ExprRule = {
  kids: (node) => [node.childForFieldName("argument")],
  build(node, kids, cx) {
    const operator = cx.text(node.childForFieldName("operator") ?? node);
    const operand = kids[0]!;
    if (operand.k === "num" && (operator === "-" || operator === "+")) return { k: "num", v: operator === "-" ? -operand.v : operand.v };
    return cx.unknown(node);
  },
};

const leaf = (build: ExprRule["build"]): ExprRule => ({ build });

// ---- finish ----

/** Imports by file and local name, each with the package file it names (undefined for a library). */
type Imports = Map<string, Map<string, ImportIR & { target?: string }>>;

function importsByFile(facts: ProgramFacts, cx: FinishCx): Imports {
  const table: Imports = new Map();
  for (const entry of facts.imports) {
    let file = table.get(entry.file);
    if (!file) {
      file = new Map();
      table.set(entry.file, file);
    }
    if (file.has(entry.local)) continue;
    const target = fileOfSpecifier(cx, entry.file, entry.from);
    file.set(entry.local, target === undefined ? entry : { ...entry, target });
  }
  return table;
}

interface Defined {
  classes: Map<string, Map<string, ClassIR>>;
  fns: Map<string, Map<string, FnIR>>;
}

function definedByFile(facts: ProgramFacts): Defined {
  const classes = new Map<string, Map<string, ClassIR>>();
  const fns = new Map<string, Map<string, FnIR>>();
  for (const cls of facts.classes) {
    if (cls.id !== `${cls.file}#${cls.name}`) continue;
    if (!classes.has(cls.file)) classes.set(cls.file, new Map());
    classes.get(cls.file)!.set(cls.name, cls);
  }
  for (const fn of facts.fns) {
    if (fn.id !== `${fn.file}#${fn.name}`) continue;
    if (!fns.has(fn.file)) fns.set(fn.file, new Map());
    fns.get(fn.file)!.set(fn.name, fn);
  }
  return { classes, fns };
}

/** What `name` means in `file`: a class or function defined there or re-exported through its imports. */
function resolveExport(file: string, name: string, defined: Defined, imports: Imports, depth = 0): { cls?: ClassIR; fn?: FnIR } | undefined {
  if (depth > 6) return undefined;
  const cls = defined.classes.get(file)?.get(name);
  if (cls) return { cls };
  const fn = defined.fns.get(file)?.get(name);
  if (fn) return { fn };
  const entry = imports.get(file)?.get(name);
  if (entry?.target !== undefined && entry.imported !== "*") return resolveExport(entry.target, entry.imported, defined, imports, depth + 1);
  const star = imports.get(file)?.get("*");
  if (star?.target !== undefined) return resolveExport(star.target, name, defined, imports, depth + 1);
  return undefined;
}

/** Calls to a class of the package become constructor calls. */
function markConstructors(facts: ProgramFacts, defined: Defined, imports: Imports): void {
  const classCount = new Map<string, number>();
  for (const cls of facts.classes) classCount.set(cls.name, (classCount.get(cls.name) ?? 0) + 1);
  for (const fn of facts.fns) {
    for (const { expr } of fn.calls) {
      if (expr.k !== "call") continue;
      const callee = expr.callee;
      let found: ClassIR | undefined;
      let type: string | undefined;
      if (callee.k === "var") {
        found = resolveExport(fn.file, callee.name, defined, imports)?.cls;
        type = found?.name;
      } else if (callee.k === "field" && callee.obj.k === "var") {
        const module = imports.get(fn.file)?.get(callee.obj.name);
        if (module?.target !== undefined && module.imported === "*") found = resolveExport(module.target, callee.name, defined, imports)?.cls;
        // The module stays in the type (rest.RESTClientObject) when packages of the SDK repeat the class name
        // (hubspot-api-python: one RESTClientObject per API package); a unique name stays bare.
        type = found ? ((classCount.get(found.name) ?? 0) > 1 ? `${callee.obj.name}.${found.name}` : found.name) : undefined;
      }
      if (found && type) callToNew(expr, type);
    }
  }
}

function addGetters(facts: ProgramFacts): void {
  const fns = new Map(facts.fns.map((fn) => [fn.id, fn]));
  for (const cls of facts.classes) {
    for (const id of cls.methods) {
      const fn = fns.get(id);
      if (fn && fn.annotations.some((annotation) => GETTERS.has(annotation.name))) cls.getters.push({ name: fn.name, returns: fn.returns });
    }
  }
}

function addLazyTables(facts: ProgramFacts, cx: FinishCx): void {
  const classes = new Map(facts.classes.map((cls) => [cls.id, cls]));
  for (const candidate of lazyCandidates(cx)) {
    if (!candidate.classId) continue;
    const cls = classes.get(candidate.classId);
    if (!cls) continue;
    const table = cls.constants[candidate.table] ?? facts.constants[`${candidate.file}#${candidate.table}`] ?? { k: "var", name: candidate.table, at: cls.at };
    cls.lazyTable = { table, loader: candidate.loader };
  }
}

/** The package's top __init__.py: the shallowest one, and of those the one over the most files. */
export function pythonPackageInit(files: readonly string[]): string | undefined {
  const inits = files.filter((rel) => rel === "__init__.py" || rel.endsWith("/__init__.py"));
  if (inits.length === 0) return undefined;
  const depth = (rel: string): number => rel.split("/").length;
  const least = Math.min(...inits.map(depth));
  const top = inits.filter((rel) => depth(rel) === least);
  const under = (init: string): number => {
    const dir = init.slice(0, init.length - "__init__.py".length);
    return files.filter((rel) => rel.startsWith(dir)).length;
  };
  return top.sort((a, b) => under(b) - under(a) || a.localeCompare(b))[0];
}

function entryOf(facts: ProgramFacts, defined: Defined, imports: Imports, cx: FinishCx): EntryExports {
  const entry: EntryExports = { names: {}, reexports: [], lazy: {} };
  const init = pythonPackageInit(cx.files);
  if (!init) return entry;
  for (const [name, cls] of defined.classes.get(init) ?? []) if (!name.startsWith("_")) entry.names[name] = cls.id;
  for (const [name, fn] of defined.fns.get(init) ?? []) if (!name.startsWith("_") && name !== "<module>") entry.names[name] = fn.id;
  for (const [local, binding] of imports.get(init) ?? []) {
    if (local === "*") {
      entry.reexports.push(binding.target ?? binding.from);
      continue;
    }
    if (binding.imported === "*" || local.startsWith("_") || binding.target === undefined) continue;
    const found = resolveExport(binding.target, binding.imported, defined, imports);
    const id = found?.cls?.id ?? found?.fn?.id;
    if (id) entry.names[local] = id;
  }
  const all = facts.constants[`${init}#__all__`];
  if (all?.k === "arr" && all.items.every((item) => item.k === "lit")) {
    const keep = new Set(all.items.map((item) => (item as Lit).v));
    for (const name of Object.keys(entry.names)) if (!keep.has(name)) delete entry.names[name];
  }
  for (const candidate of lazyCandidates(cx)) {
    if (candidate.classId || candidate.file !== init) continue;
    const table = facts.constants[`${init}#${candidate.table}`];
    if (table?.k !== "obj") continue;
    for (const { key, value } of table.entries) {
      const target = value.k === "lit" ? value.v : value.k === "arr" && value.items[0]?.k === "lit" ? value.items[0].v : undefined;
      if (target === undefined) continue;
      const file = resolveModule(cx, init, 0, target);
      if (!file) continue;
      const found = resolveExport(file, key, defined, imports);
      entry.lazy[key] = found?.cls?.id ?? found?.fn?.id ?? file;
    }
  }
  return entry;
}

function finish(facts: ProgramFacts, cx: FinishCx): void {
  const imports = importsByFile(facts, cx);
  const defined = definedByFile(facts);
  markConstructors(facts, defined, imports);
  addGetters(facts);
  addLazyTables(facts, cx);
  facts.entry = entryOf(facts, defined, imports, cx);
}

// ---- assigned names ----

const SCOPE_NODES = new Set(["function_definition", "lambda", "class_definition"]);
const NAME_TARGETS = new Set(["identifier", "pattern_list", "tuple_pattern", "list_pattern", "tuple", "list", "expression_list", "list_splat_pattern"]);

function namesIn(node: Node | null, out: Set<string>): void {
  if (!node) return;
  const stack: Node[] = [node];
  while (stack.length > 0) {
    const current = stack.pop()!;
    if (current.type === "identifier") out.add(current.text);
    else if (NAME_TARGETS.has(current.type)) for (const child of current.namedChildren) if (child) stack.push(child);
  }
}

function assignedNames(body: Node): Set<string> {
  const names = new Set<string>();
  const stack: Node[] = [...body.namedChildren.filter((child): child is Node => child !== null)];
  while (stack.length > 0) {
    const node = stack.pop()!;
    switch (node.type) {
      case "assignment":
      case "augmented_assignment":
        namesIn(node.childForFieldName("left"), names);
        break;
      case "for_statement":
        namesIn(node.childForFieldName("left"), names);
        break;
      case "named_expression":
        namesIn(node.childForFieldName("name"), names);
        break;
      case "as_pattern":
        namesIn(node.childForFieldName("alias")?.namedChildren[0] ?? null, names);
        break;
      case "function_definition":
      case "class_definition":
        namesIn(node.childForFieldName("name"), names);
        break;
      default:
        break;
    }
    if (SCOPE_NODES.has(node.type)) continue;
    for (const child of node.namedChildren) if (child) stack.push(child);
  }
  return names;
}

// ---- the map ----

export const PYTHON_MAP: NodeMap = {
  language: "python",
  ignore: new Set(["comment"]),
  statements: {
    expression_statement: expressionStatement,
    return_statement: returnStatement,
    if_statement: ifStatement,
    for_statement: forStatement,
    while_statement: whileStatement,
    try_statement: tryStatement,
    with_statement: withStatement,
    match_statement: matchStatement,
    function_definition: (node, cx) => defineFunction(node, cx, []),
    class_definition: defineClass,
    decorated_definition: decorated,
    import_statement: importStatement,
    import_from_statement: importFromStatement,
    future_import_statement: nothing,
    pass_statement: nothing,
    break_statement: nothing,
    continue_statement: nothing,
    global_statement: nothing,
    nonlocal_statement: nothing,
    type_alias_statement: nothing,
  },
  expressions: {
    identifier: leaf((node, _kids, cx) => cx.ident(cx.text(node), node)),
    attribute,
    call,
    subscript,
    string,
    concatenated_string: concatenatedString,
    integer: number,
    float: number,
    true: leaf(() => ({ k: "bool", v: true })),
    false: leaf(() => ({ k: "bool", v: false })),
    none: leaf(() => ({ k: "null" })),
    binary_operator: binaryOperator,
    boolean_operator: booleanOperator,
    conditional_expression: conditional,
    parenthesized_expression: passThrough,
    await: passThrough,
    list: sequence,
    tuple: sequence,
    set: sequence,
    expression_list: sequence,
    dictionary,
    lambda,
    named_expression: namedExpression,
    unary_operator: unaryOperator,
    type: leaf((node, _kids, cx) => cx.unknown(node, "type")),
  },
  assignedNames,
  finish,
};
