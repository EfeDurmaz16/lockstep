// The C# NodeMap for the tree-sitter walker (tree-sitter-c-sharp 0.24.0): using directives (imports,
// `using static` and aliases), namespaces (block and file-scoped), classes (partial classes merged by the
// walker), interfaces (body-less members kept with their attributes, for Refit), structs, records and
// enums, primary constructors, const and static fields, properties with a value or a getter body, instance
// fields, constructors, methods and local functions (block and expression bodies) with their attributes,
// locals, assignments, `+` concatenation and `+=`, regular, verbatim, raw and interpolated strings, calls,
// `new` (an object initializer is named arguments), lambdas, `?:`, `??`, switch expressions, and control
// flow (if/else, switch, try/catch, loops, using and lock blocks) with branch and arm numbers.
//
// Lowering choices:
// - `this` is { k: "var", name: "self" }; a bare name that names a field, property or constant of the
//   class reads as that member, and `_client = client` in a constructor sets the field
//   (NodeMap.memberNames "fields-and-constants"). A primary constructor's parameters are fields of the class
//   (C# captures them for every member); a bare name that names a getter property of the class reads as
//   self.<name> (finish, below).
// - A const or static field or property with a value is a class constant; any other is an instance field.
//   A property with a getter body (`=> expr` or `get { return expr; }`) is a ClassIR getter.
// - An attribute's name drops a trailing "Attribute" ([HttpGetAttribute] and [HttpGet] are one attribute).
// - $"{x:D}" is concat [x]: an interpolation's format and alignment clauses change no path segment.
// - System.Net.Http.HttpMethod.Get and `new HttpMethod("PATCH")` are the verb string ("GET", "PATCH"): the
//   library's API, the way the Go map reads http.MethodGet. RestSharp's Method.Get (and the older Method.GET)
//   is the verb only in a file that has `using RestSharp`, since a package may define its own Method class
//   (EasyPost Method.Get is a package constant and is read through it). `new Uri(s)` with one argument is s.
// - `string.Concat(a, b)` is concat [a, b]; `nameof(x)` is the literal "x"; `(T)x` is x.
// - WebRequest.Create(url) (and HttpWebRequest.Create, CreateHttp) is `new WebRequest(url)`: the factory
//   builds the request object for that URI, and the code sets its Method afterwards.
// - UriBuilder.Uri on a local declared or built as a UriBuilder is its Path (b.Path = "/x"), else the URI
//   it was built from; the declared types come from the function's own declarations.
// - `using X;` is an ImportIR { local: "*", from: "X", imported: "*" } (it binds no name); `using A = X;` binds A.
import type { Node } from "web-tree-sitter";
import type { Arg, ClassIR, Expr, FnIR, ParamIR, ProgramFacts } from "../../facts.js";
import type { ExprRule, LowerCx, NodeMap, StmtRule } from "../treesitter.js";
import {
  annotationOf,
  armGuards,
  firstExpression,
  guardsOf,
  joinConcat,
  leaf,
  loopAppend,
  named,
  namesIn,
  passThroughRule,
  same,
  stringRule,
  stripIndent,
  typeTextOf,
  unescapeString,
  verbatimBody,
  visitFileScoped,
  type GuardParts,
  type StringPlan,
} from "./kit.js";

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

/** A type as the facts record it: generic arguments, nullable marks and a global:: prefix dropped. */
function simpleType(text: string): string {
  return typeTextOf(text)
    .replace(/^global::/, "")
    .replace(/<.*$/s, "")
    .replace(/\?$/, "");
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

// ---- imports ----

/** using System.Net.Http; using static System.Math; using Http = System.Net.Http; global using RestSharp; */
const usingDirective: StmtRule = (node, cx) => {
  const alias = node.childForFieldName("name");
  const target = named(node).find((kid) => !same(kid, alias) && (kid.type === "qualified_name" || kid.type === "identifier" || kid.type === "generic_name" || kid.type === "alias_qualified_name"));
  if (!target) return;
  const from = cx.text(target).replace(/^global::/, "");
  cx.addImport({ local: alias ? cx.text(alias) : "*", from, imported: "*" });
  if (from === "RestSharp" || from.startsWith("RestSharp.")) restSharpFiles(cx).add(cx.file);
};

/** Files with `using RestSharp`: there, Method.Get is RestSharp's verb enum. */
function restSharpFiles(cx: LowerCx): Set<string> {
  let files = cx.shared.get("csharp.restsharp") as Set<string> | undefined;
  if (!files) {
    files = new Set();
    cx.shared.set("csharp.restsharp", files);
  }
  return files;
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
  return named(list)
    .filter((kid) => kid.type !== "argument_list")
    .map((kid) => typeTextOf(cx.text(kid)).replace(/<.*$/s, ""));
}

/** Getter property function ids, by lowering: finish moves their returns into ClassIR.getters. */
function getterIds(shared: Map<string, unknown>): Set<string> {
  let ids = shared.get("csharp.getters") as Set<string> | undefined;
  if (!ids) {
    ids = new Set();
    shared.set("csharp.getters", ids);
  }
  return ids;
}

const typeDeclaration: StmtRule = (node, cx) => {
  const name = node.childForFieldName("name");
  if (!name) return;
  const words = modifiers(node, cx);
  cx.defineClass({ name: cx.text(name), node, bases: basesOf(node, cx), exported: words.includes("public"), body: node.childForFieldName("body"), ...(words.includes("partial") ? { partial: true } : {}) });
};

/**
 * A class or namespace body. In a class with a primary constructor (class C(HttpClient http)) every member
 * sees `http`, so each parameter is first a field of the class, typed.
 */
const declarationList: StmtRule = (node, cx) => {
  const primary = cx.className && !cx.inFunction ? named(node.parent).find((kid) => kid.type === "parameter_list") : undefined;
  for (const param of paramsOf(primary ?? null, cx)) cx.field(param.name, param.type ? { type: simpleType(param.type) } : {});
  cx.visit(named(node));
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

/** The body of a property's getter: `=> expr`, or `get => expr` and `get { ... }` in its accessor list. */
function getterBody(node: Node): { body: Node; expression: boolean } | undefined {
  const value = node.childForFieldName("value");
  if (value?.type === "arrow_expression_clause") {
    const expression = named(value)[0];
    return expression ? { body: expression, expression: true } : undefined;
  }
  for (const accessor of named(node.childForFieldName("accessors"))) {
    if (accessor.type !== "accessor_declaration" || !/^(\[.*\]\s*)?(\w+\s+)*get\b/s.test(accessor.text)) continue;
    const body = accessor.childForFieldName("body");
    if (body?.type === "arrow_expression_clause") {
      const expression = named(body)[0];
      return expression ? { body: expression, expression: true } : undefined;
    }
    if (body) return { body, expression: false };
  }
  return undefined;
}

const propertyDeclaration: StmtRule = (node, cx) => {
  const name = node.childForFieldName("name");
  if (!name) return;
  const words = modifiers(node, cx);
  const getter = getterBody(node);
  if (getter) {
    const id = cx.defineFunction({
      name: cx.text(name),
      node,
      params: [],
      visibility: words.includes("public") || words.includes("internal") ? "public" : "private",
      isStatic: words.includes("static"),
      annotations: attributesOf(node, cx),
      body: getter.body,
      ...(getter.expression ? { bodyIsExpression: true } : {}),
    });
    getterIds(cx.shared).add(id);
    return;
  }
  const valueNode = node.childForFieldName("value");
  memberValue(cx.text(name), valueNode ? cx.expr(valueNode) : undefined, node.childForFieldName("type"), words, node, cx);
};

/**
 * The parameters of a parameter list. `params T[] rest` is variadic; the grammar holds it as loose `type`
 * and `name` fields of the list (no parameter node), after an unnamed `params` token.
 */
function paramsOf(list: Node | null, cx: LowerCx): ParamIR[] {
  const params: ParamIR[] = [];
  if (!list) return params;
  let looseType: string | undefined;
  for (let index = 0; index < list.childCount; index++) {
    const child = list.child(index);
    if (!child) continue;
    if (child.type === "parameter") {
      const name = child.childForFieldName("name");
      const param: ParamIR = { name: name ? cx.text(name) : `_${params.length}`, index: params.length, variadic: false, keyword: false };
      const type = child.childForFieldName("type");
      if (type) param.type = typeTextOf(cx.text(type));
      const value = named(child).find((kid) => !same(kid, name) && !same(kid, type) && kid.type !== "modifier" && kid.type !== "attribute_list");
      if (value) param.default = cx.expr(value);
      params.push(param);
      continue;
    }
    const field = list.fieldNameForChild(index);
    if (field === "type") looseType = typeTextOf(cx.text(child));
    else if (field === "name") {
      params.push({ name: cx.text(child), index: params.length, variadic: true, keyword: false, ...(looseType ? { type: looseType } : {}) });
      looseType = undefined;
    }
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
    before: named(node).filter((kid) => kid.type === "constructor_initializer"),
  });
};

/** `: base(args)` on a constructor is a call of the base constructor; `: this(args)` lowers its arguments only. */
const constructorInitializer: StmtRule = (node, cx) => {
  if (/^:\s*base\b/.test(cx.text(node, 16))) cx.expr(node);
  else for (const arg of argNodes(named(node).find((kid) => kid.type === "argument_list") ?? null)) cx.expr(arg.node);
};

/** base(args) in a constructor initializer: the base class's "<init>" run with the arguments. */
const baseConstructorCall: ExprRule = {
  kids: (node) => argNodes(named(node).find((kid) => kid.type === "argument_list") ?? null).map((arg) => arg.node),
  build: (node, kids, cx) => {
    const at = cx.at(node);
    return { k: "call", callee: { k: "field", obj: { k: "var", name: "super", at }, name: "<init>", at }, args: argsOf(argNodes(named(node).find((kid) => kid.type === "argument_list") ?? null), kids), at };
  },
};

/** A local function: a function of its own, private to the method that holds it. */
const localFunction: StmtRule = (node, cx) => {
  const name = node.childForFieldName("name");
  if (!name) return;
  const body = node.childForFieldName("body");
  const arrow = body?.type === "arrow_expression_clause";
  cx.defineFunction({
    name: cx.text(name),
    node,
    params: paramsOf(node.childForFieldName("parameters"), cx),
    visibility: "private",
    isStatic: modifiers(node, cx).includes("static"),
    isAsync: modifiers(node, cx).includes("async"),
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
  else if (operator === "??=") cx.assign(left, { k: "cond", branches: [left, right], short: "nullish" }, expression);
}

function declare(declaration: Node | null | undefined, cx: LowerCx): void {
  for (const declarator of named(declaration).filter((kid) => kid.type === "variable_declarator")) {
    const name = declarator.childForFieldName("name");
    const value = named(declarator).find((kid) => !same(kid, name) && kid.type !== "bracketed_argument_list");
    if (name && value) cx.assign(cx.text(name), cx.expr(value), declarator);
  }
}

const localDeclaration: StmtRule = (node, cx) => {
  declare(
    named(node).find((kid) => kid.type === "variable_declaration"),
    cx,
  );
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

const CS_STRINGS = new Set(["string_literal", "verbatim_string_literal", "raw_string_literal"]);

/** A C# condition split for kit.ts guardsOf: `x == "A"`, `x != "A"`, `a && b`, parentheses. */
function csGuardParts(node: Node): GuardParts {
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
  if (CS_STRINGS.has(left.type) && !CS_STRINGS.has(right.type)) [left, right] = [right, left];
  return CS_STRINGS.has(right.type) ? { kind: "compare", op, subject: left, literals: [right] } : { kind: "other" };
}

/** if / else if / else: one conditional, one arm per link. */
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
  const guards = armGuards(conditions, cx, csGuardParts);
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

/** The string literal of a `case "GET":` label, or undefined for any other pattern. */
function caseLiteral(label: Node): Node | undefined {
  if (label.type !== "constant_pattern") return undefined;
  const value = named(label)[0];
  return value && CS_STRINGS.has(value.type) ? value : undefined;
}

/**
 * switch: one conditional, one arm per section. Sections with labels and no statements stack onto the next
 * one (`case "GET": case "HEAD": ...`). A section whose labels are all string literals is guarded by them;
 * default, when every other label is a string literal, by none of them.
 */
const switchStatement: StmtRule = (node, cx) => {
  const value = node.childForFieldName("value");
  if (value) cx.expr(value);
  const branch = cx.conditional();
  const sections: Array<{ labels: Node[]; isDefault: boolean; statements: Node[] }> = [];
  let labels: Node[] = [];
  let isDefault = false;
  for (const section of named(node.childForFieldName("body")).filter((kid) => kid.type === "switch_section")) {
    const statements: Node[] = [];
    for (let index = 0; index < section.childCount; index++) {
      const child = section.child(index);
      if (!child) continue;
      if (child.type === "default") isDefault = true;
      else if (!child.isNamed || child.type === "comment") continue;
      else if (child.type.endsWith("_pattern") || child.type === "when_clause" || child.type === "case_switch_label") labels.push(child);
      else statements.push(child);
    }
    if (statements.length === 0) continue;
    sections.push({ labels, isDefault, statements });
    labels = [];
    isDefault = false;
  }
  const subject = value && /^[A-Za-z_][\w.]*$/.test(cx.text(value, 200)) ? value : undefined;
  const literalsOf = (section: { labels: Node[] }): Node[] | undefined => {
    const found = section.labels.map(caseLiteral);
    return found.length > 0 && found.every((item) => item !== undefined) ? (found as Node[]) : undefined;
  };
  const cases = sections.filter((section) => !section.isDefault);
  const allLiteral = cases.length > 0 && cases.every((section) => literalsOf(section) !== undefined);
  let arm = 0;
  for (const section of sections) {
    let guards: ReturnType<typeof guardsOf> = undefined;
    if (subject) {
      const own = section.isDefault ? undefined : literalsOf(section);
      if (own) guards = guardsOf(subject, cx, () => ({ kind: "compare", op: "in", subject, literals: own }));
      else if (section.isDefault && allLiteral && section.labels.length === 0) {
        guards = guardsOf(subject, cx, () => ({ kind: "compare", op: "not in", subject, literals: cases.flatMap((item) => literalsOf(item)!) }));
      }
    }
    cx.visit(section.statements, { arm: { branch, arm: arm++ }, guards: guards ?? [] });
  }
};

/** try: the body always runs; the catch clauses are the arms of one conditional; finally always runs. */
const tryStatement: StmtRule = (node, cx) => {
  cx.visit(node.childForFieldName("body"));
  const branch = cx.conditional();
  let arm = 0;
  for (const child of named(node)) {
    if (child.type === "catch_clause") cx.visit(child.childForFieldName("body"), { arm: { branch, arm: arm++ } });
    else if (child.type === "finally_clause") cx.visit(named(child));
  }
};

/** `path += "/" + p` or `path = path + "/" + p` in a foreach body: one loopJoin assignment. */
function loopJoin(statement: Node, loopVar: string, over: Expr, cx: LowerCx): boolean {
  if (statement.type !== "expression_statement") return false;
  const expression = named(statement)[0];
  if (expression?.type !== "assignment_expression") return false;
  const left = expression.childForFieldName("left");
  const right = expression.childForFieldName("right");
  if (left?.type !== "identifier" || !right) return false;
  const name = cx.text(left);
  const operator = operatorOf(expression);
  if (operator !== "+=" && operator !== "=") return false;
  const append = { at: statement, left, name, compound: operator === "+=", right };
  return loopAppend(cx, append, loopVar, over, { binary: "binary_expression", isName: (head) => head.type === "identifier" && cx.text(head) === name });
}

function blockStatements(body: Node | null): Node[] {
  if (!body) return [];
  return body.type === "block" ? named(body) : [body];
}

/** foreach: a conditional of its own with one arm (it may run zero times); appends to a name are a loopJoin. */
const foreachStatement: StmtRule = (node, cx) => {
  const left = node.childForFieldName("left");
  const over = cx.expr(node.childForFieldName("right"));
  const loopVar = left?.type === "identifier" ? cx.text(left) : undefined;
  const rest: Node[] = [];
  for (const statement of blockStatements(node.childForFieldName("body"))) if (!loopVar || !loopJoin(statement, loopVar, over, cx)) rest.push(statement);
  cx.visit(rest, { branch: true });
};

/** for, while, do: the body (and a for's update) is a conditional of its own with one arm. */
const loopStatement: StmtRule = (node, cx) => {
  const initializer = node.childForFieldName("initializer");
  if (initializer?.type === "variable_declaration") declare(initializer, cx);
  else if (initializer) cx.expr(initializer);
  cx.expr(node.childForFieldName("condition"));
  const body = node.childForFieldName("body");
  const update = node.childForFieldName("update");
  cx.visit([...blockStatements(body), ...(update ? [update] : [])], { branch: true });
};

/** using (var x = ...) { }, lock (o) { }, fixed, checked, unsafe: the declarations, then the block, as plain statements. */
const scopedBlock: StmtRule = (node, cx) => {
  for (const child of named(node)) {
    if (child.type === "variable_declaration") declare(child, cx);
    else if (child.type === "block" || child.type.endsWith("_statement")) cx.visit(child);
    else cx.expr(child);
  }
};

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

/** The callee text of an invocation when it is a plain or dotted name: "nameof", "string.Concat". */
function calleeText(node: Node): string | undefined {
  const fn = node.childForFieldName("function");
  if (!fn || !/^[A-Za-z_][\w.]*$/.test(fn.text)) return undefined;
  return fn.text;
}

/** System.Net.WebRequest.Create(uri) and HttpWebRequest.CreateHttp(uri): factories that build the request for that URI. */
const WEB_REQUEST_FACTORIES = new Set(["WebRequest.Create", "WebRequest.CreateHttp", "HttpWebRequest.Create", "HttpWebRequest.CreateHttp", "System.Net.WebRequest.Create", "System.Net.WebRequest.CreateHttp"]);

const STRING_CONCAT = new Set(["string.Concat", "String.Concat", "System.String.Concat"]);

const invocation: ExprRule = {
  kids: (node) => {
    const text = calleeText(node);
    if (text === "nameof") return [];
    const args = argNodes(node.childForFieldName("arguments")).map((arg) => arg.node);
    if (text !== undefined && (STRING_CONCAT.has(text) || WEB_REQUEST_FACTORIES.has(text))) return args;
    return [node.childForFieldName("function"), ...args];
  },
  build: (node, kids, cx) => {
    const text = calleeText(node);
    // WebRequest.Create(url) is the request object `new WebRequest(url)`: its Method is set on it later (req.Method = "POST").
    if (text !== undefined && WEB_REQUEST_FACTORIES.has(text)) return { k: "new", type: "WebRequest", args: argsOf(argNodes(node.childForFieldName("arguments")), kids), at: cx.at(node) };
    if (text === "nameof") {
      const arg = named(named(node.childForFieldName("arguments"))[0] ?? null)[0];
      return arg ? { k: "lit", v: cx.text(arg).split(".").pop()!, at: cx.at(node) } : cx.unknown(node);
    }
    if (text !== undefined && STRING_CONCAT.has(text)) {
      return kids.length === 0 ? { k: "lit", v: "", at: cx.at(node) } : kids.slice(1).reduce((joined, part) => joinConcat(joined, part), kids[0]!);
    }
    return { k: "call", callee: kids[0]!, args: argsOf(argNodes(node.childForFieldName("arguments")), kids.slice(1)), at: cx.at(node) };
  },
};

const HTTP_VERBS: Readonly<Record<string, string>> = { get: "GET", post: "POST", put: "PUT", patch: "PATCH", delete: "DELETE", head: "HEAD", options: "OPTIONS", trace: "TRACE", connect: "CONNECT", query: "QUERY" };

/** The object initializer of a `new`: `{ Method = HttpMethod.Post, RequestUri = u }` as named arguments; a collection initializer adds none. */
function initializerArgs(node: Node): Array<{ name: string; node: Node | null }> {
  const initializer = node.childForFieldName("initializer") ?? named(node).find((kid) => kid.type === "initializer_expression") ?? null;
  const out: Array<{ name: string; node: Node | null }> = [];
  for (const entry of named(initializer)) {
    if (entry.type !== "assignment_expression" || operatorOf(entry) !== "=") continue;
    const left = entry.childForFieldName("left");
    if (left?.type === "identifier") out.push({ name: left.text, node: entry.childForFieldName("right") });
  }
  return out;
}

/** The arguments of a `new`: the constructor's, then the initializer's members by name. */
function newPlan(node: Node): Array<{ name?: string; node: Node | null }> {
  const args = named(node).find((kid) => kid.type === "argument_list") ?? null;
  return [...argNodes(node.childForFieldName("arguments") ?? args), ...initializerArgs(node)];
}

/** The type of an implicit `new(...)`: the declared type of the variable, field or property it initializes. */
function implicitType(node: Node, cx: LowerCx): string | undefined {
  let at: Node | null = node.parent;
  if (at?.type === "variable_declarator") at = at.parent;
  if (at?.type === "variable_declaration" || at?.type === "property_declaration") {
    const type = at.childForFieldName("type");
    if (type && type.type !== "implicit_type") return simpleType(cx.text(type));
  }
  return undefined;
}

function buildNew(node: Node, type: string, kids: readonly Expr[], cx: LowerCx): Expr {
  const plan = newPlan(node);
  const last = type.split(".").pop()!;
  // new HttpMethod("PATCH"): the verb string. new Uri(s): s.
  if (last === "HttpMethod" && plan.length === 1 && plan[0]!.name === undefined && kids[0]?.k === "lit") return { ...kids[0], v: kids[0].v.toUpperCase() };
  if (last === "Uri" && plan.length === 1 && plan[0]!.name === undefined) return kids[0]!;
  return { k: "new", type, args: argsOf(plan, kids), at: cx.at(node) };
}

const objectCreation: ExprRule = {
  kids: (node) => newPlan(node).map((arg) => arg.node),
  build: (node, kids, cx) => buildNew(node, simpleType(cx.text(node.childForFieldName("type") ?? node)), kids, cx),
};

const implicitObjectCreation: ExprRule = {
  kids: (node) => newPlan(node).map((arg) => arg.node),
  build: (node, kids, cx) => {
    const type = implicitType(node, cx);
    return type ? buildNew(node, type, kids, cx) : { k: "obj", entries: initializerArgs(node).map((arg, index) => ({ key: arg.name, value: kids[newPlan(node).length - initializerArgs(node).length + index]! })), spreads: [] };
  },
};

/** new { id = x, Name = y }: an object with those keys. */
const anonymousObject: ExprRule = {
  kids: (node) => named(node).flatMap((kid) => (kid.type === "anonymous_object_member_declarator" ? [named(kid).pop() ?? null] : [])),
  build: (node, kids) => {
    const keys = named(node)
      .filter((kid) => kid.type === "anonymous_object_member_declarator")
      .map((kid) => {
        const parts = named(kid);
        return parts.length > 1 ? parts[0]!.text : (parts[0]?.text.split(".").pop() ?? "");
      });
    return { k: "obj", entries: keys.map((key, index) => ({ key, value: kids[index]! })), spreads: [] };
  },
};

/** new[] { "a", "b" }, new string[] { ... }, ["a", "b"]: an array of the items. */
const arrayCreation: ExprRule = {
  kids: (node) => {
    const initializer = node.type === "collection_expression" ? node : named(node).find((kid) => kid.type === "initializer_expression");
    return named(initializer ?? null);
  },
  build: (_node, kids) => ({ k: "arr", items: [...kids] }),
};

function isHttpMethodType(node: Node | null): boolean {
  if (!node) return false;
  return /^((global::)?System\.Net\.Http\.)?HttpMethod$/.test(node.text);
}

/** The function or lambda body a node sits in (null at class level). */
function enclosingBody(node: Node): Node | null {
  for (let at: Node | null = node.parent; at; at = at.parent) {
    if (at.type === "method_declaration" || at.type === "constructor_declaration" || at.type === "local_function_statement" || at.type === "lambda_expression" || at.type === "accessor_declaration") return at;
    if (at.type === "class_declaration" || at.type === "struct_declaration" || at.type === "record_declaration") return null;
  }
  return null;
}

/** The locals a body declares with a type (`UriBuilder b = ...`) or builds with `new T(...)` (`var b = new T()`), by name. */
function localTypes(body: Node, cx: LowerCx): ReadonlyMap<string, string> {
  const key = `csharp.localTypes:${cx.file}:${body.id}`;
  const known = cx.shared.get(key) as Map<string, string> | undefined;
  if (known) return known;
  const types = new Map<string, string>();
  const stack: Node[] = named(body);
  while (stack.length) {
    const node = stack.pop()!;
    if (node.type === "variable_declaration") {
      const type = node.childForFieldName("type");
      for (const declarator of named(node).filter((kid) => kid.type === "variable_declarator")) {
        const name = declarator.childForFieldName("name");
        const value = named(declarator).find((kid) => !same(kid, name));
        const built = value?.type === "object_creation_expression" ? value.childForFieldName("type") : null;
        const text = type && type.type !== "implicit_type" ? type.text : built?.text;
        if (name && text) types.set(name.text, simpleType(text));
      }
    }
    if (SCOPES.has(node.type)) continue;
    for (const child of named(node)) stack.push(child);
  }
  cx.shared.set(key, types);
  return types;
}

/** True when `node` is a System.UriBuilder: a local declared or built as one, or a `new UriBuilder(...)`. */
function isUriBuilder(node: Node | null, cx: LowerCx): boolean {
  if (!node) return false;
  if (node.type === "object_creation_expression") return /^((System\.)?UriBuilder)$/.test(simpleType(node.childForFieldName("type")?.text ?? ""));
  if (node.type !== "identifier") return false;
  const body = enclosingBody(node);
  return body !== null && /^(System\.)?UriBuilder$/.test(localTypes(body, cx).get(node.text) ?? "");
}

const memberAccess: ExprRule = {
  kids: (node) => {
    const name = node.childForFieldName("name");
    if (name && isHttpMethodType(node.childForFieldName("expression")) && HTTP_VERBS[name.text.toLowerCase()]) return [];
    return [node.childForFieldName("expression")];
  },
  build: (node, kids, cx) => {
    const nameNode = node.childForFieldName("name");
    const name = cx.text(nameNode ?? node).replace(/<.*$/s, "");
    const expression = node.childForFieldName("expression");
    const verb = HTTP_VERBS[name.toLowerCase()];
    if (verb && isHttpMethodType(expression)) return { k: "lit", v: verb, at: cx.at(node) };
    if (verb && expression?.text.replace(/^RestSharp\./, "") === "Method" && restSharpFiles(cx).has(cx.file)) return { k: "lit", v: verb, at: cx.at(node) };
    // UriBuilder.Uri is the URI the builder holds: its Path once set (b.Path = "/x"), else the URI it was built from.
    if (name === "Uri" && isUriBuilder(expression, cx)) return uriOfBuilder(expression!, kids[0]!, cx);
    return { k: "field", obj: kids[0]!, name, at: cx.at(node) };
  },
};

/**
 * The URI of a UriBuilder. A local: its Path field when the function assigns one, else what it was built
 * from. An inline `new UriBuilder(u) { Path = p }`: p, else u.
 */
function uriOfBuilder(expression: Node, lowered: Expr, cx: LowerCx): Expr {
  if (lowered.k === "new") {
    const path = lowered.args.find((arg) => arg.name === "Path");
    const first = lowered.args.find((arg) => arg.name === undefined);
    return path?.value ?? first?.value ?? cx.unknown(expression);
  }
  return { k: "field", obj: lowered, name: "Path", at: cx.at(expression) };
}

/** a?.b: the member, read like a.b (a null receiver sends nothing). */
const conditionalAccess: ExprRule = {
  kids: (node) => [node.childForFieldName("condition")],
  build: (node, kids, cx) => {
    const binding = named(node).find((kid) => kid.type === "member_binding_expression");
    const name = binding?.childForFieldName("name");
    return name ? { k: "field", obj: kids[0]!, name: cx.text(name).replace(/<.*$/s, ""), at: cx.at(node) } : kids[0]!;
  },
};

/** Execute<T1, T2>: the name; the type arguments change no request. */
const genericName = leaf((node, _kids, cx) => {
  const name = named(node).find((kid) => kid.type === "identifier");
  return name ? cx.ident(cx.text(name), node) : cx.unknown(node);
});

/** A.B.C in an expression position: field B of A, then C. */
const qualifiedName: ExprRule = {
  kids: (node) => [node.childForFieldName("qualifier")],
  build: (node, kids, cx) => ({ k: "field", obj: kids[0]!, name: cx.text(node.childForFieldName("name") ?? node).replace(/<.*$/s, ""), at: cx.at(node) }),
};

/** a + b is concat; a ?? b is nullish; any other operator is unknown. */
const binary: ExprRule = {
  kids: (node) => [node.childForFieldName("left"), node.childForFieldName("right")],
  build: (node, kids, cx) => {
    const op = node.childForFieldName("operator")?.type;
    if (op === "+") return joinConcat(kids[0]!, kids[1]!);
    if (op === "??") return { k: "cond", branches: [kids[0]!, kids[1]!], short: "nullish" };
    return cx.unknown(node);
  },
};

const conditional: ExprRule = {
  kids: (node) => [node.childForFieldName("condition"), node.childForFieldName("consequence"), node.childForFieldName("alternative")],
  build: (_node, kids) => ({ k: "cond", test: kids[0]!, branches: [kids[1]!, kids[2]!] }),
};

/** x switch { 1 => "a", _ => "b" }: every arm's value is an alternative. */
const switchExpression: ExprRule = {
  kids: (node) => [named(node)[0], ...named(node).flatMap((arm) => (arm.type === "switch_expression_arm" ? [named(arm).pop() ?? null] : []))],
  build: (_node, kids) => ({ k: "cond", branches: kids.slice(1) }),
};

/** (T)x and x as T: x. */
const castRule: ExprRule = {
  kids: (node) => [node.childForFieldName("value") ?? named(node).pop()],
  build: (_node, kids) => kids[0]!,
};

/** x as T: x. */
const asRule: ExprRule = {
  kids: (node) => [node.childForFieldName("left")],
  build: (_node, kids) => kids[0]!,
};

/** (x) => body, x => body, async (a, b) => { ... }, delegate (x) { ... }. */
const lambdaRule: ExprRule = {
  build(node, _kids, cx) {
    const params = node.childForFieldName("parameters");
    const list: ParamIR[] = params?.type === "identifier" ? [{ name: cx.text(params), index: 0, variadic: false, keyword: false }] : paramsOf(params, cx);
    const body = node.childForFieldName("body") ?? named(node).find((kid) => kid.type === "block") ?? null;
    return cx.lambda({ node, params: list, body, ...(body && body.type !== "block" ? { bodyIsExpression: true } : {}) });
  },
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
    case "declaration_pattern":
    case "var_pattern":
    case "recursive_pattern": {
      const name = node.childForFieldName("name") ?? named(node).find((kid) => kid.type === "identifier");
      return name && node.type !== "recursive_pattern" ? [name.text] : name && node.childForFieldName("name") ? [name.text] : [];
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

// ---- finish ----

/**
 * Getter properties: each getter function's returns become a ClassIR getter, and a bare name in a method of
 * the class that names one of the class or a base (and is no parameter or assigned local) reads as self.<name>. Runs before the
 * walker's member-name step, which leaves those field nodes alone.
 */
function finish(facts: ProgramFacts, cx: { shared: Map<string, unknown> }): void {
  const ids = getterIds(cx.shared);
  if (ids.size === 0) return;
  const fns = new Map(facts.fns.map((fn) => [fn.id, fn]));
  const byClass = new Map<string, Set<string>>();
  for (const cls of facts.classes) {
    const names = new Set<string>();
    for (const id of cls.methods) {
      const fn = fns.get(id);
      if (!fn || !ids.has(id)) continue;
      cls.getters.push({ name: fn.name, returns: fn.returns });
      names.add(fn.name);
    }
    if (names.size) byClass.set(cls.id, names);
  }
  if (byClass.size === 0) return;
  const byName = new Map<string, ClassIR[]>();
  for (const cls of facts.classes) byName.set(cls.name, [...(byName.get(cls.name) ?? []), cls]);
  for (const cls of facts.classes) {
    // The class's own getters and its bases' (by simple name, a few hops): a subclass reads EnvironmentsBase of its base.
    const names = new Set<string>();
    const seen = new Set<ClassIR>();
    const queue: Array<{ cls: ClassIR; hops: number }> = [{ cls, hops: 0 }];
    while (queue.length) {
      const { cls: one, hops } = queue.shift()!;
      if (seen.has(one)) continue;
      seen.add(one);
      for (const name of byClass.get(one.id) ?? []) names.add(name);
      if (hops >= 4) continue;
      for (const base of one.bases) for (const found of byName.get(base.split(".").pop()!) ?? []) queue.push({ cls: found, hops: hops + 1 });
    }
    if (names.size === 0) continue;
    for (const id of cls.methods) {
      const fn = fns.get(id);
      if (fn) rewriteGetterNames(fn, cls, names);
    }
  }
}

function rewriteGetterNames(fn: FnIR, cls: ClassIR, names: ReadonlySet<string>): void {
  const bound = new Set<string>([...fn.params.map((param) => param.name), ...fn.assigns.map((assign) => assign.target)]);
  const stack: Expr[] = [...fn.assigns.map((assign) => assign.value), ...fn.calls.map((call) => call.expr), ...fn.returns];
  const seen = new Set<Expr>();
  while (stack.length) {
    const expr = stack.pop()!;
    if (seen.has(expr)) continue;
    seen.add(expr);
    switch (expr.k) {
      case "var":
        if (names.has(expr.name) && !bound.has(expr.name)) {
          const changed = expr as unknown as { k: string; obj?: Expr; name: string };
          changed.k = "field";
          changed.obj = { k: "var", name: "self", at: { file: cls.file, line: 0 } };
        }
        break;
      case "concat":
        for (const part of expr.parts) stack.push(part);
        break;
      case "fmt":
        stack.push(expr.template);
        for (const arg of expr.args) stack.push(arg.value);
        break;
      case "field":
        stack.push(expr.obj);
        break;
      case "call":
        if (expr.callee.k !== "var") stack.push(expr.callee);
        for (const arg of expr.args) stack.push(arg.value);
        break;
      case "new":
        for (const arg of expr.args) stack.push(arg.value);
        break;
      case "cond":
        for (const branch of expr.branches) stack.push(branch);
        if (expr.test) stack.push(expr.test);
        break;
      case "obj":
        for (const entry of expr.entries) stack.push(entry.value);
        break;
      case "arr":
        for (const item of expr.items) stack.push(item);
        break;
      case "loopJoin":
        stack.push(expr.seed, expr.each, expr.over);
        break;
      default:
        break;
    }
  }
}

export const CSHARP_MAP: NodeMap = {
  language: "csharp",
  ignore: new Set(["comment", "preproc_region", "preproc_endregion", "preproc_pragma", "preproc_nullable", "preproc_if", "preproc_else", "preproc_elif", "preproc_endif"]),
  statements: {
    compilation_unit: compilationUnit,
    namespace_declaration: namespaceDeclaration,
    using_directive: usingDirective,
    class_declaration: typeDeclaration,
    interface_declaration: typeDeclaration,
    struct_declaration: typeDeclaration,
    record_declaration: typeDeclaration,
    declaration_list: declarationList,
    base_list: nothing,
    type_parameter_list: nothing,
    type_parameter_constraints_clause: nothing,
    enum_declaration: enumDeclaration,
    field_declaration: fieldDeclaration,
    event_field_declaration: nothing,
    property_declaration: propertyDeclaration,
    indexer_declaration: nothing,
    method_declaration: methodDeclaration,
    constructor_declaration: methodDeclaration,
    constructor_initializer: constructorInitializer,
    operator_declaration: nothing,
    conversion_operator_declaration: nothing,
    destructor_declaration: nothing,
    delegate_declaration: nothing,
    local_function_statement: localFunction,
    local_declaration_statement: localDeclaration,
    expression_statement: expressionStatement,
    return_statement: returnStatement,
    if_statement: ifStatement,
    switch_statement: switchStatement,
    try_statement: tryStatement,
    foreach_statement: foreachStatement,
    for_statement: loopStatement,
    while_statement: loopStatement,
    do_statement: loopStatement,
    using_statement: scopedBlock,
    lock_statement: scopedBlock,
    fixed_statement: scopedBlock,
    checked_statement: scopedBlock,
    unsafe_statement: scopedBlock,
    break_statement: nothing,
    continue_statement: nothing,
    attribute_list: nothing,
  },
  expressions: {
    identifier: leaf((node, _kids, cx) => cx.ident(cx.text(node), node)),
    generic_name: genericName,
    qualified_name: qualifiedName,
    this: leaf((node, _kids, cx) => ({ k: "var", name: "self", at: cx.at(node) })),
    base: leaf((node, _kids, cx) => ({ k: "var", name: "super", at: cx.at(node) })),
    predefined_type: leaf((node, _kids, cx) => ({ k: "var", name: cx.text(node) === "string" ? "String" : cx.text(node), at: cx.at(node) })),
    string_literal: stringRule(REGULAR),
    verbatim_string_literal: stringRule({ content: new Set(), leaf: (text) => verbatimBody(text.slice(2, -1)) }),
    raw_string_literal: rawString,
    interpolated_string_expression: stringRule(INTERPOLATED),
    character_literal: leaf((node, _kids, cx) => ({ k: "lit", v: unescapeString(cx.text(node).slice(1, -1)), at: cx.at(node) })),
    integer_literal: number,
    real_literal: number,
    boolean_literal: leaf((node, _kids, cx) => ({ k: "bool", v: cx.text(node) === "true" })),
    null_literal: leaf(() => ({ k: "null" })),
    default_expression: leaf(() => ({ k: "null" })),
    binary_expression: binary,
    conditional_expression: conditional,
    switch_expression: switchExpression,
    parenthesized_expression: passThroughRule,
    await_expression: passThroughRule,
    checked_expression: passThroughRule,
    ref_expression: passThroughRule,
    postfix_unary_expression: passThroughRule,
    cast_expression: castRule,
    as_expression: asRule,
    invocation_expression: invocation,
    constructor_initializer: baseConstructorCall,
    object_creation_expression: objectCreation,
    implicit_object_creation_expression: implicitObjectCreation,
    anonymous_object_creation_expression: anonymousObject,
    array_creation_expression: arrayCreation,
    implicit_array_creation_expression: arrayCreation,
    collection_expression: arrayCreation,
    member_access_expression: memberAccess,
    conditional_access_expression: conditionalAccess,
    lambda_expression: lambdaRule,
    anonymous_method_expression: lambdaRule,
  },
  assignedNames,
  memberNames: "fields-and-constants",
  localNames: (body) => namesIn(body, declaredNames, SCOPES),
  finish,
};
