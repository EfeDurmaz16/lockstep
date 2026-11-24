// The Go NodeMap for the tree-sitter walker (tree-sitter-go 0.25.0): functions and methods with
// receivers, struct fields and their types, const and var blocks (iota and implicit repetition),
// fmt.Sprintf as a printf fmt, local verb assignments (localVarHttpMethod = http.MethodGet,
// strings.ToUpper("Get")), variadic parameters, imports with aliases, and range loops that append
// to a path (resend-go inboxPath) as a loopJoin.
//
// Lowering choices the evaluator relies on:
// - A method's receiver reads as { k: "var", name: "self" }; FnIR.owner is the receiver's type name.
//   The methods of a type are listed on its ClassIR whichever file of the package defines them.
// - net/http Method constants (http.MethodGet) are the literal verbs "GET" and so on: the standard
//   library fixes their values. strings.ToUpper and strings.ToLower of a literal are folded.
// - `&T{F: v}` and `new(T)` are { k: "new", type: "T" } with named args, not calls. A constructor
//   function that builds `c := &Client{...}` and sets `c.Emails = &EmailsSvcImpl{...}` gives Client a
//   field Emails whose value is that new (finish), which is how the client graph walks Go clients. A
//   text or *url.URL field set from package data keeps that value (BaseURL: url.Parse(defaultBaseURL)).
// - An interface is a ClassIR whose base is the one struct that implements it, test doubles left out
//   (finish), so a call through a field of the interface type reaches that method.
// - `x = append(x, a, b)` is two appends to x. A call with several results assigns the call to the
//   first target; the others read as unknown. Go's predeclared functions (delete, len, make) are not
//   calls, and (*T)(x) is a conversion.
// - ImportIR.from is the import path as written for a library; local is the alias, or the last path
//   segment without a major version, a .vN suffix or a go- prefix or -go suffix
//   (github.com/resend/resend-go/v4 binds resend, gopkg.in/yaml.v3 binds yaml). An import of the
//   module's own package is rewritten to a path relative to the importing file's folder (finish).
// - An if/else-if/else chain is one conditional with one arm per link; a switch or select is one
//   conditional with one arm per case; a for body is a conditional of its own with one arm.
// - What changes no route template is not lowered: strings.TrimRight(x, "/") and its kin are x, the
//   leading-slash guard `if !strings.HasPrefix(p, "/") { p = "/" + p }` is skipped, and so is a write to
//   a URL's RawQuery or Fragment.
import { posix } from "node:path";
import type { Node } from "web-tree-sitter";
import type { Arg, ClassIR, Expr, FnIR, ParamIR, ProgramFacts } from "../../facts.js";
import type { ExprRule, FinishCx, FnSpec, LowerCx, NodeMap, StmtRule } from "../treesitter.js";
import { armGuards, guardsOf, joinConcat, leftmostAdd, loopParts, mergeField, named, typeTextOf, unescapeString, type GuardParts } from "./kit.js";

type NewExpr = Extract<Expr, { k: "new" }>;

const BUILTIN_TYPES = new Set([
  "string", "bool", "byte", "rune", "error", "any", "int", "int8", "int16", "int32", "int64", "uint", "uint8", "uint16", "uint32", "uint64",
  "uintptr", "float32", "float64", "complex64", "complex128",
]);

function exported(name: string): boolean {
  return /^\p{Lu}/u.test(name);
}

// ---- module and imports ----

/** The name an import binds by default: the last path segment without a major version (/v4) or a .vN suffix. */
function defaultLocal(path: string): string {
  const parts = path.split("/").filter(Boolean);
  let last = parts.pop() ?? path;
  if (/^v\d+$/.test(last) && parts.length > 0) last = parts.pop()!;
  return last.replace(/\.v\d+$/, "").replace(/^go-/, "").replace(/-go$/, "").replace(/[^A-Za-z0-9_]/g, "_");
}

const importSpec: StmtRule = (node, cx) => {
  const pathNode = node.childForFieldName("path");
  if (!pathNode) return;
  const path = stringLiteral(pathNode, cx) ?? "";
  const nameNode = node.childForFieldName("name");
  const local = nameNode ? cx.text(nameNode) : defaultLocal(path);
  if (local === "_") return;
  cx.addImport({ local, from: path, imported: "*" });
};

// ---- strings and literals ----

function stringLiteral(node: Node, cx: LowerCx): string | undefined {
  const text = cx.text(node);
  if (node.type === "raw_string_literal") return text.slice(1, -1).replace(/\r/g, "");
  if (node.type === "interpreted_string_literal") return unescapeString(text.slice(1, -1));
  return undefined;
}

function numberOf(text: string): number | undefined {
  const clean = text.replace(/_/g, "");
  const value = /^0[0-7]+$/.test(clean) ? Number.parseInt(clean, 8) : Number(clean);
  return Number.isFinite(value) ? value : undefined;
}

// ---- parameters ----

function paramsOf(list: Node | null, cx: LowerCx): ParamIR[] {
  const params: ParamIR[] = [];
  for (const child of named(list)) {
    const type = child.childForFieldName("type");
    const typeText = type ? cx.text(type) : undefined;
    const variadic = child.type === "variadic_parameter_declaration";
    const names = child.childrenForFieldName("name");
    const add = (name: string): void => {
      const param: ParamIR = { name, index: params.length, variadic, keyword: false };
      if (typeText !== undefined) param.type = typeTextOf(typeText);
      params.push(param);
    };
    if (names.length === 0) add(`_${params.length}`);
    else for (const name of names) add(cx.text(name));
  }
  return params;
}

/** The type name a receiver's type names: *Svc[T] to Svc. */
function receiverType(type: Node | null, cx: LowerCx): string | undefined {
  let node = type;
  while (node && (node.type === "pointer_type" || node.type === "parenthesized_type")) node = named(node)[0] ?? null;
  if (!node) return undefined;
  if (node.type === "generic_type") node = node.childForFieldName("type");
  return node ? cx.text(node) : undefined;
}

const functionDeclaration: StmtRule = (node, cx) => {
  const name = node.childForFieldName("name");
  if (!name) return;
  const text = cx.text(name);
  cx.defineFunction({ name: text, node, params: paramsOf(node.childForFieldName("parameters"), cx), visibility: exported(text) ? "public" : "private", body: node.childForFieldName("body") });
};

const methodDeclaration: StmtRule = (node, cx) => {
  const name = node.childForFieldName("name");
  const receiver = named(node.childForFieldName("receiver"))[0];
  if (!name || !receiver) return;
  const owner = receiverType(receiver.childForFieldName("type"), cx);
  if (!owner) return;
  const receiverName = receiver.childForFieldName("name");
  const text = cx.text(name);
  const spec: FnSpec = {
    name: text,
    node,
    params: paramsOf(node.childForFieldName("parameters"), cx),
    owner,
    visibility: exported(text) ? "public" : "private",
    body: node.childForFieldName("body"),
  };
  if (receiverName && cx.text(receiverName) !== "_") spec.receiver = cx.text(receiverName);
  cx.defineFunction(spec);
};

// ---- types ----

/** Interface ClassIR id to the method names it declares, kept for finish(). */
function interfacesOf(shared: Map<string, unknown>): Map<string, string[]> {
  let found = shared.get("go.interfaces") as Map<string, string[]> | undefined;
  if (!found) {
    found = new Map();
    shared.set("go.interfaces", found);
  }
  return found;
}

const typeSpec: StmtRule = (node, cx) => {
  const name = node.childForFieldName("name");
  const type = node.childForFieldName("type");
  if (!name || !type) return;
  const text = cx.text(name);
  if (type.type === "struct_type") {
    const fields: ClassIR["fields"] = [];
    const bases: string[] = [];
    for (const list of named(type)) {
      for (const field of named(list)) {
        if (field.type !== "field_declaration") continue;
        const fieldType = field.childForFieldName("type");
        const typeText = fieldType ? typeTextOf(cx.text(fieldType)) : undefined;
        const names = field.childrenForFieldName("name");
        if (names.length === 0 && typeText) bases.push(typeText.replace(/\[.*$/, ""));
        for (const fieldName of names) fields.push(typeText === undefined ? { name: cx.text(fieldName) } : { name: cx.text(fieldName), type: typeText });
      }
    }
    cx.defineClass({ name: text, node, bases, exported: exported(text), fields });
    return;
  }
  if (type.type === "interface_type") {
    // An interface is a class with no fields of its own; finish() gives it the one struct of the program
    // that implements it as a base, so a call through a field of the interface type reaches that method.
    const methods = named(type).flatMap((element) => (element.type === "method_elem" && element.childForFieldName("name") ? [cx.text(element.childForFieldName("name")!)] : []));
    if (methods.length === 0) return;
    const id = cx.defineClass({ name: text, node, bases: [], exported: exported(text), fields: [] });
    interfacesOf(cx.shared).set(id, methods);
    return;
  }
  if (type.type === "type_identifier" || type.type === "qualified_type" || type.type === "generic_type" || type.type === "pointer_type") {
    const base = typeTextOf(cx.text(type)).replace(/\[.*$/, "");
    if (!BUILTIN_TYPES.has(base)) cx.defineClass({ name: text, node, bases: [base], exported: exported(text) });
  }
};

// ---- declarations and assignments ----

function targetOf(node: Node, cx: LowerCx): Expr | string | undefined {
  if (node.type === "identifier") {
    const name = cx.text(node);
    return name === "_" ? undefined : name;
  }
  if (node.type === "selector_expression" || node.type === "index_expression" || node.type === "parenthesized_expression" || node.type === "unary_expression") return cx.expr(node);
  return undefined;
}

/** x = append(x, a, b): the items appended to x, or undefined when the value is not that shape. */
function appendedItems(target: Node, value: Node, cx: LowerCx): Node[] | undefined {
  if (value.type !== "call_expression") return undefined;
  const callee = value.childForFieldName("function");
  if (callee?.type !== "identifier" || cx.text(callee) !== "append") return undefined;
  const args = named(value.childForFieldName("arguments"));
  if (args.length < 2 || cx.text(args[0]!) !== cx.text(target)) return undefined;
  return args.slice(1);
}

function assignPairs(lefts: readonly Node[], rights: readonly Node[], node: Node, cx: LowerCx, operator: string): void {
  if (operator !== "=" && operator !== ":=") {
    const append = operator === "+=";
    lefts.forEach((left, index) => {
      const value = rights[index] ? cx.expr(rights[index]) : cx.unknown(node);
      const target = targetOf(left, cx);
      if (target !== undefined) cx.assign(target, append ? value : cx.unknown(node), node, append ? { append: true } : {});
    });
    return;
  }
  if (lefts.length === 1 && rights.length === 1) {
    const items = appendedItems(lefts[0]!, rights[0]!, cx);
    if (items) {
      const target = targetOf(lefts[0]!, cx);
      for (const item of items) {
        const value = item.type === "variadic_argument" ? cx.unknown(item, "spread") : cx.expr(item);
        if (target !== undefined) cx.assign(target, { k: "arr", items: [value] }, node, { append: true });
      }
      return;
    }
  }
  if (lefts.length === rights.length) {
    lefts.forEach((left, index) => {
      const value = cx.expr(rights[index]);
      const target = targetOf(left, cx);
      if (target !== undefined) cx.assign(target, value, node);
    });
    return;
  }
  const value = rights.length === 1 ? cx.expr(rights[0]) : cx.unknown(node);
  lefts.forEach((left, index) => {
    const target = targetOf(left, cx);
    if (target !== undefined) cx.assign(target, index === 0 ? value : cx.unknown(left, "second result"), node);
  });
}

const shortVar: StmtRule = (node, cx) => {
  assignPairs(named(node.childForFieldName("left")), named(node.childForFieldName("right")), node, cx, ":=");
};

/**
 * Fields of a net/url URL that hold its query or fragment. `u.RawQuery = q.Encode()` (openapi-generator's
 * prepareRequest) changes no route, so it is not an assignment the evaluator sees: lowered as one, it would
 * turn the URL text held in u into an object with one field and lose the path.
 */
const URL_QUERY_FIELDS = new Set(["RawQuery", "Fragment", "RawFragment", "ForceQuery"]);

function isUrlQueryWrite(lefts: readonly Node[], cx: LowerCx): boolean {
  if (lefts.length !== 1 || lefts[0]!.type !== "selector_expression") return false;
  const field = lefts[0]!.childForFieldName("field");
  return field !== null && URL_QUERY_FIELDS.has(cx.text(field));
}

const assignmentStatement: StmtRule = (node, cx) => {
  const operator = node.childForFieldName("operator");
  const lefts = named(node.childForFieldName("left"));
  const rights = named(node.childForFieldName("right"));
  if (isUrlQueryWrite(lefts, cx)) {
    for (const right of rights) cx.expr(right);
    return;
  }
  assignPairs(lefts, rights, node, cx, operator ? cx.text(operator) : "=");
};

function specsOf(node: Node, spec: string): Node[] {
  const specs: Node[] = [];
  for (const child of named(node)) {
    if (child.type === spec) specs.push(child);
    else if (child.type.endsWith("_spec_list")) for (const inner of named(child)) if (inner.type === spec) specs.push(inner);
  }
  return specs;
}

const varDeclaration: StmtRule = (node, cx) => {
  for (const spec of specsOf(node, "var_spec")) {
    const names = spec.childrenForFieldName("name");
    const value = spec.childForFieldName("value");
    if (value) assignPairs(names, named(value), spec, cx, "=");
  }
};

/** iota, iota + N and N + iota at spec index `index`, or undefined for any other value. */
function iotaValue(node: Node, index: number, cx: LowerCx): number | undefined {
  if (node.type === "iota") return index;
  if (node.type !== "binary_expression" || cx.text(node.childForFieldName("operator") ?? node) !== "+") return undefined;
  const left = node.childForFieldName("left");
  const right = node.childForFieldName("right");
  if (left?.type === "iota" && right?.type === "int_literal") return index + (numberOf(cx.text(right)) ?? 0);
  if (right?.type === "iota" && left?.type === "int_literal") return index + (numberOf(cx.text(left)) ?? 0);
  return undefined;
}

const constDeclaration: StmtRule = (node, cx) => {
  let values: Node[] = [];
  let type: string | undefined;
  const members = new Map<string, Record<string, string | number>>();
  specsOf(node, "const_spec").forEach((spec, index) => {
    const value = spec.childForFieldName("value");
    const typeNode = spec.childForFieldName("type");
    if (value) {
      values = named(value);
      type = typeNode ? typeTextOf(cx.text(typeNode)) : undefined;
    } else if (typeNode) {
      type = typeTextOf(cx.text(typeNode));
    }
    spec.childrenForFieldName("name").forEach((nameNode, position) => {
      const name = cx.text(nameNode);
      if (name === "_") return;
      const valueNode = values[position];
      const iota = valueNode ? iotaValue(valueNode, index, cx) : undefined;
      const lowered: Expr = iota !== undefined ? { k: "num", v: iota } : valueNode ? cx.expr(valueNode) : cx.unknown(spec);
      cx.assign(name, lowered, spec);
      if (type !== undefined && !BUILTIN_TYPES.has(type) && !cx.inFunction) {
        const value = lowered.k === "lit" || lowered.k === "num" ? lowered.v : undefined;
        if (value !== undefined) {
          if (!members.has(type)) members.set(type, {});
          members.get(type)![name] = value;
        }
      }
    });
  });
  for (const [name, entries] of members) cx.addEnum(name, entries);
};

const returnStatement: StmtRule = (node, cx) => {
  const values = named(named(node)[0]?.type === "expression_list" ? named(node)[0] : node);
  values.forEach((value, index) => {
    const lowered = cx.expr(value);
    if (index === 0) cx.ret(lowered);
  });
};

// ---- control flow ----

/**
 * `if !strings.HasPrefix(p, "/") { p = "/" + p }` (stytch-go RawRequest): a guard that gives p one leading
 * slash. cleanPath gives every route one leading slash already, and lowered as an assignment it would double
 * the slash of every path that has one ("//v1/x" then reads as a host named v1). True when `node` is that guard.
 */
function isSlashGuard(node: Node, cx: LowerCx): boolean {
  if (node.childForFieldName("alternative") || node.childForFieldName("initializer")) return false;
  const condition = node.childForFieldName("condition");
  if (condition?.type !== "unary_expression" || cx.text(condition.childForFieldName("operator") ?? condition) !== "!") return false;
  const test = condition.childForFieldName("operand");
  if (test?.type !== "call_expression") return false;
  const callee = test.childForFieldName("function");
  if (callee?.type !== "selector_expression" || packageOf(callee.childForFieldName("operand"), cx) !== "strings" || cx.text(callee.childForFieldName("field") ?? callee) !== "HasPrefix") return false;
  const [subject, prefix] = named(test.childForFieldName("arguments"));
  if (!subject || !prefix || !isSlash(prefix, cx)) return false;
  const body = statementsOf(node.childForFieldName("consequence"));
  if (body.length !== 1 || body[0]!.type !== "assignment_statement" || cx.text(body[0]!.childForFieldName("operator") ?? body[0]!) !== "=") return false;
  const [left] = named(body[0]!.childForFieldName("left"));
  const [right] = named(body[0]!.childForFieldName("right"));
  if (!left || right?.type !== "binary_expression" || cx.text(left) !== cx.text(subject)) return false;
  const head = right.childForFieldName("left");
  const tail = right.childForFieldName("right");
  return cx.text(right.childForFieldName("operator") ?? right) === "+" && head !== null && isSlash(head, cx) && tail !== null && cx.text(tail) === cx.text(subject);
}

const ifStatement: StmtRule = (node, cx) => {
  if (isSlashGuard(node, cx)) {
    cx.expr(node.childForFieldName("condition"));
    return;
  }
  const branch = cx.conditional();
  let arm = 0;
  const conditions: Array<Node | null> = [];
  for (let link: Node | null = node; link; ) {
    conditions.push(link.childForFieldName("condition"));
    const alternative: Node | null = link.childForFieldName("alternative");
    if (alternative?.type === "if_statement") {
      link = alternative;
      continue;
    }
    if (alternative) conditions.push(null);
    link = null;
  }
  const guards = armGuards(conditions, cx, goGuardParts);
  for (let link: Node | null = node; link; ) {
    const initializer = link.childForFieldName("initializer");
    if (initializer) cx.visit(initializer);
    cx.expr(link.childForFieldName("condition"));
    cx.visit(link.childForFieldName("consequence"), { arm: { branch, arm }, guards: guards[arm] ?? [] });
    arm += 1;
    const alternative: Node | null = link.childForFieldName("alternative");
    if (alternative?.type === "if_statement") {
      link = alternative;
      continue;
    }
    if (alternative) cx.visit(alternative, { arm: { branch, arm }, guards: guards[arm] ?? [] });
    arm += 1;
    link = null;
  }
};

const GO_STRINGS = new Set(["interpreted_string_literal", "raw_string_literal"]);

/** A Go condition split for kit.ts guardsOf: `x == "A"`, `x != "A"`, `a && b`, parentheses. */
function goGuardParts(node: Node): GuardParts {
  if (node.type === "parenthesized_expression") {
    const inner = named(node);
    return inner.length === 1 ? { kind: "and", sides: inner } : { kind: "other" };
  }
  if (node.type !== "binary_expression") return { kind: "other" };
  const op = node.childForFieldName("operator")?.type;
  let left = node.childForFieldName("left");
  let right = node.childForFieldName("right");
  if (!left || !right) return { kind: "other" };
  if (op === "&&") return { kind: "and", sides: [left, right] };
  if (op !== "==" && op !== "!=") return { kind: "other" };
  if (GO_STRINGS.has(left.type) && !GO_STRINGS.has(right.type)) [left, right] = [right, left];
  return GO_STRINGS.has(right.type) ? { kind: "compare", op, subject: left, literals: [right] } : { kind: "other" };
}

/** The statements of a block (through its statement_list). */
function statementsOf(block: Node | null): Node[] {
  if (!block) return [];
  const out: Node[] = [];
  for (const child of named(block)) {
    if (child.type === "statement_list") out.push(...named(child));
    else out.push(child);
  }
  return out;
}

/** `path += "/" + v` or `path = path + "/" + v` in a range body: one loopJoin assignment. */
function loopJoin(statement: Node, loopVar: string, over: Expr, cx: LowerCx): boolean {
  if (statement.type !== "assignment_statement") return false;
  const lefts = named(statement.childForFieldName("left"));
  const rights = named(statement.childForFieldName("right"));
  if (lefts.length !== 1 || rights.length !== 1 || lefts[0]!.type !== "identifier") return false;
  const left = lefts[0]!;
  const right = rights[0]!;
  const name = cx.text(left);
  if (name === loopVar) return false;
  const operator = cx.text(statement.childForFieldName("operator") ?? statement);
  let appended: Expr | undefined;
  if (operator === "+=") {
    appended = cx.expr(right);
  } else if (operator === "=") {
    const head = leftmostAdd(right, cx, "binary_expression");
    if (head === right || head.type !== "identifier" || cx.text(head) !== name) return false;
    const whole = cx.expr(right);
    if (whole.k !== "concat" || whole.parts.length < 2) return false;
    const tail = whole.parts.slice(1);
    appended = tail.length === 1 ? tail[0]! : { k: "concat", parts: tail };
  }
  if (!appended) return false;
  const { sep, each } = loopParts(appended);
  cx.assign(name, { k: "loopJoin", seed: cx.ident(name, left), each, over, sep }, statement);
  return true;
}

const forStatement: StmtRule = (node, cx) => {
  const body = node.childForFieldName("body");
  const head = named(node).find((child) => child.id !== body?.id);
  let loopVar: string | undefined;
  let over: Expr | undefined;
  if (head?.type === "range_clause") {
    const left = named(head.childForFieldName("left"));
    over = cx.expr(head.childForFieldName("right"));
    if (left.length === 2 && left[1]!.type === "identifier") loopVar = cx.text(left[1]!);
  } else if (head?.type === "for_clause") {
    const initializer = head.childForFieldName("initializer");
    if (initializer) cx.visit(initializer);
    cx.expr(head.childForFieldName("condition"));
    const update = head.childForFieldName("update");
    if (update) cx.visit(update, { branch: true });
  } else if (head) {
    cx.expr(head);
  }
  const rest: Node[] = [];
  for (const statement of statementsOf(body)) if (!loopVar || !over || !loopJoin(statement, loopVar, over, cx)) rest.push(statement);
  cx.visit(rest, { branch: true });
};

const CASES = new Set(["expression_case", "default_case", "type_case", "communication_case"]);

const switchStatement: StmtRule = (node, cx) => {
  const initializer = node.childForFieldName("initializer");
  if (initializer) cx.visit(initializer);
  const value = node.childForFieldName("value");
  if (value) cx.expr(value);
  const branch = cx.conditional();
  let arm = 0;
  // `switch method { case "GET", "HEAD": ... }`: a case of string literals on a name is the guard of its arm
  // (Go cases do not fall through), and default is guarded by none of the case literals.
  const subject = value && node.type === "expression_switch_statement" ? value : undefined;
  const caseLiterals = (clause: Node): Node[] | undefined => {
    const head = clause.childForFieldName("value");
    const list = head ? (head.type === "expression_list" ? named(head) : [head]) : [];
    return list.length > 0 && list.every((item) => GO_STRINGS.has(item.type)) ? list : undefined;
  };
  const clauses = named(node).filter((clause) => CASES.has(clause.type));
  const literalCases = subject ? clauses.filter((clause) => clause.type === "expression_case").map(caseLiterals) : [];
  const allLiteral = literalCases.length > 0 && literalCases.every((list) => list !== undefined);
  const guardFor = (clause: Node) => {
    if (!subject) return [];
    const parts = (literals: Node[], op: "in" | "not in") => () => ({ kind: "compare" as const, op, subject, literals });
    if (clause.type === "expression_case") {
      const literals = caseLiterals(clause);
      return literals ? (guardsOf(clause, cx, parts(literals, "in")) ?? []) : [];
    }
    if (clause.type === "default_case" && allLiteral) return guardsOf(clause, cx, parts(literalCases.flatMap((list) => list!), "not in")) ?? [];
    return [];
  };
  for (const clause of clauses) {
    const head = clause.childForFieldName("value") ?? clause.childForFieldName("communication");
    if (head && clause.type === "expression_case") cx.expr(head);
    else if (head) cx.visit(head);
    const statements = named(clause).filter((child) => child.id !== head?.id && child.type !== "type_identifier" && child.type !== "qualified_type");
    cx.visit(statements.flatMap((child) => (child.type === "statement_list" ? named(child) : [child])), { arm: { branch, arm: arm++ }, guards: guardFor(clause) });
  }
};

const expressionStatement: StmtRule = (node, cx) => {
  for (const child of named(node)) cx.expr(child);
};

const nothing: StmtRule = () => {};

// ---- expressions ----

function argPlan(list: Node | null): Array<{ node: Node; spread?: boolean }> {
  return named(list).map((child) => (child.type === "variadic_argument" ? { node: named(child)[0] ?? child, spread: true } : { node: child }));
}

function argsOf(plan: ReadonlyArray<{ spread?: boolean }>, values: readonly Expr[]): Arg[] {
  return plan.map((entry, index) => (entry.spread ? { value: values[index] ?? { k: "null" }, spread: true } : { value: values[index] ?? { k: "null" } }));
}

/** The package path an identifier names in this file (http to net/http), or undefined. */
function packageOf(node: Node | null, cx: LowerCx): string | undefined {
  if (node?.type !== "identifier") return undefined;
  return cx.importOf(cx.text(node))?.from;
}

const CONVERSIONS = new Set(["slice_type", "array_type", "map_type", "pointer_type", "parenthesized_type", "qualified_type", "generic_type", "channel_type", "function_type"]);

/** `*T` or `*pkg.T` written as an expression, as the callee of a conversion. */
function isPointerType(node: Node | undefined, cx: LowerCx): boolean {
  if (node?.type !== "unary_expression" || cx.text(node.childForFieldName("operator") ?? node) !== "*") return false;
  const operand = node.childForFieldName("operand");
  return operand?.type === "identifier" || (operand?.type === "selector_expression" && operand.childForFieldName("operand")?.type === "identifier");
}

const TRIMS = new Set(["TrimRight", "TrimSuffix", "TrimLeft", "TrimPrefix", "Trim"]);

function isSlash(node: Node, cx: LowerCx): boolean {
  return stringLiteral(node, cx) === "/";
}

type GoCall =
  | { kind: "sprintf"; args: Array<{ node: Node; spread?: boolean }> }
  | { kind: "case"; arg: Node; upper: boolean }
  | { kind: "new"; type: string }
  | { kind: "convert"; arg: Node }
  | { kind: "builtin"; args: Array<{ node: Node; spread?: boolean }> }
  | { kind: "call"; callee: Node; args: Array<{ node: Node; spread?: boolean }> };

/**
 * Go's predeclared functions. None sends a request; delete(m, k) is a map operation, not DELETE. Their
 * arguments are still lowered (a call inside len(...) is recorded), the call itself is not.
 */
const PREDECLARED = new Set(["append", "cap", "clear", "close", "complex", "copy", "delete", "imag", "len", "make", "max", "min", "panic", "print", "println", "real", "recover"]);

function callPlan(node: Node, cx: LowerCx): GoCall {
  const callee = node.childForFieldName("function")!;
  const args = argPlan(node.childForFieldName("arguments"));
  if (callee.type === "selector_expression") {
    const operand = callee.childForFieldName("operand");
    const field = callee.childForFieldName("field");
    const pkg = packageOf(operand, cx);
    const name = field ? cx.text(field) : "";
    if (pkg === "fmt" && name === "Sprintf" && args.length >= 1) return { kind: "sprintf", args };
    if (pkg === "strings" && (name === "ToUpper" || name === "ToLower") && args.length === 1 && (args[0]!.node.type === "interpreted_string_literal" || args[0]!.node.type === "raw_string_literal")) {
      return { kind: "case", arg: args[0]!.node, upper: name === "ToUpper" };
    }
    // strings.TrimRight(base, "/") + path (workos-go client.go): cleanPath collapses doubled slashes and
    // drops a trailing one, so trimming "/" off either end changes no route template; the value is x.
    if (pkg === "strings" && TRIMS.has(name) && args.length === 2 && !args[0]!.spread && isSlash(args[1]!.node, cx)) return { kind: "convert", arg: args[0]!.node };
  }
  if (callee.type === "identifier") {
    const name = cx.text(callee);
    if (name === "new" && args.length === 1) return { kind: "new", type: typeTextOf(cx.text(args[0]!.node)) };
    if (BUILTIN_TYPES.has(name) && args.length === 1) return { kind: "convert", arg: args[0]!.node };
    if (PREDECLARED.has(name)) return { kind: "builtin", args };
  }
  if (CONVERSIONS.has(callee.type) && args.length === 1) return { kind: "convert", arg: args[0]!.node };
  // (*T)(nil), the interface assertion of gitlab client-go: a conversion to a pointer type, not a call.
  if (callee.type === "parenthesized_expression" && args.length === 1 && isPointerType(named(callee)[0], cx)) return { kind: "convert", arg: args[0]!.node };
  return { kind: "call", callee, args };
}

const call: ExprRule = {
  kids(node, cx) {
    const plan = callPlan(node, cx);
    switch (plan.kind) {
      case "sprintf":
        return plan.args.map((arg) => arg.node);
      case "case":
        return [plan.arg];
      case "convert":
        return [plan.arg];
      case "new":
        return [];
      case "builtin":
        return plan.args.map((arg) => arg.node);
      case "call":
        return [plan.callee, ...plan.args.map((arg) => arg.node)];
    }
  },
  build(node, kids, cx) {
    const plan = callPlan(node, cx);
    const at = cx.at(node);
    switch (plan.kind) {
      case "sprintf":
        return { k: "fmt", style: "printf", template: kids[0]!, args: argsOf(plan.args.slice(1), kids.slice(1)) };
      case "case": {
        const value = kids[0]!;
        return value.k === "lit" ? { k: "lit", v: plan.upper ? value.v.toUpperCase() : value.v.toLowerCase(), at } : cx.unknown(node);
      }
      case "convert":
        return kids[0]!;
      case "new":
        return cx.quiet({ k: "new", type: plan.type, args: [], at });
      case "builtin":
        return cx.unknown(node, `${cx.text(node.childForFieldName("function") ?? node)} builtin`);
      case "call":
        return { k: "call", callee: kids[0]!, args: argsOf(plan.args, kids.slice(1)), at };
    }
  },
};

const selector: ExprRule = {
  kids: (node) => [node.childForFieldName("operand")],
  build(node, kids, cx) {
    const field = cx.text(node.childForFieldName("field") ?? node);
    if (packageOf(node.childForFieldName("operand"), cx) === "net/http") {
      const verb = /^Method([A-Z][a-z]+)$/.exec(field);
      if (verb) return { k: "lit", v: verb[1]!.toUpperCase(), at: cx.at(node) };
    }
    return { k: "field", obj: kids[0]!, name: field, at: cx.at(node) };
  },
};

interface Element {
  key?: string;
  keyNode?: Node;
  value: Node;
}

/** The elements of a literal_value: keyed (struct field or map key) or positional. */
function elementsOf(body: Node | null, cx: LowerCx): Element[] {
  const elements: Element[] = [];
  for (const child of named(body)) {
    if (child.type === "keyed_element") {
      const key = child.childForFieldName("key") ?? named(child)[0];
      const value = child.childForFieldName("value") ?? named(child)[1];
      const valueInner = value?.type === "literal_element" ? named(value)[0] : value;
      const keyInner = key?.type === "literal_element" ? named(key)[0] : key;
      if (!valueInner) continue;
      const element: Element = { value: valueInner };
      if (keyInner?.type === "identifier" || keyInner?.type === "field_identifier") element.key = cx.text(keyInner);
      else if (keyInner) {
        const literal = stringLiteral(keyInner, cx);
        if (literal !== undefined) element.key = literal;
        else element.keyNode = keyInner;
      }
      elements.push(element);
    } else {
      const inner = child.type === "literal_element" ? named(child)[0] : child;
      if (inner) elements.push({ value: inner });
    }
  }
  return elements;
}

function literalKids(body: Node | null, cx: LowerCx): Node[] {
  const elements = elementsOf(body, cx);
  return [...elements.map((element) => element.value), ...elements.flatMap((element) => (element.keyNode ? [element.keyNode] : []))];
}

function untyped(elements: readonly Element[], kids: readonly Expr[]): Expr {
  if (elements.some((element) => element.key !== undefined || element.keyNode !== undefined)) {
    return { k: "obj", entries: elements.flatMap((element, index) => (element.key !== undefined ? [{ key: element.key, value: kids[index]! }] : [])), spreads: [] };
  }
  return { k: "arr", items: kids.slice(0, elements.length) };
}

const composite: ExprRule = {
  kids: (node, cx) => literalKids(node.childForFieldName("body"), cx),
  build(node, kids, cx) {
    const elements = elementsOf(node.childForFieldName("body"), cx);
    const type = node.childForFieldName("type");
    if (!type || type.type === "map_type" || type.type === "slice_type" || type.type === "array_type" || type.type === "implicit_length_array_type") {
      if (type?.type === "map_type") return { k: "obj", entries: elements.flatMap((element, index) => (element.key !== undefined ? [{ key: element.key, value: kids[index]! }] : [])), spreads: [] };
      return untyped(elements, kids);
    }
    const base = typeTextOf(cx.text(type)).replace(/\[.*$/, "");
    const args: Arg[] = elements.map((element, index) => (element.key !== undefined ? { name: element.key, value: kids[index]! } : { value: kids[index]! }));
    return cx.quiet({ k: "new", type: base, args, at: cx.at(node) });
  },
};

const literalValue: ExprRule = {
  kids: (node, cx) => literalKids(node, cx),
  build: (node, kids, cx) => untyped(elementsOf(node, cx), kids),
};

const binary: ExprRule = {
  kids: (node) => [node.childForFieldName("left"), node.childForFieldName("right")],
  build(node, kids, cx) {
    return cx.text(node.childForFieldName("operator") ?? node) === "+" ? joinConcat(kids[0]!, kids[1]!) : cx.unknown(node);
  },
};

const unary: ExprRule = {
  kids: (node) => [node.childForFieldName("operand")],
  build(node, kids, cx) {
    const operator = cx.text(node.childForFieldName("operator") ?? node);
    const operand = kids[0]!;
    if (operator === "&" || operator === "*") return operand;
    if (operator === "-" && operand.k === "num") return { k: "num", v: -operand.v };
    return cx.unknown(node);
  },
};

const index: ExprRule = {
  kids: (node) => [node.childForFieldName("operand"), node.childForFieldName("index")],
  build(node, kids, cx) {
    const key = node.childForFieldName("index");
    const literal = key ? stringLiteral(key, cx) : undefined;
    return literal !== undefined ? { k: "field", obj: kids[0]!, name: literal, at: cx.at(node) } : cx.unknown(node);
  },
};

const operandOnly: ExprRule = {
  kids: (node) => [node.childForFieldName("operand")],
  build: (_node, kids) => kids[0]!,
};

const passThrough: ExprRule = {
  kids: (node) => [named(node)[0]],
  build: (_node, kids) => kids[0]!,
};

const funcLiteral: ExprRule = {
  build: (node, _kids, cx) => cx.lambda({ node, params: paramsOf(node.childForFieldName("parameters"), cx), body: node.childForFieldName("body") }),
};

const leaf = (build: ExprRule["build"]): ExprRule => ({ build });

const stringRule = leaf((node, _kids, cx) => ({ k: "lit", v: stringLiteral(node, cx) ?? "", at: cx.at(node) }));

// ---- finish ----

function dirOf(rel: string): string {
  const slash = rel.lastIndexOf("/");
  return slash < 0 ? "" : rel.slice(0, slash);
}

/** A local's constructed value: `c := &Client{...}`, or a var naming one. */
function constructed(value: Expr, locals: ReadonlyMap<string, NewExpr>): NewExpr | undefined {
  if (value.k === "new") return value;
  if (value.k === "var") return locals.get(value.name);
  return undefined;
}

function finish(facts: ProgramFacts, cx: FinishCx): void {
  const classes = new Map<string, ClassIR>();
  for (const cls of facts.classes) {
    const key = `${dirOf(cls.file)}\0${cls.name}`;
    if (!classes.has(key)) classes.set(key, cls);
  }
  const classIn = (dir: string, type: string): ClassIR | undefined => classes.get(`${dir}\0${type.includes(".") ? "" : type}`);
  for (const fn of facts.fns) {
    // Methods only: a function literal inside a method carries the owner too, but is not a method.
    if (fn.owner === undefined || fn.id.slice(fn.id.indexOf("#") + 1).replace(/~\d+$/, "") !== `${fn.owner}.${fn.name}`) continue;
    const cls = classIn(dirOf(fn.file), fn.owner);
    if (cls && !cls.methods.includes(fn.id)) cls.methods.push(fn.id);
  }
  for (const fn of facts.fns) constructorFields(fn, classIn);
  implementers(facts, interfacesOf(cx.shared));
  localImports(facts, [...new Set(cx.files.map(dirOf))]);
  facts.entry = entryOf(facts, cx);
}

/** A test double, by name or folder: never the implementation a call through an interface reaches. */
function isDouble(cls: ClassIR): boolean {
  return /^(Mock|Fake|Stub|Noop|Nop)[A-Z_]/.test(cls.name) || /(^|\/)(mocks?|fakes?|testing|testutil|internal\/testing)(\/|$)/.test(dirOf(cls.file));
}

/**
 * Each interface gets as its base the one struct whose methods include every method the interface
 * declares (stytch-go: the field `C stytch.Client` reaches DefaultClient.NewRequest). Test doubles are left
 * out first, then decorators that hold the interface in a field; with two or more candidates left the
 * interface keeps no base, since a call through it could reach any of them.
 */
function implementers(facts: ProgramFacts, interfaces: ReadonlyMap<string, readonly string[]>): void {
  if (interfaces.size === 0) return;
  const methodsOf = new Map<string, Set<string>>();
  for (const cls of facts.classes) {
    if (interfaces.has(cls.id)) continue;
    const names = new Set(cls.methods.map((id) => id.slice(id.lastIndexOf(".") + 1)));
    if (names.size) methodsOf.set(cls.id, names);
  }
  // The structs that define each method name, so an interface is checked against the few that define its rarest
  // method instead of every struct (cloudflare-go: thousands of interfaces and structs, 1.7 s of the read).
  const definers = new Map<string, Set<string>>();
  for (const [cls, names] of methodsOf) for (const name of names) (definers.get(name) ?? definers.set(name, new Set()).get(name)!).add(cls);
  const byId = new Map(facts.classes.map((cls) => [cls.id, cls]));
  for (const [id, wanted] of interfaces) {
    const iface = byId.get(id);
    if (!iface) continue;
    const sets = wanted.map((name) => definers.get(name) ?? new Set<string>());
    const rarest = sets.reduce<Set<string> | undefined>((best, set) => (!best || set.size < best.size ? set : best), undefined) ?? new Set<string>();
    const all = [...rarest].filter((cls) => wanted.every((name) => methodsOf.get(cls)?.has(name))).map((cls) => byId.get(cls)!).filter(Boolean);
    const real = all.filter((cls) => !isDouble(cls));
    // A decorator holds the interface itself and forwards to it (stripe-go UsageBackend{B Backend} next to
    // BackendImplementation): a call through the interface ends at the one implementation that does not.
    const terminal = real.length > 1 ? real.filter((cls) => !cls.fields.some((field) => field.type !== undefined && field.type.replace(/^\*/, "").split(".").pop() === iface.name)) : real;
    const only = terminal.length === 1 ? terminal[0] : undefined;
    if (only) iface.bases = [only.name];
  }
}

/**
 * Go names a package of the module by the module path plus its folder. With no go.mod among the lowered
 * files, the module path is the prefix that explains the most folders of the program
 * (github.com/stytchauth/stytch-go/v18 for .../v18/stytch and .../v18/stytch/b2b). Imports under it are
 * rewritten to a path relative to the importing file's folder ("../../stytch"), which the program index
 * resolves to that folder's files; every other import keeps its path (net/http, a library). A tie between
 * two prefixes rewrites nothing.
 */
function localImports(facts: ProgramFacts, dirs: readonly string[]): void {
  const known = new Set(dirs);
  const explained = new Map<string, Set<string>>();
  for (const imp of facts.imports) {
    for (const dir of dirs) {
      if (dir === "" || !imp.from.endsWith(`/${dir}`)) continue;
      const module = imp.from.slice(0, -(dir.length + 1));
      let set = explained.get(module);
      if (!set) {
        set = new Set();
        explained.set(module, set);
      }
      set.add(dir);
    }
  }
  const ranked = [...explained].sort((a, b) => b[1].size - a[1].size);
  const [best, second] = ranked;
  if (!best || (second && second[1].size === best[1].size)) return;
  const module = best[0];
  for (const imp of facts.imports) {
    const dir = imp.from === module ? "" : imp.from.startsWith(`${module}/`) ? imp.from.slice(module.length + 1) : undefined;
    if (dir === undefined || !known.has(dir)) continue;
    const rel = posix.relative(dirOf(imp.file), dir) || ".";
    imp.from = rel.startsWith(".") ? rel : `./${rel}`;
  }
}

/** Field types whose value a constructor sets from package data: a base URL as text or as a parsed *url.URL. */
const VALUE_TYPES = new Set(["string", "url.URL"]);

/**
 * The value an expression has without the function's own state: literals, package names (a constant, an
 * imported package) and calls on them, with locals assigned once replaced by their value. Undefined when it
 * reads a parameter, the receiver, a local assigned more than once, or anything unknown.
 */
function closedValue(expr: Expr, fn: FnIR, depth = 0): Expr | undefined {
  if (depth > 6) return undefined;
  const inner = (part: Expr): Expr | undefined => closedValue(part, fn, depth + 1);
  switch (expr.k) {
    case "lit":
    case "num":
    case "bool":
    case "null":
      return expr;
    case "var": {
      if (expr.name === "self") return undefined;
      const writes = fn.assigns.filter((assign) => assign.target === expr.name);
      if (writes.length === 0) return fn.params.some((param) => param.name === expr.name) ? undefined : expr;
      return writes.length === 1 && !writes[0]!.append ? inner(writes[0]!.value) : undefined;
    }
    case "concat": {
      const parts = expr.parts.map(inner);
      return parts.every((part): part is Expr => part !== undefined) ? { k: "concat", parts } : undefined;
    }
    case "fmt": {
      const template = inner(expr.template);
      const args = expr.args.map((arg) => ({ ...arg, value: inner(arg.value) }));
      return template && args.every((arg) => arg.value !== undefined) ? { ...expr, template, args: args as Arg[] } : undefined;
    }
    case "field": {
      const obj = inner(expr.obj);
      return obj ? { ...expr, obj } : undefined;
    }
    case "call": {
      const callee = inner(expr.callee);
      const args = expr.args.map((arg) => ({ ...arg, value: inner(arg.value) }));
      return callee && args.every((arg) => arg.value !== undefined) ? { ...expr, callee, args: args as Arg[] } : undefined;
    }
    default:
      return undefined;
  }
}

/**
 * Fields a function gives the structs it builds: c := &Client{F: x}; c.Emails = &EmailsSvcImpl{...}. A text
 * or *url.URL field set from package data keeps that value too (resend-go: BaseURL: baseURL, where
 * baseURL, _ := url.Parse(defaultBaseURL)), so a request built on it reads the API's own base path.
 */
function constructorFields(fn: FnIR, classIn: (dir: string, type: string) => ClassIR | undefined): void {
  const dir = dirOf(fn.file);
  const locals = new Map<string, NewExpr>();
  const set = (cls: ClassIR, name: string, raw: Expr, conditional = false): void => {
    const value = constructed(raw, locals);
    if (value) {
      mergeField(cls, name, { value });
      return;
    }
    if (conditional) return;
    const field = cls.fields.find((entry) => entry.name === name);
    if (!field || (field.type !== undefined && !VALUE_TYPES.has(field.type))) return;
    const closed = closedValue(raw, fn);
    if (closed && closed.k !== "null") mergeField(cls, name, { value: closed });
  };
  const fill = (built: NewExpr): void => {
    const cls = classIn(dir, built.type);
    if (!cls) return;
    for (const arg of built.args) {
      if (arg.name === undefined || !cls.fields.some((field) => field.name === arg.name)) continue;
      set(cls, arg.name, arg.value);
    }
  };
  for (const assign of fn.assigns) {
    const value = constructed(assign.value, locals);
    const dot = assign.target.indexOf(".");
    if (dot < 0) {
      if (value && !assign.append) {
        locals.set(assign.target, value);
        fill(value);
      }
      continue;
    }
    const head = assign.target.slice(0, dot);
    const rest = assign.target.slice(dot + 1);
    if (rest.includes(".") || assign.append) continue;
    const owner = head === "self" && fn.owner !== undefined ? classIn(dir, fn.owner) : locals.has(head) ? classIn(dir, locals.get(head)!.type) : undefined;
    if (owner) set(owner, rest, assign.value, assign.branch !== undefined);
  }
  for (const returned of fn.returns) {
    const value = constructed(returned, locals);
    if (value) fill(value);
  }
}

/** The root package: the folder of go.mod when it holds Go files, else the shallowest folder. Its exported functions and types. */
function entryOf(facts: ProgramFacts, cx: FinishCx): ProgramFacts["entry"] {
  const entry: ProgramFacts["entry"] = { names: {}, reexports: [], lazy: {} };
  const dirs = [...new Set(cx.files.map(dirOf))];
  if (dirs.length === 0) return entry;
  const depth = (dir: string): number => (dir === "" ? 0 : dir.split("/").length);
  const root = dirs.includes("") ? "" : dirs.sort((a, b) => depth(a) - depth(b) || a.localeCompare(b))[0]!;
  for (const fn of facts.fns) if (fn.owner === undefined && dirOf(fn.file) === root && fn.visibility === "public") entry.names[fn.name] ??= fn.id;
  for (const cls of facts.classes) if (cls.exported && dirOf(cls.file) === root) entry.names[cls.name] ??= cls.id;
  return entry;
}

// ---- assigned names ----

function assignedNames(body: Node): Set<string> {
  const names = new Set<string>();
  const add = (node: Node | null): void => {
    for (const child of node ? (node.type === "identifier" ? [node] : named(node)) : []) if (child.type === "identifier") names.add(child.text);
  };
  const stack: Node[] = named(body);
  while (stack.length > 0) {
    const node = stack.pop()!;
    switch (node.type) {
      case "assignment_statement":
      case "short_var_declaration":
        add(node.childForFieldName("left"));
        break;
      case "range_clause":
        add(node.childForFieldName("left"));
        break;
      case "var_spec":
      case "const_spec":
        for (const name of node.childrenForFieldName("name")) names.add(name.text);
        break;
      case "inc_statement":
      case "dec_statement":
        add(named(node)[0] ?? null);
        break;
      default:
        break;
    }
    if (node.type === "func_literal") continue;
    for (const child of named(node)) stack.push(child);
  }
  return names;
}

// ---- the map ----

export const GO_MAP: NodeMap = {
  language: "go",
  ignore: new Set(["comment"]),
  statements: {
    package_clause: nothing,
    import_spec: importSpec,
    function_declaration: functionDeclaration,
    method_declaration: methodDeclaration,
    type_spec: typeSpec,
    type_alias: nothing,
    const_declaration: constDeclaration,
    var_declaration: varDeclaration,
    short_var_declaration: shortVar,
    assignment_statement: assignmentStatement,
    expression_statement: expressionStatement,
    return_statement: returnStatement,
    if_statement: ifStatement,
    for_statement: forStatement,
    expression_switch_statement: switchStatement,
    type_switch_statement: switchStatement,
    select_statement: switchStatement,
    inc_statement: nothing,
    dec_statement: nothing,
    break_statement: nothing,
    continue_statement: nothing,
    goto_statement: nothing,
    fallthrough_statement: nothing,
    empty_statement: nothing,
    label_name: nothing,
  },
  expressions: {
    identifier: leaf((node, _kids, cx) => cx.ident(cx.text(node), node)),
    selector_expression: selector,
    call_expression: call,
    interpreted_string_literal: stringRule,
    raw_string_literal: stringRule,
    rune_literal: leaf((node, _kids, cx) => ({ k: "lit", v: unescapeString(cx.text(node).slice(1, -1)), at: cx.at(node) })),
    int_literal: leaf((node, _kids, cx) => {
      const value = numberOf(cx.text(node));
      return value === undefined ? cx.unknown(node) : { k: "num", v: value };
    }),
    float_literal: leaf((node, _kids, cx) => {
      const value = numberOf(cx.text(node));
      return value === undefined ? cx.unknown(node) : { k: "num", v: value };
    }),
    true: leaf(() => ({ k: "bool", v: true })),
    false: leaf(() => ({ k: "bool", v: false })),
    nil: leaf(() => ({ k: "null" })),
    iota: leaf((node, _kids, cx) => cx.unknown(node, "iota")),
    binary_expression: binary,
    unary_expression: unary,
    composite_literal: composite,
    literal_value: literalValue,
    func_literal: funcLiteral,
    parenthesized_expression: passThrough,
    index_expression: index,
    type_assertion_expression: operandOnly,
    type_conversion_expression: operandOnly,
  },
  assignedNames,
  finish,
};
