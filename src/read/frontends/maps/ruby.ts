// The Ruby NodeMap for the tree-sitter walker (tree-sitter-ruby 0.23.1).
//
// Declarations: `require` and `require_relative` (ImportIR), modules (a namespace, or a class when they hold
// code of their own), classes with their superclass, `include`, `extend` and `prepend` (a mixin's methods
// belong to the class: the mixin is a base), `def` and `def self.x`, `class << self`, attr_reader and
// attr_accessor, constants (`PATH = '/x'.freeze`, frozen hashes and arrays) and instance variables set in a
// method (ClassIR.fields).
//
// Lowering choices, each a statement about Ruby, not a guess:
// - `self` is { k: "var", name: "self" }; `@x` and `@@x` are the field x of self; `self.class` is self (a
//   class method called on the instance's class is a method of the class).
// - Ruby classes are open: every class, and every module that is a class, is declared partial, so a class
//   reopened in several files is one ClassIR (the walker merges parts by qualified name).
// - A bare name that is no parameter, no local and no block variable is a method call on self with no
//   arguments, `call(var name)` (the call graph binds it as a self-call). As the receiver of a call it reads
//   as the member self.name, and so does an attr of the class or a base: finish records each attr, and each
//   method with no parameters that returns an object, as a getter of its class, so the member follows it.
// - `a.b` with no arguments, no parentheses and no block is a call, except as the receiver of a call on a
//   chain of names (`self.api_client.call_api`, `client.connection.get`), where it reads as the member a.b.
//   `x.freeze`, `x.dup` and `x.to_sym` are x.
// - A class path is one name as written, "Net::HTTP::Get"; once every file is walked, a path under one of
//   the package's own namespaces is the class's last name (Ruby constants are global and a package class is
//   looked up by its name), and a library's path (Net::HTTP::Get, OAuth2::Client) keeps its whole name.
//   `A::B::LIMIT`, a constant, is the field LIMIT of A::B.
// - `K.new(args)` is a call of K.new; once every file is walked, a K that names a package class makes it
//   { k: "new", type: K }. A library class stays a call, so a sink row can name it (Net::HTTP::Get.new).
// - A symbol :get is the literal "get"; a hash is an object; `%w[a b]` and `%i[a b]` are arrays of literals.
// - `format`, `sprintf` and `"..." % args` are printf formats; `path["{id}"] = v` is path.sub("{id}", v).
// - A method returns its last expression (and each arm's last expression of a trailing if, case or begin).
// - Blocks (`each`, `map`, `do |x| ... end`) run inside the method that writes them: their statements are a
//   conditional with one arm. Blocks of `define_method`, `instance_eval` and `class_eval` are not walked, and
//   neither are the bodies of `method_missing` and `respond_to_missing?`: dynamic dispatch gives no fact.
// - `send`, `public_send` and `__send__` are never calls of the method they name. They stay calls of send on a
//   class or module (HTTParty.send(verb, url), which a sink row reads) and when a path or a parameter is among
//   their arguments (an unread request site); otherwise (setters, attribute reads) their callee is unknown.
// - A library `require` (net/http, faraday, httparty, ...) holds for the whole process in Ruby: finish copies
//   it into every file of the package, so a sink row's requiresImport holds where the library is used. A
//   package class used from another file gets an ImportIR to the file that defines it.
import type { Node } from "web-tree-sitter";
import type { Arg, CallGuard, ClassIR, Expr, FnIR, ParamIR, ProgramFacts } from "../../facts.js";
import type { ExprRule, FinishCx, LowerCx, NodeMap, StmtRule } from "../treesitter.js";
import { callToNew, firstExpression, guardsOf, joinConcat, leaf, named, namesIn, passThroughRule, same, stringRule, stripIndent, unescapeSingleQuoted, unescapeString, type GuardParts, type StringPlan } from "./kit.js";

const RUBY_ESCAPES: Readonly<Record<string, string>> = { s: " ", e: "\x1b", "#": "#" };

/**
 * The constant a library's require makes available, by the first segment of the required path: `require
 * "net/http"` defines Net::HTTP, `require "faraday/retry"` needs Faraday. Libraries only; a package file is
 * never named here.
 */
const LIBRARY_CONSTANTS: Readonly<Record<string, string>> = {
  net: "Net",
  faraday: "Faraday",
  httparty: "HTTParty",
  "rest-client": "RestClient",
  rest_client: "RestClient",
  restclient: "RestClient",
  excon: "Excon",
  http: "HTTP",
  uri: "URI",
  cgi: "CGI",
  erb: "ERB",
  oauth2: "OAuth2",
};
const LIBRARY_HEADS: ReadonlySet<string> = new Set(Object.values(LIBRARY_CONSTANTS));

/** Methods the evaluator folds on a string value: written with no arguments they stay calls. */
const VALUE_METHODS = new Set(["to_s", "to_str", "to_i", "upcase", "downcase", "strip", "lstrip", "rstrip", "chomp", "capitalize"]);
/** Methods that return their receiver's value unchanged (a symbol is its name: "get".to_sym is :get, the literal "get"). */
const SAME_VALUE = new Set(["freeze", "dup", "clone", "itself", "to_sym"]);
/** Calls whose block defines or evaluates code at run time: the block is not walked. */
const DYNAMIC_BLOCKS = new Set(["define_method", "define_singleton_method", "instance_eval", "instance_exec", "class_eval", "class_exec", "module_eval", "module_exec"]);
/** Methods whose body only dispatches by a name known at run time. */
const DYNAMIC_METHODS = new Set(["method_missing", "respond_to_missing?"]);
/** Calls of a method named at run time. */
const DYNAMIC_SENDS = new Set(["send", "public_send", "__send__"]);
const ATTRS = new Set(["attr_reader", "attr_accessor", "attr"]);
const MIXINS = new Set(["include", "extend", "prepend"]);
const VISIBILITY = new Set(["private", "protected", "public", "module_function", "private_class_method", "public_class_method"]);
/** Node types that open a new scope of local variables. */
const SCOPES = new Set(["method", "singleton_method", "class", "module", "singleton_class", "program"]);
const DEFS = new Set(["method", "singleton_method"]);
const CONSTANT_NAME = /^[A-Z][A-Z0-9_]+$/;

// ---- shared state (cx.shared, keyed by file and node) ----

function sharedMap<V>(cx: { shared: Map<string, unknown> }, key: string): Map<string, V> {
  let map = cx.shared.get(key) as Map<string, V> | undefined;
  if (!map) {
    map = new Map();
    cx.shared.set(key, map);
  }
  return map;
}

function nodeKey(cx: LowerCx, node: Node): string {
  return `${cx.file}:${node.startIndex}:${node.endIndex}:${node.type}`;
}

function constantText(node: Node, cx: LowerCx): string {
  return cx.text(node).replace(/^::/, "").replace(/\s+/g, "");
}

function lastConstant(text: string): string {
  return text.split("::").filter(Boolean).pop() ?? text;
}

// ---- locals ----

/** The names a scope root binds locally: assignment targets, block and lambda parameters, loop and rescue variables, the method's parameters. */
function localsOf(root: Node, cx: LowerCx): Set<string> {
  const cache = sharedMap<Set<string>>(cx, "ruby.locals");
  const key = nodeKey(cx, root);
  const hit = cache.get(key);
  if (hit) return hit;
  const names = new Set<string>();
  if (DEFS.has(root.type)) for (const param of paramNames(root.childForFieldName("parameters"))) names.add(param);
  const stack: Node[] = root.type === "program" ? named(root) : named(root.childForFieldName("body"));
  while (stack.length > 0) {
    const node = stack.pop()!;
    for (const name of boundBy(node)) names.add(name);
    if (SCOPES.has(node.type)) continue;
    for (const child of named(node)) stack.push(child);
  }
  cache.set(key, names);
  return names;
}

function paramNames(list: Node | null): string[] {
  const out: string[] = [];
  const stack = named(list);
  while (stack.length > 0) {
    const node = stack.pop()!;
    if (node.type === "identifier") out.push(node.text);
    else if (node.type === "destructured_parameter") stack.push(...named(node));
    else {
      const name = node.childForFieldName("name");
      if (name?.type === "identifier") out.push(name.text);
    }
  }
  return out;
}

function boundBy(node: Node): string[] {
  switch (node.type) {
    case "assignment":
    case "operator_assignment": {
      const left = node.childForFieldName("left");
      if (left?.type === "identifier") return [left.text];
      if (left?.type === "left_assignment_list") return named(left).flatMap((part) => (part.type === "identifier" ? [part.text] : part.type === "rest_assignment" ? named(part).map((inner) => inner.text) : []));
      return [];
    }
    case "block_parameters":
    case "lambda_parameters":
      return paramNames(node);
    case "for": {
      const pattern = node.childForFieldName("pattern");
      if (!pattern) return [];
      return pattern.type === "identifier" ? [pattern.text] : named(pattern).filter((part) => part.type === "identifier").map((part) => part.text);
    }
    case "exception_variable":
      return named(node).filter((part) => part.type === "identifier").map((part) => part.text);
    default:
      return [];
  }
}

/** The scope an identifier belongs to: its method, or the class, module or file body. */
function scopeRootOf(node: Node): Node | null {
  for (let at = node.parent; at; at = at.parent) if (SCOPES.has(at.type)) return at;
  return null;
}

function isLocal(node: Node, name: string, cx: LowerCx): boolean {
  const root = scopeRootOf(node);
  return root !== null && localsOf(root, cx).has(name);
}

/** The method an expression is written in, if any. */
function enclosingDef(node: Node): Node | null {
  for (let at = node.parent; at; at = at.parent) {
    if (DEFS.has(at.type)) return at;
    if (at.type === "class" || at.type === "module" || at.type === "singleton_class") return null;
  }
  return null;
}

// ---- classes: attrs, mixins, visibility ----

function attrKey(cx: LowerCx, className: string | undefined): string {
  return `${cx.file}#${className ?? ""}`;
}

/** Symbols or strings passed to attr_reader :a, "b". */
function symbolArgs(call: Node, cx: LowerCx): string[] {
  const out: string[] = [];
  for (const arg of named(call.childForFieldName("arguments"))) {
    if (arg.type === "simple_symbol") out.push(cx.text(arg).replace(/^:/, ""));
    else if (arg.type === "string") out.push(named(arg).map((part) => cx.text(part)).join(""));
  }
  return out;
}

/** The method name of a call with no receiver (or a bare identifier statement). */
function receiverlessCall(node: Node, cx: LowerCx): string | undefined {
  if (node.type === "identifier") return cx.text(node);
  if (node.type !== "call" || node.childForFieldName("receiver")) return undefined;
  const method = node.childForFieldName("method");
  return method ? cx.text(method) : undefined;
}

/** The bases a class or module body adds with include, extend and prepend, and the attrs it declares. */
function scanBody(body: Node | null, cx: LowerCx): { mixins: string[]; attrs: string[] } {
  const mixins: string[] = [];
  const attrs: string[] = [];
  for (const kid of named(body)) {
    const name = kid.type === "call" ? receiverlessCall(kid, cx) : undefined;
    if (!name) continue;
    if (MIXINS.has(name)) {
      for (const arg of named(kid.childForFieldName("arguments"))) if (arg.type === "constant" || arg.type === "scope_resolution") mixins.push(constantText(arg, cx));
    } else if (ATTRS.has(name)) {
      attrs.push(...symbolArgs(kid, cx));
    }
  }
  return { mixins, attrs };
}

const OWN_CODE = new Set(["method", "singleton_method", "singleton_class", "assignment"]);

function declare(node: Node, cx: LowerCx, name: string, bases: string[]): void {
  const body = node.childForFieldName("body");
  const { mixins, attrs } = scanBody(body, cx);
  const simple = lastConstant(name);
  if (attrs.length) {
    const table = sharedMap<Set<string>>(cx, "ruby.attrs");
    const key = attrKey(cx, simple);
    const set = table.get(key) ?? new Set<string>();
    for (const attr of attrs) set.add(attr);
    table.set(key, set);
    // By class name too, for the classes that inherit them (finish).
    const byName = sharedMap<Set<string>>(cx, "ruby.attrsByClass");
    const named = byName.get(simple) ?? new Set<string>();
    for (const attr of attrs) named.add(attr);
    byName.set(simple, named);
  }
  cx.defineClass({ name: simple, node, bases: [...bases, ...mixins], exported: true, body, partial: true });
}

const moduleRule: StmtRule = (node, cx) => {
  const name = node.childForFieldName("name");
  if (!name) return;
  const body = node.childForFieldName("body");
  const holdsCode = named(body).some((kid) => OWN_CODE.has(kid.type) || (kid.type === "call" && !kid.childForFieldName("receiver")) || (kid.type === "identifier" && VISIBILITY.has(cx.text(kid))));
  if (holdsCode) declare(node, cx, constantText(name, cx), []);
  else cx.namespace({ name: constantText(name, cx), node, body });
};

const classRule: StmtRule = (node, cx) => {
  const name = node.childForFieldName("name");
  if (!name) return;
  const superclass = named(node.childForFieldName("superclass"))[0];
  declare(node, cx, constantText(name, cx), superclass ? [constantText(superclass, cx)] : []);
};

/** The visibility a bare `private`, `protected` or `public` above the method sets in its body. */
function sectionVisibility(node: Node, cx: LowerCx): "public" | "private" {
  const body = node.parent;
  if (!body) return "public";
  const cache = sharedMap<Map<number, "public" | "private">>(cx, "ruby.visibility");
  const key = nodeKey(cx, body);
  let table = cache.get(key);
  if (!table) {
    table = new Map();
    let current: "public" | "private" = "public";
    for (const kid of named(body)) {
      if (kid.type === "identifier") {
        const word = cx.text(kid);
        if (word === "private" || word === "protected") current = "private";
        else if (word === "public") current = "public";
      }
      if (DEFS.has(kid.type)) table.set(kid.startIndex, current);
    }
    cache.set(key, table);
  }
  return table.get(node.startIndex) ?? "public";
}

/** `private def x`: the call that wraps the definition. */
function wrapperVisibility(node: Node, cx: LowerCx): string | undefined {
  const list = node.parent;
  const call = list?.type === "argument_list" ? list.parent : null;
  return call?.type === "call" ? receiverlessCall(call, cx) : undefined;
}

function inSingletonClass(node: Node): boolean {
  const body = node.parent;
  return body?.type === "body_statement" && body.parent?.type === "singleton_class";
}

// ---- parameters ----

function paramsOf(list: Node | null, cx: LowerCx): ParamIR[] {
  const params: ParamIR[] = [];
  for (const child of named(list)) {
    const add = (name: string, extra: Partial<ParamIR> = {}): void => {
      params.push({ name, index: params.length, variadic: false, keyword: false, ...extra });
    };
    switch (child.type) {
      case "identifier":
        add(cx.text(child));
        break;
      case "optional_parameter": {
        const value = child.childForFieldName("value");
        add(cx.text(child.childForFieldName("name") ?? child), value ? { default: cx.expr(value) } : {});
        break;
      }
      case "keyword_parameter": {
        const value = child.childForFieldName("value");
        add(cx.text(child.childForFieldName("name") ?? child), { keyword: true, ...(value ? { default: cx.expr(value) } : {}) });
        break;
      }
      case "splat_parameter":
        add(cx.text(child.childForFieldName("name") ?? child), { variadic: true });
        break;
      case "hash_splat_parameter":
        add(cx.text(child.childForFieldName("name") ?? child), { variadic: true, keyword: true });
        break;
      default:
        break;
    }
  }
  return params;
}

// ---- implicit returns ----

const NOT_STATEMENTS = new Set(["comment", "rescue", "ensure", "heredoc_body"]);

/** The statements whose value a method returns: its last one, and the last one of each arm of a trailing if, case or begin. */
function markTails(body: Node | null, cx: LowerCx): void {
  const tails = sharedMap<true>(cx, "ruby.tails");
  // Each entry is a list of statements (a body, a then, an else) or one statement that branches.
  const lists: Array<Node | null> = [body];
  const lastOf = (list: Node): Node | undefined => named(list).filter((kid) => !NOT_STATEMENTS.has(kid.type) && !(kid.type === "else" && list.type === "body_statement")).pop();
  while (lists.length > 0) {
    const list = lists.pop();
    if (!list) continue;
    for (const kid of named(list)) if (kid.type === "rescue") lists.push(kid.childForFieldName("body"));
    let last = lastOf(list);
    while (last && (last.type === "if" || last.type === "unless" || last.type === "elsif")) {
      lists.push(last.childForFieldName("consequence"));
      const alternative: Node | null = last.childForFieldName("alternative");
      if (alternative?.type === "elsif") last = alternative;
      else {
        lists.push(alternative);
        last = undefined;
      }
    }
    if (!last) continue;
    if (last.type === "begin" || last.type === "parenthesized_statements") lists.push(last);
    else if (last.type === "case" || last.type === "case_match") {
      for (const clause of named(last)) {
        if (clause.type === "when" || clause.type === "in_clause") lists.push(clause.childForFieldName("body"));
        else if (clause.type === "else") lists.push(clause);
      }
    } else tails.set(nodeKey(cx, last), true);
  }
}

function isTail(node: Node, cx: LowerCx): boolean {
  return (cx.shared.get("ruby.tails") as Map<string, true> | undefined)?.has(nodeKey(cx, node)) ?? false;
}

// ---- declarations: methods ----

const methodRule: StmtRule = (node, cx) => {
  const name = node.childForFieldName("name");
  if (!name) return;
  const text = cx.text(name);
  const dynamic = DYNAMIC_METHODS.has(text);
  const body = dynamic ? null : node.childForFieldName("body");
  const wrapper = wrapperVisibility(node, cx);
  const hidden = wrapper === "private" || wrapper === "protected" || (wrapper === undefined && sectionVisibility(node, cx) === "private");
  const expression = body !== null && body.type !== "body_statement";
  if (body && !expression) markTails(body, cx);
  cx.defineFunction({
    name: text,
    node,
    params: paramsOf(node.childForFieldName("parameters"), cx),
    visibility: dynamic || hidden || text.startsWith("_") ? "private" : "public",
    isStatic: node.type === "singleton_method" || inSingletonClass(node),
    body,
    // def name(x) = expr: the body is one expression.
    ...(expression ? { bodyIsExpression: true } : {}),
  });
};

// ---- statements ----

/** `path["{id}"] = v`: the openapi-style fill of a path template, as path.sub("{id}", v). */
function templateFill(left: Node, value: Expr, node: Node, cx: LowerCx): boolean {
  const object = left.childForFieldName("object");
  const keys = named(left).filter((kid) => !same(kid, object));
  if (object?.type !== "identifier" || keys.length !== 1 || keys[0]!.type !== "string") return false;
  const key = cx.expr(keys[0]!);
  if (key.k !== "lit" || !/^\{[^{}]+\}$/.test(key.v)) return false;
  const name = cx.text(object);
  const at = cx.at(node);
  const sub: Expr = cx.quiet({ k: "call", callee: { k: "field", obj: cx.ident(name, object), name: "sub", at }, args: [{ value: key }, { value }], at });
  cx.assign(name, sub, node);
  return true;
}

function assignTo(left: Node, value: Expr, node: Node, cx: LowerCx, append = false): void {
  const options = append ? { append } : {};
  switch (left.type) {
    case "identifier":
    case "constant":
      cx.assign(cx.text(left), value, node, options);
      return;
    case "instance_variable":
    case "class_variable":
      cx.assign(selfField(cx.text(left).replace(/^@@?/, ""), left, cx), value, node, options);
      return;
    case "element_reference":
      if (!append && templateFill(left, value, node, cx)) return;
      cx.assign(cx.expr(left), value, node, options);
      return;
    case "call": {
      // self.x = v, obj.attr = v
      const receiver = left.childForFieldName("receiver");
      const method = left.childForFieldName("method");
      if (receiver && method) cx.assign({ k: "field", obj: cx.expr(receiver), name: cx.text(method), at: cx.at(left) }, value, node, options);
      return;
    }
    case "left_assignment_list": {
      // a, b = pair: each name reads its position of the value, held once in a hidden local.
      const hidden = `$unpack_${left.startIndex}`;
      cx.assign(hidden, value, node);
      named(left).forEach((part, position) => {
        if (part.type !== "identifier") return;
        cx.assign(cx.text(part), { k: "field", obj: { k: "var", name: hidden, at: cx.at(part) }, name: String(position), at: cx.at(part) }, node);
      });
      return;
    }
    default:
      cx.expr(left);
  }
}

const assignment: StmtRule = (node, cx) => {
  const left = node.childForFieldName("left");
  const right = node.childForFieldName("right");
  if (!left || !right) return;
  const value = cx.expr(right);
  assignTo(left, value, node, cx);
  if (isTail(node, cx)) cx.ret(value);
};

const operatorAssignment: StmtRule = (node, cx) => {
  const left = node.childForFieldName("left");
  if (!left) return;
  const operator = cx.text(node.childForFieldName("operator") ?? node).trim();
  const value = cx.expr(node.childForFieldName("right"));
  let stored: Expr | undefined;
  if (operator === "+=" || operator === "<<=") {
    assignTo(left, value, node, cx, true);
    stored = value;
  } else if (operator === "||=") {
    // @conn ||= Faraday.new(...): the memoized value is the right side; a local keeps its own value as an alternative.
    stored = left.type === "identifier" ? { k: "cond", branches: [cx.ident(cx.text(left), left), value], short: "or" } : value;
    assignTo(left, stored, node, cx);
  }
  if (stored && isTail(node, cx)) cx.ret(stored);
};

/** `path << "/x"` as a statement appends to the local; any other binary statement is an expression. */
const binaryStatement: StmtRule = (node, cx) => {
  const left = node.childForFieldName("left");
  const operator = cx.text(node.childForFieldName("operator") ?? node).trim();
  if (operator === "<<" && left && (left.type === "identifier" || left.type === "instance_variable")) {
    assignTo(left, cx.expr(node.childForFieldName("right")), node, cx, true);
    if (isTail(node, cx)) cx.ret(cx.expr(left));
    return;
  }
  cx.expr(node);
};

const returnRule: StmtRule = (node, cx) => {
  const list = named(node)[0];
  const values = list?.type === "argument_list" ? named(list) : list ? [list] : [];
  if (values.length === 1) cx.ret(cx.expr(values[0]!));
  else if (values.length > 1) cx.ret({ k: "arr", items: values.map((value) => cx.expr(value)) });
};

// ---- conditionals ----

/** A Ruby condition for kit.ts guardsOf: `x == "GET"`, `x != :post`, `a && b`, `%w[a b].include?(x)`, parentheses. */
function guardParts(cx: LowerCx): (node: Node) => GuardParts {
  const literal = (node: Node): boolean => node.type === "string" || node.type === "simple_symbol" || node.type === "bare_string" || node.type === "bare_symbol";
  // The compared side is lowered again by guardsOf: only a local or a parameter, so no call is recorded twice.
  const subjectOk = (node: Node): boolean => node.type === "identifier" && isLocal(node, cx.text(node), cx);
  return (node) => {
    if (node.type === "parenthesized_statements") {
      const inner = named(node);
      return inner.length === 1 ? { kind: "and", sides: inner } : { kind: "other" };
    }
    if (node.type === "binary") {
      const left = node.childForFieldName("left");
      const right = node.childForFieldName("right");
      const operator = cx.text(node.childForFieldName("operator") ?? node).trim();
      if (!left || !right) return { kind: "other" };
      if (operator === "&&" || operator === "and") return { kind: "and", sides: [left, right] };
      if (operator !== "==" && operator !== "!=") return { kind: "other" };
      let [subject, other] = [left, right];
      if (literal(subject) && !literal(other)) [subject, other] = [other, subject];
      if (!literal(other) || !subjectOk(subject)) return { kind: "other" };
      return { kind: "compare", op: operator as "==" | "!=", subject, literals: [other] };
    }
    if (node.type === "call" && cx.text(node.childForFieldName("method") ?? node) === "include?") {
      const receiver = node.childForFieldName("receiver");
      const args = named(node.childForFieldName("arguments"));
      if (!receiver || args.length !== 1 || !subjectOk(args[0]!)) return { kind: "other" };
      const items = receiver.type === "array" || receiver.type === "string_array" || receiver.type === "symbol_array" ? named(receiver) : [];
      if (items.length === 0 || items.some((item) => !literal(item))) return { kind: "other" };
      return { kind: "compare", op: "in", subject: args[0]!, literals: items };
    }
    return { kind: "other" };
  };
}

/** The guard that holds when the one guard of a condition does not. */
function negation(guards: readonly CallGuard[] | undefined): CallGuard[] {
  if (!guards || guards.length !== 1) return [];
  const only = guards[0]!;
  return [only.negate ? { test: only.test, eq: only.eq } : { test: only.test, eq: only.eq, negate: true }];
}

/** if/elsif/else and unless: one conditional, one arm per branch, each with the guards its condition gives and the earlier ones deny. */
const ifRule: StmtRule = (node, cx) => {
  const branch = cx.conditional();
  const parts = guardParts(cx);
  let arm = 0;
  const earlier: CallGuard[] = [];
  let at: Node | null = node;
  while (at) {
    const condition = at.childForFieldName("condition");
    cx.expr(condition);
    const own = guardsOf(condition, cx, parts);
    const holds = at.type === "unless" ? negation(own) : (own ?? []);
    cx.visit(at.childForFieldName("consequence"), { arm: { branch, arm: arm++ }, guards: [...earlier, ...holds] });
    if (holds.length === 1) earlier.push(...negation(holds));
    const alternative: Node | null = at.childForFieldName("alternative");
    if (alternative?.type === "elsif") {
      at = alternative;
      continue;
    }
    if (alternative) cx.visit(alternative, { arm: { branch, arm: arm++ }, guards: [...earlier] });
    at = null;
  }
};

/** `x = y if cond`, `raise e unless ok`: the body is the only arm. */
const modifierRule: StmtRule = (node, cx) => {
  const condition = node.childForFieldName("condition");
  cx.expr(condition);
  const own = guardsOf(condition, cx, guardParts(cx));
  const guards = node.type === "unless_modifier" ? negation(own) : (own ?? []);
  cx.visit(node.childForFieldName("body"), { arm: { branch: cx.conditional(), arm: 0 }, guards });
};

const loopRule: StmtRule = (node, cx) => {
  cx.expr(node.childForFieldName("condition") ?? node.childForFieldName("value"));
  cx.visit(node.childForFieldName("body"), { branch: true });
};

/** case x when :get, "a" then ... else ... end: one arm per when, guarded by its literals; the else arm by none of them. */
const caseRule: StmtRule = (node, cx) => {
  const value = node.childForFieldName("value");
  const subject = value ? cx.expr(value) : undefined;
  const simple = value !== null && value.type === "identifier" && isLocal(value, cx.text(value), cx);
  const branch = cx.conditional();
  let arm = 0;
  const all: string[] = [];
  let closed = true;
  for (const clause of named(node)) {
    if (clause.type === "when") {
      const literals: string[] = [];
      let own = true;
      for (const pattern of clause.childrenForFieldName("pattern")) {
        const lowered = cx.expr(named(pattern)[0] ?? pattern);
        if (lowered.k === "lit") literals.push(lowered.v);
        else own = false;
      }
      if (!own) closed = false;
      const guards: CallGuard[] = simple && subject && own && literals.length > 0 ? [{ test: subject, eq: literals }] : [];
      all.push(...literals);
      cx.visit(clause.childForFieldName("body"), { arm: { branch, arm: arm++ }, guards });
    } else if (clause.type === "in_clause") {
      cx.visit(clause.childForFieldName("body"), { arm: { branch, arm: arm++ } });
    } else if (clause.type === "else") {
      const guards: CallGuard[] = simple && subject && closed && all.length > 0 ? [{ test: subject, eq: all, negate: true }] : [];
      cx.visit(named(clause), { arm: { branch, arm: arm++ }, guards });
    }
  }
};

/** A rescue clause runs or not: a conditional with one arm. */
const rescueRule: StmtRule = (node, cx) => {
  cx.visit(node.childForFieldName("body"), { branch: true });
};

const rescueModifier: StmtRule = (node, cx) => {
  cx.visit(node.childForFieldName("body"));
  cx.visit(node.childForFieldName("handler"), { branch: true });
};

// ---- expressions ----

function selfVar(node: Node, cx: LowerCx): Expr {
  return { k: "var", name: "self", at: cx.at(node) };
}

function selfField(name: string, node: Node, cx: LowerCx): Expr {
  return { k: "field", obj: selfVar(node, cx), name, at: cx.at(node) };
}

/** The key of a hash pair or keyword argument: key:, :key =>, "key" =>. */
function keyName(key: Node | null, cx: LowerCx): string | undefined {
  if (!key) return undefined;
  if (key.type === "hash_key_symbol") return cx.text(key);
  if (key.type === "simple_symbol") return cx.text(key).replace(/^:/, "");
  if (key.type === "string" || key.type === "delimited_symbol") {
    const parts = named(key);
    return parts.every((part) => part.type === "string_content") ? parts.map((part) => cx.text(part)).join("") : undefined;
  }
  return undefined;
}

type ArgPlan = { name?: string; spread?: boolean; node: Node | null };

function argNodes(list: Node | null, cx: LowerCx): ArgPlan[] {
  const out: ArgPlan[] = [];
  for (const arg of named(list)) {
    if (arg.type === "pair") {
      const name = keyName(arg.childForFieldName("key"), cx);
      out.push(name !== undefined ? { name, node: arg.childForFieldName("value") } : { node: arg.childForFieldName("value") });
    } else if (arg.type === "splat_argument") {
      out.push({ spread: true, node: named(arg)[0] ?? null });
    } else if (arg.type === "hash_splat_argument") {
      out.push({ spread: true, name: "**", node: named(arg)[0] ?? null });
    } else if (arg.type !== "block_argument" && arg.type !== "comment" && !DEFS.has(arg.type)) {
      out.push({ node: arg });
    }
  }
  return out;
}

function argsOf(plan: readonly ArgPlan[], values: readonly Expr[]): Arg[] {
  return plan.map((arg, index) => {
    const out: Arg = { value: values[index]! };
    if (arg.name !== undefined) out.name = arg.name;
    if (arg.spread) out.spread = true;
    return out;
  });
}

/** `super(args)` inside a method calls the method of the same name in a base class. */
function superCall(node: Node, args: Arg[], cx: LowerCx): Expr {
  const def = enclosingDef(node);
  const name = def?.childForFieldName("name");
  const at = cx.at(node);
  return { k: "call", callee: { k: "field", obj: { k: "var", name: "super", at }, name: name ? cx.text(name) : "initialize", at }, args, at };
}

function isNameChain(expr: Expr): boolean {
  let at = expr;
  while (at.k === "field") at = at.obj;
  return at.k === "var" || at.k === "param";
}

function isReceiverOfCall(node: Node): boolean {
  const parent = node.parent;
  return parent?.type === "call" && same(node, parent.childForFieldName("receiver"));
}

/** A class path as written, "Net::HTTP::Get"; finish shortens the paths under a package namespace to the class's own name. */
function constantPath(node: Node, cx: LowerCx): Expr {
  return { k: "var", name: constantText(node, cx), at: cx.at(node) };
}

function addRequire(path: string, relative: boolean, cx: LowerCx): void {
  if (relative) {
    const from = path.startsWith(".") ? path : `./${path}`;
    cx.addImport({ local: `require:${from}`, from, imported: "*" });
    return;
  }
  const head = path.split("/")[0] ?? path;
  const constant = Object.hasOwn(LIBRARY_CONSTANTS, head) ? LIBRARY_CONSTANTS[head] : undefined;
  cx.addImport(constant ? { local: constant, from: path, imported: constant } : { local: `require:${path}`, from: path, imported: "*" });
}

const call: ExprRule = {
  kids(node, cx) {
    return [node.childForFieldName("receiver"), ...argNodes(node.childForFieldName("arguments"), cx).map((arg) => arg.node)];
  },
  build(node, kids, cx) {
    const at = cx.at(node);
    const methodNode = node.childForFieldName("method");
    const receiver = node.childForFieldName("receiver");
    const argList = node.childForFieldName("arguments");
    const args = argsOf(argNodes(argList, cx), kids.slice(1));
    const block = node.childForFieldName("block");
    if (methodNode?.type === "super") return superCall(node, args, cx);
    const method = methodNode ? cx.text(methodNode) : "";
    const quietCall = (): Expr => cx.quiet({ k: "call", callee: { k: "var", name: method, at }, args, at });
    if (!receiver) {
      if ((method === "require" || method === "require_relative") && args.length === 1 && args[0]!.value.k === "lit") {
        addRequire(args[0]!.value.v, method === "require_relative", cx);
        return quietCall();
      }
      if ((MIXINS.has(method) || ATTRS.has(method) || method === "attr_writer") && !cx.inFunction) return quietCall();
      if (VISIBILITY.has(method)) {
        // `private def x`: the definition is walked as a statement.
        for (const arg of named(argList)) if (DEFS.has(arg.type)) cx.visit(arg);
        return quietCall();
      }
      if ((method === "format" || method === "sprintf") && args.length >= 1 && !args[0]!.spread) {
        return { k: "fmt", style: "printf", template: args[0]!.value, args: args.slice(1) };
      }
    }
    if (block && !DYNAMIC_BLOCKS.has(method)) cx.visit(block.childForFieldName("body"), { branch: true });
    // obj.send(name, ...) runs a method named at run time. It stays a call of send on a class or module
    // (HTTParty.send(verb, url), which a sink row reads) and while an argument is a path or the caller's
    // parameter (an unread request site, or one the callers fill); otherwise (setters, attribute reads:
    // self.send("#{key}=", value)) it is no call of any known function.
    const onConstant = kids[0] !== undefined && receiver !== null && kids[0].k === "var" && /^[A-Z]/.test(kids[0].name);
    if (DYNAMIC_SENDS.has(method) && !onConstant && !args.some((arg) => carriesPath(arg.value) || arg.value.k === "param")) {
      return { k: "call", callee: { k: "unknown", text: `dynamic dispatch: ${cx.text(node, 80)}`, at }, args, at };
    }
    if (receiver) {
      const obj = kids[0]!;
      const bare = argList === null && !block;
      if (bare && method === "class" && obj.k === "var" && obj.name === "self") return obj;
      if (bare && SAME_VALUE.has(method)) return obj;
      // a.b.c(x): a.b, written with no arguments as the receiver of a call on a name, reads as a member.
      if (bare && !VALUE_METHODS.has(method) && method !== "new" && isReceiverOfCall(node) && isNameChain(obj)) return { k: "field", obj, name: method, at };
      return { k: "call", callee: { k: "field", obj, name: method, at }, args, at };
    }
    // `access_token!.get(url)`: a bare method name as the receiver of a call reads as the member, as a bare identifier does.
    if (argList === null && !block && cx.className !== undefined && isReceiverOfCall(node)) return selfField(method, node, cx);
    return { k: "call", callee: { k: "var", name: method, at }, args, at };
  },
};

/** True when a value holds a literal with a slash: a path. */
function carriesPath(value: Expr): boolean {
  if (value.k === "lit") return value.v.includes("/");
  if (value.k === "concat") return value.parts.some(carriesPath);
  if (value.k === "fmt") return carriesPath(value.template);
  return false;
}

/** A bare name: a local or parameter, an attr of the class (self.name), else a call of a method on self. */
const identifier: ExprRule = {
  build(node, _kids, cx) {
    const name = cx.text(node);
    if (isLocal(node, name, cx)) return cx.ident(name, node);
    const at = cx.at(node);
    if (VISIBILITY.has(name)) return cx.quiet({ k: "call", callee: { k: "var", name, at }, args: [], at });
    if (cx.className !== undefined) {
      const attrs = (cx.shared.get("ruby.attrs") as Map<string, Set<string>> | undefined)?.get(attrKey(cx, cx.className));
      if (attrs?.has(name) || isReceiverOfCall(node)) return selfField(name, node, cx);
    }
    return { k: "call", callee: { k: "var", name, at }, args: [], at };
  },
};

/** A::B::LIMIT (a constant of a class) is a field of the class; a class path is one name (constantPath). */
function isConstantMember(node: Node, cx: LowerCx): boolean {
  const name = node.childForFieldName("name");
  const head = constantText(node, cx).split("::")[0] ?? "";
  return name !== null && node.childForFieldName("scope") !== null && CONSTANT_NAME.test(cx.text(name)) && !LIBRARY_HEADS.has(head);
}

const scopeResolution: ExprRule = {
  kids: (node, cx) => (isConstantMember(node, cx) ? [node.childForFieldName("scope")] : []),
  build(node, kids, cx) {
    if (kids.length === 1) return { k: "field", obj: kids[0]!, name: cx.text(node.childForFieldName("name")!), at: cx.at(node) };
    return constantPath(node, cx);
  },
};

const HOLE = { interpolation: firstExpression(new Set()) };

const SINGLE: StringPlan = { content: new Set(["string_content"]), unescape: (text) => unescapeSingleQuoted(text) };
const DOUBLE: StringPlan = {
  content: new Set(["string_content", "escape_sequence"]),
  unescape: (text, node) => (node.type === "escape_sequence" ? unescapeString(text, { extra: RUBY_ESCAPES, braceUnicode: true }) : text),
  holes: HOLE,
};
const SINGLE_RULE = stringRule(SINGLE);
const DOUBLE_RULE = stringRule(DOUBLE);

function singleQuoted(node: Node, cx: LowerCx): boolean {
  const head = cx.text(node, 2);
  return head.startsWith("'") || head === "%q";
}

/** 'a' and %q() read only \\ and \' as escapes; "a", %Q() and %() read every escape and #{x}. */
const string: ExprRule = {
  kids: (node, cx) => (singleQuoted(node, cx) ? SINGLE_RULE : DOUBLE_RULE).kids!(node, cx),
  build: (node, kids, cx) => (singleQuoted(node, cx) ? SINGLE_RULE : DOUBLE_RULE).build(node, kids, cx),
};

/** "a" "b": adjacent literals are one string. */
const chainedString: ExprRule = {
  kids: (node) => named(node),
  build: (node, kids, cx) => (kids.length === 0 ? { k: "lit", v: "", at: cx.at(node) } : kids.slice(1).reduce((joined, part) => joinConcat(joined, part), kids[0]!)),
};

const symbol = leaf((node, _kids, cx) => ({ k: "lit", v: cx.text(node).replace(/^:/, "").replace(/:$/, ""), at: cx.at(node) }));

/** %w[a b] and %i[a b]: arrays of literals; an item with #{x} (%W) lowers like a double-quoted string. */
const wordArray: ExprRule = {
  kids: (node) => named(node),
  build: (_node, kids) => ({ k: "arr", items: [...kids] }),
};

/** The heredoc bodies of a file, paired with their openers in source order. */
function heredocBody(node: Node, cx: LowerCx): Node | undefined {
  const cache = sharedMap<Map<number, Node>>(cx, "ruby.heredocs");
  let root: Node = node;
  while (root.parent) root = root.parent;
  const key = `${cx.file}:${root.id}`;
  let table = cache.get(key);
  if (!table) {
    const found = new Map<number, Node>();
    const openers: Node[] = [];
    const bodies: Node[] = [];
    const stack: Node[] = [root];
    while (stack.length > 0) {
      const at = stack.pop()!;
      if (at.type === "heredoc_beginning") openers.push(at);
      else if (at.type === "heredoc_body") bodies.push(at);
      for (const kid of named(at)) stack.push(kid);
    }
    openers.sort((a, b) => a.startIndex - b.startIndex);
    bodies.sort((a, b) => a.startIndex - b.startIndex);
    openers.forEach((opener, index) => {
      const body = bodies[index];
      if (body) found.set(opener.startIndex, body);
    });
    cache.set(key, found);
    table = found;
  }
  return table.get(node.startIndex);
}

const HOLE_MARK = "\u0000";

function rawHeredoc(opener: string): boolean {
  return /^<<[~-]?'/.test(opener);
}

/** <<~EOS, <<-EOS and <<EOS: the body's lines (indentation removed for <<~), with #{x} holes unless the tag is single-quoted. */
const heredoc: ExprRule = {
  kids(node, cx) {
    const body = heredocBody(node, cx);
    if (!body || rawHeredoc(cx.text(node))) return [];
    return named(body)
      .filter((part) => part.type === "interpolation")
      .map((part) => named(part)[0]);
  },
  build(node, kids, cx) {
    const opener = cx.text(node);
    const body = heredocBody(node, cx);
    if (!body) return cx.unknown(node, "heredoc without a body");
    const raw = rawHeredoc(opener);
    const unescape = (text: string): string => (raw ? text : unescapeString(text, { extra: RUBY_ESCAPES, braceUnicode: true }));
    let text = "";
    let holes = 0;
    for (const part of named(body)) {
      if (part.type === "heredoc_content" || part.type === "escape_sequence") text += unescape(cx.text(part));
      else if (part.type === "interpolation") text += raw ? cx.text(part) : `${HOLE_MARK}${holes++}${HOLE_MARK}`;
    }
    // The first character ends the opener's line; the last line holds the closing tag's indentation.
    if (text.startsWith("\n")) text = text.slice(1);
    text = text.replace(/[ \t]*$/, "");
    if (opener.startsWith("<<~")) text = stripIndent(text);
    const at = cx.at(node);
    const parts: Expr[] = [];
    text.split(HOLE_MARK).forEach((piece, index) => {
      if (index % 2 === 0) {
        if (piece) parts.push({ k: "lit", v: piece, at });
      } else {
        parts.push(kids[Number(piece)] ?? cx.unknown(node, "missing"));
      }
    });
    if (parts.length === 0) return { k: "lit", v: "", at };
    return parts.length === 1 ? parts[0]! : { k: "concat", parts };
  },
};

function isPercent(node: Node, cx: LowerCx): boolean {
  const left = node.childForFieldName("left");
  return cx.text(node.childForFieldName("operator") ?? node).trim() === "%" && (left?.type === "string" || left?.type === "constant" || left?.type === "heredoc_beginning");
}

/** + and << join strings; "..." % args is a printf format; a || b is the first truthy one. */
const binary: ExprRule = {
  kids(node, cx) {
    const left = node.childForFieldName("left");
    const right = node.childForFieldName("right");
    if (isPercent(node, cx) && right?.type === "array") return [left, ...named(right)];
    return [left, right];
  },
  build(node, kids, cx) {
    const operator = cx.text(node.childForFieldName("operator") ?? node).trim();
    if (operator === "+" || operator === "<<") return joinConcat(kids[0]!, kids[1]!);
    if (isPercent(node, cx)) return { k: "fmt", style: "printf", template: kids[0]!, args: kids.slice(1).map((value) => ({ value })) };
    // ENV["BASE_URL"] || "https://api.x.test": the lookup with that default, as ENV.fetch with two arguments.
    if ((operator === "||" || operator === "or") && isEnvFetch(kids[0]!)) {
      kids[0]!.args.push({ value: kids[1]! });
      return kids[0]!;
    }
    if (operator === "||" || operator === "or") return { k: "cond", branches: [kids[0]!, kids[1]!], short: "or" };
    return cx.unknown(node);
  },
};

/** The environment lookup ENV[name] (and ENV[name] || default) reads as: ENV.fetch with the name (and the default). */
function envFetch(name: Expr, at: ReturnType<LowerCx["at"]>): Extract<Expr, { k: "call" }> {
  return { k: "call", callee: { k: "field", obj: { k: "var", name: "ENV", at }, name: "fetch", at }, args: [{ value: name }], at };
}

function isEnvFetch(expr: Expr): expr is Extract<Expr, { k: "call" }> {
  return expr.k === "call" && expr.callee.k === "field" && expr.callee.name === "fetch" && expr.callee.obj.k === "var" && expr.callee.obj.name === "ENV" && expr.args.length === 1;
}

/** h[:key] and h["key"]: the member; ENV["NAME"] is the environment lookup; any other index is unknown. */
const elementReference: ExprRule = {
  kids(node) {
    const object = node.childForFieldName("object");
    return [object, ...named(node).filter((kid) => !same(kid, object))];
  },
  build(node, kids, cx) {
    const key = kids.length === 2 ? kids[1] : undefined;
    const object = kids[0]!;
    if (key?.k === "lit" && object.k === "var" && object.name === "ENV") return envFetch(key, cx.at(node));
    if (key?.k === "lit") return { k: "field", obj: object, name: key.v, at: cx.at(node) };
    return cx.unknown(node);
  },
};

const array: ExprRule = {
  kids: (node) => named(node).map((kid) => (kid.type === "splat_argument" ? null : kid)),
  build: (node, kids, cx) => ({ k: "arr", items: named(node).map((kid, index) => (kid.type === "splat_argument" ? cx.unknown(kid, "spread") : kids[index]!)) }),
};

const hash: ExprRule = {
  kids(node) {
    const out: Array<Node | null> = [];
    for (const kid of named(node)) {
      if (kid.type === "pair") out.push(kid.childForFieldName("value"));
      else if (kid.type === "hash_splat_argument") out.push(named(kid)[0] ?? null);
    }
    return out;
  },
  build(node, kids, cx) {
    const entries: Array<{ key: string; value: Expr }> = [];
    const spreads: Expr[] = [];
    let index = 0;
    for (const kid of named(node)) {
      if (kid.type === "pair") {
        const value = kids[index++]!;
        const key = keyName(kid.childForFieldName("key"), cx);
        if (key !== undefined) entries.push({ key, value });
        else spreads.push(cx.unknown(kid, "computed key"));
      } else if (kid.type === "hash_splat_argument") {
        spreads.push(kids[index++]!);
      }
    }
    return { k: "obj", entries, spreads };
  },
};

/** a ? b : c */
const conditional: ExprRule = {
  kids: (node) => [node.childForFieldName("condition"), node.childForFieldName("consequence"), node.childForFieldName("alternative")],
  build: (_node, kids) => ({ k: "cond", branches: [kids[1]!, kids[2]!], test: kids[0]! }),
};

const lambda: ExprRule = {
  build(node, _kids, cx) {
    const body = node.childForFieldName("body");
    return cx.lambda({ node, params: paramsOf(node.childForFieldName("parameters"), cx), body: body?.childForFieldName("body") ?? body });
  },
};

/** `super` with no arguments passes the method's own arguments on. */
const zsuper = leaf((node, _kids, cx) => {
  const def = enclosingDef(node);
  const params = def ? paramsOf(def.childForFieldName("parameters"), cx) : [];
  return superCall(
    node,
    params.map((param) => ({ value: cx.ident(param.name, node), ...(param.keyword ? { name: param.name } : {}) })),
    cx,
  );
});

/** Every expression rule, recording the method's implicit return when the expression is a last statement. */
function returning(rules: Readonly<Record<string, ExprRule>>): Record<string, ExprRule> {
  const out: Record<string, ExprRule> = {};
  for (const [type, rule] of Object.entries(rules)) {
    out[type] = {
      ...(rule.kids ? { kids: rule.kids } : {}),
      build(node, kids, cx) {
        const built = rule.build(node, kids, cx);
        if (isTail(node, cx)) cx.ret(built);
        return built;
      },
    };
  }
  return out;
}

const EXPRESSIONS: Record<string, ExprRule> = returning({
  identifier,
  constant: leaf((node, _kids, cx) => constantPath(node, cx)),
  self: leaf((node, _kids, cx) => selfVar(node, cx)),
  instance_variable: leaf((node, _kids, cx) => selfField(cx.text(node).replace(/^@/, ""), node, cx)),
  class_variable: leaf((node, _kids, cx) => selfField(cx.text(node).replace(/^@@/, ""), node, cx)),
  string,
  chained_string: chainedString,
  delimited_symbol: DOUBLE_RULE,
  simple_symbol: symbol,
  hash_key_symbol: symbol,
  string_array: wordArray,
  symbol_array: wordArray,
  bare_string: DOUBLE_RULE,
  bare_symbol: DOUBLE_RULE,
  heredoc_beginning: heredoc,
  character: leaf((node, _kids, cx) => ({ k: "lit", v: cx.text(node).slice(1), at: cx.at(node) })),
  integer: leaf((node, _kids, cx) => {
    const value = Number(cx.text(node).replace(/_/g, ""));
    return Number.isFinite(value) ? { k: "num", v: value } : cx.unknown(node);
  }),
  float: leaf((node, _kids, cx) => {
    const value = Number(cx.text(node).replace(/_/g, ""));
    return Number.isFinite(value) ? { k: "num", v: value } : cx.unknown(node);
  }),
  true: leaf(() => ({ k: "bool", v: true })),
  false: leaf(() => ({ k: "bool", v: false })),
  nil: leaf(() => ({ k: "null" })),
  binary,
  parenthesized_statements: passThroughRule,
  call,
  super: zsuper,
  scope_resolution: scopeResolution,
  element_reference: elementReference,
  array,
  hash,
  conditional,
  lambda,
});

// ---- locals for the walker ----

/** Names a method body assigns, block bodies included (a block runs inside the method). */
function assignedNames(body: Node): Set<string> {
  return namesIn(body, (node) => (node.type === "assignment" || node.type === "operator_assignment" ? boundBy(node) : []), new Set(["method", "singleton_method", "class", "module", "singleton_class", "lambda"]));
}

// ---- finish: package-wide facts ----

/** Every Expr a fact holds, once each: function bodies, parameter defaults, class members, module constants. */
function forEachExpr(facts: ProgramFacts, visit: (expr: Expr) => void): void {
  const seen = new Set<Expr>();
  const stack: Expr[] = [];
  const push = (expr: Expr | undefined): void => {
    if (expr && !seen.has(expr)) {
      seen.add(expr);
      stack.push(expr);
    }
  };
  for (const fn of facts.fns) {
    for (const param of fn.params) push(param.default);
    for (const assign of fn.assigns) push(assign.value);
    for (const call of fn.calls) push(call.expr);
    for (const value of fn.returns) push(value);
    for (const annotation of fn.annotations) for (const arg of annotation.args) push(arg.value);
  }
  for (const cls of facts.classes) {
    for (const field of cls.fields) push(field.value);
    for (const value of Object.values(cls.constants)) push(value);
  }
  for (const value of Object.values(facts.constants)) push(value);
  while (stack.length > 0) {
    const expr = stack.pop()!;
    visit(expr);
    switch (expr.k) {
      case "concat":
        expr.parts.forEach(push);
        break;
      case "fmt":
        push(expr.template);
        for (const arg of expr.args) push(arg.value);
        break;
      case "field":
        push(expr.obj);
        break;
      case "call":
        push(expr.callee);
        for (const arg of expr.args) push(arg.value);
        break;
      case "new":
        for (const arg of expr.args) push(arg.value);
        break;
      case "cond":
        expr.branches.forEach(push);
        push(expr.test);
        break;
      case "obj":
        for (const entry of expr.entries) push(entry.value);
        expr.spreads.forEach(push);
        break;
      case "arr":
        expr.items.forEach(push);
        break;
      case "loopJoin":
        push(expr.seed);
        push(expr.each);
        push(expr.over);
        break;
      default:
        break;
    }
  }
}

/** The first part of every qualified class name ("Brevo" of Brevo.AccountApi): the package's own namespaces. */
function packageHeads(facts: ProgramFacts): Set<string> {
  const heads = new Set<string>();
  for (const cls of facts.classes) {
    const qual = cls.id.slice(cls.id.indexOf("#") + 1);
    heads.add(qual.split(".")[0]!.replace(/~\d+$/, ""));
  }
  return heads;
}

/** A receiverless call with no arguments that names an attr of the method's class or a base: the member self.name. */
function readInheritedAttrs(facts: ProgramFacts, attrsByClass: ReadonlyMap<string, ReadonlySet<string>>, classOf: (name: string) => ClassIR | undefined): void {
  if (attrsByClass.size === 0) return;
  const owners = new Map<string, ClassIR>();
  for (const cls of facts.classes) for (const id of cls.methods) owners.set(id, cls);
  const attrsOf = new Map<string, Set<string>>();
  const collect = (cls: ClassIR): Set<string> => {
    const known = attrsOf.get(cls.id);
    if (known) return known;
    const out = new Set<string>();
    const queue = [cls];
    const seen = new Set<string>();
    while (queue.length > 0 && seen.size < 16) {
      const at = queue.shift()!;
      if (seen.has(at.id)) continue;
      seen.add(at.id);
      for (const attr of attrsByClass.get(at.name) ?? []) out.add(attr);
      for (const base of at.bases) {
        const found = classOf(lastConstant(base));
        if (found) queue.push(found);
      }
    }
    attrsOf.set(cls.id, out);
    return out;
  };
  for (const fn of facts.fns) {
    const cls = owners.get(fn.id);
    if (!cls) continue;
    const attrs = collect(cls);
    if (attrs.size === 0) continue;
    const kept: FnIR["calls"] = [];
    for (const entry of fn.calls) {
      const expr = entry.expr;
      if (expr.k === "call" && expr.callee.k === "var" && expr.args.length === 0 && attrs.has(expr.callee.name)) {
        const member = expr as unknown as { k: string; obj?: Expr; name?: string; callee?: Expr; args?: Arg[] };
        const at = expr.at;
        member.name = expr.callee.name;
        member.k = "field";
        member.obj = { k: "var", name: "self", at };
        delete member.callee;
        delete member.args;
        continue;
      }
      kept.push(entry);
    }
    fn.calls = kept;
  }
  for (const cls of facts.classes) {
    for (const attr of collect(cls)) if (!cls.getters.some((getter) => getter.name === attr)) cls.getters.push({ name: attr, returns: [{ k: "field", obj: { k: "var", name: "self", at: cls.at }, name: attr, at: cls.at }] });
  }
}

function finish(facts: ProgramFacts, cx: FinishCx): void {
  // A class path under a package namespace (Brevo::ApiClient, ::Cronofy) is the class's own name; a library's
  // path (Net::HTTP::Get, OAuth2::Client) keeps its whole name.
  const heads = packageHeads(facts);
  forEachExpr(facts, (expr) => {
    if (expr.k !== "var" || !expr.name.includes("::")) return;
    const parts = expr.name.split("::").filter(Boolean);
    if (parts.length === 1 || heads.has(parts[0]!)) (expr as { name: string }).name = parts[parts.length - 1]!;
  });
  const classNames = new Map<string, ClassIR[]>();
  for (const cls of facts.classes) {
    const list = classNames.get(cls.name);
    if (list) list.push(cls);
    else classNames.set(cls.name, [cls]);
  }
  const packageClass = (name: string): ClassIR | undefined => {
    if (name.includes("::")) return undefined;
    const list = classNames.get(name);
    return list && list.length === 1 ? list[0] : undefined;
  };

  // K.new(args) with K a package class is a constructor call; a package class used in another file is imported there.
  const referenced = new Map<string, Set<string>>();
  for (const fn of facts.fns) {
    for (const { expr } of fn.calls) {
      if (expr.k !== "call" || expr.callee.k !== "field" || expr.callee.obj.k !== "var") continue;
      const head = expr.callee.obj.name;
      const cls = packageClass(head);
      if (!cls) continue;
      if (expr.callee.name === "new") callToNew(expr, head);
      if (cls.file === fn.file) continue;
      const set = referenced.get(fn.file) ?? new Set<string>();
      set.add(head);
      referenced.set(fn.file, set);
    }
  }

  readInheritedAttrs(facts, (cx.shared.get("ruby.attrsByClass") as Map<string, Set<string>> | undefined) ?? new Map(), packageClass);

  // A library require holds in every file.
  const have = new Set(facts.imports.map((imp) => `${imp.file}|${imp.local}|${imp.from}`));
  const libraries = new Map<string, { local: string; from: string; imported: string }>();
  for (const imp of facts.imports) if (LIBRARY_HEADS.has(imp.local)) libraries.set(`${imp.local}|${imp.from}`, { local: imp.local, from: imp.from, imported: imp.imported });
  const locals = new Set(facts.imports.map((imp) => `${imp.file}|${imp.local}`));
  for (const file of facts.files) {
    for (const imp of libraries.values()) {
      const key = `${file}|${imp.local}|${imp.from}`;
      if (have.has(key)) continue;
      have.add(key);
      locals.add(`${file}|${imp.local}`);
      facts.imports.push({ file, ...imp });
    }
    for (const name of referenced.get(file) ?? []) {
      if (locals.has(`${file}|${name}`)) continue;
      locals.add(`${file}|${name}`);
      facts.imports.push({ file, local: name, from: packageClass(name)!.file, imported: name });
    }
  }

  // A method with no parameters that returns an object (`def connection; @connection ||= Faraday.new; end`,
  // `def self.request; Request.new("customers"); end`) reads like a property: a getter of its class, so the
  // receiver a.b and self.b is the class it builds. A method that returns anything else stays a method only.
  const byId = new Map<string, FnIR>(facts.fns.map((fn) => [fn.id, fn]));
  const objectLike = (expr: Expr): boolean => expr.k === "new" || expr.k === "field" || (expr.k === "cond" && expr.branches.every(objectLike));
  for (const cls of facts.classes) {
    for (const id of cls.methods) {
      const fn = byId.get(id);
      if (!fn || fn.params.length > 0 || fn.name === "initialize" || fn.returns.length === 0 || !fn.returns.every(objectLike)) continue;
      if (cls.getters.some((getter) => getter.name === fn.name)) continue;
      cls.getters.push({ name: fn.name, returns: fn.returns });
    }
  }
}

export const RUBY_MAP: NodeMap = {
  language: "ruby",
  ignore: new Set(["comment", "heredoc_body", "uninterpreted"]),
  statements: {
    module: moduleRule,
    class: classRule,
    method: methodRule,
    singleton_method: methodRule,
    assignment,
    operator_assignment: operatorAssignment,
    binary: binaryStatement,
    return: returnRule,
    if: ifRule,
    unless: ifRule,
    if_modifier: modifierRule,
    unless_modifier: modifierRule,
    while: loopRule,
    until: loopRule,
    while_modifier: loopRule,
    until_modifier: loopRule,
    for: loopRule,
    case: caseRule,
    case_match: caseRule,
    rescue: rescueRule,
    rescue_modifier: rescueModifier,
  },
  expressions: EXPRESSIONS,
  assignedNames,
  memberNames: "constants",
  finish,
};
