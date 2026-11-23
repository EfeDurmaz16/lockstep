// The PHP NodeMap for the tree-sitter walker (tree-sitter-php 0.24.2, the full grammar that reads
// `<?php` files). Landing B foundation: namespaces (block and file-scoped), classes, interfaces,
// traits and backed enums, class constants and static properties, methods with PHP 8 attributes,
// assignments, `.` concatenation, single- and double-quoted strings with "$x" and "{$x}", heredoc and
// nowdoc bodies, calls and `new`. The PHP stage extends it (control flow, Guzzle and cURL idioms,
// arrays, `use` imports) without changing the walker.
//
// Lowering choices:
// - `$this` is { k: "var", name: "self" }; `$this->f` is a field of self, `self::X`, `static::X` are
//   fields of self (a class constant or a static property), `parent::X` of super.
// - A const or a static property is a class constant (ClassIR.constants); any other property is an
//   instance field.
// - A variable reads by its name without the `$`: $id is { k: "param", name: "id" } in a function
//   that takes $id.
import type { Node } from "web-tree-sitter";
import type { Arg, Expr, FnIR, ParamIR } from "../../facts.js";
import type { ExprRule, LowerCx, NodeMap, StmtRule } from "../treesitter.js";
import { annotationOf, concatRule, leaf, named, namesIn, passThroughRule, same, stringRule, stripIndent, typeTextOf, unescapeSingleQuoted, unescapeString, visitFileScoped, type StringPlan } from "./kit.js";

const PHP_ESCAPES: Readonly<Record<string, string>> = { $: "$", e: "\x1b" };

function variableName(node: Node | null | undefined, cx: LowerCx): string | undefined {
  if (!node) return undefined;
  if (node.type === "variable_name") {
    const inner = named(node).find((kid) => kid.type === "name");
    return inner ? cx.text(inner) : cx.text(node).replace(/^\$/, "");
  }
  return undefined;
}

// ---- attributes ----

function attributesOf(node: Node, cx: LowerCx): FnIR["annotations"] {
  const list = node.childForFieldName("attributes") ?? named(node).find((kid) => kid.type === "attribute_list");
  const out: FnIR["annotations"] = [];
  for (const group of named(list)) {
    for (const attribute of named(group).filter((kid) => kid.type === "attribute")) {
      const name = named(attribute).find((kid) => kid.type === "name" || kid.type === "qualified_name");
      const args = named(attribute.childForFieldName("parameters")).map((arg) => {
        const label = arg.childForFieldName("name");
        const value = named(arg).find((kid) => !same(kid, label)) ?? null;
        return label ? { name: cx.text(label), value } : { value };
      });
      out.push(annotationOf(cx, attribute, name ? cx.text(name) : cx.text(attribute), args));
    }
  }
  return out;
}

// ---- declarations ----

function namespaceName(node: Node, cx: LowerCx): string {
  const name = node.childForFieldName("name");
  return name ? cx.text(name) : "";
}

/** The file: a `namespace X;` statement holds the rest of it. */
const program: StmtRule = (node, cx) => {
  visitFileScoped(node, cx, (kid) => (kid.type === "namespace_definition" && !kid.childForFieldName("body") ? namespaceName(kid, cx) : undefined));
};

const namespaceDefinition: StmtRule = (node, cx) => {
  cx.namespace({ name: namespaceName(node, cx), node, body: node.childForFieldName("body") });
};

function basesOf(node: Node, cx: LowerCx): string[] {
  const out: string[] = [];
  for (const kid of named(node)) {
    if (kid.type !== "base_clause" && kid.type !== "class_interface_clause") continue;
    for (const name of named(kid)) out.push(cx.text(name));
  }
  return out;
}

const classDeclaration: StmtRule = (node, cx) => {
  const name = node.childForFieldName("name");
  if (!name) return;
  cx.defineClass({ name: cx.text(name), node, bases: basesOf(node, cx), exported: true, body: node.childForFieldName("body") });
};

const enumDeclaration: StmtRule = (node, cx) => {
  const name = node.childForFieldName("name");
  if (!name) return;
  const body = node.childForFieldName("body");
  const members: Record<string, string | number> = {};
  for (const item of named(body).filter((kid) => kid.type === "enum_case")) {
    const member = item.childForFieldName("name");
    if (!member) continue;
    const valueNode = item.childForFieldName("value");
    const value = valueNode ? cx.expr(valueNode) : undefined;
    members[cx.text(member)] = value?.k === "lit" ? value.v : value?.k === "num" ? value.v : cx.text(member);
  }
  cx.addEnum(cx.text(name), members);
  cx.defineClass({ name: cx.text(name), node, bases: basesOf(node, cx), exported: true, body });
};

const constDeclaration: StmtRule = (node, cx) => {
  for (const element of named(node).filter((kid) => kid.type === "const_element")) {
    const kids = named(element);
    const name = kids.find((kid) => kid.type === "name");
    const value = kids.find((kid) => !same(kid, name));
    if (name && value) cx.assign(cx.text(name), cx.expr(value), element);
  }
};

const propertyDeclaration: StmtRule = (node, cx) => {
  const isStatic = named(node).some((kid) => kid.type === "static_modifier");
  const type = named(node).find((kid) => kid.type.endsWith("_type"));
  for (const element of named(node).filter((kid) => kid.type === "property_element")) {
    const name = variableName(element.childForFieldName("name"), cx);
    if (!name) continue;
    const valueNode = element.childForFieldName("default_value");
    const value = valueNode ? cx.expr(valueNode) : undefined;
    if (isStatic && value) {
      cx.assign(name, value, element);
      continue;
    }
    const field: { type?: string; value?: Expr } = {};
    if (type) field.type = typeTextOf(cx.text(type));
    if (value) field.value = value;
    cx.field(name, field);
  }
};

function paramsOf(list: Node | null, cx: LowerCx): ParamIR[] {
  const params: ParamIR[] = [];
  for (const child of named(list)) {
    if (child.type !== "simple_parameter" && child.type !== "variadic_parameter" && child.type !== "property_promotion_parameter") continue;
    const name = variableName(child.childForFieldName("name"), cx) ?? `_${params.length}`;
    const param: ParamIR = { name, index: params.length, variadic: child.type === "variadic_parameter", keyword: false };
    const type = child.childForFieldName("type");
    if (type) param.type = typeTextOf(cx.text(type));
    const value = child.childForFieldName("default_value");
    if (value) param.default = cx.expr(value);
    params.push(param);
  }
  return params;
}

const methodDeclaration: StmtRule = (node, cx) => {
  const name = node.childForFieldName("name");
  if (!name) return;
  const modifiers = named(node).map((kid) => cx.text(kid));
  cx.defineFunction({
    name: cx.text(name),
    node,
    params: paramsOf(node.childForFieldName("parameters"), cx),
    visibility: modifiers.includes("private") || modifiers.includes("protected") ? "private" : "public",
    isStatic: named(node).some((kid) => kid.type === "static_modifier"),
    annotations: attributesOf(node, cx),
    body: node.childForFieldName("body"),
  });
};

// ---- statements ----

const expressionStatement: StmtRule = (node, cx) => {
  const expression = named(node)[0];
  if (!expression) return;
  if (expression.type === "assignment_expression") {
    cx.assign(cx.expr(expression.childForFieldName("left")), cx.expr(expression.childForFieldName("right")), expression);
    return;
  }
  if (expression.type === "augmented_assignment_expression" && cx.text(expression.childForFieldName("operator") ?? expression) === ".=") {
    cx.assign(cx.expr(expression.childForFieldName("left")), cx.expr(expression.childForFieldName("right")), expression, { append: true });
    return;
  }
  cx.expr(expression);
};

const returnStatement: StmtRule = (node, cx) => {
  const value = named(node)[0];
  if (value) cx.ret(cx.expr(value));
};

const nothing: StmtRule = () => {};

// ---- expressions ----

function argNodes(list: Node | null): Array<{ name?: string; node: Node | null }> {
  return named(list).map((arg) => {
    if (arg.type !== "argument") return { node: arg };
    const label = arg.childForFieldName("name");
    const value = named(arg).find((kid) => !same(kid, label)) ?? null;
    return label ? { name: label.text, node: value } : { node: value };
  });
}

function argsOf(plan: ReadonlyArray<{ name?: string }>, values: readonly Expr[]): Arg[] {
  return plan.map((arg, index) => (arg.name !== undefined ? { name: arg.name, value: values[index]! } : { value: values[index]! }));
}

/** $obj->name(...), Cls::name(...), name(...): the receiver node (or none) and the method name. */
const memberCall: ExprRule = {
  kids: (node) => [node.childForFieldName("object") ?? node.childForFieldName("scope"), ...argNodes(node.childForFieldName("arguments")).map((arg) => arg.node)],
  build(node, kids, cx) {
    const at = cx.at(node);
    const name = cx.text(node.childForFieldName("name") ?? node);
    return { k: "call", callee: { k: "field", obj: kids[0]!, name, at }, args: argsOf(argNodes(node.childForFieldName("arguments")), kids.slice(1)), at };
  },
};

const functionCall: ExprRule = {
  kids: (node) => argNodes(node.childForFieldName("arguments")).map((arg) => arg.node),
  build(node, kids, cx) {
    const at = cx.at(node);
    const callee = node.childForFieldName("function");
    const name = callee ? cx.text(callee) : "";
    return { k: "call", callee: { k: "var", name: name.replace(/^\\/, ""), at }, args: argsOf(argNodes(node.childForFieldName("arguments")), kids), at };
  },
};

const objectCreation: ExprRule = {
  kids: (node) => argNodes(named(node).find((kid) => kid.type === "arguments") ?? null).map((arg) => arg.node),
  build(node, kids, cx) {
    const type = named(node).find((kid) => kid.type === "name" || kid.type === "qualified_name");
    return { k: "new", type: type ? cx.text(type).replace(/^\\/, "") : cx.text(node), args: argsOf(argNodes(named(node).find((kid) => kid.type === "arguments") ?? null), kids), at: cx.at(node) };
  },
};

const memberAccess: ExprRule = {
  kids: (node) => [node.childForFieldName("object")],
  build: (node, kids, cx) => ({ k: "field", obj: kids[0]!, name: cx.text(node.childForFieldName("name") ?? node), at: cx.at(node) }),
};

/** self::X, static::X, parent::X, Cls::X, Cls::$x. */
const scopedAccess: ExprRule = {
  kids: (node) => [named(node)[0]],
  build(node, kids, cx) {
    const kids2 = named(node);
    const last = kids2[kids2.length - 1];
    const name = last ? (variableName(last, cx) ?? cx.text(last)) : "";
    return { k: "field", obj: kids[0]!, name, at: cx.at(node) };
  },
};

const relativeScope = leaf((node, _kids, cx) => {
  const word = cx.text(node);
  return { k: "var", name: word === "parent" ? "super" : "self", at: cx.at(node) };
});

const variable = leaf((node, _kids, cx) => {
  const name = variableName(node, cx) ?? cx.text(node);
  return name === "this" ? { k: "var", name: "self", at: cx.at(node) } : cx.ident(name, node);
});

const SINGLE: StringPlan = {
  content: new Set(["string_content", "escape_sequence"]),
  unescape: (text) => unescapeSingleQuoted(text),
};

const DOUBLE: StringPlan = {
  content: new Set(["string_content", "escape_sequence"]),
  unescape: (text, node) => (node.type === "escape_sequence" ? unescapeString(text, { extra: PHP_ESCAPES, braceUnicode: true }) : text),
};

const NOWDOC: StringPlan = {
  content: new Set(["string_content", "nowdoc_string"]),
  skip: new Set(["heredoc_start", "heredoc_end"]),
};

const DOUBLE_RULE = stringRule(DOUBLE);
const NOWDOC_RULE = stringRule(NOWDOC);

/** A heredoc or nowdoc: its body, with the closing marker's indentation removed from every line (PHP 7.3). */
function heredocRule(inner: ExprRule): ExprRule {
  return {
    kids: (node, cx) => {
      const body = node.childForFieldName("value");
      return body && inner.kids ? inner.kids(body, cx) : [];
    },
    build(node, kids, cx) {
      const body = node.childForFieldName("value");
      if (!body) return { k: "lit", v: "", at: cx.at(node) };
      const end = node.childForFieldName("end_tag");
      const indent = end ? end.startPosition.column : 0;
      const value = inner.build(body, kids, cx);
      const trim = (text: string): string => stripIndent(text.replace(/^\n/, "").replace(/\n[ \t]*$/, ""), indent);
      if (value.k === "lit") return { ...value, v: trim(value.v) };
      if (value.k !== "concat") return value;
      // With holes: the literal parts lose the body's first newline, the closing line and the indentation after each newline.
      const parts = value.parts.map((part, index): Expr => {
        if (part.k !== "lit") return part;
        let text = part.v;
        if (index === 0) text = stripIndent(text.replace(/^\n/, ""), indent);
        if (index === value.parts.length - 1) text = text.replace(/\n[ \t]*$/, "");
        text = text.replace(new RegExp(`\n[ \t]{0,${indent}}`, "g"), "\n");
        return { ...part, v: text };
      });
      return { k: "concat", parts };
    },
  };
}

// ---- locals ----

function assignedNames(body: Node): Set<string> {
  return namesIn(
    body,
    (node) => {
      if (node.type !== "assignment_expression" && node.type !== "augmented_assignment_expression") return [];
      const left = node.childForFieldName("left");
      const name = left?.type === "variable_name" ? named(left).find((kid) => kid.type === "name")?.text : undefined;
      return name !== undefined ? [name] : [];
    },
    new Set(["anonymous_function", "arrow_function", "class_declaration", "function_definition"]),
  );
}

export const PHP_MAP: NodeMap = {
  language: "php",
  ignore: new Set(["comment", "php_tag", "text_interpolation"]),
  statements: {
    program,
    namespace_definition: namespaceDefinition,
    namespace_use_declaration: nothing,
    class_declaration: classDeclaration,
    interface_declaration: classDeclaration,
    trait_declaration: classDeclaration,
    enum_declaration: enumDeclaration,
    const_declaration: constDeclaration,
    property_declaration: propertyDeclaration,
    method_declaration: methodDeclaration,
    function_definition: methodDeclaration,
    expression_statement: expressionStatement,
    return_statement: returnStatement,
    attribute_list: nothing,
  },
  expressions: {
    variable_name: variable,
    name: leaf((node, _kids, cx) => cx.ident(cx.text(node), node)),
    qualified_name: leaf((node, _kids, cx) => ({ k: "var", name: cx.text(node).replace(/^\\/, ""), at: cx.at(node) })),
    relative_scope: relativeScope,
    string: stringRule(SINGLE),
    encapsed_string: DOUBLE_RULE,
    heredoc: heredocRule(DOUBLE_RULE),
    nowdoc: heredocRule(NOWDOC_RULE),
    integer: leaf((node, _kids, cx) => {
      const value = Number(cx.text(node).replace(/_/g, ""));
      return Number.isFinite(value) ? { k: "num", v: value } : cx.unknown(node);
    }),
    boolean: leaf((node, _kids, cx) => ({ k: "bool", v: cx.text(node).toLowerCase() === "true" })),
    null: leaf(() => ({ k: "null" })),
    binary_expression: concatRule("."),
    parenthesized_expression: passThroughRule,
    member_call_expression: memberCall,
    nullsafe_member_call_expression: memberCall,
    scoped_call_expression: memberCall,
    function_call_expression: functionCall,
    object_creation_expression: objectCreation,
    member_access_expression: memberAccess,
    nullsafe_member_access_expression: memberAccess,
    class_constant_access_expression: scopedAccess,
    scoped_property_access_expression: scopedAccess,
  },
  assignedNames,
};
