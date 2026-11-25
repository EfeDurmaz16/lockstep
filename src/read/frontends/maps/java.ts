// The Java NodeMap for the tree-sitter walker (tree-sitter-java 0.23.5): package and import
// declarations, classes, interfaces (body-less methods kept with their annotations), enums, records,
// nested, local and anonymous classes, constructors, methods with their parameters (varargs as
// variadic) and annotations, static constants, instance fields, locals and assignments (+= as an
// append), if/else, both switch forms, try/catch/finally and loops with branch and arm numbers,
// string concatenation, String.format and MessageFormat.format as fmt, text blocks, ternaries,
// method chains with their receivers, lambdas and method references.
//
// Lowering choices:
// - `this` is { k: "var", name: "self" }; `this.f` is a field of self. A bare name that names a field
//   or constant of the class reads as that member (NodeMap.memberNames "fields-and-constants").
// - A static field with a value (any field of an interface) is a class constant (ClassIR.constants); any
//   other field is an instance field with its declared type and value. A record's components are fields.
// - An enum is an EnumIR (a constant's first string argument is its value, else its name) and a
//   ClassIR for its constructor and methods.
// - A method's annotations, and its parameters' annotations, are in FnIR.annotations (parameter
//   annotations carry the parameter name as an argument named "param"). An annotation's array value
//   (@Headers({"a: b"})) is an arr.
// - A constructor is named "<init>". `super(...)` in a constructor is the call super.<init>(args).
//   `this(...)` lowers its arguments only (the calls they hold are recorded); it is not a call of its own.
// - ImportIR: `import a.b.C;` binds C from "a.b" (imported "C"); `import a.b.*;` binds "*" from
//   "a.b"; `import static a.b.C.m;` binds m from "a.b.C". The package declaration names nothing.
// - The verb constants of an HTTP method enum (HttpMethod.GET, Method.POST) are the literal verbs, as
//   Go's http.MethodGet is, when the file imports that enum by name (Spring org.springframework.http,
//   HttpClient 5 org.apache.hc.core5.http, coinbase core-java) or writes it out in full under one of the
//   first two packages. A package's own enum read without an import is left to the evaluator (EnumIR).
// - String.format(fmt, args) (with or without a leading Locale) is a printf fmt; MessageFormat.format
//   is a brace fmt ({0}, {1}); String.valueOf(x), Objects.toString(x) and Integer or Long toString(x) are x.
// - A StringBuilder or StringBuffer local is a string: `new StringBuilder(x)` is x, a statement
//   `sb.append(a).append(b)` appends a and b to it, and `sb.toString()` reads it back.
// - A local declared as a fluent builder (a type whose last name ends in Builder: Request.Builder,
//   HttpUrl.Builder, HttpRequest.Builder) is reassigned by a call statement on it: `builder.get();` is
//   `builder = builder.get();`, since a fluent builder's methods return the builder.
// - An if/else-if/else chain is one conditional with one arm per link; a switch (statement or expression,
//   old `case X:` groups and arrow rules) is one conditional with one arm per group or rule; try is a
//   conditional whose arms are the catch clauses (the try body, resources and finally run in the
//   enclosing scope); a loop body is a conditional with one arm. A comparison of a name with string
//   literals (`m.equals("GET")`, `"GET".equalsIgnoreCase(m)`, `m == "GET"`, `case "GET":`) guards its arm.
// - `for (String s : segs) { path += "/" + s; }` is one loopJoin assignment to path.
// - A lambda is a function of its own ({ k: "lambda" }); an expression body is its return value. A method
//   reference `this::m` or `x::m` is the field m of its receiver; `X::new` is unknown.
// - An anonymous class `new I() { ... }` is a class named `I$<line>` whose base is I; the expression is
//   still `new I(...)`.
// - A text block is its value with the first line break and the incidental indentation removed.
import type { Node } from "web-tree-sitter";
import type { Arg, Expr, FnIR, ParamIR } from "../../facts.js";
import { ENUM_VERB_NAMES } from "../../sinks/types.js";
import type { ClassSpec, ExprRule, LowerCx, NodeMap, StmtRule } from "../treesitter.js";
import {
  annotationOf,
  armGuards,
  concatRule,
  guardsOf,
  leaf,
  loopAppend,
  named,
  namesIn,
  passThroughRule,
  stringRule,
  stripIndent,
  typeTextOf,
  unescapeString,
  type GuardParts,
  type StringPlan,
} from "./kit.js";

// ---- modifiers and annotations ----

function modifiersOf(node: Node): Node | undefined {
  return named(node).find((kid) => kid.type === "modifiers");
}

function hasModifier(node: Node, cx: LowerCx, word: string): boolean {
  const modifiers = modifiersOf(node);
  return modifiers ? cx.text(modifiers).split(/\s+/).includes(word) : false;
}

function annotationArgs(annotation: Node): Array<{ name?: string; value: Node | null }> {
  const list = annotation.childForFieldName("arguments");
  return named(list).map((arg) => (arg.type === "element_value_pair" ? { name: arg.childForFieldName("key")?.text ?? "", value: arg.childForFieldName("value") } : { value: arg }));
}

function annotationsOf(node: Node, cx: LowerCx): FnIR["annotations"] {
  const modifiers = modifiersOf(node);
  return named(modifiers)
    .filter((kid) => kid.type === "annotation" || kid.type === "marker_annotation")
    .map((kid) => annotationOf(cx, kid, cx.text(kid.childForFieldName("name") ?? kid), kid.type === "annotation" ? annotationArgs(kid) : []));
}

// ---- parameters ----

function paramsOf(list: Node | null, cx: LowerCx, annotations: FnIR["annotations"]): ParamIR[] {
  const params: ParamIR[] = [];
  for (const child of named(list)) {
    if (child.type !== "formal_parameter" && child.type !== "spread_parameter") continue;
    const variadic = child.type === "spread_parameter";
    const nameNode = variadic ? named(child).find((kid) => kid.type === "variable_declarator")?.childForFieldName("name") : child.childForFieldName("name");
    const typeNode = variadic ? named(child).find((kid) => kid.type !== "modifiers" && kid.type !== "variable_declarator") : child.childForFieldName("type");
    const name = nameNode ? cx.text(nameNode) : `_${params.length}`;
    const param: ParamIR = { name, index: params.length, variadic, keyword: false };
    if (typeNode) param.type = typeTextOf(cx.text(typeNode));
    params.push(param);
    for (const annotation of annotationsOf(child, cx)) annotations.push({ ...annotation, args: [...annotation.args, { name: "param", value: { k: "lit", v: name, at: annotation.at } }] });
  }
  return params;
}

/** The parameters of a lambda: `x -> ...`, `(x, y) -> ...`, `(String x) -> ...`. */
function lambdaParams(node: Node | null, cx: LowerCx): ParamIR[] {
  if (!node) return [];
  if (node.type === "identifier") return [{ name: cx.text(node), index: 0, variadic: false, keyword: false }];
  if (node.type === "formal_parameters") return paramsOf(node, cx, []);
  return named(node)
    .filter((kid) => kid.type === "identifier")
    .map((kid, index) => ({ name: cx.text(kid), index, variadic: false, keyword: false }));
}

// ---- declarations ----

function baseNames(node: Node, cx: LowerCx): string[] {
  const out: string[] = [];
  const superclass = node.childForFieldName("superclass");
  for (const kid of named(superclass)) out.push(typeTextOf(cx.text(kid)));
  const interfaces = node.childForFieldName("interfaces") ?? named(node).find((kid) => kid.type === "extends_interfaces");
  for (const list of named(interfaces)) for (const kid of list.type === "type_list" ? named(list) : [list]) out.push(typeTextOf(cx.text(kid)));
  return out.map((name) => name.replace(/<.*$/s, ""));
}

const classDeclaration: StmtRule = (node, cx) => {
  const name = node.childForFieldName("name");
  if (!name) return;
  const spec: ClassSpec = { name: cx.text(name), node, bases: baseNames(node, cx), exported: hasModifier(node, cx, "public"), body: node.childForFieldName("body") };
  // A record's components are its fields.
  if (node.type === "record_declaration") {
    spec.fields = named(node.childForFieldName("parameters"))
      .filter((kid) => kid.type === "formal_parameter")
      .flatMap((kid) => {
        const component = kid.childForFieldName("name");
        const type = kid.childForFieldName("type");
        return component ? [type ? { name: cx.text(component), type: typeTextOf(cx.text(type)) } : { name: cx.text(component) }] : [];
      });
  }
  cx.defineClass(spec);
};

const enumDeclaration: StmtRule = (node, cx) => {
  const name = node.childForFieldName("name");
  if (!name) return;
  const body = node.childForFieldName("body");
  const members: Record<string, string | number> = {};
  for (const constant of named(body).filter((kid) => kid.type === "enum_constant")) {
    const member = constant.childForFieldName("name");
    if (!member) continue;
    const first = named(constant.childForFieldName("arguments"))[0];
    const value = first ? cx.expr(first) : undefined;
    members[cx.text(member)] = value?.k === "lit" ? value.v : value?.k === "num" ? value.v : cx.text(member);
  }
  cx.addEnum(cx.text(name), members);
  // The constructor and methods of an enum live in its class.
  cx.defineClass({ name: cx.text(name), node, bases: baseNames(node, cx), exported: hasModifier(node, cx, "public"), body: named(body).find((kid) => kid.type === "enum_body_declarations") ?? null });
};

const fieldDeclaration: StmtRule = (node, cx) => {
  const type = node.childForFieldName("type");
  // Interface fields are static whether or not they say so.
  const isStatic = hasModifier(node, cx, "static") || node.parent?.type === "interface_body";
  for (const declarator of node.childrenForFieldName("declarator")) {
    const name = declarator.childForFieldName("name");
    if (!name) continue;
    const valueNode = declarator.childForFieldName("value");
    const value = valueNode ? cx.expr(valueNode) : undefined;
    if (isStatic && value) {
      cx.assign(cx.text(name), value, declarator);
      continue;
    }
    const field: { type?: string; value?: Expr } = {};
    if (type) field.type = typeTextOf(cx.text(type));
    if (value) field.value = value;
    cx.field(cx.text(name), field);
  }
};

const methodDeclaration: StmtRule = (node, cx) => {
  const name = node.childForFieldName("name");
  if (!name) return;
  const annotations = annotationsOf(node, cx);
  const params = paramsOf(node.childForFieldName("parameters"), cx, annotations);
  cx.defineFunction({
    name: node.type === "constructor_declaration" ? "<init>" : cx.text(name),
    node,
    params,
    visibility: hasModifier(node, cx, "private") ? "private" : "public",
    isStatic: hasModifier(node, cx, "static"),
    annotations,
    body: node.childForFieldName("body"),
  });
};

/** `import a.b.C;`, `import a.b.*;`, `import static a.b.C.m;` (see the header). */
const importDeclaration: StmtRule = (node, cx) => {
  const path = named(node).find((kid) => kid.type === "scoped_identifier" || kid.type === "identifier");
  if (!path) return;
  const text = cx.text(path).replace(/\s+/g, "");
  if (named(node).some((kid) => kid.type === "asterisk")) {
    cx.addImport({ local: "*", from: text, imported: "*" });
    return;
  }
  const cut = text.lastIndexOf(".");
  if (cut <= 0) return;
  const imported = text.slice(cut + 1);
  cx.addImport({ local: imported, from: text.slice(0, cut), imported });
};

// ---- statements ----

const FUNCTION_NODES = new Set(["lambda_expression", "method_declaration", "constructor_declaration", "compact_constructor_declaration"]);

/**
 * Locals declared as a StringBuilder or StringBuffer ("s:") or as a fluent builder, a type whose last name ends
 * in Builder ("f:"), by function node and name (the header).
 */
const BUILDERS = "java.builderLocals";
const STRING_BUILDER = /^(?:java\.lang\.)?String(?:Builder|Buffer)$/;
const FLUENT_BUILDER = /(?:^|\.)\w*Builder(?:<.*>)?$/s;

function builderKey(node: Node, name: string): string | undefined {
  for (let at = node.parent; at; at = at.parent) if (FUNCTION_NODES.has(at.type)) return `${at.id}:${name}`;
  return undefined;
}

function builders(cx: LowerCx): Set<string> {
  let set = cx.shared.get(BUILDERS) as Set<string> | undefined;
  if (!set) {
    set = new Set();
    cx.shared.set(BUILDERS, set);
  }
  return set;
}

function isBuilderLocal(node: Node, name: string, cx: LowerCx, kind: "s" | "f" = "s"): boolean {
  const key = builderKey(node, `${kind}:${cx.file}:${name}`);
  return key !== undefined && builders(cx).has(key);
}

const localDeclaration: StmtRule = (node, cx) => {
  const type = node.childForFieldName("type");
  const typeText = type ? cx.text(type).replace(/\s+/g, "") : "";
  const kind = STRING_BUILDER.test(typeText) ? "s" : FLUENT_BUILDER.test(typeText) ? "f" : undefined;
  for (const declarator of node.childrenForFieldName("declarator")) {
    const name = declarator.childForFieldName("name");
    const value = declarator.childForFieldName("value");
    if (!name) continue;
    if (kind) {
      const key = builderKey(node, `${kind}:${cx.file}:${cx.text(name)}`);
      if (key) builders(cx).add(key);
    }
    if (value) cx.assign(cx.text(name), cx.expr(value), declarator);
  }
};

/** `sb.append(a).append(b);` on a StringBuilder local: the appended values, in order, or undefined. */
function builderAppends(expression: Node, cx: LowerCx): { name: string; values: Node[] } | undefined {
  const values: Node[] = [];
  let at: Node | null = expression;
  while (at?.type === "method_invocation" && cx.text(at.childForFieldName("name") ?? at) === "append") {
    const args = named(at.childForFieldName("arguments"));
    if (args.length !== 1) return undefined;
    values.unshift(args[0]!);
    at = at.childForFieldName("object");
  }
  if (!at || at.type !== "identifier" || values.length === 0) return undefined;
  const name = cx.text(at);
  return isBuilderLocal(expression, name, cx) ? { name, values } : undefined;
}

/** `builder.header(k, v).get();` on a fluent builder local: the local's name (the statement reassigns it). */
function fluentStep(expression: Node, cx: LowerCx): string | undefined {
  let at: Node | null = expression;
  while (at?.type === "method_invocation") at = at.childForFieldName("object");
  if (at?.type !== "identifier") return undefined;
  const name = cx.text(at);
  return isBuilderLocal(expression, name, cx, "f") ? name : undefined;
}

const expressionStatement: StmtRule = (node, cx) => {
  const expression = named(node)[0];
  if (!expression) return;
  const appends = expression.type === "method_invocation" ? builderAppends(expression, cx) : undefined;
  if (appends) {
    for (const value of appends.values) cx.assign(appends.name, cx.expr(value), node, { append: true });
    return;
  }
  // A fluent builder's methods return the builder: `builder.get();` is `builder = builder.get();`.
  const fluent = expression.type === "method_invocation" ? fluentStep(expression, cx) : undefined;
  if (fluent) {
    cx.assign(fluent, cx.expr(expression), node);
    return;
  }
  if (expression.type !== "assignment_expression") {
    cx.expr(expression);
    return;
  }
  assignment(expression, cx);
};

function assignment(expression: Node, cx: LowerCx): void {
  const operator = cx.text(expression.childForFieldName("operator") ?? expression);
  const left = cx.expr(expression.childForFieldName("left"));
  let rightNode = expression.childForFieldName("right");
  // x = y = v: both names get v.
  if (rightNode?.type === "assignment_expression") {
    assignment(rightNode, cx);
    while (rightNode?.type === "assignment_expression") rightNode = rightNode.childForFieldName("right");
  }
  const right = cx.expr(rightNode);
  if (operator === "=") cx.assign(left, right, expression);
  else if (operator === "+=") cx.assign(left, right, expression, { append: true });
}

const returnStatement: StmtRule = (node, cx) => {
  const value = named(node)[0];
  if (value) cx.ret(cx.expr(value));
};

/**
 * `super(...)` is a call of the base constructor, `super.<init>(args)`, so the fields the base stores from
 * its arguments are this constructor's too. `this(...)` lowers its arguments only (the calls inside them
 * are recorded); delegating to an overload of the same class is not followed.
 */
const explicitConstructorInvocation: StmtRule = (node, cx) => {
  if (node.childForFieldName("constructor")?.type === "super") cx.expr(node);
  else for (const arg of named(node.childForFieldName("arguments"))) cx.expr(arg);
};

/** super(args) in a constructor: the base class's "<init>" run with the arguments. */
const superConstructorCall: ExprRule = {
  kids: (node) => named(node.childForFieldName("arguments")),
  build(node, kids, cx) {
    const at = cx.at(node);
    return { k: "call", callee: { k: "field", obj: { k: "var", name: "super", at }, name: "<init>", at }, args: argsOf(kids), at };
  },
};

const nothing: StmtRule = () => {};

// ---- control flow ----

const STRINGS = new Set(["string_literal"]);

/** A Java condition split for kit.ts guardsOf: equals, equalsIgnoreCase, ==, !=, a negated equals, &&, parentheses. */
function javaGuardParts(node: Node): GuardParts {
  if (node.type === "parenthesized_expression") {
    const inner = named(node);
    return inner.length === 1 ? { kind: "and", sides: inner } : { kind: "other" };
  }
  if (node.type === "unary_expression" && node.childForFieldName("operator")?.text === "!") {
    const operand = node.childForFieldName("operand");
    const inner = operand ? equalsParts(operand) : undefined;
    return inner ? { kind: "compare", op: "!=", subject: inner.subject, literals: inner.literals } : { kind: "other" };
  }
  if (node.type === "method_invocation") {
    const inner = equalsParts(node);
    return inner ? { kind: "compare", op: "==", subject: inner.subject, literals: inner.literals } : { kind: "other" };
  }
  if (node.type !== "binary_expression") return { kind: "other" };
  const op = node.childForFieldName("operator")?.type;
  let left = node.childForFieldName("left");
  let right = node.childForFieldName("right");
  if (!left || !right) return { kind: "other" };
  if (op === "&&") return { kind: "and", sides: [left, right] };
  if (op !== "==" && op !== "!=") return { kind: "other" };
  if (STRINGS.has(left.type) && !STRINGS.has(right.type)) [left, right] = [right, left];
  return STRINGS.has(right.type) ? { kind: "compare", op, subject: left, literals: [right] } : { kind: "other" };
}

/** `x.equals("A")`, `"A".equals(x)` and their equalsIgnoreCase forms: the compared name and the literal. */
function equalsParts(node: Node): { subject: Node; literals: Node[] } | undefined {
  if (node.type !== "method_invocation") return undefined;
  const name = node.childForFieldName("name")?.text;
  if (name !== "equals" && name !== "equalsIgnoreCase" && name !== "contentEquals") return undefined;
  const object = node.childForFieldName("object");
  const args = named(node.childForFieldName("arguments"));
  if (!object || args.length !== 1) return undefined;
  const arg = args[0]!;
  if (STRINGS.has(object.type) && !STRINGS.has(arg.type)) return { subject: arg, literals: [object] };
  if (STRINGS.has(arg.type) && !STRINGS.has(object.type)) return { subject: object, literals: [arg] };
  return undefined;
}

const ifStatement: StmtRule = (node, cx) => {
  const branch = cx.conditional();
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
  const guards = armGuards(conditions, cx, javaGuardParts);
  let arm = 0;
  for (let link: Node | null = node; link; ) {
    cx.expr(link.childForFieldName("condition"));
    cx.visit(link.childForFieldName("consequence"), { arm: { branch, arm }, guards: guards[arm] ?? [] });
    arm += 1;
    const alternative: Node | null = link.childForFieldName("alternative");
    if (alternative?.type === "if_statement") {
      link = alternative;
      continue;
    }
    if (alternative) cx.visit(alternative, { arm: { branch, arm }, guards: guards[arm] ?? [] });
    link = null;
  }
};

interface SwitchArm {
  /** The case labels' expressions; empty for default. */
  labels: Node[];
  isDefault: boolean;
  /** Statements of an old-style group, or the body of an arrow rule (an expression, a block or a throw). */
  body: Node[];
}

/** The arms of a switch block: old `case A: case B: ...` groups merged into the group that has statements. */
function switchArms(block: Node | null): SwitchArm[] {
  const arms: SwitchArm[] = [];
  let pending: SwitchArm = { labels: [], isDefault: false, body: [] };
  for (const item of named(block)) {
    if (item.type !== "switch_block_statement_group" && item.type !== "switch_rule") continue;
    for (const label of named(item).filter((kid) => kid.type === "switch_label")) {
      const values = named(label);
      if (values.length === 0) pending.isDefault = true;
      pending.labels.push(...values);
    }
    const body = named(item).filter((kid) => kid.type !== "switch_label");
    if (body.length === 0 && item.type === "switch_block_statement_group") continue;
    pending.body = body;
    arms.push(pending);
    pending = { labels: [], isDefault: false, body: [] };
  }
  if (pending.labels.length > 0 || pending.isDefault) arms.push(pending);
  return arms;
}

/** The guards of each switch arm: its string labels, or for default none of the others (when every label is a string). */
function switchGuards(subject: Node | null, arms: readonly SwitchArm[], cx: LowerCx): Array<ReturnType<typeof guardsOf>> {
  const value = subject?.type === "parenthesized_expression" ? named(subject)[0] : subject;
  const allStrings = arms.every((arm) => arm.labels.every((label) => STRINGS.has(label.type)));
  if (!value || !allStrings) return arms.map(() => undefined);
  const every = arms.flatMap((arm) => arm.labels);
  return arms.map((arm) => {
    if (arm.labels.length > 0 && !arm.isDefault) return guardsOf(value, cx, () => ({ kind: "compare", op: "in", subject: value, literals: arm.labels }));
    if (arm.isDefault && arm.labels.length === 0 && every.length > 0) return guardsOf(value, cx, () => ({ kind: "compare", op: "not in", subject: value, literals: every }));
    return undefined;
  });
}

const switchStatement: StmtRule = (node, cx) => {
  const subject = node.childForFieldName("condition");
  cx.expr(subject);
  const arms = switchArms(node.childForFieldName("body"));
  const guards = switchGuards(subject, arms, cx);
  const branch = cx.conditional();
  arms.forEach((arm, index) => {
    cx.visit(
      arm.body.flatMap((kid) => (kid.type === "block" ? named(kid) : [kid])),
      { arm: { branch, arm: index }, guards: guards[index] ?? [] },
    );
  });
};

/** The values a switch expression arm yields: an arrow rule's expression, or the yields of its block. */
function yieldsOf(arm: SwitchArm): Node[] {
  const out: Node[] = [];
  for (const kid of arm.body) {
    if (kid.type === "expression_statement") {
      const value = named(kid)[0];
      if (value) out.push(value);
    } else if (kid.type === "block" || kid.type === "yield_statement") {
      const stack = [kid];
      while (stack.length) {
        const at = stack.pop()!;
        if (at.type === "yield_statement") {
          const value = named(at)[0];
          if (value) out.push(value);
          continue;
        }
        if (at.type === "switch_expression" || at.type === "lambda_expression" || at.type === "class_body") continue;
        for (const child of named(at)) stack.push(child);
      }
    } else if (kid.type !== "throw_statement") {
      out.push(kid);
    }
  }
  return out;
}

/** A switch used as a value: the alternatives its arms yield. */
const switchExpression: ExprRule = {
  kids: (node) => [node.childForFieldName("condition"), ...switchArms(node.childForFieldName("body")).flatMap(yieldsOf)],
  build: (node, kids, cx) => {
    const branches = kids.slice(1);
    if (branches.length === 0) return cx.unknown(node);
    return branches.length === 1 ? branches[0]! : { k: "cond", branches };
  },
};

/** `path += "/" + s` or `path = path + "/" + s` in a for-each body: one loopJoin assignment. */
function loopJoin(statement: Node, loopVar: string, over: Expr, cx: LowerCx): boolean {
  if (statement.type !== "expression_statement") return false;
  const expression = named(statement)[0];
  if (expression?.type !== "assignment_expression") return false;
  const left = expression.childForFieldName("left");
  const right = expression.childForFieldName("right");
  if (left?.type !== "identifier" || !right) return false;
  const name = cx.text(left);
  const operator = cx.text(expression.childForFieldName("operator") ?? expression);
  if (operator !== "+=" && operator !== "=") return false;
  const append = { at: statement, left, name, compound: operator === "+=", right };
  return loopAppend(cx, append, loopVar, over, { binary: "binary_expression", isName: (head) => head.type === "identifier" && cx.text(head) === name });
}

function blockStatements(body: Node | null): Node[] {
  if (!body) return [];
  return body.type === "block" ? named(body) : [body];
}

const enhancedFor: StmtRule = (node, cx) => {
  const over = cx.expr(node.childForFieldName("value"));
  const name = node.childForFieldName("name");
  const loopVar = name ? cx.text(name) : undefined;
  const rest: Node[] = [];
  for (const statement of blockStatements(node.childForFieldName("body"))) if (!loopVar || !loopJoin(statement, loopVar, over, cx)) rest.push(statement);
  cx.visit(rest, { branch: true });
};

const forStatement: StmtRule = (node, cx) => {
  for (const init of node.childrenForFieldName("init")) {
    if (init.type === "local_variable_declaration") localDeclaration(init, cx);
    else cx.expr(init);
  }
  cx.expr(node.childForFieldName("condition"));
  cx.visit([...blockStatements(node.childForFieldName("body")), ...node.childrenForFieldName("update")], { branch: true });
};

const whileStatement: StmtRule = (node, cx) => {
  cx.expr(node.childForFieldName("condition"));
  cx.visit(blockStatements(node.childForFieldName("body")), { branch: true });
};

const tryStatement: StmtRule = (node, cx) => {
  for (const resource of named(node.childForFieldName("resources"))) {
    const name = resource.childForFieldName("name");
    const value = resource.childForFieldName("value");
    if (name && value) cx.assign(cx.text(name), cx.expr(value), resource);
    else cx.expr(resource);
  }
  cx.visit(node.childForFieldName("body"));
  // The catch clauses are the arms of one conditional: one of them runs, or none.
  const branch = cx.conditional();
  let arm = 0;
  for (const child of named(node)) {
    if (child.type === "catch_clause") cx.visit(child.childForFieldName("body"), { arm: { branch, arm: arm++ } });
    else if (child.type === "finally_clause") cx.visit(named(child));
  }
};

// ---- expressions ----

function argsOf(kids: readonly Expr[]): Arg[] {
  return kids.map((value) => ({ value }));
}

const HTTP_VERBS = new Set<string>(Object.values(ENUM_VERB_NAMES));
/** Packages whose HTTP method enum may be written out in full (the header). */
const METHOD_ENUM_PACKAGES = new Set(["org.springframework.http", "org.apache.hc.core5.http"]);
const METHOD_ENUM_NAME = /^(?:HttpMethod|Method)$/;

/** HttpMethod.GET of an imported HTTP method enum, or org.springframework.http.HttpMethod.GET written out: "GET". */
function verbConstant(node: Node, cx: LowerCx): string | undefined {
  const member = node.childForFieldName("field");
  const object = node.childForFieldName("object");
  if (!member || !object || !HTTP_VERBS.has(cx.text(member))) return undefined;
  const qualifier = cx.text(object).replace(/\s+/g, "");
  const cut = qualifier.lastIndexOf(".");
  if (cut > 0) return METHOD_ENUM_PACKAGES.has(qualifier.slice(0, cut)) && METHOD_ENUM_NAME.test(qualifier.slice(cut + 1)) ? cx.text(member) : undefined;
  if (!METHOD_ENUM_NAME.test(qualifier)) return undefined;
  const imported = cx.importOf(qualifier);
  return imported && imported.imported === qualifier ? cx.text(member) : undefined;
}

/** What a call to a java.lang or java.text text helper is (see the header), by its dotted callee. */
const TEXT_CALLS: Readonly<Record<string, "printf" | "brace" | "identity">> = {
  "String.format": "printf",
  "java.lang.String.format": "printf",
  "MessageFormat.format": "brace",
  "java.text.MessageFormat.format": "brace",
  "String.valueOf": "identity",
  "Objects.toString": "identity",
  "Integer.toString": "identity",
  "Long.toString": "identity",
};

function textCall(node: Node, cx: LowerCx): "printf" | "brace" | "identity" | undefined {
  const object = node.childForFieldName("object");
  const name = node.childForFieldName("name");
  if (!object || !name || (object.type !== "identifier" && object.type !== "field_access")) return undefined;
  return TEXT_CALLS[`${cx.text(object).replace(/\s+/g, "")}.${cx.text(name)}`];
}

/** String.format(Locale.ROOT, fmt, args): the template comes after a leading Locale. */
function hasLocale(args: readonly Node[], cx: LowerCx): boolean {
  const first = args[0];
  return first !== undefined && args.length >= 2 && !STRINGS.has(first.type) && /(^|\.)Locale(\.|$)|^locale$/i.test(cx.text(first, 80));
}

const methodInvocation: ExprRule = {
  kids: (node) => [node.childForFieldName("object"), ...named(node.childForFieldName("arguments"))],
  build(node, kids, cx) {
    const at = cx.at(node);
    const name = cx.text(node.childForFieldName("name") ?? node);
    const object = node.childForFieldName("object");
    const args = kids.slice(1);
    const text = textCall(node, cx);
    if (text === "identity" && args.length >= 1) return args[0]!;
    if ((text === "printf" || text === "brace") && args.length >= 1) {
      const skip = text === "printf" && hasLocale(named(node.childForFieldName("arguments")), cx) ? 1 : 0;
      return { k: "fmt", style: text, template: args[skip]!, args: argsOf(args.slice(skip + 1)) };
    }
    // sb.toString() of a StringBuilder local is its text.
    if (name === "toString" && args.length === 0 && object?.type === "identifier" && isBuilderLocal(node, cx.text(object), cx)) return kids[0]!;
    const callee: Expr = object ? { k: "field", obj: kids[0]!, name, at } : { k: "var", name, at };
    // kids[0] is the object, or unknown when there is none (a missing child lowers to unknown).
    return { k: "call", callee, args: argsOf(args), at };
  },
};

const objectCreation: ExprRule = {
  kids: (node) => named(node.childForFieldName("arguments")),
  build(node, kids, cx) {
    const type = typeTextOf(cx.text(node.childForFieldName("type") ?? node)).replace(/<.*$/s, "");
    const body = named(node).find((kid) => kid.type === "class_body");
    // new StringBuilder(x) is x; new StringBuilder() and new StringBuilder(capacity) are "".
    if (STRING_BUILDER.test(type) && !body) {
      const first = kids[0];
      return first && first.k !== "num" ? first : { k: "lit", v: "", at: cx.at(node) };
    }
    if (body) cx.defineClass({ name: `${type.split(".").pop() ?? type}$${node.startPosition.row + 1}`, node, bases: [type], exported: false, body });
    return { k: "new", type, args: argsOf(kids), at: cx.at(node) };
  },
};

const fieldAccess: ExprRule = {
  kids: (node) => [node.childForFieldName("object")],
  build(node, kids, cx) {
    const verb = verbConstant(node, cx);
    if (verb !== undefined) return { k: "lit", v: verb, at: cx.at(node) };
    return { k: "field", obj: kids[0]!, name: cx.text(node.childForFieldName("field") ?? node), at: cx.at(node) };
  },
};

function unescapeJava(text: string): string {
  return unescapeString(text, { extra: { s: " " } });
}

const STRING_PLAN: StringPlan = {
  content: new Set(["string_fragment", "escape_sequence", "multiline_string_fragment"]),
  unescape: (text, node) => (node.type === "escape_sequence" ? unescapeJava(text) : text),
  skip: new Set(["string_interpolation"]),
};

const plainString = stringRule(STRING_PLAN);

/** A text block's value: the first line break and the incidental indentation removed, trailing spaces cut, escapes read. */
export function textBlockValue(raw: string): string {
  let body = raw.slice(3, raw.endsWith('"""') && raw.length >= 6 ? -3 : undefined);
  const firstBreak = body.indexOf("\n");
  body = firstBreak >= 0 ? body.slice(firstBreak + 1) : body;
  const lines = body.split("\n");
  // The closing delimiter's line counts toward the indentation when it holds only white space.
  const last = lines[lines.length - 1]!;
  const widths = lines.filter((line) => line.trim() !== "").map((line) => /^[ \t]*/.exec(line)![0].length);
  if (last.trim() === "") widths.push(last.length);
  const width = widths.length ? Math.min(...widths) : 0;
  const stripped = stripIndent(lines.join("\n"), width)
    .split("\n")
    .map((line) => line.replace(/[ \t]+$/, ""))
    .join("\n");
  return unescapeJava(stripped);
}

const stringLiteral: ExprRule = {
  kids: (node, cx) => (cx.text(node, 3) === '"""' ? [] : (plainString.kids?.(node, cx) ?? [])),
  build: (node, kids, cx) => (cx.text(node, 3) === '"""' ? { k: "lit", v: textBlockValue(cx.text(node)), at: cx.at(node) } : plainString.build(node, kids, cx)),
};

const characterLiteral = leaf((node, _kids, cx) => ({ k: "lit", v: unescapeJava(cx.text(node).slice(1, -1)), at: cx.at(node) }));

function numberOf(text: string): number | undefined {
  const clean = text.replace(/_/g, "").replace(/[lLfFdD]$/, "");
  const value = Number(clean);
  return Number.isFinite(value) ? value : undefined;
}

const number = leaf((node, _kids, cx) => {
  const value = numberOf(cx.text(node));
  return value === undefined ? cx.unknown(node) : { k: "num", v: value };
});

const ternary: ExprRule = {
  kids: (node) => [node.childForFieldName("condition"), node.childForFieldName("consequence"), node.childForFieldName("alternative")],
  build: (_node, kids) => ({ k: "cond", branches: [kids[1]!, kids[2]!], test: kids[0]! }),
};

const castExpression: ExprRule = {
  kids: (node) => [node.childForFieldName("value")],
  build: (_node, kids) => kids[0]!,
};

const arrayItems: ExprRule = {
  kids: (node) => named(node),
  build: (_node, kids) => ({ k: "arr", items: [...kids] }),
};

const arrayCreation: ExprRule = {
  kids: (node) => [node.childForFieldName("value")],
  build: (node, kids, cx) => (node.childForFieldName("value") ? kids[0]! : cx.unknown(node)),
};

const lambdaExpression: ExprRule = {
  build(node, _kids, cx) {
    const body = node.childForFieldName("body");
    return cx.lambda({ node, params: lambdaParams(node.childForFieldName("parameters"), cx), body, bodyIsExpression: body?.type !== "block" });
  },
};

/** `this::m`, `x::m`: the field m of the receiver; `X::new` is unknown. */
const methodReference: ExprRule = {
  kids: (node) => [named(node)[0]],
  build(node, kids, cx) {
    const parts = named(node);
    const last = parts.length >= 2 ? parts[parts.length - 1]! : undefined;
    if (!last || last.type !== "identifier") return cx.unknown(node);
    return { k: "field", obj: kids[0]!, name: cx.text(last), at: cx.at(node) };
  },
};

// ---- locals ----

const SCOPES = new Set([...FUNCTION_NODES, "class_body", "class_declaration", "interface_body", "enum_body", "record_declaration"]);

function declaredNames(node: Node): string[] {
  switch (node.type) {
    case "local_variable_declaration":
      return node.childrenForFieldName("declarator").flatMap((declarator) => {
        const name = declarator.childForFieldName("name");
        return name ? [name.text] : [];
      });
    case "enhanced_for_statement":
    case "catch_formal_parameter":
    case "resource":
    case "instanceof_expression": {
      const name = node.childForFieldName("name");
      return name ? [name.text] : [];
    }
    case "lambda_expression": {
      const params = node.childForFieldName("parameters");
      if (!params) return [];
      return params.type === "identifier" ? [params.text] : named(params).flatMap((param) => (param.type === "identifier" ? [param.text] : param.childForFieldName("name") ? [param.childForFieldName("name")!.text] : []));
    }
    default:
      return [];
  }
}

function assignedNames(body: Node): Set<string> {
  return namesIn(
    body,
    (node) => {
      if (node.type === "assignment_expression") {
        const left = node.childForFieldName("left");
        return left?.type === "identifier" ? [left.text] : [];
      }
      // A lambda's parameters are its own, not names the method assigns.
      return node.type === "lambda_expression" ? [] : declaredNames(node);
    },
    SCOPES,
  );
}

export const JAVA_MAP: NodeMap = {
  language: "java",
  ignore: new Set(["line_comment", "block_comment"]),
  statements: {
    package_declaration: nothing,
    import_declaration: importDeclaration,
    class_declaration: classDeclaration,
    interface_declaration: classDeclaration,
    annotation_type_declaration: nothing,
    record_declaration: classDeclaration,
    enum_declaration: enumDeclaration,
    field_declaration: fieldDeclaration,
    constant_declaration: fieldDeclaration,
    method_declaration: methodDeclaration,
    constructor_declaration: methodDeclaration,
    local_variable_declaration: localDeclaration,
    expression_statement: expressionStatement,
    return_statement: returnStatement,
    explicit_constructor_invocation: explicitConstructorInvocation,
    if_statement: ifStatement,
    switch_expression: switchStatement,
    enhanced_for_statement: enhancedFor,
    for_statement: forStatement,
    while_statement: whileStatement,
    do_statement: whileStatement,
    try_statement: tryStatement,
    try_with_resources_statement: tryStatement,
    break_statement: nothing,
    continue_statement: nothing,
    modifiers: nothing,
  },
  expressions: {
    identifier: leaf((node, _kids, cx) => cx.ident(cx.text(node), node)),
    this: leaf((node, _kids, cx) => ({ k: "var", name: "self", at: cx.at(node) })),
    super: leaf((node, _kids, cx) => ({ k: "var", name: "super", at: cx.at(node) })),
    string_literal: stringLiteral,
    character_literal: characterLiteral,
    decimal_integer_literal: number,
    hex_integer_literal: number,
    octal_integer_literal: number,
    binary_integer_literal: number,
    decimal_floating_point_literal: number,
    true: leaf(() => ({ k: "bool", v: true })),
    false: leaf(() => ({ k: "bool", v: false })),
    null_literal: leaf(() => ({ k: "null" })),
    binary_expression: concatRule("+"),
    parenthesized_expression: passThroughRule,
    cast_expression: castExpression,
    ternary_expression: ternary,
    method_invocation: methodInvocation,
    object_creation_expression: objectCreation,
    explicit_constructor_invocation: superConstructorCall,
    field_access: fieldAccess,
    array_initializer: arrayItems,
    element_value_array_initializer: arrayItems,
    array_creation_expression: arrayCreation,
    lambda_expression: lambdaExpression,
    method_reference: methodReference,
    switch_expression: switchExpression,
  },
  assignedNames,
  memberNames: "fields-and-constants",
  localNames: (body) => namesIn(body, declaredNames, SCOPES),
};
