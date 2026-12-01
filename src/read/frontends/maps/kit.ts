// Small helpers the walker (../treesitter.ts) and the per-language NodeMaps share: string escapes,
// type text, name tests, Expr helpers and one walk down a `+` chain. Pure functions; the syntax tree
// and the walker appear here as types only, so a map imports this file and only types from the walker
// (no import cycle at run time).
import type { Node } from "web-tree-sitter";
import type { CallGuard, ClassIR, Expr } from "../../facts.js";
import { clip } from "../../text.js";
import type { LowerCx } from "../treesitter.js";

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
 * \UHHHHHHHH and octal \NNN. An escape the language does not define is kept as written.
 */
export function unescapeString(raw: string): string {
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

/** The named children of a node, comments left out. */
export function named(node: Node | null | undefined): Node[] {
  return node ? node.namedChildren.filter((child): child is Node => child !== null && child.type !== "comment") : [];
}

/** The leftmost operand of a chain of `+` (a + b + c gives a). `binary` is the grammar's node type for a binary operation. */
export function leftmostAdd(node: Node, cx: LowerCx, binary: string): Node {
  let current = node;
  while (current.type === binary && cx.text(current.childForFieldName("operator") ?? current) === "+") {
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
export function armGuards(conditions: ReadonlyArray<Node | null>, cx: LowerCx, parts: (node: Node) => GuardParts): CallGuard[][] {
  const earlier: CallGuard[] = [];
  return conditions.map((condition) => {
    const own = condition ? guardsOf(condition, cx, parts) : undefined;
    const arm = [...earlier, ...(own ?? [])];
    if (own && own.length === 1) earlier.push({ ...own[0]!, ...(own[0]!.negate ? { negate: undefined } : { negate: true }) });
    return arm.map((guard) => (guard.negate ? guard : { test: guard.test, eq: guard.eq }));
  });
}
