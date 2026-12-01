// Small helpers the walker (../treesitter.ts) and the per-language NodeMaps share: string escapes,
// string bodies with interpolation, heredoc and verbatim bodies, annotations, type text, name tests,
// Expr helpers and one walk down a `+` chain. Pure functions; the syntax tree and the walker appear
// here as types only, so a map imports this file and only types from the walker (no import cycle at
// run time).
//
// Not here on purpose: a String.Format or String.format template is not split by a map. The map
// lowers the call as written and the evaluator's builtins read it (`{0}`, `{0:D}`, `{{` and `%s`),
// so the template rules live in one place (src/read/eval/values.ts fmtPieces).
import type { Node } from "web-tree-sitter";
import type { Arg, CallGuard, ClassIR, Expr, FnIR } from "../../facts.js";
import { clip } from "../../text.js";
import type { ExprRule, LowerCx, NamespaceSpec } from "../treesitter.js";

const SIMPLE_ESCAPES: Readonly<Record<string, string>> = {
  n: "\n",
  t: "\t",
  r: "\r",
  "0": "\0",
  a: "\x07",
  b: "\b",
  f: "\f",
  v: "\v",
  "\\": "\\",
  "'": "'",
  '"': '"',
  "`": "`",
};

/**
 * The value of a C-family string body (Python and Go share these escapes): \n, \t, \xHH, \uHHHH,
 * \UHHHHHHHH and octal \NNN. An escape the language does not define is kept as written. `options.extra`
 * adds a language's own one-character escapes (PHP \$ and \e, Ruby \s and \e), `braceUnicode` reads
 * \u{1F600} (PHP, Ruby).
 */
export function unescapeString(raw: string, options: { extra?: Readonly<Record<string, string>>; braceUnicode?: boolean } = {}): string {
  if (!raw.includes("\\")) return raw;
  let out = "";
  for (let i = 0; i < raw.length; i++) {
    const char = raw[i]!;
    if (char !== "\\" || i + 1 >= raw.length) {
      out += char;
      continue;
    }
    const next = raw[i + 1]!;
    const hex = (length: number): boolean => {
      const digits = raw.slice(i + 2, i + 2 + length);
      if (digits.length !== length || !/^[0-9a-fA-F]+$/.test(digits)) return false;
      const code = Number.parseInt(digits, 16);
      if (code > 0x10ffff) return false;
      out += String.fromCodePoint(code);
      i += 1 + length;
      return true;
    };
    if (options.braceUnicode && next === "u" && raw[i + 2] === "{") {
      const close = raw.indexOf("}", i + 3);
      const digits = close > 0 ? raw.slice(i + 3, close) : "";
      const code = /^[0-9a-fA-F]{1,6}$/.test(digits) ? Number.parseInt(digits, 16) : Number.NaN;
      if (code <= 0x10ffff) {
        out += String.fromCodePoint(code);
        i = close;
        continue;
      }
    }
    if (next === "x" && hex(2)) continue;
    if (next === "u" && hex(4)) continue;
    if (next === "U" && hex(8)) continue;
    if (/[0-7]/.test(next)) {
      const digits = /^[0-7]{1,3}/.exec(raw.slice(i + 1))![0];
      out += String.fromCharCode(Number.parseInt(digits, 8));
      i += digits.length;
      continue;
    }
    if (next === "\n") {
      i += 1;
      continue;
    }
    const own = options.extra && Object.hasOwn(options.extra, next) ? options.extra[next] : undefined;
    if (own !== undefined) {
      out += own;
      i += 1;
      continue;
    }
    const simple = SIMPLE_ESCAPES[next];
    if (simple !== undefined) {
      out += simple;
      i += 1;
      continue;
    }
    out += char;
  }
  return out;
}

/** The value of a single-quoted string body (PHP and Ruby): only \\ and \' are escapes, any other backslash is itself. */
export function unescapeSingleQuoted(raw: string): string {
  if (!raw.includes("\\")) return raw;
  return raw.replace(/\\([\\'])/g, "$1");
}

/** The value of a verbatim body (C# @"...", the content of $@"..."): a doubled quote is one quote, a backslash is itself. */
export function verbatimBody(raw: string): string {
  return raw.replace(/""/g, '"');
}

/**
 * A multi-line body without its indentation (Ruby <<~ heredoc, PHP flexible heredoc, Java text block, C#
 * raw string). `indent` removes that many leading white space characters from each line (the closing
 * marker's indentation, PHP and C#); without it the smallest indentation of the non-blank lines goes (Ruby
 * <<~, Java). Blank lines stay empty.
 */
export function stripIndent(text: string, indent?: number): string {
  const lines = text.split("\n");
  const width =
    indent ??
    lines.reduce((min, line) => {
      if (line.trim() === "") return min;
      const lead = /^[ \t]*/.exec(line)![0].length;
      return Math.min(min, lead);
    }, Number.POSITIVE_INFINITY);
  if (!Number.isFinite(width) || width === 0) return text;
  return lines.map((line) => line.slice(Math.min(width, /^[ \t]*/.exec(line)![0].length))).join("\n");
}

/**
 * How one language's string node holds its parts, for stringRule. Named children whose type is in
 * `content` are literal text; a type in `holes` holds one expression (C# and Ruby `interpolation`) and its
 * function picks that expression's node; a type in `skip` has no value (delimiters, a C# format clause,
 * heredoc tags); any other named child is itself an expression (PHP "$x" and "{$x}", whose braces are
 * not named nodes).
 */
export interface StringPlan {
  content: ReadonlySet<string>;
  /** The value of a content node's text (escapes). Default: the text as written. */
  unescape?(text: string, node: Node): string;
  holes?: Readonly<Record<string, (node: Node) => Node | null | undefined>>;
  skip?: ReadonlySet<string>;
  /** The value of a string node with no named children (C# @"..." is one leaf): default "". */
  leaf?(text: string, node: Node): string;
}

type Piece = { text: string } | { expr: Node | null | undefined };

function piecesOf(node: Node, cx: LowerCx, plan: StringPlan): Piece[] {
  const kids = named(node);
  if (kids.length === 0) return [{ text: plan.leaf ? plan.leaf(cx.text(node), node) : "" }];
  const out: Piece[] = [];
  for (const kid of kids) {
    if (plan.skip?.has(kid.type)) continue;
    if (plan.content.has(kid.type)) {
      const text = cx.text(kid);
      out.push({ text: plan.unescape ? plan.unescape(text, kid) : text });
      continue;
    }
    const hole = plan.holes?.[kid.type];
    out.push({ expr: hole ? hole(kid) : kid });
  }
  return out;
}

/**
 * An expression rule for a string node with interpolation: "a{$x}b", "a#{x}b", $"a{x:D}b" lower to
 * concat [lit "a", x, lit "b"]; a string with no hole is one lit (its parts joined), "" included.
 */
export function stringRule(plan: StringPlan): ExprRule {
  return {
    kids: (node, cx) => piecesOf(node, cx, plan).flatMap((piece) => ("expr" in piece ? [piece.expr] : [])),
    build: (node, kids, cx) => {
      const at = cx.at(node);
      const parts: Expr[] = [];
      let text: string | undefined;
      let next = 0;
      for (const piece of piecesOf(node, cx, plan)) {
        if ("text" in piece) {
          text = (text ?? "") + piece.text;
          continue;
        }
        if (text !== undefined) parts.push({ k: "lit", v: text, at });
        text = undefined;
        parts.push(kids[next++] ?? cx.unknown(node, "missing"));
      }
      if (text !== undefined || parts.length === 0) parts.push({ k: "lit", v: text ?? "", at });
      return parts.length === 1 ? parts[0]! : { k: "concat", parts };
    },
  };
}

/** The first named child that is not one of `skip`: the expression inside an interpolation. */
export function firstExpression(skip: ReadonlySet<string>): (node: Node) => Node | null {
  return (node) => named(node).find((kid) => !skip.has(kid.type)) ?? null;
}

/** The last segment of a qualified name: retrofit2.http.GET, \\Symfony\\Route, Http::Get. */
export function lastSegment(name: string): string {
  return name.split(/\\|::|\./).filter(Boolean).pop() ?? name;
}

/**
 * One annotation or attribute as FnIR.annotations records it: Java @GET("users/{id}"), C# [HttpGet("x")],
 * PHP 8 #[Route('/a', methods: ['GET'])]. `name` is as written (the map strips a C# Attribute suffix);
 * each argument's value is lowered by the map's expression rules, a named one keeps its name.
 */
export function annotationOf(cx: LowerCx, node: Node, name: string, args: ReadonlyArray<{ name?: string; value: Node | null | undefined }>): FnIR["annotations"][number] {
  const lowered: Arg[] = args.map((arg) => (arg.name !== undefined ? { name: arg.name, value: cx.expr(arg.value) } : { value: cx.expr(arg.value) }));
  return { name: lastSegment(name), args: lowered, at: cx.at(node) };
}

/**
 * Walks the top-level declarations of a file whose namespace statement holds the rest of the file (PHP
 * `namespace X;`, C# `namespace X;`): everything after such a statement is opened in that namespace.
 * `nameOf` answers the namespace name of a statement that opens one for the rest of the file, else undefined.
 */
export function visitFileScoped(root: Node, cx: LowerCx, nameOf: (node: Node) => string | undefined): void {
  const kids = named(root);
  for (let index = 0; index < kids.length; index++) {
    const kid = kids[index]!;
    const name = nameOf(kid);
    if (name === undefined) {
      cx.visit(kid);
      continue;
    }
    const spec: NamespaceSpec = { name, node: kid, body: kids.slice(index + 1) };
    cx.namespace(spec);
    return;
  }
}

/**
 * A declared type as the facts record it: "*http.Client" to "http.Client", "Optional[Foo]" kept,
 * quotes dropped. Not eval/program.ts typeName, which reduces a type to the bare class name it looks up.
 */
export function typeTextOf(text: string): string {
  let type = text.trim();
  if ((type.startsWith('"') && type.endsWith('"')) || (type.startsWith("'") && type.endsWith("'"))) type = type.slice(1, -1).trim();
  while (type.startsWith("*") || type.startsWith("&")) type = type.slice(1).trim();
  return type;
}

/** A name written in capitals (a constant by convention): PATH, BASE_URL, V2. */
export function isConstantName(name: string): boolean {
  return /^[A-Z][A-Z0-9_]*$/.test(name);
}

/** The text with runs of white space folded to one space, cut at `max` characters. */
export function snippet(text: string, max: number): string {
  return clip(text.replace(/\s+/g, " ").trim(), max);
}

// ---- Expr helpers shared by the walker and the maps ----

/** The dotted name an assignment target writes: x, self.x, a.b.c. Undefined for anything else. */
export function targetText(target: Expr): string | undefined {
  const parts: string[] = [];
  let node: Expr = target;
  for (;;) {
    if (node.k === "field") {
      parts.push(node.name);
      node = node.obj;
      continue;
    }
    if (node.k === "var" || node.k === "param") {
      parts.push(node.name);
      break;
    }
    return undefined;
  }
  return parts.reverse().join(".");
}

/** Adds or merges a field by name. A constructed value (`new`) wins over an earlier plain value: it is what the client graph follows. */
export function mergeField(cls: ClassIR, name: string, field: { type?: string; value?: Expr }): void {
  const found = cls.fields.find((entry) => entry.name === name);
  if (!found) {
    const entry: ClassIR["fields"][number] = { name };
    if (field.type !== undefined) entry.type = field.type;
    if (field.value !== undefined) entry.value = field.value;
    cls.fields.push(entry);
    return;
  }
  if (field.type !== undefined && found.type === undefined) found.type = field.type;
  // A field set to None (null) and built later (a lazy property: `if self._x is None: self._x = X(...)`) holds what is built.
  if (field.value !== undefined && (found.value === undefined || (found.value.k !== "new" && field.value.k === "new") || (found.value.k === "null" && field.value.k !== "null"))) found.value = field.value;
}

/** Turns a recorded call into a constructor call in place (Python `Client(...)` once Client is known to be a class). */
export function callToNew(call: Extract<Expr, { k: "call" | "new" }>, type: string): void {
  if (call.k !== "call") return;
  const changed = call as unknown as { k: string; type?: string; callee?: Expr };
  changed.k = "new";
  changed.type = type;
  delete changed.callee;
}

/** Concatenations built by joinConcat, which a later join may extend in place (a long a + b + c chain stays linear). */
const growable = new WeakSet<Expr>();

/** left + right as one flat concat. */
export function joinConcat(left: Expr, right: Expr): Expr {
  if (left.k === "concat" && growable.has(left)) {
    appendParts(left.parts, right);
    return left;
  }
  const parts = left.k === "concat" ? left.parts.slice() : [left];
  appendParts(parts, right);
  const joined: Expr = { k: "concat", parts };
  growable.add(joined);
  return joined;
}

function appendParts(parts: Expr[], value: Expr): void {
  if (value.k !== "concat") {
    parts.push(value);
    return;
  }
  for (const part of value.parts) parts.push(part);
}

/** Stops joinConcat from extending a concat in place, once it is stored somewhere else too. */
export function freeze(expr: Expr): Expr {
  growable.delete(expr);
  return expr;
}

/** The separator and per-element value of an appended loop value: "/" + s gives sep "/" and each s. */
export function loopParts(appended: Expr): { sep: string; each: Expr } {
  if (appended.k === "concat" && appended.parts.length >= 2 && appended.parts[0]!.k === "lit") {
    const first = appended.parts[0] as Extract<Expr, { k: "lit" }>;
    const rest = appended.parts.slice(1);
    return { sep: first.v, each: rest.length === 1 ? rest[0]! : { k: "concat", parts: rest } };
  }
  return { sep: "", each: appended };
}

/** One append to a name inside a loop body, as the map found it in its grammar. */
export interface LoopAppend {
  /** The statement the assignment is recorded at. */
  at: Node;
  /** The assigned name node and its name. */
  left: Node;
  name: string;
  /** True for the compound form (`p += x`, PHP `p .= x`); false for `p = p + x`. */
  compound: boolean;
  right: Node;
}

/**
 * `p += "/" + s` or `p = p + "/" + s` in a loop over `over`: one loopJoin assignment of `p`. The map
 * finds the parts (LoopAppend); this builds the Expr. `binary` and `operator` name the grammar's join
 * (`binary_expression` and `+`, PHP `.`), and `isName` says the leftmost operand is `p` itself.
 * Returns false, recording nothing, for any other statement.
 */
export function loopAppend(
  cx: LowerCx,
  append: LoopAppend | undefined,
  loopVar: string,
  over: Expr,
  join: { binary: string; operator?: string; isName: (head: Node) => boolean },
): boolean {
  if (!append || append.name === loopVar) return false;
  let appended: Expr | undefined;
  if (append.compound) {
    appended = cx.expr(append.right);
  } else {
    if (append.right.type !== join.binary) return false;
    const head = leftmostAdd(append.right, cx, join.binary, join.operator);
    if (same(head, append.right) || !join.isName(head)) return false;
    const whole = cx.expr(append.right);
    if (whole.k !== "concat" || whole.parts.length < 2) return false;
    const tail = whole.parts.slice(1);
    appended = tail.length === 1 ? tail[0]! : { k: "concat", parts: tail };
  }
  const { sep, each } = loopParts(appended);
  cx.assign(append.name, { k: "loopJoin", seed: cx.ident(append.name, append.left), each, over, sep }, append.at);
  return true;
}

/** True when two handles name one node: web-tree-sitter hands out a new Node object on every access, so `===` is not identity. */
export function same(a: Node, b: Node | null | undefined): boolean {
  return b !== null && b !== undefined && a.id === b.id;
}

/** The named children of a node, comments left out. */
export function named(node: Node | null | undefined): Node[] {
  return node ? node.namedChildren.filter((child): child is Node => child !== null && child.type !== "comment") : [];
}

/** The leftmost operand of a chain of `+` (a + b + c gives a), or of `operator` (PHP `.`). `binary` is the grammar's node type for a binary operation. */
export function leftmostAdd(node: Node, cx: LowerCx, binary: string, operator = "+"): Node {
  let current = node;
  while (current.type === binary && cx.text(current.childForFieldName("operator") ?? current) === operator) {
    const left = current.childForFieldName("left");
    if (!left) break;
    current = left;
  }
  return current;
}

/**
 * The guards of a comparison against string literals (facts.ts CallGuard), or undefined when the condition
 * is anything else. `parts` splits one condition node into what the language's grammar holds: the operator,
 * the compared node and the literal nodes, or the two sides of a conjunction. The compared side must be a
 * name or a chain of names (no call, so lowering it again records nothing twice); each literal must lower to
 * one string literal.
 */
export type GuardParts =
  | { kind: "compare"; op: "==" | "!=" | "in" | "not in"; subject: Node; literals: Node[] }
  | { kind: "and"; sides: Node[] }
  | { kind: "other" };

export function guardsOf(node: Node | null | undefined, cx: LowerCx, parts: (node: Node) => GuardParts): CallGuard[] | undefined {
  if (!node) return undefined;
  const split = parts(node);
  if (split.kind === "and") {
    const out: CallGuard[] = [];
    for (const side of split.sides) out.push(...(guardsOf(side, cx, parts) ?? []));
    return out.length > 0 ? out : undefined;
  }
  if (split.kind !== "compare" || !/^[A-Za-z_$][\w$]*(\.[A-Za-z_$][\w$]*)*$/.test(cx.text(split.subject, 200))) return undefined;
  const eq: string[] = [];
  for (const literal of split.literals) {
    const value = cx.expr(literal);
    if (value.k !== "lit") return undefined;
    eq.push(value.v);
  }
  if (eq.length === 0) return undefined;
  return [{ test: cx.expr(split.subject), eq, ...(split.op === "!=" || split.op === "not in" ? { negate: true } : {}) }];
}

/**
 * The guards of each arm of an if/else-if chain: its own condition's guards, plus the negation of every
 * earlier arm whose condition was one comparison (an `else` arm has only those). `conditions` holds one
 * entry per arm, null for a closing else.
 */
export function armGuards(
  conditions: ReadonlyArray<Node | null>,
  cx: LowerCx,
  parts: (node: Node) => GuardParts,
  options: {
    /** The guards of one condition, when the language reads more than guardsOf (PHP `!$x`). */
    guards?: (condition: Node) => CallGuard[] | undefined;
    /**
     * True when a condition's guards are the whole condition, so negating them for later arms is sound:
     * `if ($data && $verb == "GET")` guards its arm by the verb, but its else arm runs for a GET without data.
     * Default: always.
     */
    whole?: (condition: Node) => boolean;
  } = {},
): CallGuard[][] {
  const earlier: CallGuard[] = [];
  return conditions.map((condition) => {
    const own = condition ? (options.guards ? options.guards(condition) : guardsOf(condition, cx, parts)) : undefined;
    const arm = [...earlier, ...(own ?? [])];
    if (condition && own && own.length === 1 && (options.whole?.(condition) ?? true)) earlier.push({ ...own[0]!, ...(own[0]!.negate ? { negate: undefined } : { negate: true }) });
    return arm.map((guard) => (guard.negate ? guard : { test: guard.test, eq: guard.eq }));
  });
}

/**
 * An if/else-if/else chain whose links are `if_statement` nodes with condition, consequence and alternative
 * fields (Go, Java, C#): one conditional, one arm per link and one for a closing else, each arm guarded by
 * armGuards. `before` walks what a link evaluates ahead of its condition (Go's `if x := f(); x != ""`).
 */
export function ifChain(node: Node, cx: LowerCx, parts: (node: Node) => GuardParts, before?: (link: Node) => void): void {
  const branch = cx.conditional();
  const links: Node[] = [];
  let closing: Node | null = null;
  for (let link: Node | null = node; link; ) {
    links.push(link);
    const alternative: Node | null = link.childForFieldName("alternative");
    if (alternative?.type === "if_statement") {
      link = alternative;
      continue;
    }
    closing = alternative;
    link = null;
  }
  const guards = armGuards([...links.map((link) => link.childForFieldName("condition")), ...(closing ? [null] : [])], cx, parts);
  links.forEach((link, arm) => {
    before?.(link);
    cx.expr(link.childForFieldName("condition"));
    cx.visit(link.childForFieldName("consequence"), { arm: { branch, arm }, guards: guards[arm] ?? [] });
  });
  if (closing) cx.visit(closing, { arm: { branch, arm: links.length }, guards: guards[links.length] ?? [] });
}

/**
 * The catch and finally clauses of a try (Java, C#): the catch bodies are the arms of one conditional (one
 * of them runs, or none) and a finally clause runs plainly. The try body is the caller's to visit first.
 */
export function catchArms(node: Node, cx: LowerCx): void {
  const branch = cx.conditional();
  let arm = 0;
  for (const child of named(node)) {
    if (child.type === "catch_clause") cx.visit(child.childForFieldName("body"), { arm: { branch, arm: arm++ } });
    else if (child.type === "finally_clause") cx.visit(named(child));
  }
}

/**
 * `path += "/" + p` or `path = path + "/" + p` as an expression statement in a loop body (Java, C#
 * `assignment_expression`): one loopJoin assignment through loopAppend. False for any other statement.
 */
export function assignmentLoopJoin(statement: Node, loopVar: string, over: Expr, cx: LowerCx): boolean {
  if (statement.type !== "expression_statement") return false;
  const expression = named(statement)[0];
  if (expression?.type !== "assignment_expression") return false;
  const left = expression.childForFieldName("left");
  const right = expression.childForFieldName("right");
  if (left?.type !== "identifier" || !right) return false;
  const name = cx.text(left);
  const operator = operatorText(expression, cx);
  if (operator !== "+=" && operator !== "=") return false;
  const append = { at: statement, left, name, compound: operator === "+=", right };
  return loopAppend(cx, append, loopVar, over, { binary: "binary_expression", isName: (head) => head.type === "identifier" && cx.text(head) === name });
}

/** The operator of an assignment: its operator field, else the unnamed token between the two sides. */
function operatorText(expression: Node, cx: LowerCx): string {
  const field = expression.childForFieldName("operator");
  if (field) return cx.text(field);
  for (let i = 0; i < expression.childCount; i += 1) {
    const child = expression.child(i);
    if (child && !child.isNamed) return child.type;
  }
  return "";
}

// ---- small rule builders the maps share ----

/** An expression rule with no child to lower first. */
export function leaf(build: ExprRule["build"]): ExprRule {
  return { build };
}

/** A binary node: `operator` (Java, C# and Ruby "+", PHP ".") joins its two sides as one concat; any other operator is unknown. */
export function concatRule(operator: string): ExprRule {
  return {
    kids: (node) => [node.childForFieldName("left"), node.childForFieldName("right")],
    build: (node, kids, cx) => (cx.text(node.childForFieldName("operator") ?? node) === operator ? joinConcat(kids[0]!, kids[1]!) : cx.unknown(node)),
  };
}

/** The node's only expression: a parenthesized expression, an await. */
export const passThroughRule: ExprRule = {
  kids: (node) => [named(node)[0]],
  build: (_node, kids) => kids[0]!,
};

/**
 * The names `pick` finds in a function body, walked with an explicit stack and not entering a node whose
 * type is in `stop` (a nested function, class or lambda): the assigned or declared names a map reports
 * through NodeMap.assignedNames and NodeMap.localNames.
 */
export function namesIn(body: Node, pick: (node: Node) => Iterable<string>, stop: ReadonlySet<string>): Set<string> {
  const names = new Set<string>();
  const stack: Node[] = named(body);
  while (stack.length > 0) {
    const node = stack.pop()!;
    for (const name of pick(node)) names.add(name);
    if (stop.has(node.type)) continue;
    for (const child of named(node)) stack.push(child);
  }
  return names;
}
