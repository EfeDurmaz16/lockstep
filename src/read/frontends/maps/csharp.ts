// The C# NodeMap for the tree-sitter walker (tree-sitter-c-sharp 0.24.0). Landing B foundation:
// namespaces (block and file-scoped), classes (partial classes merged by the walker), interfaces,
// structs, records and enums, const and static fields, properties with a value, instance fields,
// constructors and methods (block and expression bodies) with their attributes, locals, assignments,
// `+` concatenation, regular, verbatim, raw and interpolated strings, calls and `new`. The C# stage
// extends it (control flow, HttpClient and RestSharp idioms, `using` imports) without changing the walker.
//
// Lowering choices:
// - `this` is { k: "var", name: "self" }; a bare name that names a field, property or constant of the
//   class reads as that member, and `_client = client` in a constructor sets the field
//   (NodeMap.memberNames "fields-and-constants").
// - A const or static field or property with a value is a class constant; any other is an instance field.
// - An attribute's name drops a trailing "Attribute" ([HttpGetAttribute] and [HttpGet] are one attribute).
// - $"{x:D}" is concat [x]: an interpolation's format and alignment clauses change no path segment.
import type { Node } from "web-tree-sitter";
import type { Arg, Expr, FnIR, ParamIR } from "../../facts.js";
import type { ExprRule, LowerCx, NodeMap, StmtRule } from "../treesitter.js";
import { annotationOf, concatRule, firstExpression, leaf, named, namesIn, passThroughRule, same, stringRule, stripIndent, typeTextOf, unescapeString, verbatimBody, visitFileScoped, type StringPlan } from "./kit.js";

function modifiers(node: Node, cx: LowerCx): string[] {
  return named(node)
    .filter((kid) => kid.type === "modifier")
    .map((kid) => cx.text(kid));
}

/** The operator of an assignment: the unnamed token between its sides. */
function operatorOf(node: Node): string {
  for (const kid of node.children) if (kid && !kid.isNamed) return kid.type;
  return "";
}

// ---- attributes ----

function attributesOf(node: Node, cx: LowerCx): FnIR["annotations"] {
  const out: FnIR["annotations"] = [];
  for (const list of named(node).filter((kid) => kid.type === "attribute_list")) {
    for (const attribute of named(list).filter((kid) => kid.type === "attribute")) {
      const name = cx.text(attribute.childForFieldName("name") ?? attribute).replace(/Attribute$/, "");
      const args = named(named(attribute).find((kid) => kid.type === "attribute_argument_list") ?? null).map((arg) => {
        const label = arg.childForFieldName("name");
        const value = named(arg).find((kid) => !same(kid, label)) ?? null;
        return label ? { name: cx.text(label), value } : { value };
      });
      out.push(annotationOf(cx, attribute, name, args));
    }
  }
  return out;
}

// ---- declarations ----

/** The file: a file-scoped `namespace X;` holds the rest of it. */
const compilationUnit: StmtRule = (node, cx) => {
  visitFileScoped(node, cx, (kid) => (kid.type === "file_scoped_namespace_declaration" ? cx.text(kid.childForFieldName("name") ?? kid) : undefined));
};

const namespaceDeclaration: StmtRule = (node, cx) => {
  cx.namespace({ name: cx.text(node.childForFieldName("name") ?? node), node, body: node.childForFieldName("body") });
};

function basesOf(node: Node, cx: LowerCx): string[] {
  const list = named(node).find((kid) => kid.type === "base_list");
  return named(list).map((kid) => typeTextOf(cx.text(kid)).replace(/<.*$/s, ""));
}

const typeDeclaration: StmtRule = (node, cx) => {
  const name = node.childForFieldName("name");
  if (!name) return;
  const words = modifiers(node, cx);
  cx.defineClass({ name: cx.text(name), node, bases: basesOf(node, cx), exported: words.includes("public"), body: node.childForFieldName("body"), ...(words.includes("partial") ? { partial: true } : {}) });
};

const enumDeclaration: StmtRule = (node, cx) => {
  const name = node.childForFieldName("name");
  if (!name) return;
  const members: Record<string, string | number> = {};
  let next = 0;
  for (const member of named(node.childForFieldName("body")).filter((kid) => kid.type === "enum_member_declaration")) {
    const memberName = member.childForFieldName("name");
    if (!memberName) continue;
    const valueNode = member.childForFieldName("value");
    const value = valueNode ? cx.expr(valueNode) : undefined;
    if (value?.k === "num") next = value.v;
    members[cx.text(memberName)] = value?.k === "lit" ? value.v : next;
    next += 1;
  }
  cx.addEnum(cx.text(name), members);
};

function memberValue(name: string, value: Expr | undefined, type: Node | null | undefined, words: readonly string[], node: Node, cx: LowerCx): void {
  if (value && (words.includes("const") || words.includes("static"))) {
    cx.assign(name, value, node);
    return;
  }
  const field: { type?: string; value?: Expr } = {};
  if (type) field.type = typeTextOf(cx.text(type)).replace(/\?$/, "");
  if (value) field.value = value;
  cx.field(name, field);
}

const fieldDeclaration: StmtRule = (node, cx) => {
  const words = modifiers(node, cx);
  const declaration = named(node).find((kid) => kid.type === "variable_declaration");
  if (!declaration) return;
  const type = declaration.childForFieldName("type");
  for (const declarator of named(declaration).filter((kid) => kid.type === "variable_declarator")) {
    const name = declarator.childForFieldName("name");
    if (!name) continue;
    const valueNode = named(declarator).find((kid) => !same(kid, name) && kid.type !== "bracketed_argument_list");
    memberValue(cx.text(name), valueNode ? cx.expr(valueNode) : undefined, type, words, declarator, cx);
  }
};

const propertyDeclaration: StmtRule = (node, cx) => {
  const name = node.childForFieldName("name");
  if (!name) return;
  const valueNode = node.childForFieldName("value");
  memberValue(cx.text(name), valueNode ? cx.expr(valueNode) : undefined, node.childForFieldName("type"), modifiers(node, cx), node, cx);
};

function paramsOf(list: Node | null, cx: LowerCx): ParamIR[] {
  const params: ParamIR[] = [];
  for (const child of named(list)) {
    if (child.type !== "parameter") continue;
    const name = child.childForFieldName("name");
    const param: ParamIR = { name: name ? cx.text(name) : `_${params.length}`, index: params.length, variadic: false, keyword: false };
    const type = child.childForFieldName("type");
    if (type) param.type = typeTextOf(cx.text(type));
    const value = named(child).find((kid) => !same(kid, name) && !same(kid, type) && kid.type !== "modifier" && kid.type !== "attribute_list");
    if (value) param.default = cx.expr(value);
    params.push(param);
  }
  return params;
}

const methodDeclaration: StmtRule = (node, cx) => {
  const name = node.childForFieldName("name");
  if (!name) return;
  const words = modifiers(node, cx);
  const body = node.childForFieldName("body");
  const arrow = body?.type === "arrow_expression_clause";
  cx.defineFunction({
    name: node.type === "constructor_declaration" ? "<init>" : cx.text(name),
    node,
    params: paramsOf(node.childForFieldName("parameters"), cx),
    visibility: words.includes("public") || words.includes("internal") || node.parent?.parent?.type === "interface_declaration" ? "public" : "private",
    isStatic: words.includes("static"),
    isAsync: words.includes("async"),
    annotations: attributesOf(node, cx),
    body: arrow ? named(body)[0] : body,
    ...(arrow ? { bodyIsExpression: true } : {}),
  });
};

// ---- statements ----

function assignNode(expression: Node, cx: LowerCx): void {
  const operator = operatorOf(expression);
  const left = cx.expr(expression.childForFieldName("left"));
  const right = cx.expr(expression.childForFieldName("right"));
  if (operator === "=") cx.assign(left, right, expression);
  else if (operator === "+=") cx.assign(left, right, expression, { append: true });
}

const localDeclaration: StmtRule = (node, cx) => {
  const declaration = named(node).find((kid) => kid.type === "variable_declaration");
  for (const declarator of named(declaration).filter((kid) => kid.type === "variable_declarator")) {
    const name = declarator.childForFieldName("name");
    const value = named(declarator).find((kid) => !same(kid, name));
    if (name && value) cx.assign(cx.text(name), cx.expr(value), declarator);
  }
};

const expressionStatement: StmtRule = (node, cx) => {
  const expression = named(node)[0];
  if (!expression) return;
  if (expression.type === "assignment_expression") assignNode(expression, cx);
  else cx.expr(expression);
};

const returnStatement: StmtRule = (node, cx) => {
  const value = named(node)[0];
  if (value) cx.ret(cx.expr(value));
};

const nothing: StmtRule = () => {};

// ---- expressions ----

function argNodes(list: Node | null): Array<{ name?: string; node: Node | null }> {
  return named(list).map((arg) => {
    const label = arg.childForFieldName("name");
    const value = named(arg).find((kid) => !same(kid, label)) ?? null;
    return label ? { name: label.text, node: value } : { node: value };
  });
}

function argsOf(plan: ReadonlyArray<{ name?: string }>, values: readonly Expr[]): Arg[] {
  return plan.map((arg, index) => (arg.name !== undefined ? { name: arg.name, value: values[index]! } : { value: values[index]! }));
}

const invocation: ExprRule = {
  kids: (node) => [node.childForFieldName("function"), ...argNodes(node.childForFieldName("arguments")).map((arg) => arg.node)],
  build: (node, kids, cx) => ({ k: "call", callee: kids[0]!, args: argsOf(argNodes(node.childForFieldName("arguments")), kids.slice(1)), at: cx.at(node) }),
};

const objectCreation: ExprRule = {
  kids: (node) => argNodes(node.childForFieldName("arguments")).map((arg) => arg.node),
  build: (node, kids, cx) => ({ k: "new", type: typeTextOf(cx.text(node.childForFieldName("type") ?? node)).replace(/<.*$/s, ""), args: argsOf(argNodes(node.childForFieldName("arguments")), kids), at: cx.at(node) }),
};

const memberAccess: ExprRule = {
  kids: (node) => [node.childForFieldName("expression")],
  build: (node, kids, cx) => ({ k: "field", obj: kids[0]!, name: cx.text(node.childForFieldName("name") ?? node).replace(/<.*$/s, ""), at: cx.at(node) }),
};

const REGULAR: StringPlan = {
  content: new Set(["string_literal_content", "escape_sequence"]),
  unescape: (text, node) => (node.type === "escape_sequence" ? unescapeString(text) : text),
};

const INTERPOLATION_SKIP = new Set(["interpolation_brace", "interpolation_format_clause", "interpolation_alignment_clause"]);

/** $"..." reads escapes, $@"..." reads doubled quotes; both read {{ and }} as one brace. */
const INTERPOLATED: StringPlan = {
  content: new Set(["string_content", "escape_sequence"]),
  unescape(text, node) {
    const verbatim = (node.parent && /@/.test(node.parent.child(0)?.text ?? "")) ?? false;
    const value = node.type === "escape_sequence" ? unescapeString(text) : verbatim ? verbatimBody(text) : text;
    return value.replace(/\{\{/g, "{").replace(/\}\}/g, "}");
  },
  holes: { interpolation: firstExpression(INTERPOLATION_SKIP) },
  skip: new Set(["interpolation_start", "interpolation_quote", "raw_string_start", "raw_string_end"]),
};

const RAW: StringPlan = {
  content: new Set(["raw_string_content"]),
  skip: new Set(["raw_string_start", "raw_string_end"]),
};

const RAW_RULE = stringRule(RAW);

/** """...""": a multi-line raw string loses its first and last lines and the closing line's indentation. */
const rawString: ExprRule = {
  kids: (node, cx) => RAW_RULE.kids!(node, cx),
  build(node, kids, cx) {
    const value = RAW_RULE.build(node, kids, cx);
    if (value.k !== "lit" || !value.v.includes("\n")) return value;
    const end = named(node).find((kid) => kid.type === "raw_string_end");
    return { ...value, v: stripIndent(value.v.replace(/^[ \t]*\n/, "").replace(/\n[ \t]*$/, ""), end ? end.startPosition.column : 0) };
  },
};

const number = leaf((node, _kids, cx) => {
  const value = Number(cx.text(node).replace(/_/g, "").replace(/[uUlLmMfFdD]+$/, ""));
  return Number.isFinite(value) ? { k: "num", v: value } : cx.unknown(node);
});

// ---- locals ----

const SCOPES = new Set(["lambda_expression", "anonymous_method_expression", "local_function_statement", "class_declaration"]);

function declaredNames(node: Node): string[] {
  switch (node.type) {
    case "variable_declarator":
    case "foreach_statement":
    case "catch_declaration": {
      const name = node.childForFieldName("name") ?? node.childForFieldName("left");
      return name?.type === "identifier" ? [name.text] : [];
    }
    case "declaration_expression": {
      const name = node.childForFieldName("name");
      return name ? [name.text] : [];
    }
    case "lambda_expression": {
      const params = node.childForFieldName("parameters");
      if (!params) return [];
      return params.type === "identifier" ? [params.text] : named(params).flatMap((param) => (param.childForFieldName("name") ? [param.childForFieldName("name")!.text] : []));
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
      return node.type === "lambda_expression" ? [] : declaredNames(node);
    },
    SCOPES,
  );
}

export const CSHARP_MAP: NodeMap = {
  language: "csharp",
  ignore: new Set(["comment", "preproc_region", "preproc_endregion", "preproc_pragma", "preproc_nullable"]),
  statements: {
    compilation_unit: compilationUnit,
    namespace_declaration: namespaceDeclaration,
    using_directive: nothing,
    class_declaration: typeDeclaration,
    interface_declaration: typeDeclaration,
    struct_declaration: typeDeclaration,
    record_declaration: typeDeclaration,
    enum_declaration: enumDeclaration,
    field_declaration: fieldDeclaration,
    property_declaration: propertyDeclaration,
    method_declaration: methodDeclaration,
    constructor_declaration: methodDeclaration,
    local_declaration_statement: localDeclaration,
    expression_statement: expressionStatement,
    return_statement: returnStatement,
    attribute_list: nothing,
  },
  expressions: {
    identifier: leaf((node, _kids, cx) => cx.ident(cx.text(node), node)),
    this: leaf((node, _kids, cx) => ({ k: "var", name: "self", at: cx.at(node) })),
    base: leaf((node, _kids, cx) => ({ k: "var", name: "super", at: cx.at(node) })),
    predefined_type: leaf((node, _kids, cx) => ({ k: "var", name: cx.text(node) === "string" ? "String" : cx.text(node), at: cx.at(node) })),
    string_literal: stringRule(REGULAR),
    verbatim_string_literal: stringRule({ content: new Set(), leaf: (text) => verbatimBody(text.slice(2, -1)) }),
    raw_string_literal: rawString,
    interpolated_string_expression: stringRule(INTERPOLATED),
    integer_literal: number,
    real_literal: number,
    boolean_literal: leaf((node, _kids, cx) => ({ k: "bool", v: cx.text(node) === "true" })),
    null_literal: leaf(() => ({ k: "null" })),
    binary_expression: concatRule("+"),
    parenthesized_expression: passThroughRule,
    await_expression: passThroughRule,
    invocation_expression: invocation,
    object_creation_expression: objectCreation,
    member_access_expression: memberAccess,
  },
  assignedNames,
  memberNames: "fields-and-constants",
  localNames: (body) => namesIn(body, declaredNames, SCOPES),
};
