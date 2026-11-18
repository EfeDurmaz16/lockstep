// Builders for hand-written ProgramFacts: the eval tests describe a package the way a frontend would
// lower it, without a frontend. Every call found anywhere in a statement is listed in FnIR.calls, as a
// frontend lists every call in a body. All code these facts describe is synthetic.
import type { LanguageId } from "../../../../src/lang.js";
import type { Arg, ClassIR, EnumIR, Expr, FnIR, ImportIR, ParamIR, ProgramFacts } from "../../../../src/read/facts.js";
import type { SourceRef } from "../../../../src/read/model.js";
import { resolveCalls } from "../../../../src/read/eval/callgraph.js";
import { sendsOf, summarize } from "../../../../src/read/eval/summaries.js";
import { TS_SINKS } from "../../../../src/read/sinks/ts.js";
import type { SinkRow } from "../../../../src/read/sinks/types.js";

export type CallExpr = Extract<Expr, { k: "call" | "new" }>;
type ArgLike = Expr | Arg;

function isArg(value: ArgLike): value is Arg {
  return !("k" in value);
}

function toArgs(args: readonly ArgLike[]): Arg[] {
  return args.map((value) => (isArg(value) ? value : { value }));
}

/** Expression builders bound to one file, with explicit line numbers where order matters. */
export function on(file: string) {
  const at = (line: number): SourceRef => ({ file, line });
  return {
    file,
    at,
    lit: (v: string, line = 1): Expr => ({ k: "lit", v, at: at(line) }),
    v: (name: string, line = 1): Expr => ({ k: "var", name, at: at(line) }),
    self: (line = 1): Expr => ({ k: "var", name: "this", at: at(line) }),
    f: (obj: Expr, name: string, line = 1): Expr => ({ k: "field", obj, name, at: at(line) }),
    /** a.b.c as a field chain on a var. */
    path: (dotted: string, line = 1): Expr => {
      const [head, ...rest] = dotted.split(".");
      let expr: Expr = head === "this" ? { k: "var", name: "this", at: at(line) } : { k: "var", name: head!, at: at(line) };
      for (const name of rest) expr = { k: "field", obj: expr, name, at: at(line) };
      return expr;
    },
    call: (callee: Expr, args: readonly ArgLike[], line: number): CallExpr => ({ k: "call", callee, args: toArgs(args), at: at(line) }),
    neu: (type: string, args: readonly ArgLike[], line: number): CallExpr => ({ k: "new", type, args: toArgs(args), at: at(line) }),
    unknown: (text: string, line = 1): Expr => ({ k: "unknown", text, at: at(line) }),
  };
}

export const param = (index: number, name: string): Expr => ({ k: "param", index, name });
export const concat = (...parts: Expr[]): Expr => ({ k: "concat", parts });
export const cond = (...branches: Expr[]): Expr => ({ k: "cond", branches });
export const arr = (...items: Expr[]): Expr => ({ k: "arr", items });
export const num = (v: number): Expr => ({ k: "num", v });
export const nul = (): Expr => ({ k: "null" });
export const lambda = (fn: string): Expr => ({ k: "lambda", fn });
export const fmt = (style: "printf" | "brace" | "percent" | "template", template: Expr, ...args: ArgLike[]): Expr => ({ k: "fmt", style, template, args: toArgs(args) });
export const loopJoin = (seed: Expr, each: Expr, over: Expr, sep: string): Expr => ({ k: "loopJoin", seed, each, over, sep });
export const obj = (entries: Record<string, Expr>, ...spreads: Expr[]): Expr => ({ k: "obj", entries: Object.entries(entries).map(([key, value]) => ({ key, value })), spreads });
export const named = (name: string, value: Expr): Arg => ({ name, value });
export const spread = (value: Expr): Arg => ({ value, spread: true });

export type Stmt =
  | { assign: string; value: Expr; line: number; branch?: number; arm?: number; append?: boolean }
  | { call: CallExpr }
  | { ret: Expr };

export const assign = (target: string, value: Expr, line: number, extra: { branch?: number; arm?: number; append?: boolean } = {}): Stmt => ({ assign: target, value, line, ...extra });
export const run = (call: CallExpr): Stmt => ({ call });
export const ret = (value: Expr): Stmt => ({ ret: value });

/** Every call and new expression inside an expression, outermost first, as a frontend lists them. */
function callsIn(expr: Expr, out: CallExpr[]): void {
  switch (expr.k) {
    case "call":
      out.push(expr);
      callsIn(expr.callee, out);
      for (const arg of expr.args) callsIn(arg.value, out);
      return;
    case "new":
      out.push(expr);
      for (const arg of expr.args) callsIn(arg.value, out);
      return;
    case "concat":
      for (const part of expr.parts) callsIn(part, out);
      return;
    case "fmt":
      callsIn(expr.template, out);
      for (const arg of expr.args) callsIn(arg.value, out);
      return;
    case "field":
      callsIn(expr.obj, out);
      return;
    case "cond":
      for (const branch of expr.branches) callsIn(branch, out);
      return;
    case "obj":
      for (const entry of expr.entries) callsIn(entry.value, out);
      for (const item of expr.spreads) callsIn(item, out);
      return;
    case "arr":
      for (const item of expr.items) callsIn(item, out);
      return;
    case "loopJoin":
      callsIn(expr.seed, out);
      callsIn(expr.each, out);
      callsIn(expr.over, out);
      return;
    default:
      return;
  }
}

export interface FnSpec {
  owner?: string;
  visibility?: "public" | "private";
  params?: Array<string | (Partial<ParamIR> & { name: string })>;
  body?: Stmt[];
  line?: number;
  selfName?: string;
  isStatic?: boolean;
  id?: string;
}

export function fn(file: string, name: string, spec: FnSpec = {}): FnIR {
  const line = spec.line ?? 1;
  const assigns: FnIR["assigns"] = [];
  const calls: FnIR["calls"] = [];
  const returns: Expr[] = [];
  for (const stmt of spec.body ?? []) {
    const found: CallExpr[] = [];
    if ("assign" in stmt) {
      assigns.push({ target: stmt.assign, value: stmt.value, at: { file, line: stmt.line }, ...(stmt.branch !== undefined ? { branch: stmt.branch } : {}), ...(stmt.arm !== undefined ? { arm: stmt.arm } : {}), ...(stmt.append ? { append: true } : {}) });
      callsIn(stmt.value, found);
    } else if ("call" in stmt) {
      callsIn(stmt.call, found);
    } else {
      returns.push(stmt.ret);
      callsIn(stmt.ret, found);
    }
    for (const call of found) calls.push({ expr: call, at: call.at });
  }
  const params: ParamIR[] = (spec.params ?? []).map((item, index) => (typeof item === "string" ? { name: item, index, variadic: false, keyword: false } : { index, variadic: false, keyword: false, ...item }));
  return {
    id: spec.id ?? `${file}#${spec.owner ? `${spec.owner}.` : ""}${name}`,
    name,
    ...(spec.owner ? { owner: spec.owner } : {}),
    file,
    at: { file, line },
    endLine: line + 20,
    visibility: spec.visibility ?? "public",
    isStatic: spec.isStatic ?? false,
    isAsync: false,
    params,
    assigns,
    calls,
    returns,
    annotations: [],
    ...(spec.selfName ? { selfName: spec.selfName } : {}),
  };
}

export interface ClassSpec {
  bases?: string[];
  fields?: ClassIR["fields"];
  getters?: ClassIR["getters"];
  constants?: Record<string, Expr>;
  methods?: FnIR[];
  exported?: boolean;
}

export function cls(file: string, name: string, spec: ClassSpec = {}): ClassIR {
  return {
    id: `${file}#${name}`,
    name,
    file,
    at: { file, line: 1 },
    bases: spec.bases ?? [],
    exported: spec.exported ?? true,
    fields: spec.fields ?? [],
    getters: spec.getters ?? [],
    constants: spec.constants ?? {},
    methods: (spec.methods ?? []).map((method) => method.id),
  };
}

export const enumOf = (file: string, name: string, members: Record<string, string | number>): EnumIR => ({ id: `${file}#${name}`, name, file, members });
export const imp = (file: string, local: string, from: string, imported = local): ImportIR => ({ file, local, from, imported });

export interface ProgramSpec {
  fns?: FnIR[];
  classes?: Array<{ cls: ClassIR; methods: FnIR[] } | ClassIR>;
  enums?: EnumIR[];
  imports?: ImportIR[];
  constants?: Record<string, Expr>;
}

export function program(language: LanguageId, spec: ProgramSpec): ProgramFacts {
  const fns: FnIR[] = [...(spec.fns ?? [])];
  const classes: ClassIR[] = [];
  for (const item of spec.classes ?? []) {
    if ("cls" in item) {
      classes.push(item.cls);
      fns.push(...item.methods);
    } else {
      classes.push(item);
    }
  }
  const files = new Set<string>();
  for (const item of fns) files.add(item.file);
  for (const item of classes) files.add(item.file);
  for (const item of spec.enums ?? []) files.add(item.file);
  for (const item of spec.imports ?? []) files.add(item.file);
  return {
    language,
    files: [...files].sort(),
    fns,
    classes,
    enums: spec.enums ?? [],
    imports: spec.imports ?? [],
    constants: spec.constants ?? {},
    entry: { names: {}, reexports: [], lazy: {} },
    errors: [],
  };
}

/** A class with its methods: owner set on each, ids listed on the class. */
export function classWith(file: string, name: string, methods: Array<(owner: string) => FnIR>, spec: Omit<ClassSpec, "methods"> = {}): { cls: ClassIR; methods: FnIR[] } {
  const built = methods.map((make) => make(name));
  return { cls: cls(file, name, { ...spec, methods: built }), methods: built };
}

/** The evaluator pipeline on hand-written facts: call graph, summaries, emitted facts. */
export function readFacts(facts: ProgramFacts, sinks: readonly SinkRow[] = TS_SINKS) {
  const graph = resolveCalls(facts, sinks);
  const summaries = summarize(facts, graph, sinks);
  const out = sendsOf(facts, summaries, graph);
  return { graph, summaries, out };
}
