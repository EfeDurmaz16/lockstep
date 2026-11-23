// The Ruby NodeMap for the tree-sitter walker (tree-sitter-ruby 0.23.1). Landing B foundation:
// modules and classes (a class inside a module), constants, instance and singleton methods with
// their parameters, assignments, `+` concatenation, single- and double-quoted strings with "#{x}",
// symbols, instance variables, calls and `Klass.new`. The Ruby stage extends it (control flow,
// blocks, heredoc bodies, Faraday and Net::HTTP idioms, `require`) without changing the walker.
//
// Lowering choices:
// - `self` is { k: "var", name: "self" }; `@x` is the field x of self.
// - A module that holds methods or constants of its own is a class (FnIR.owner names it); a module
//   that only holds classes and modules is a namespace.
// - A constant assigned in a class or module body is a class constant; a bare constant in a method
//   reads as the constant of the class or an enclosing one (NodeMap.memberNames "constants").
// - `Klass.new(args)` is { k: "new", type: "Klass" }. A symbol :get is the literal "get".
// - A bare name that is neither a parameter nor an assigned local is a method call with no
//   arguments in Ruby; this foundation map still lowers it as a var (the Ruby stage decides).
import type { Node } from "web-tree-sitter";
import type { Arg, Expr, ParamIR } from "../../facts.js";
import type { ExprRule, LowerCx, NodeMap, StmtRule } from "../treesitter.js";
import { concatRule, firstExpression, leaf, named, namesIn, passThroughRule, stringRule, unescapeSingleQuoted, unescapeString, type StringPlan } from "./kit.js";

const RUBY_ESCAPES: Readonly<Record<string, string>> = { s: " ", e: "\x1b", "#": "#" };

// ---- declarations ----

const OWN_CODE = new Set(["method", "singleton_method", "assignment"]);

const moduleRule: StmtRule = (node, cx) => {
  const name = node.childForFieldName("name");
  if (!name) return;
  const body = node.childForFieldName("body");
  const holdsCode = named(body).some((kid) => OWN_CODE.has(kid.type) || (kid.type === "call" && !kid.childForFieldName("receiver")));
  if (holdsCode) cx.defineClass({ name: cx.text(name).split("::").pop()!, node, bases: [], exported: true, body });
  else cx.namespace({ name: cx.text(name), node, body });
};

const classRule: StmtRule = (node, cx) => {
  const name = node.childForFieldName("name");
  if (!name) return;
  const superclass = named(node.childForFieldName("superclass"))[0];
  cx.defineClass({ name: cx.text(name).split("::").pop()!, node, bases: superclass ? [cx.text(superclass)] : [], exported: true, body: node.childForFieldName("body") });
};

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

const methodRule: StmtRule = (node, cx) => {
  const name = node.childForFieldName("name");
  if (!name) return;
  const text = cx.text(name);
  const body = node.childForFieldName("body");
  cx.defineFunction({
    name: text,
    node,
    params: paramsOf(node.childForFieldName("parameters"), cx),
    visibility: text.startsWith("_") ? "private" : "public",
    isStatic: node.type === "singleton_method",
    body,
    // def name(x) = expr: the body is one expression.
    ...(body && body.type !== "body_statement" ? { bodyIsExpression: true } : {}),
  });
};

// ---- statements ----

const assignment: StmtRule = (node, cx) => {
  const left = node.childForFieldName("left");
  const right = node.childForFieldName("right");
  if (!left || !right) return;
  const target = left.type === "constant" || left.type === "identifier" ? cx.text(left) : cx.expr(left);
  cx.assign(target, cx.expr(right), node);
};

const operatorAssignment: StmtRule = (node, cx) => {
  const left = node.childForFieldName("left");
  if (!left) return;
  const operator = cx.text(node.childForFieldName("operator") ?? node);
  const value = cx.expr(node.childForFieldName("right"));
  if (operator === "+=" || operator === "<<") cx.assign(left.type === "identifier" ? cx.text(left) : cx.expr(left), value, node, { append: true });
};

const returnRule: StmtRule = (node, cx) => {
  const value = named(named(node)[0] ?? null)[0] ?? named(node)[0];
  if (value) cx.ret(cx.expr(value));
};

const nothing: StmtRule = () => {};

// ---- expressions ----

function argNodes(list: Node | null): Array<{ name?: string; node: Node | null }> {
  const out: Array<{ name?: string; node: Node | null }> = [];
  for (const arg of named(list)) {
    if (arg.type === "pair") {
      const key = arg.childForFieldName("key");
      out.push({ name: key ? key.text.replace(/^:/, "").replace(/:$/, "") : "", node: arg.childForFieldName("value") });
    } else if (arg.type !== "block_argument") {
      out.push({ node: arg });
    }
  }
  return out;
}

function argsOf(plan: ReadonlyArray<{ name?: string }>, values: readonly Expr[]): Arg[] {
  return plan.map((arg, index) => (arg.name !== undefined ? { name: arg.name, value: values[index]! } : { value: values[index]! }));
}

const call: ExprRule = {
  kids: (node) => [node.childForFieldName("receiver"), ...argNodes(node.childForFieldName("arguments")).map((arg) => arg.node)],
  build(node, kids, cx) {
    const at = cx.at(node);
    const method = cx.text(node.childForFieldName("method") ?? node);
    const receiver = node.childForFieldName("receiver");
    const args = argsOf(argNodes(node.childForFieldName("arguments")), kids.slice(1));
    if (receiver && method === "new" && (receiver.type === "constant" || receiver.type === "scope_resolution")) return { k: "new", type: cx.text(receiver), args, at };
    const callee: Expr = receiver ? { k: "field", obj: kids[0]!, name: method, at } : { k: "var", name: method, at };
    return { k: "call", callee, args, at };
  },
};

const scopeResolution: ExprRule = {
  kids: (node) => [node.childForFieldName("scope")],
  build(node, kids, cx) {
    const at = cx.at(node);
    const name = cx.text(node.childForFieldName("name") ?? node);
    // ::TOP has no scope: the top-level constant.
    return node.childForFieldName("scope") ? { k: "field", obj: kids[0]!, name, at } : { k: "var", name, at };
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

/** 'a' reads only \\ and \' as escapes, "a" and %Q() read every escape and #{x}. */
const string: ExprRule = {
  kids: (node, cx) => (cx.text(node, 1) === "'" ? SINGLE_RULE : DOUBLE_RULE).kids!(node, cx),
  build: (node, kids, cx) => (cx.text(node, 1) === "'" ? SINGLE_RULE : DOUBLE_RULE).build(node, kids, cx),
};

const symbol = leaf((node, _kids, cx) => ({ k: "lit", v: cx.text(node).replace(/^:/, "").replace(/:$/, ""), at: cx.at(node) }));

// ---- locals ----

function assignedNames(body: Node): Set<string> {
  return namesIn(
    body,
    (node) => {
      if (node.type !== "assignment" && node.type !== "operator_assignment") return [];
      const left = node.childForFieldName("left");
      return left?.type === "identifier" ? [left.text] : [];
    },
    new Set(["method", "singleton_method", "class", "module", "lambda", "block", "do_block"]),
  );
}

export const RUBY_MAP: NodeMap = {
  language: "ruby",
  ignore: new Set(["comment"]),
  statements: {
    module: moduleRule,
    class: classRule,
    method: methodRule,
    singleton_method: methodRule,
    assignment,
    operator_assignment: operatorAssignment,
    return: returnRule,
    heredoc_body: nothing,
  },
  expressions: {
    identifier: leaf((node, _kids, cx) => cx.ident(cx.text(node), node)),
    constant: leaf((node, _kids, cx) => ({ k: "var", name: cx.text(node), at: cx.at(node) })),
    self: leaf((node, _kids, cx) => ({ k: "var", name: "self", at: cx.at(node) })),
    instance_variable: leaf((node, _kids, cx) => ({ k: "field", obj: { k: "var", name: "self", at: cx.at(node) }, name: cx.text(node).replace(/^@/, ""), at: cx.at(node) })),
    string,
    simple_symbol: symbol,
    hash_key_symbol: symbol,
    integer: leaf((node, _kids, cx) => {
      const value = Number(cx.text(node).replace(/_/g, ""));
      return Number.isFinite(value) ? { k: "num", v: value } : cx.unknown(node);
    }),
    true: leaf(() => ({ k: "bool", v: true })),
    false: leaf(() => ({ k: "bool", v: false })),
    nil: leaf(() => ({ k: "null" })),
    binary: concatRule("+"),
    parenthesized_statements: passThroughRule,
    call,
    scope_resolution: scopeResolution,
  },
  assignedNames,
  memberNames: "constants",
};
