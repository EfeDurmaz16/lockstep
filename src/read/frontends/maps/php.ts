// The PHP NodeMap for the tree-sitter walker (tree-sitter-php 0.24.2, the full grammar that reads
// `<?php` files): namespaces (block and file-scoped) and `use` imports, classes, abstract classes,
// interfaces, traits (a used trait is a base, so its methods are the class's), enums (pure and backed),
// class constants and static properties, methods and functions with PHP 8 attributes, constructor
// promotion, control flow with branch and arm numbers, arrays, closures and arrow functions, the string
// forms and the cURL handle idiom.
//
// Lowering choices:
// - `$this` is { k: "var", name: "self" }; `$this->f` is a field of self, `self::X`, `static::X` are
//   fields of self (a class constant or a static property), `parent::X` of super.
// - A const or a static property is a class constant (ClassIR.constants); any other property is an
//   instance field. A promoted constructor parameter (`public function __construct(private Client $http)`)
//   is a field and an assignment self.http = $http at the top of the constructor.
// - A variable reads by its name without the `$`: $id is { k: "param", name: "id" } in a function
//   that takes $id.
// - A qualified name used as a value or a call scope (`Utils\Utils::generateUrl`) is its last segment,
//   the class name the evaluator looks up; `new` keeps the whole name (\GuzzleHttp\Psr7\Request).
// - `use A\B\C as D;` is ImportIR { local: "D", from: "A/B", imported: "C" }: the namespace with `/` for
//   `\`, so a sink row's requiresImport "GuzzleHttp" matches every name under GuzzleHttp (eval/program.ts
//   fromMatches treats `/` as the subpath separator).
// - An array literal of positional items is an arr; one with any key is an obj (positional items get
//   their index as key). `$a['k']` is field(a, "k"); `$a[] = v` appends; `$a[$k] = v` is a computed key.
// - sprintf and vsprintf are fmt printf. str_replace and strtr with literal search strings are the
//   evaluator's string replace (a quiet `subject.replace(search, replacement)` per pair), which fills
//   `{id}` in `$resourcePath`.
// - cURL: `curl_init($u)` is an object { CURLOPT_URL: $u } (no call); `curl_setopt($ch, CURLOPT_URL, $u)`
//   is an assignment ch.CURLOPT_URL = $u (no call), and the options that set the method (CURLOPT_POST,
//   CURLOPT_PUT, CURLOPT_NOBODY, CURLOPT_HTTPGET, and CURLOPT_POSTFIELDS with no other method option in
//   its block) write ch.CURLOPT_CUSTOMREQUEST, the key the curl_exec sink row reads (CURLOPT_CUSTOMREQUEST
//   itself wins when its block sets it, as in libcurl). curl_close, curl_error, curl_getinfo and the other
//   handle queries never send and are no call. Known gap: a method option set in an outer block before an
//   arm that sets CURLOPT_POST is overwritten by POST, where libcurl keeps the custom method.
// - if/elseif/else, switch, match, try and loops number their conditionals and arms; a comparison of a
//   name with string literals (==, ===, !=, !==, in_array) is the guard of its arm.
import type { Node } from "web-tree-sitter";
import type { Arg, CallGuard, Expr, FnIR, ParamIR } from "../../facts.js";
import type { ExprRule, LowerCx, NodeMap, StmtRule } from "../treesitter.js";
import {
  annotationOf,
  guardsOf,
  joinConcat,
  lastSegment,
  leaf,
  loopParts,
  named,
  namesIn,
  passThroughRule,
  same,
  stringRule,
  stripIndent,
  typeTextOf,
  unescapeSingleQuoted,
  unescapeString,
  visitFileScoped,
  type GuardParts,
  type StringPlan,
} from "./kit.js";

/** A declared type as the facts record it: `?Client` is Client (nullable), `\\GuzzleHttp\\Client` loses its leading backslash. */
function phpType(text: string): string {
  return typeTextOf(text).replace(/^\?/, "").replace(/^\\/, "");
}

const PHP_ESCAPES: Readonly<Record<string, string>> = { $: "$", e: "\x1b" };

function variableName(node: Node | null | undefined, cx: LowerCx): string | undefined {
  if (!node) return undefined;
  if (node.type === "variable_name") {
    const inner = named(node).find((kid) => kid.type === "name");
    return inner ? cx.text(inner) : cx.text(node).replace(/^\$/, "");
  }
  return undefined;
}

/** The name of a `name` or `qualified_name` node without a leading backslash: Foo, Acme\Api\Foo. */
function nameText(node: Node | null | undefined, cx: LowerCx): string | undefined {
  if (!node || (node.type !== "name" && node.type !== "qualified_name")) return undefined;
  return cx.text(node).replace(/^\\/, "");
}

const LITERAL_PARTS = new Set(["string_content", "escape_sequence"]);

/** The value of a string literal node with no hole, else undefined. Lowering it records nothing. */
function plainString(node: Node | null | undefined, cx: LowerCx): string | undefined {
  if (!node || (node.type !== "string" && node.type !== "encapsed_string")) return undefined;
  if (!named(node).every((part) => LITERAL_PARTS.has(part.type))) return undefined;
  const value = cx.expr(node);
  return value.k === "lit" ? value.v : undefined;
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

/** `use A\B\C;`, `use A\B\C as D;`, `use A\B\{C, D as E};`, `use function A\f;`: one ImportIR per name. */
const namespaceUse: StmtRule = (node, cx) => {
  const group = node.childForFieldName("body");
  const prefixNode = group ? named(node).find((kid) => kid.type === "namespace_name") : undefined;
  const prefix = prefixNode ? cx.text(prefixNode).replace(/^\\/, "").split("\\").filter(Boolean) : [];
  const clauses = group ? named(group).filter((kid) => kid.type === "namespace_use_clause") : named(node).filter((kid) => kid.type === "namespace_use_clause");
  for (const clause of clauses) {
    const alias = clause.childForFieldName("alias");
    const target = named(clause).find((kid) => (kid.type === "name" || kid.type === "qualified_name") && !same(kid, alias));
    if (!target) continue;
    const parts = [...prefix, ...cx.text(target).replace(/^\\/, "").split("\\").filter(Boolean)];
    const imported = parts[parts.length - 1];
    if (!imported) continue;
    const from = parts.length > 1 ? parts.slice(0, -1).join("/") : imported;
    cx.addImport({ local: alias ? cx.text(alias) : imported, from, imported });
  }
};

function basesOf(node: Node, cx: LowerCx): string[] {
  const out: string[] = [];
  for (const kid of named(node)) {
    if (kid.type !== "base_clause" && kid.type !== "class_interface_clause") continue;
    for (const name of named(kid)) out.push(cx.text(name).replace(/^\\/, ""));
  }
  // `use SomeTrait;` in the body: the trait's methods are the class's own, found like a base's.
  for (const item of named(node.childForFieldName("body"))) {
    if (item.type !== "use_declaration") continue;
    for (const name of named(item)) if (name.type === "name" || name.type === "qualified_name") out.push(cx.text(name).replace(/^\\/, ""));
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
    if (type) field.type = phpType(cx.text(type));
    if (value) field.value = value;
    cx.field(name, field);
  }
};

const PARAMETERS = new Set(["simple_parameter", "variadic_parameter", "property_promotion_parameter"]);

function paramsOf(list: Node | null, cx: LowerCx): ParamIR[] {
  const params: ParamIR[] = [];
  for (const child of named(list)) {
    if (!PARAMETERS.has(child.type)) continue;
    const name = variableName(child.childForFieldName("name"), cx) ?? `_${params.length}`;
    const param: ParamIR = { name, index: params.length, variadic: child.type === "variadic_parameter", keyword: false };
    const type = child.childForFieldName("type");
    if (type) param.type = phpType(cx.text(type));
    const value = child.childForFieldName("default_value");
    if (value) param.default = cx.expr(value);
    params.push(param);
  }
  return params;
}

function promotedOf(list: Node | null): Node[] {
  return named(list).filter((child) => child.type === "property_promotion_parameter");
}

const methodDeclaration: StmtRule = (node, cx) => {
  const name = node.childForFieldName("name");
  if (!name) return;
  const parameters = node.childForFieldName("parameters");
  const modifiers = named(node).map((kid) => cx.text(kid));
  const promoted = promotedOf(parameters);
  // A promoted parameter is a field of the class, typed as declared.
  for (const param of promoted) {
    const field = variableName(param.childForFieldName("name"), cx);
    const type = param.childForFieldName("type");
    if (field) cx.field(field, type ? { type: phpType(cx.text(type)) } : {});
  }
  const body = node.childForFieldName("body");
  cx.defineFunction({
    name: cx.text(name),
    node,
    params: paramsOf(parameters, cx),
    visibility: modifiers.includes("private") || modifiers.includes("protected") ? "private" : "public",
    isStatic: named(node).some((kid) => kid.type === "static_modifier"),
    annotations: attributesOf(node, cx),
    // With promoted parameters the walk starts at the parameter list (formalParameters below), which
    // assigns them to self and then walks the body.
    body: promoted.length > 0 && parameters ? parameters : body,
  });
};

/** The parameter list of a constructor with promoted parameters, walked as its body's first statement. */
const formalParameters: StmtRule = (node, cx) => {
  if (!cx.inFunction) return;
  for (const param of promotedOf(node)) {
    const name = variableName(param.childForFieldName("name"), cx);
    if (!name) continue;
    const at = cx.at(param);
    cx.assign({ k: "field", obj: { k: "var", name: "self", at }, name, at }, cx.ident(name, param), param);
  }
  const owner = node.parent;
  const body = owner?.childForFieldName("body");
  if (body) cx.visit(body);
};

// ---- statements ----

/** The Expr an assignment writes to, as cx.assign takes it; undefined when it is not a name or a member. */
function writeTarget(left: Node, cx: LowerCx): { target: Expr | string; append?: boolean } | undefined {
  if (left.type === "variable_name") {
    const name = variableName(left, cx);
    return name === undefined ? undefined : { target: name === "this" ? "self" : name };
  }
  if (left.type === "member_access_expression" || left.type === "scoped_property_access_expression") return { target: cx.expr(left) };
  if (left.type === "subscript_expression") {
    const kids = named(left);
    const base = kids[0];
    const index = kids[1];
    if (!base) return undefined;
    const baseTarget = writeTarget(base, cx);
    if (!baseTarget) return undefined;
    const baseText = typeof baseTarget.target === "string" ? baseTarget.target : targetName(baseTarget.target);
    if (baseText === undefined) return undefined;
    if (!index) return { target: baseText, append: true };
    const key = indexKey(index, cx);
    if (key !== undefined) return { target: `${baseText}.${key}` };
    cx.expr(index);
    return { target: `${baseText}[]` };
  }
  return undefined;
}

function targetName(expr: Expr): string | undefined {
  const parts: string[] = [];
  let at: Expr = expr;
  while (at.k === "field") {
    parts.unshift(at.name);
    at = at.obj;
  }
  if (at.k !== "var" && at.k !== "param") return undefined;
  parts.unshift(at.name);
  return parts.join(".");
}

/** The key of `$a['k']` or `$a[0]`, else undefined. */
function indexKey(index: Node, cx: LowerCx): string | undefined {
  if (index.type === "integer") return cx.text(index);
  // [CURLOPT_URL => $u], $options[CURLOPT_POST] = 1: a cURL option is keyed by its name (curlOption).
  if (index.type === "name" && CURL_OPTION.test(index.text)) return index.text;
  return plainString(index, cx);
}

/** Lowers `left = right` (or `.=`, `??=`) and records it; returns the value of the whole expression. */
function lowerAssignment(node: Node, cx: LowerCx): Expr {
  const left = node.childForFieldName("left");
  const right = node.childForFieldName("right");
  const value = cx.expr(right);
  if (!left) return value;
  const operator = node.type === "augmented_assignment_expression" ? cx.text(node.childForFieldName("operator") ?? node) : "=";
  if (left.type === "list_literal" || left.type === "array_creation_expression") {
    destructure(left, value, node, cx);
    return value;
  }
  const written = writeTarget(left, cx);
  if (!written) return value;
  if (operator === "=") {
    storedParamType(written.target, value, node, cx);
    if (written.append) cx.assign(written.target, { k: "arr", items: [value] }, node, { append: true });
    else cx.assign(written.target, value, node);
    // $options[CURLOPT_POST] = 1: the method that option implies, on the same array.
    const option = typeof written.target === "string" ? /^(.+)\.(CURLOPT_[A-Z0-9_]+)$/.exec(written.target) : null;
    if (option) curlMethod(option[1]!, option[2]!, value, node, cx);
  } else if (operator === ".=") {
    cx.assign(written.target, value, node, { append: true });
  } else if (operator === "??=") {
    cx.assign(written.target, { k: "cond", branches: [cx.expr(left), value], short: "nullish" }, node);
  }
  return value;
}

const FUNCTIONS = new Set(["method_declaration", "function_definition", "anonymous_function", "arrow_function"]);
const PRIMITIVE = /^\??(string|int|float|bool|array|mixed|callable|iterable|object|null|void|false|true|self|static)$/i;

/**
 * `$this->config = $config ?: Configuration::getDefaultConfiguration()` in a method whose parameter is
 * declared `?Configuration $config`: the field holds that type (ClassIR.fields type), as a typed property
 * would say. Only a parameter's declared class type, never a name.
 */
function storedParamType(target: Expr | string, value: Expr, node: Node, cx: LowerCx): void {
  if (typeof target === "string" || target.k !== "field" || target.obj.k !== "var" || target.obj.name !== "self") return;
  const params = value.k === "param" ? [value] : value.k === "cond" ? value.branches.filter((branch): branch is Extract<Expr, { k: "param" }> => branch.k === "param") : [];
  if (params.length === 0) return;
  let fn: Node | null = node.parent;
  while (fn && !FUNCTIONS.has(fn.type)) fn = fn.parent;
  const list = fn?.childForFieldName("parameters");
  for (const param of params) {
    const declared = named(list).find((item) => PARAMETERS.has(item.type) && variableName(item.childForFieldName("name"), cx) === param.name);
    const type = declared?.childForFieldName("type");
    const text = type ? phpType(cx.text(type)) : undefined;
    if (text && !PRIMITIVE.test(text) && !text.includes("|")) {
      cx.field(target.name, { type: text });
      return;
    }
  }
}

/** `[$a, $b] = f()`, `list('x' => $x) = $row`: each name is the element at its position or key. */
function destructure(pattern: Node, value: Expr, node: Node, cx: LowerCx): void {
  let position = 0;
  for (const item of named(pattern)) {
    const parts = item.type === "array_element_initializer" ? named(item) : [item];
    const keyNode = parts.length === 2 ? parts[0]! : undefined;
    const target = parts.length === 2 ? parts[1]! : parts[0];
    const key = keyNode ? indexKey(keyNode, cx) : String(position);
    position += 1;
    if (!target || key === undefined) continue;
    const written = writeTarget(target, cx);
    if (written) cx.assign(written.target, { k: "field", obj: value, name: key, at: cx.at(target) }, node);
  }
}

const expressionStatement: StmtRule = (node, cx) => {
  const expression = named(node)[0];
  if (expression) cx.expr(expression);
};

const returnStatement: StmtRule = (node, cx) => {
  const value = named(node)[0];
  if (value) cx.ret(cx.expr(value));
};

/** echo, unset, print: no value, only the calls inside. */
const expressionsOnly: StmtRule = (node, cx) => {
  for (const kid of named(node)) cx.expr(kid);
};

/** `static $cache = [];` in a function. */
const staticDeclaration: StmtRule = (node, cx) => {
  for (const item of named(node).filter((kid) => kid.type === "static_variable_declaration")) {
    const name = variableName(item.childForFieldName("name"), cx);
    const value = item.childForFieldName("value");
    if (name && value) cx.assign(name, cx.expr(value), item);
  }
};

const nothing: StmtRule = () => {};

// ---- control flow ----

const STRING_TYPES = new Set(["string", "encapsed_string"]);
const EQUALS = new Set(["==", "==="]);
const NOT_EQUALS = new Set(["!=", "!==", "<>"]);

/** `$m == 'GET'` or `'GET' === $m`: the compared variable and the literal, else undefined. */
function equality(node: Node): { subject: Node; literal: Node; equal: boolean } | undefined {
  if (node.type !== "binary_expression") return undefined;
  const operator = node.childForFieldName("operator")?.text ?? "";
  if (!EQUALS.has(operator) && !NOT_EQUALS.has(operator)) return undefined;
  let left = node.childForFieldName("left");
  let right = node.childForFieldName("right");
  if (!left || !right) return undefined;
  if (STRING_TYPES.has(left.type) && !STRING_TYPES.has(right.type)) [left, right] = [right, left];
  if (!STRING_TYPES.has(right.type) || left.type !== "variable_name") return undefined;
  return { subject: left, literal: right, equal: EQUALS.has(operator) };
}

/** The operands of a chain of one logical operator (`a || b || c`), parentheses dropped. */
function chainOf(node: Node, operators: ReadonlySet<string>): Node[] {
  const out: Node[] = [];
  const stack = [node];
  while (stack.length > 0) {
    let at = stack.pop()!;
    while (at.type === "parenthesized_expression" && named(at).length === 1) at = named(at)[0]!;
    const operator = at.type === "binary_expression" ? (at.childForFieldName("operator")?.text ?? "").toLowerCase() : "";
    if (operators.has(operator)) {
      const left = at.childForFieldName("left");
      const right = at.childForFieldName("right");
      if (right) stack.push(right);
      if (left) stack.push(left);
    } else {
      out.push(at);
    }
  }
  return out;
}

const AND = new Set(["&&", "and"]);
const OR = new Set(["||", "or"]);

/** True when the whole condition is one comparison (or an `&&` chain of them), so its negation is sound too. */
function wholeGuard(node: Node): boolean {
  return chainOf(node, AND).every((side) => phpGuardParts(side).kind === "compare" || notOf(side) !== undefined);
}

/** `!$verb`: the variable, else undefined. */
function notOf(node: Node): Node | undefined {
  if (node.type !== "unary_op_expression" || !node.text.trimStart().startsWith("!")) return undefined;
  const operand = named(node)[0];
  return operand?.type === "variable_name" ? operand : undefined;
}

/** The guards of a condition: guardsOf's comparisons, and `!$x` as $x in ("", "0") (a string the caller passes is falsy only so). */
function conditionGuards(condition: Node, cx: LowerCx): CallGuard[] | undefined {
  const own = guardsOf(condition, cx, phpGuardParts) ?? [];
  for (const side of chainOf(condition, AND)) {
    const subject = notOf(side);
    if (subject) own.push({ test: cx.expr(subject), eq: ["", "0"] });
  }
  return own.length > 0 ? own : undefined;
}

/**
 * kit.ts armGuards, except that an earlier arm's condition is negated for the later arms only when its guard
 * is the whole condition: `if ($data && $verb == "GET")` guards its own arm by $verb == "GET", but its else
 * arm runs for a GET without data too. (Change request: a `whole` predicate on kit.ts armGuards.)
 */
function phpArmGuards(conditions: ReadonlyArray<Node | null>, cx: LowerCx): CallGuard[][] {
  const earlier: CallGuard[] = [];
  return conditions.map((condition) => {
    const own = condition ? conditionGuards(condition, cx) : undefined;
    const arm = [...earlier, ...(own ?? [])];
    if (condition && own && own.length === 1 && wholeGuard(condition)) earlier.push({ ...own[0]!, ...(own[0]!.negate ? { negate: undefined } : { negate: true }) });
    return arm.map((guard) => (guard.negate ? guard : { test: guard.test, eq: guard.eq }));
  });
}

/**
 * A PHP condition split for kit.ts guardsOf: `$m == 'GET'`, `$m !== "POST"`, `$m == 'A' || $m == 'B'`,
 * `in_array($m, ['GET', 'HEAD'])`, an `&&` chain (its other operands guard nothing), parentheses.
 */
function phpGuardParts(node: Node): GuardParts {
  if (node.type === "parenthesized_expression") {
    const inner = named(node);
    return inner.length === 1 ? phpGuardParts(inner[0]!) : { kind: "other" };
  }
  if (node.type === "function_call_expression" && node.childForFieldName("function")?.text.replace(/^\\/, "") === "in_array") {
    const args = named(node.childForFieldName("arguments")).map((arg) => (arg.type === "argument" ? named(arg)[0] : arg));
    const subject = args[0];
    const list = args[1];
    if (subject?.type !== "variable_name" || list?.type !== "array_creation_expression" || args.length > 3) return { kind: "other" };
    const literals = named(list).map((item) => (item.type === "array_element_initializer" && named(item).length === 1 ? named(item)[0] : undefined));
    if (literals.length === 0 || literals.some((literal) => !literal || !STRING_TYPES.has(literal.type))) return { kind: "other" };
    return { kind: "compare", op: "in", subject, literals: literals as Node[] };
  }
  if (node.type !== "binary_expression") return { kind: "other" };
  const operator = (node.childForFieldName("operator")?.text ?? "").toLowerCase();
  if (AND.has(operator)) return { kind: "and", sides: chainOf(node, AND) };
  if (OR.has(operator)) {
    // `$m == 'POST' || $m == 'PUT'`: one subject in a list of literals.
    const sides = chainOf(node, OR).map(equality);
    const first = sides[0];
    if (!first || sides.some((side) => !side || !side.equal || side.subject.text !== first.subject.text)) return { kind: "other" };
    return { kind: "compare", op: "in", subject: first.subject, literals: sides.map((side) => side!.literal) };
  }
  const compared = equality(node);
  return compared ? { kind: "compare", op: compared.equal ? "==" : "!=", subject: compared.subject, literals: [compared.literal] } : { kind: "other" };
}

const ifStatement: StmtRule = (node, cx) => {
  const branch = cx.conditional();
  const alternatives = node.childrenForFieldName("alternative");
  const conditions: Array<Node | null> = [node.childForFieldName("condition")];
  for (const alternative of alternatives) conditions.push(alternative.type === "else_if_clause" ? alternative.childForFieldName("condition") : null);
  const guards = phpArmGuards(conditions, cx);
  cx.expr(node.childForFieldName("condition"));
  cx.visit(node.childForFieldName("body"), { arm: { branch, arm: 0 }, guards: guards[0] ?? [] });
  alternatives.forEach((alternative, index) => {
    if (alternative.type === "else_if_clause") cx.expr(alternative.childForFieldName("condition"));
    cx.visit(alternative.childForFieldName("body"), { arm: { branch, arm: index + 1 }, guards: guards[index + 1] ?? [] });
  });
};

const ENDS_ARM = new Set(["break_statement", "return_statement", "continue_statement"]);

/** True when a case body cannot fall into the next case: it ends with break, return, continue or a throw. */
function endsArm(statements: readonly Node[]): boolean {
  const last = statements[statements.length - 1];
  if (!last) return false;
  if (ENDS_ARM.has(last.type)) return true;
  return last.type === "expression_statement" && named(last)[0]?.type === "throw_expression";
}

/**
 * switch: one conditional, one arm per case body. Empty cases that fall into the next one share its arm
 * (`case 400: case 403: ...`). Arms are guarded by their string literals only when no case body falls
 * through into another; default is guarded by none of the literals.
 */
const switchStatement: StmtRule = (node, cx) => {
  const condition = node.childForFieldName("condition");
  const subjectNode = condition?.type === "parenthesized_expression" ? named(condition)[0] : condition;
  cx.expr(condition);
  const body = node.childForFieldName("body");
  const clauses = named(body).filter((kid) => kid.type === "case_statement" || kid.type === "default_statement");
  const arms: Array<{ values: Node[]; isDefault: boolean; statements: Node[] }> = [];
  let carry: { values: Node[]; isDefault: boolean } = { values: [], isDefault: false };
  for (const clause of clauses) {
    const value = clause.childForFieldName("value");
    if (value) {
      carry.values.push(value);
      cx.expr(value);
    } else {
      carry.isDefault = true;
    }
    const statements = named(clause).filter((kid) => !same(kid, value));
    if (statements.length === 0) continue;
    arms.push({ ...carry, statements });
    carry = { values: [], isDefault: false };
  }
  const branch = cx.conditional();
  const closed = arms.every((arm, index) => index === arms.length - 1 || endsArm(arm.statements));
  const literal = (arm: { values: Node[] }) => arm.values.length > 0 && arm.values.every((value) => STRING_TYPES.has(value.type));
  const guardable = closed && subjectNode?.type === "variable_name" && arms.every((arm) => arm.isDefault || literal(arm));
  const allLiterals = arms.flatMap((arm) => (arm.isDefault ? [] : arm.values));
  arms.forEach((arm, index) => {
    let guards: ReturnType<typeof guardsOf> = [];
    if (guardable && subjectNode) {
      const parts = (literals: Node[], op: "in" | "not in") => (): GuardParts => ({ kind: "compare", op, subject: subjectNode, literals });
      if (!arm.isDefault) guards = guardsOf(node, cx, parts(arm.values, "in")) ?? [];
      else if (arm.values.length === 0 && allLiterals.length > 0) guards = guardsOf(node, cx, parts(allLiterals, "not in")) ?? [];
    }
    cx.visit(arm.statements, { arm: { branch, arm: index }, guards });
  });
};

/** `$path .= '/' . $s` or `$path = $path . '/' . $s` in a foreach body: one loopJoin assignment. */
function loopJoin(statement: Node, loopVar: string, over: Expr, cx: LowerCx): boolean {
  if (statement.type !== "expression_statement") return false;
  const assignment = named(statement)[0];
  if (!assignment) return false;
  const left = assignment.childForFieldName("left");
  const right = assignment.childForFieldName("right");
  if (left?.type !== "variable_name" || !right) return false;
  const name = variableName(left, cx);
  if (!name || name === loopVar) return false;
  let appended: Expr | undefined;
  if (assignment.type === "augmented_assignment_expression" && cx.text(assignment.childForFieldName("operator") ?? assignment) === ".=") {
    appended = cx.expr(right);
  } else if (assignment.type === "assignment_expression" && right.type === "binary_expression") {
    const head = leftmostDot(right, cx);
    if (same(head, right) || head.type !== "variable_name" || variableName(head, cx) !== name) return false;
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

/** The leftmost operand of a `.` chain. kit.ts leftmostAdd walks `+`; PHP joins with `.`. */
function leftmostDot(node: Node, cx: LowerCx): Node {
  let current = node;
  while (current.type === "binary_expression" && cx.text(current.childForFieldName("operator") ?? current) === ".") {
    const left = current.childForFieldName("left");
    if (!left) break;
    current = left;
  }
  return current;
}

function statementsOf(body: Node | null): Node[] {
  if (!body) return [];
  return body.type === "compound_statement" || body.type === "colon_block" ? named(body) : [body];
}

const foreachStatement: StmtRule = (node, cx) => {
  const body = node.childForFieldName("body");
  const parts = named(node).filter((kid) => !same(kid, body));
  const collection = parts[0];
  const binding = parts[1];
  const over = cx.expr(collection);
  // `foreach ($xs as $k => $v)`: the value variable; `as &$v` by reference reads the same.
  const valueNode = binding?.type === "pair" ? named(binding)[1] : binding;
  const plain = valueNode?.type === "by_ref" ? named(valueNode)[0] : valueNode;
  const loopVar = plain?.type === "variable_name" ? variableName(plain, cx) : undefined;
  if (loopVar) cx.assign(loopVar, { k: "field", obj: over, name: "[]", at: cx.at(plain!) }, plain!);
  const rest: Node[] = [];
  for (const statement of statementsOf(body)) if (!loopVar || !loopJoin(statement, loopVar, over, cx)) rest.push(statement);
  cx.visit(rest, { branch: true });
};

const forStatement: StmtRule = (node, cx) => {
  for (const field of ["initialize", "condition"]) for (const part of node.childrenForFieldName(field)) cx.expr(part);
  const update = node.childrenForFieldName("update");
  const body = node.childForFieldName("body");
  cx.visit([...statementsOf(body)], { branch: true });
  for (const part of update) cx.expr(part);
};

const whileStatement: StmtRule = (node, cx) => {
  cx.expr(node.childForFieldName("condition"));
  cx.visit(node.childForFieldName("body"), { branch: true });
};

const tryStatement: StmtRule = (node, cx) => {
  // The catch clauses are the arms of one conditional: one of them runs, or none. finally always runs.
  const branch = cx.conditional();
  let arm = 0;
  for (const child of named(node)) {
    if (child.type === "compound_statement") cx.visit(child);
    else if (child.type === "catch_clause") cx.visit(child.childForFieldName("body"), { arm: { branch, arm: arm++ } });
    else if (child.type === "finally_clause") cx.visit(child.childForFieldName("body"));
  }
};

// ---- expressions ----

function argNodes(list: Node | null | undefined): Array<{ name?: string; node: Node | null; spread?: boolean }> {
  return named(list).map((arg) => {
    if (arg.type === "variadic_placeholder") return { node: null };
    if (arg.type !== "argument") return { node: arg };
    const label = arg.childForFieldName("name");
    const value = named(arg).find((kid) => !same(kid, label)) ?? null;
    const spread = isSpreadArgument(arg);
    return label ? { name: label.text, node: value } : spread ? { node: value, spread } : { node: value };
  });
}

/** `f(...$args)`: the argument node starts with the spread operator. */
function isSpreadArgument(arg: Node): boolean {
  return arg.text.trimStart().startsWith("...");
}

function argsOf(plan: ReadonlyArray<{ name?: string; spread?: boolean }>, values: readonly Expr[]): Arg[] {
  return plan.map((arg, index) => (arg.name !== undefined ? { name: arg.name, value: values[index]! } : arg.spread ? { value: values[index]!, spread: true } : { value: values[index]! }));
}

/** The method or property name of a member node; a dynamic name (`$obj->$m`) is undefined. */
function memberName(node: Node, cx: LowerCx): string | undefined {
  const name = node.childForFieldName("name");
  if (!name) return undefined;
  if (name.type === "name") return cx.text(name);
  if (name.type === "variable_name" && node.type.startsWith("scoped_")) return variableName(name, cx);
  return undefined;
}

/** $obj->name(...), Cls::name(...): the receiver node and the method name. */
const memberCall: ExprRule = {
  kids: (node) => [node.childForFieldName("object") ?? node.childForFieldName("scope"), ...argNodes(node.childForFieldName("arguments")).map((arg) => arg.node)],
  build(node, kids, cx) {
    const at = cx.at(node);
    const name = memberName(node, cx);
    if (name === undefined) return cx.unknown(node, "dynamic method");
    return { k: "call", callee: { k: "field", obj: kids[0]!, name, at }, args: argsOf(argNodes(node.childForFieldName("arguments")), kids.slice(1)), at };
  },
};

/** The text of a literal or a `.` chain of literals ('{' . 'key_id' . '}'), else undefined. */
function literalText(expr: Expr): string | undefined {
  if (expr.k === "lit") return expr.v;
  if (expr.k !== "concat") return undefined;
  let text = "";
  for (const part of expr.parts) {
    const piece = literalText(part);
    if (piece === undefined) return undefined;
    text += piece;
  }
  return text;
}

/** A replacement whose value the evaluator holds as one text or one hole: a literal, a parameter, a local. */
const PLAIN_VALUES = new Set<Expr["k"]>(["lit", "num", "param", "var", "field"]);

/**
 * str_replace($search, $replace, $subject) as subject.replace(search, replace), one per pair of an array
 * search. A placeholder (`{key_id}`) filled with a computed value (ObjectSerializer::toPathValue($keyId),
 * rawurlencode($id)) is kept as the placeholder: the path template already names the hole, and the
 * computed value's branches (a bool's 'true' and 'false') are no path of their own.
 */
function replaceChain(subject: Expr, pairs: ReadonlyArray<[Expr, Expr]>, cx: LowerCx, node: Node): Expr {
  let out = subject;
  const at = cx.at(node);
  for (const [search, replacement] of pairs) {
    const text = literalText(search);
    if (text !== undefined && /^\{[^{}]+\}$/.test(text) && !PLAIN_VALUES.has(replacement.k)) continue;
    out = cx.quiet({ k: "call", callee: { k: "field", obj: out, name: "replace", at }, args: [{ value: text !== undefined ? { k: "lit", v: text, at } : search }, { value: replacement }], at });
  }
  return out;
}

function arrayItems(expr: Expr): Expr[] | undefined {
  if (expr.k === "arr") return expr.items;
  return undefined;
}

/** The pure string functions read as the evaluator's own forms: sprintf, vsprintf, str_replace, strtr. */
function stringFunction(name: string, node: Node, args: Arg[], cx: LowerCx): Expr | undefined {
  const plain = args.every((arg) => arg.name === undefined && !arg.spread);
  if (!plain) return undefined;
  const values = args.map((arg) => arg.value);
  switch (name) {
    case "sprintf":
      return values[0] ? { k: "fmt", style: "printf", template: values[0], args: args.slice(1) } : undefined;
    case "vsprintf": {
      const items = values[1] ? arrayItems(values[1]) : undefined;
      return values[0] && items ? { k: "fmt", style: "printf", template: values[0], args: items.map((value) => ({ value })) } : undefined;
    }
    case "str_replace": {
      if (values.length < 3) return undefined;
      const [search, replacement, subject] = values as [Expr, Expr, Expr];
      const searches = arrayItems(search);
      if (!searches) return replaceChain(subject, [[search, replacement]], cx, node);
      const replacements = arrayItems(replacement);
      if (replacements && replacements.length !== searches.length) return undefined;
      return replaceChain(subject, searches.map((item, index): [Expr, Expr] => [item, replacements ? replacements[index]! : replacement]), cx, node);
    }
    case "strtr": {
      if (values.length !== 2 || values[1]!.k !== "obj" || values[1]!.spreads.length > 0) return undefined;
      const table = values[1] as Extract<Expr, { k: "obj" }>;
      return replaceChain(values[0]!, table.entries.map((entry): [Expr, Expr] => [{ k: "lit", v: entry.key, at: cx.at(node) }, entry.value]), cx, node);
    }
    default:
      return undefined;
  }
}

// ---- cURL ----

/** The options that name a method, and the method they set when their value is true. */
const CURL_METHOD_FLAGS: Readonly<Record<string, string>> = { CURLOPT_POST: "POST", CURLOPT_PUT: "PUT", CURLOPT_NOBODY: "HEAD", CURLOPT_HTTPGET: "GET" };
const CURL_KEYS = new Set(["CURLOPT_URL", "CURLOPT_CUSTOMREQUEST", "CURLOPT_POSTFIELDS"]);

const CURL_OPTION = /^CURLOPT_[A-Z0-9_]+$/;
const METHOD_OPTION = /\bCURLOPT_(CUSTOMREQUEST|POST|PUT|NOBODY|HTTPGET)\b/;

/** True when a statement next to `statement` (its block) names CURLOPT_CUSTOMREQUEST: there a method flag loses to it. */
function blockSetsCustom(statement: Node | null): boolean {
  return named(statement?.parent).some((sibling) => !same(sibling, statement) && /\bCURLOPT_CUSTOMREQUEST\b/.test(sibling.text));
}

/** True when the function around `node` names a method option anywhere (curl_setopt, an options array). */
function functionSetsMethod(node: Node): boolean {
  let fn: Node | null = node.parent;
  while (fn && !FUNCTIONS.has(fn.type) && fn.type !== "program") fn = fn.parent;
  return fn ? METHOD_OPTION.test(fn.text) : false;
}

function truthy(value: Expr): boolean {
  return (value.k === "bool" && value.v) || (value.k === "num" && value.v !== 0);
}

/**
 * The method an option implies, written as the handle's (or options array's) CURLOPT_CUSTOMREQUEST: a true
 * CURLOPT_POST, CURLOPT_PUT, CURLOPT_NOBODY or CURLOPT_HTTPGET unless its block sets CURLOPT_CUSTOMREQUEST
 * (which wins in libcurl), and CURLOPT_POSTFIELDS (libcurl sends POST with a body) when the function names
 * no method option at all.
 */
function curlMethod(holder: string, option: string, value: Expr, node: Node, cx: LowerCx): void {
  const at = cx.at(node);
  const flag = CURL_METHOD_FLAGS[option];
  if (flag !== undefined && truthy(value) && !blockSetsCustom(statementOf(node))) cx.assign(`${holder}.CURLOPT_CUSTOMREQUEST`, { k: "lit", v: flag, at }, node);
  if (option === "CURLOPT_POSTFIELDS" && !functionSetsMethod(node)) cx.assign(`${holder}.CURLOPT_CUSTOMREQUEST`, { k: "lit", v: "POST", at }, node);
}

/** One option of a cURL handle as an assignment to the handle's key (the convention in the header). */
function curlOption(holder: string, option: string, value: Expr, cx: LowerCx, node: Node): void {
  if (CURL_KEYS.has(option)) cx.assign(`${holder}.${option}`, value, node);
  curlMethod(holder, option, value, node, cx);
}

/** The expression statement or other statement a call sits in. */
function statementOf(node: Node): Node | null {
  let at: Node | null = node.parent;
  while (at && at.type !== "expression_statement" && !at.type.endsWith("_statement")) at = at.parent;
  return at;
}

/**
 * curl_setopt($ch, OPT, v) and curl_setopt_array($ch, [OPT => v]): assignments, no call. curl_setopt_array with
 * an options variable is ch = { ...ch, ...$options } (its keys and the method its options imply were written
 * when the array was built). Undefined for any other function.
 */
function curlSetopt(name: string, node: Node, args: ReturnType<typeof argNodes>, values: readonly Expr[], cx: LowerCx): Expr | undefined {
  const handleNode = args[0]?.node;
  const handle = handleNode?.type === "variable_name" ? variableName(handleNode, cx) : undefined;
  if (handle === undefined || !handleNode) return undefined;
  if (name === "curl_setopt" && args.length >= 3 && args[1]?.node) {
    curlOption(handle, args[1].node.text.replace(/^\\/, ""), values[2]!, cx, node);
    return { k: "bool", v: true };
  }
  if (name === "curl_setopt_array" && args[1]?.node && values[1]) {
    const at = cx.at(node);
    cx.assign(handle, { k: "obj", entries: [], spreads: [{ k: "var", name: handle, at }, values[1]] }, node);
    return { k: "bool", v: true };
  }
  return undefined;
}

/** cURL functions that read or free a handle and never send: lowered as values, not calls. */
const CURL_HANDLE_QUERIES = new Set(["curl_close", "curl_error", "curl_errno", "curl_getinfo", "curl_reset", "curl_strerror", "curl_version", "curl_copy_handle"]);

/**
 * curl_init($url) is a new handle: an object holding CURLOPT_URL (closed, so an option set in one arm of a
 * switch is that option in that arm only). The handle queries are no call. Undefined for any other function.
 */
function curlHandle(name: string, node: Node, args: readonly Arg[], cx: LowerCx): Expr | undefined {
  if (name === "curl_init") {
    const first = args[0];
    // No CURLOPT_CUSTOMREQUEST: the curl_exec row's default (GET) applies where no option sets one. Not GET
    // here: the evaluator joins an option set in an arm with the value before the conditional even when the
    // arm's guard holds (change request), which would read GET next to the arm's own method.
    return { k: "obj", entries: first && !first.spread && first.name === undefined ? [{ key: "CURLOPT_URL", value: first.value }] : [], spreads: [] };
  }
  return CURL_HANDLE_QUERIES.has(name) ? cx.unknown(node, "cURL handle query") : undefined;
}

const functionCall: ExprRule = {
  kids: (node) => {
    const callee = node.childForFieldName("function");
    const args = argNodes(node.childForFieldName("arguments")).map((arg) => arg.node);
    // `$fn(...)`: the callee is a value too.
    return callee && callee.type !== "name" && callee.type !== "qualified_name" ? [...args, callee] : args;
  },
  build(node, kids, cx) {
    const at = cx.at(node);
    const callee = node.childForFieldName("function");
    const plan = argNodes(node.childForFieldName("arguments"));
    const values = kids.slice(0, plan.length);
    const args = argsOf(plan, values);
    const name = nameText(callee, cx);
    if (name !== undefined) {
      const simple = lastSegment(name);
      const folded = stringFunction(simple, node, args, cx) ?? curlSetopt(simple, node, plan, values, cx) ?? curlHandle(simple, node, args, cx);
      if (folded) return folded;
      // define('NAME', value) at the top of a file: a module constant.
      if (simple === "define" && !cx.inFunction && plan[0]?.node && values[1]) {
        const constant = plainString(plan[0].node, cx);
        if (constant !== undefined) cx.assign(constant, values[1], node);
      }
      return { k: "call", callee: { k: "var", name: simple, at }, args, at };
    }
    return { k: "call", callee: kids[plan.length] ?? cx.unknown(node), args, at };
  },
};

const objectCreation: ExprRule = {
  kids: (node) => argNodes(named(node).find((kid) => kid.type === "arguments") ?? null).map((arg) => arg.node),
  build(node, kids, cx) {
    const type = named(node).find((kid) => kid.type === "name" || kid.type === "qualified_name");
    const plan = argNodes(named(node).find((kid) => kid.type === "arguments") ?? null);
    let typeName = type ? cx.text(type).replace(/^\\/, "") : undefined;
    // new static(...), new self(...): the class being walked.
    if ((typeName === "static" || typeName === "self") && cx.className) typeName = cx.className;
    if (typeName === undefined) return cx.unknown(node, "anonymous or dynamic class");
    return { k: "new", type: typeName, args: argsOf(plan, kids), at: cx.at(node) };
  },
};

const memberAccess: ExprRule = {
  kids: (node) => [node.childForFieldName("object")],
  build: (node, kids, cx) => {
    const name = memberName(node, cx);
    return name === undefined ? cx.unknown(node, "dynamic member") : { k: "field", obj: kids[0]!, name, at: cx.at(node) };
  },
};

/** self::X, static::X, parent::X, Cls::X, Cls::$x, Cls::class. */
const scopedAccess: ExprRule = {
  kids: (node) => [named(node)[0]],
  build(node, kids, cx) {
    const parts = named(node);
    const last = parts[parts.length - 1];
    const name = last ? (variableName(last, cx) ?? cx.text(last)) : "";
    // Foo::class is the class name as a string.
    if (name === "class" && parts[0] && (parts[0].type === "name" || parts[0].type === "qualified_name")) return { k: "lit", v: cx.text(parts[0]).replace(/^\\/, ""), at: cx.at(node) };
    return { k: "field", obj: kids[0]!, name, at: cx.at(node) };
  },
};

const subscript: ExprRule = {
  kids: (node) => named(node).slice(0, 2),
  build(node, kids, cx) {
    const index = named(node)[1];
    const key = index ? indexKey(index, cx) : undefined;
    return key !== undefined ? { k: "field", obj: kids[0]!, name: key, at: cx.at(node) } : cx.unknown(node, "computed index");
  },
};

const relativeScope = leaf((node, _kids, cx) => {
  const word = cx.text(node).toLowerCase();
  return { k: "var", name: word === "parent" ? "super" : "self", at: cx.at(node) };
});

const variable = leaf((node, _kids, cx) => {
  const name = variableName(node, cx) ?? cx.text(node);
  return name === "this" ? { k: "var", name: "self", at: cx.at(node) } : cx.ident(name, node);
});

/** A `name` as a value: a constant (CURLOPT_URL, PHP_EOL) or a class in a scope; true, false and null by any case. */
const bareName = leaf((node, _kids, cx) => {
  const text = cx.text(node);
  const lower = text.toLowerCase();
  if (lower === "true" || lower === "false") return { k: "bool", v: lower === "true" };
  if (lower === "null") return { k: "null" };
  return { k: "var", name: text, at: cx.at(node) };
});

const qualifiedName = leaf((node, _kids, cx) => ({ k: "var", name: lastSegment(cx.text(node)), at: cx.at(node) }));

/** `[...]` and `array(...)`: an arr when every item is positional, else an obj. */
const arrayCreation: ExprRule = {
  kids(node) {
    const out: Array<Node | null> = [];
    for (const item of named(node)) {
      const parts = item.type === "array_element_initializer" ? named(item) : [item];
      out.push(parts[parts.length - 1] ?? null);
    }
    return out;
  },
  build(node, kids, cx) {
    const items = named(node);
    const keyed = items.some((item) => item.type === "array_element_initializer" && named(item).length === 2);
    const spreadOf = (item: Node): boolean => item.type === "array_element_initializer" && named(item).length === 1 && cx.text(item).trimStart().startsWith("...");
    if (!keyed) {
      const out: Expr[] = [];
      const spreads: Expr[] = [];
      items.forEach((item, index) => (spreadOf(item) ? spreads.push(kids[index]!) : out.push(kids[index]!)));
      if (spreads.length === 0) return { k: "arr", items: out };
      return { k: "obj", entries: out.map((value, index) => ({ key: String(index), value })), spreads };
    }
    const entries: Array<{ key: string; value: Expr }> = [];
    const spreads: Expr[] = [];
    let position = 0;
    items.forEach((item, index) => {
      const parts = item.type === "array_element_initializer" ? named(item) : [item];
      if (spreadOf(item)) {
        spreads.push(kids[index]!);
        return;
      }
      if (parts.length === 1) {
        entries.push({ key: String(position++), value: kids[index]! });
        return;
      }
      const key = indexKey(parts[0]!, cx);
      if (key !== undefined) entries.push({ key, value: kids[index]! });
      else spreads.push(cx.unknown(item, "computed key"));
    });
    // [CURLOPT_URL => $u, CURLOPT_POST => 1]: the method the options imply (curlMethod), as an entry.
    const flag = entries.find((entry) => CURL_METHOD_FLAGS[entry.key] !== undefined && truthy(entry.value));
    const keys = new Set(entries.map((entry) => entry.key));
    if (!keys.has("CURLOPT_CUSTOMREQUEST")) {
      if (flag) entries.push({ key: "CURLOPT_CUSTOMREQUEST", value: { k: "lit", v: CURL_METHOD_FLAGS[flag.key]!, at: cx.at(node) } });
      else if (keys.has("CURLOPT_POSTFIELDS") && !functionSetsMethod(node)) entries.push({ key: "CURLOPT_CUSTOMREQUEST", value: { k: "lit", v: "POST", at: cx.at(node) } });
    }
    return { k: "obj", entries, spreads };
  },
};

const assignmentExpression: ExprRule = { build: (node, _kids, cx) => lowerAssignment(node, cx) };

const binaryExpression: ExprRule = {
  kids: (node) => [node.childForFieldName("left"), node.childForFieldName("right")],
  build(node, kids, cx) {
    const operator = cx.text(node.childForFieldName("operator") ?? node);
    if (operator === ".") return joinConcat(kids[0]!, kids[1]!);
    if (operator === "??") return { k: "cond", branches: [kids[0]!, kids[1]!], short: "nullish" };
    return cx.unknown(node);
  },
};

/** `c ? a : b`; `c ?: b` is c when truthy, else b. */
const conditionalExpression: ExprRule = {
  kids: (node) => [node.childForFieldName("condition"), node.childForFieldName("body"), node.childForFieldName("alternative")],
  build(node, kids) {
    if (!node.childForFieldName("body")) return { k: "cond", branches: [kids[0]!, kids[2]!], short: "or" };
    return { k: "cond", branches: [kids[1]!, kids[2]!], test: kids[0]! };
  },
};

/** match ($m) { 'GET' => a, default => b }: one of the arm values. */
const matchExpression: ExprRule = {
  kids(node) {
    const out: Array<Node | null> = [node.childForFieldName("condition")];
    for (const arm of named(node.childForFieldName("body"))) out.push(arm.childForFieldName("return_expression"));
    return out;
  },
  build: (node, kids, cx) => (kids.length > 1 ? { k: "cond", branches: kids.slice(1) } : cx.unknown(node)),
};

const castExpression: ExprRule = {
  kids: (node) => [node.childForFieldName("value")],
  build: (_node, kids) => kids[0]!,
};

const anonymousFunction: ExprRule = {
  build: (node, _kids, cx) => cx.lambda({ node, params: paramsOf(node.childForFieldName("parameters"), cx), body: node.childForFieldName("body") }),
};

const arrowFunction: ExprRule = {
  build: (node, _kids, cx) => cx.lambda({ node, params: paramsOf(node.childForFieldName("parameters"), cx), body: node.childForFieldName("body"), bodyIsExpression: true }),
};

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

const NESTED = new Set(["anonymous_function", "arrow_function", "class_declaration", "function_definition", "method_declaration"]);

/** Every variable a body writes: assignments (also inside list destructuring), foreach and catch variables, static and global declarations. */
function assignedNames(body: Node, cx: LowerCx): Set<string> {
  // A constructor with promoted parameters is walked from its parameter list: its names are the body's.
  const root = body.type === "formal_parameters" ? body.parent?.childForFieldName("body") : body;
  if (!root) return new Set();
  const nameOf = (node: Node | null | undefined): string[] => {
    if (!node) return [];
    if (node.type === "variable_name") {
      const name = variableName(node, cx);
      return name !== undefined && name !== "this" ? [name] : [];
    }
    if (node.type === "subscript_expression") return nameOf(named(node)[0]);
    if (node.type === "list_literal" || node.type === "array_creation_expression") return named(node).flatMap((item) => (item.type === "array_element_initializer" ? nameOf(named(item)[named(item).length - 1]) : nameOf(item)));
    if (node.type === "by_ref") return nameOf(named(node)[0]);
    if (node.type === "pair") return named(node).flatMap(nameOf);
    return [];
  };
  return namesIn(
    root,
    (node) => {
      switch (node.type) {
        case "assignment_expression":
        case "augmented_assignment_expression":
        case "reference_assignment_expression":
          return nameOf(node.childForFieldName("left"));
        case "foreach_statement": {
          const kids = named(node).filter((kid) => !same(kid, node.childForFieldName("body")));
          return nameOf(kids[1]);
        }
        case "catch_clause":
          return nameOf(node.childForFieldName("name"));
        case "static_variable_declaration":
          return nameOf(node.childForFieldName("name"));
        case "global_declaration":
          return named(node).flatMap(nameOf);
        default:
          return [];
      }
    },
    NESTED,
  );
}

export const PHP_MAP: NodeMap = {
  language: "php",
  ignore: new Set(["comment", "php_tag", "text_interpolation", "text"]),
  statements: {
    program,
    namespace_definition: namespaceDefinition,
    namespace_use_declaration: namespaceUse,
    class_declaration: classDeclaration,
    interface_declaration: classDeclaration,
    trait_declaration: classDeclaration,
    enum_declaration: enumDeclaration,
    const_declaration: constDeclaration,
    property_declaration: propertyDeclaration,
    method_declaration: methodDeclaration,
    function_definition: methodDeclaration,
    formal_parameters: formalParameters,
    use_declaration: nothing,
    expression_statement: expressionStatement,
    return_statement: returnStatement,
    if_statement: ifStatement,
    switch_statement: switchStatement,
    foreach_statement: foreachStatement,
    for_statement: forStatement,
    while_statement: whileStatement,
    do_statement: whileStatement,
    try_statement: tryStatement,
    echo_statement: expressionsOnly,
    unset_statement: expressionsOnly,
    function_static_declaration: staticDeclaration,
    global_declaration: nothing,
    declare_statement: nothing,
    attribute_list: nothing,
    break_statement: nothing,
    continue_statement: nothing,
  },
  expressions: {
    variable_name: variable,
    name: bareName,
    qualified_name: qualifiedName,
    relative_scope: relativeScope,
    string: stringRule(SINGLE),
    encapsed_string: DOUBLE_RULE,
    heredoc: heredocRule(DOUBLE_RULE),
    nowdoc: heredocRule(NOWDOC_RULE),
    integer: leaf((node, _kids, cx) => {
      const value = Number(cx.text(node).replace(/_/g, ""));
      return Number.isFinite(value) ? { k: "num", v: value } : cx.unknown(node);
    }),
    float: leaf((node, _kids, cx) => {
      const value = Number(cx.text(node).replace(/_/g, ""));
      return Number.isFinite(value) ? { k: "num", v: value } : cx.unknown(node);
    }),
    boolean: leaf((node, _kids, cx) => ({ k: "bool", v: cx.text(node).toLowerCase() === "true" })),
    null: leaf(() => ({ k: "null" })),
    binary_expression: binaryExpression,
    conditional_expression: conditionalExpression,
    match_expression: matchExpression,
    parenthesized_expression: passThroughRule,
    cast_expression: castExpression,
    error_suppression_expression: passThroughRule,
    clone_expression: passThroughRule,
    assignment_expression: assignmentExpression,
    augmented_assignment_expression: assignmentExpression,
    reference_assignment_expression: assignmentExpression,
    array_creation_expression: arrayCreation,
    subscript_expression: subscript,
    member_call_expression: memberCall,
    nullsafe_member_call_expression: memberCall,
    scoped_call_expression: memberCall,
    function_call_expression: functionCall,
    object_creation_expression: objectCreation,
    member_access_expression: memberAccess,
    nullsafe_member_access_expression: memberAccess,
    class_constant_access_expression: scopedAccess,
    scoped_property_access_expression: scopedAccess,
    anonymous_function: anonymousFunction,
    arrow_function: arrowFunction,
  },
  assignedNames,
};
