// The Java NodeMap for the tree-sitter walker (tree-sitter-java 0.23.5). Landing B foundation: the
// shapes the walker needs from Java (classes, interfaces and enums, nested classes, static final
// constants, instance fields, constructors and methods with their annotations, locals, assignments,
// string concatenation, calls and `new`). The Java stage extends it (control flow, lambdas, builders,
// Retrofit and Feign annotations, imports) without changing the walker.
//
// Lowering choices:
// - `this` is { k: "var", name: "self" }; `this.f` is a field of self. A bare name that names a field
//   or constant of the class reads as that member (NodeMap.memberNames "fields-and-constants").
// - A static field with a value (any field of an interface) is a class constant (ClassIR.constants); any other field is
//   an instance field with its declared type and value.
// - An enum is an EnumIR (a constant's first string argument is its value, else its name) and a
//   ClassIR for its constructor and methods.
// - A method's annotations, and its parameters' annotations, are in FnIR.annotations (parameter
//   annotations carry the parameter name as an argument named "param").
import type { Node } from "web-tree-sitter";
import type { Arg, Expr, FnIR, ParamIR } from "../../facts.js";
import type { ExprRule, LowerCx, NodeMap, StmtRule } from "../treesitter.js";
import { annotationOf, concatRule, leaf, named, namesIn, passThroughRule, stringRule, typeTextOf, unescapeString, type StringPlan } from "./kit.js";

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
  cx.defineClass({ name: cx.text(name), node, bases: baseNames(node, cx), exported: hasModifier(node, cx, "public"), body: node.childForFieldName("body") });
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

// ---- statements ----

const localDeclaration: StmtRule = (node, cx) => {
  for (const declarator of node.childrenForFieldName("declarator")) {
    const name = declarator.childForFieldName("name");
    const value = declarator.childForFieldName("value");
    if (name && value) cx.assign(cx.text(name), cx.expr(value), declarator);
  }
};

const expressionStatement: StmtRule = (node, cx) => {
  const expression = named(node)[0];
  if (!expression) return;
  if (expression.type !== "assignment_expression") {
    cx.expr(expression);
    return;
  }
  const operator = cx.text(expression.childForFieldName("operator") ?? expression);
  const left = cx.expr(expression.childForFieldName("left"));
  const right = cx.expr(expression.childForFieldName("right"));
  if (operator === "=") cx.assign(left, right, expression);
  else if (operator === "+=") cx.assign(left, right, expression, { append: true });
};

const returnStatement: StmtRule = (node, cx) => {
  const value = named(node)[0];
  if (value) cx.ret(cx.expr(value));
};

const nothing: StmtRule = () => {};

// ---- expressions ----

function argsOf(kids: readonly Expr[]): Arg[] {
  return kids.map((value) => ({ value }));
}

const methodInvocation: ExprRule = {
  kids: (node) => [node.childForFieldName("object"), ...named(node.childForFieldName("arguments"))],
  build(node, kids, cx) {
    const at = cx.at(node);
    const name = cx.text(node.childForFieldName("name") ?? node);
    const hasObject = node.childForFieldName("object") !== null;
    const callee: Expr = hasObject ? { k: "field", obj: kids[0]!, name, at } : { k: "var", name, at };
    // kids[0] is the object, or unknown when there is none (a missing child lowers to unknown).
    return { k: "call", callee, args: argsOf(kids.slice(1)), at };
  },
};

const objectCreation: ExprRule = {
  kids: (node) => named(node.childForFieldName("arguments")),
  build: (node, kids, cx) => ({ k: "new", type: typeTextOf(cx.text(node.childForFieldName("type") ?? node)).replace(/<.*$/s, ""), args: argsOf(kids), at: cx.at(node) }),
};

const fieldAccess: ExprRule = {
  kids: (node) => [node.childForFieldName("object")],
  build: (node, kids, cx) => ({ k: "field", obj: kids[0]!, name: cx.text(node.childForFieldName("field") ?? node), at: cx.at(node) }),
};

const STRING_PLAN: StringPlan = {
  content: new Set(["string_fragment", "escape_sequence", "multiline_string_fragment"]),
  unescape: (text, node) => (node.type === "escape_sequence" ? unescapeString(text) : text),
  skip: new Set(["string_interpolation"]),
};

function numberOf(text: string): number | undefined {
  const clean = text.replace(/_/g, "").replace(/[lL]$/, "");
  const value = Number(clean);
  return Number.isFinite(value) ? value : undefined;
}

const number = leaf((node, _kids, cx) => {
  const value = numberOf(cx.text(node));
  return value === undefined ? cx.unknown(node) : { k: "num", v: value };
});

// ---- locals ----

const SCOPES = new Set(["lambda_expression", "class_body", "method_declaration", "constructor_declaration", "class_declaration"]);

function declaredNames(node: Node): string[] {
  switch (node.type) {
    case "local_variable_declaration":
      return node.childrenForFieldName("declarator").flatMap((declarator) => {
        const name = declarator.childForFieldName("name");
        return name ? [name.text] : [];
      });
    case "enhanced_for_statement":
    case "catch_formal_parameter":
    case "resource": {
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
    import_declaration: nothing,
    class_declaration: classDeclaration,
    interface_declaration: classDeclaration,
    record_declaration: classDeclaration,
    enum_declaration: enumDeclaration,
    field_declaration: fieldDeclaration,
    constant_declaration: fieldDeclaration,
    method_declaration: methodDeclaration,
    constructor_declaration: methodDeclaration,
    local_variable_declaration: localDeclaration,
    expression_statement: expressionStatement,
    return_statement: returnStatement,
    modifiers: nothing,
  },
  expressions: {
    identifier: leaf((node, _kids, cx) => cx.ident(cx.text(node), node)),
    this: leaf((node, _kids, cx) => ({ k: "var", name: "self", at: cx.at(node) })),
    super: leaf((node, _kids, cx) => ({ k: "var", name: "super", at: cx.at(node) })),
    string_literal: stringRule(STRING_PLAN),
    decimal_integer_literal: number,
    hex_integer_literal: number,
    decimal_floating_point_literal: number,
    true: leaf(() => ({ k: "bool", v: true })),
    false: leaf(() => ({ k: "bool", v: false })),
    null_literal: leaf(() => ({ k: "null" })),
    binary_expression: concatRule("+"),
    parenthesized_expression: passThroughRule,
    method_invocation: methodInvocation,
    object_creation_expression: objectCreation,
    field_access: fieldAccess,
  },
  assignedNames,
  memberNames: "fields-and-constants",
  localNames: (body) => namesIn(body, declaredNames, SCOPES),
};
