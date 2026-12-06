// DeclRules applied to PR 4 ProgramFacts (design PR 9 section 4.7, static side): every tool or command a source
// declares, with its name, description, hints, inputs and handler function. No tokenizer and no parser: the
// facts come from the PR 4 frontends (programFactsOf), and this module only reads them.
//
// Four shapes of declaration:
// - a call (server.tool, registerTool, addTool, NewTool), with its handler as an argument or bound by a second
//   call (mcp-go AddTool);
// - a decorator on a function (@mcp.tool, @click.command, @app.command);
// - a literal (Stainless and Speakeasy tool files, cobra.Command, cli.Command);
// - a class in a commands folder (oclif).
// Command trees (cobra AddCommand, urfave/cli nesting, commander chains, click and typer groups) are put together
// as nodes with children; a command's name is its path under the root, the root's own word left out.
import { dottedText } from "../../read/eval/program.js";
import type { Arg, ClassIR, Expr, FnIR, ImportIR, ProgramFacts } from "../../read/facts.js";
import type { SourceRef } from "../../read/model.js";
import type { SurfaceEntry } from "../types.js";
import { DECL_RULES } from "./index.js";
import type { DeclPart, DeclRule } from "./types.js";

/** The modules a commander program imports its Command class from. */
const COMMANDER_MODULE = /^(commander|@commander-js\/extra-typings)$/;

export type SurfaceInput = SurfaceEntry["inputs"][number];
export type SurfaceHints = NonNullable<SurfaceEntry["hints"]>;

/** One declaration a rule found. */
export interface DeclMatch {
  rule: string;
  kind: "tool" | "command";
  /** The tool name, or the command path joined by one space. */
  name: string;
  at: SourceRef;
  description?: string;
  inputs: SurfaceInput[];
  hints?: SurfaceHints;
  /** The function the declaration runs, when it resolved to one of the program. */
  handler?: FnIR;
  /** The declaration names a handler (an argument, a key, a decorated function), whether or not it resolved. */
  handlerNamed: boolean;
  program: ProgramFacts;
}

// ---------------------------------------------------------------------------------------------------------------
// Program index and name resolution.

interface Ctx {
  file: string;
  fn?: FnIR;
}

interface Resolved {
  expr?: Expr;
  fn?: FnIR;
  ctx: Ctx;
}

const DEPTH = 8;

class ProgramIndex {
  readonly fnById = new Map<string, FnIR>();
  readonly fnsByName = new Map<string, FnIR[]>();
  readonly imports = new Map<string, Map<string, ImportIR>>();
  readonly constantsByName = new Map<string, string[]>();

  constructor(readonly program: ProgramFacts) {
    for (const fn of program.fns) {
      this.fnById.set(fn.id, fn);
      const list = this.fnsByName.get(fn.name) ?? [];
      list.push(fn);
      this.fnsByName.set(fn.name, list);
    }
    for (const entry of program.imports) {
      const map = this.imports.get(entry.file) ?? new Map<string, ImportIR>();
      map.set(entry.local, entry);
      this.imports.set(entry.file, map);
    }
    for (const key of Object.keys(program.constants)) {
      const name = key.slice(key.lastIndexOf("#") + 1);
      const list = this.constantsByName.get(name) ?? [];
      list.push(key);
      this.constantsByName.set(name, list);
    }
  }

  moduleFn(file: string): FnIR | undefined {
    return this.fnById.get(`${file}#<module>`);
  }

  /** The function a lambda or a nested function sits in: "a.ts#outer.<lambda@5>" is in "a.ts#outer". */
  parentFn(fn: FnIR): FnIR | undefined {
    const hash = fn.id.indexOf("#");
    const qualified = fn.id.slice(hash + 1);
    const dot = qualified.lastIndexOf(".");
    if (dot > 0) {
      const parent = this.fnById.get(`${fn.id.slice(0, hash)}#${qualified.slice(0, dot)}`);
      if (parent) return parent;
    }
    return fn.name === "<module>" ? undefined : this.moduleFn(fn.file);
  }

  /** A top-level function named so: in the file, through an import, else the only one of the program in the same folder. */
  functionNamed(name: string, file: string): FnIR | undefined {
    const own = this.fnById.get(`${file}#${name}`);
    if (own) return own;
    const imported = this.imports.get(file)?.get(name);
    if (imported) {
      const target = this.fnById.get(`${imported.from}#${imported.imported}`);
      if (target) return target;
      const byName = (this.fnsByName.get(imported.imported) ?? []).filter((fn) => fn.owner === undefined && fn.id === `${fn.file}#${fn.name}`);
      if (byName.length === 1) return byName[0];
    }
    const dir = folderOf(file);
    const same = (this.fnsByName.get(name) ?? []).filter((fn) => fn.owner === undefined && fn.id === `${fn.file}#${fn.name}` && folderOf(fn.file) === dir);
    return same.length === 1 ? same[0] : undefined;
  }

  /** The value a name holds where `ctx` reads it: a local, an enclosing function's local, a constant, an import. */
  resolveName(name: string, ctx: Ctx, depth = 0): Resolved | undefined {
    for (let fn = ctx.fn, hops = 0; fn && hops < DEPTH; fn = this.parentFn(fn), hops += 1) {
      const assigns = fn.assigns.filter((assign) => assign.target === name);
      const last = assigns[assigns.length - 1];
      if (last) return { expr: last.value, ctx: { file: fn.file, fn } };
    }
    const constant = this.program.constants[`${ctx.file}#${name}`];
    if (constant) return { expr: constant, ctx: { file: ctx.file, ...optionalFn(this.moduleFn(ctx.file)) } };
    const fn = this.functionNamed(name, ctx.file);
    if (fn) return { fn, ctx: { file: fn.file, fn } };
    const imported = this.imports.get(ctx.file)?.get(name);
    if (imported && depth < DEPTH) {
      const target = this.program.constants[`${imported.from}#${imported.imported}`];
      if (target) return { expr: target, ctx: { file: imported.from, ...optionalFn(this.moduleFn(imported.from)) } };
      const keys = this.constantsByName.get(imported.imported) ?? [];
      if (keys.length === 1) {
        const file = keys[0]!.slice(0, keys[0]!.lastIndexOf("#"));
        return { expr: this.program.constants[keys[0]!]!, ctx: { file, ...optionalFn(this.moduleFn(file)) } };
      }
    }
    // A Go package spans the files of one folder: a package-level variable declared in a sibling file.
    const dir = folderOf(ctx.file);
    const siblings = (this.constantsByName.get(name) ?? []).filter((key) => folderOf(key.slice(0, key.lastIndexOf("#"))) === dir);
    if (siblings.length === 1) {
      const file = siblings[0]!.slice(0, siblings[0]!.lastIndexOf("#"));
      return { expr: this.program.constants[siblings[0]!]!, ctx: { file, ...optionalFn(this.moduleFn(file)) } };
    }
    return undefined;
  }

  /** Follow names and calls to local functions down to a value: a literal, an object, a call, a lambda. */
  deref(expr: Expr | undefined, ctx: Ctx, depth = 0): Resolved {
    if (!expr || depth > DEPTH) return { ...(expr ? { expr } : {}), ctx };
    if (expr.k === "var") {
      const found = this.resolveName(expr.name, ctx, depth);
      if (!found) return { expr, ctx };
      if (found.fn && !found.expr) return found;
      return this.deref(found.expr, found.ctx, depth + 1);
    }
    if (expr.k === "call" && expr.callee.k === "var") {
      const callee = this.resolveName(expr.callee.name, ctx, depth);
      if (callee?.fn && !callee.expr && callee.fn.returns.length) {
        for (const value of callee.fn.returns) {
          const out = this.deref(value, { file: callee.fn.file, fn: callee.fn }, depth + 1);
          if (out.expr && out.expr.k !== "var" && out.expr.k !== "unknown") return out;
        }
      }
    }
    return { expr, ctx };
  }

  /** The function an expression names as a handler: a lambda, a function name, this.method, or a wrapper's argument. */
  handlerOf(expr: Expr | undefined, ctx: Ctx, depth = 0): FnIR | undefined {
    if (!expr || depth > DEPTH) return undefined;
    if (expr.k === "lambda") return this.fnById.get(expr.fn);
    if (expr.k === "var") {
      const found = this.resolveName(expr.name, ctx, depth);
      if (found?.fn && !found.expr) return found.fn;
      return found?.expr ? this.handlerOf(found.expr, found.ctx, depth + 1) : undefined;
    }
    if (expr.k === "field") {
      const owner = ctx.fn?.owner;
      if (owner) {
        const method = (this.fnsByName.get(expr.name) ?? []).find((fn) => fn.owner === owner && fn.file === ctx.file);
        if (method) return method;
      }
      const named = (this.fnsByName.get(expr.name) ?? []).filter((fn) => fn.name !== "<module>");
      return named.length === 1 ? named[0] : undefined;
    }
    if (expr.k === "call") {
      // A factory that returns the handler: RunE: runE(client), where runE returns a function literal.
      if (expr.callee.k === "var") {
        const factory = this.resolveName(expr.callee.name, ctx, depth);
        if (factory?.fn && !factory.expr) {
          for (const value of factory.fn.returns) {
            const inner = this.handlerOf(value, { file: factory.fn.file, fn: factory.fn }, depth + 1);
            if (inner) return inner;
          }
        }
      }
      // A wrapper around the handler: withAuth(handler), server.handler(fn).
      for (const arg of expr.args) {
        const inner = this.handlerOf(arg.value, ctx, depth + 1);
        if (inner) return inner;
      }
    }
    return undefined;
  }

  importsModule(file: string, module: RegExp): boolean {
    for (const entry of this.imports.get(file)?.values() ?? []) if (module.test(entry.from) || module.test(entry.local)) return true;
    return false;
  }
}

function optionalFn(fn: FnIR | undefined): { fn?: FnIR } {
  return fn ? { fn } : {};
}

function folderOf(file: string): string {
  const slash = file.lastIndexOf("/");
  return slash < 0 ? "" : file.slice(0, slash);
}

// ---------------------------------------------------------------------------------------------------------------
// Expressions.

function children(expr: Expr): Expr[] {
  switch (expr.k) {
    case "concat":
      return expr.parts;
    case "fmt":
      return [expr.template, ...expr.args.map((arg) => arg.value)];
    case "field":
      return [expr.obj];
    case "call":
      return [expr.callee, ...expr.args.map((arg) => arg.value)];
    case "new":
      return expr.args.map((arg) => arg.value);
    case "cond":
      return expr.test ? [...expr.branches, expr.test] : expr.branches;
    case "obj":
      return [...expr.entries.map((entry) => entry.value), ...expr.spreads];
    case "arr":
      return expr.items;
    case "loopJoin":
      return [expr.seed, expr.each, expr.over];
    default:
      return [];
  }
}

/** Every expression the program holds, with the function and file it is read in. Each tree is visited once from its top. */
export function eachExpr(program: ProgramFacts, visit: (expr: Expr, ctx: Ctx) => void): void {
  const walk = (expr: Expr, ctx: Ctx): void => {
    visit(expr, ctx);
    for (const child of children(expr)) walk(child, ctx);
  };
  const moduleOf = new Map<string, FnIR>();
  for (const fn of program.fns) {
    if (fn.name === "<module>") moduleOf.set(fn.file, fn);
    const ctx: Ctx = { file: fn.file, fn };
    for (const assign of fn.assigns) walk(assign.value, ctx);
    for (const call of fn.calls) walk(call.expr, ctx);
    for (const value of fn.returns) walk(value, ctx);
    for (const param of fn.params) if (param.default) walk(param.default, ctx);
    for (const annotation of fn.annotations) for (const arg of annotation.args) walk(arg.value, ctx);
  }
  for (const [key, value] of Object.entries(program.constants)) {
    const file = key.slice(0, key.lastIndexOf("#"));
    walk(value, { file, ...optionalFn(moduleOf.get(file)) });
  }
  for (const cls of program.classes) {
    const ctx: Ctx = { file: cls.file, ...optionalFn(moduleOf.get(cls.file)) };
    for (const value of Object.values(cls.constants)) walk(value, ctx);
    for (const field of cls.fields) if (field.value) walk(field.value, ctx);
  }
}

function lastNameOf(callee: Expr): string | undefined {
  if (callee.k === "field") return callee.name;
  if (callee.k === "var" || callee.k === "param") return callee.name;
  return undefined;
}

function callName(expr: Expr): string | undefined {
  if (expr.k === "call") return lastNameOf(expr.callee);
  if (expr.k === "new") return expr.type.split(/[.:]/).pop();
  return undefined;
}

function firstAt(expr: Expr | undefined, depth = 0): SourceRef | undefined {
  if (!expr || depth > 6) return undefined;
  if ("at" in expr && expr.at) return expr.at;
  for (const child of children(expr)) {
    const at = firstAt(child, depth + 1);
    if (at) return at;
  }
  return undefined;
}

function keyTest(spec: string): (key: string) => boolean {
  if (spec.startsWith("^")) {
    const re = new RegExp(spec);
    return (key) => re.test(key);
  }
  return (key) => key === spec;
}

/** The keyed entries of an object literal, or of a struct literal's named fields (Go `new` with named arguments). */
function recordOf(expr: Expr | undefined): Array<{ key: string; value: Expr }> | undefined {
  if (!expr) return undefined;
  if (expr.k === "obj") return expr.entries;
  if (expr.k === "new" && expr.args.length && expr.args.every((arg) => arg.name !== undefined)) return expr.args.map((arg) => ({ key: arg.name!, value: arg.value }));
  return undefined;
}

function entryOf(record: ReadonlyArray<{ key: string; value: Expr }> | undefined, key: string): Expr | undefined {
  if (!record) return undefined;
  const test = keyTest(key);
  return record.find((entry) => test(entry.key))?.value;
}

const HINT_KEY = /^(readOnly|destructive|idempotent|openWorld)Hint$/i;

function hintName(raw: string): keyof SurfaceHints | undefined {
  const lower = raw.toLowerCase();
  if (lower === "readonly") return "readOnly";
  if (lower === "destructive") return "destructive";
  if (lower === "idempotent") return "idempotent";
  if (lower === "openworld") return "openWorld";
  return undefined;
}

// ---------------------------------------------------------------------------------------------------------------
// Values.

class Reader {
  constructor(readonly index: ProgramIndex) {}

  text(expr: Expr | undefined, ctx: Ctx): string | undefined {
    const { expr: value, ctx: at } = this.index.deref(expr, ctx);
    if (!value) return undefined;
    if (value.k === "lit") return value.v;
    if (value.k === "concat") {
      const parts = value.parts.map((part) => this.text(part, at));
      return parts.every((part) => part !== undefined) ? parts.join("") : undefined;
    }
    if (value.k === "fmt" && !value.args.length) return this.text(value.template, at);
    return undefined;
  }

  bool(expr: Expr | undefined, ctx: Ctx): boolean | undefined {
    const { expr: value } = this.index.deref(expr, ctx);
    if (!value) return undefined;
    if (value.k === "bool") return value.v;
    // mcp.ToBoolPtr(true), Optional(true)
    if (value.k === "call" && value.args.length === 1) return this.bool(value.args[0]!.value, ctx);
    return undefined;
  }

  hints(expr: Expr | undefined, ctx: Ctx): SurfaceHints | undefined {
    const { expr: value, ctx: at } = this.index.deref(expr, ctx);
    if (!value) return undefined;
    const record = recordOf(value) ?? (value.k === "call" ? value.args.filter((arg) => arg.name).map((arg) => ({ key: arg.name!, value: arg.value })) : undefined);
    if (!record) return undefined;
    const out: SurfaceHints = {};
    for (const entry of record) {
      const match = HINT_KEY.exec(entry.key);
      if (!match) continue;
      const name = hintName(match[1]!);
      const flag = this.bool(entry.value, at);
      if (name && flag !== undefined) out[name] = flag;
    }
    return Object.keys(out).length ? out : undefined;
  }

  isHintObject(expr: Expr | undefined, ctx: Ctx): boolean {
    const record = recordOf(this.index.deref(expr, ctx).expr);
    return Boolean(record?.length && record.every((entry) => HINT_KEY.test(entry.key) || entry.key === "title"));
  }

  /** Inputs of a schema: a zod raw shape, z.object(shape), or a JSON schema with properties and required. */
  schemaInputs(expr: Expr | undefined, ctx: Ctx): SurfaceInput[] {
    let { expr: value, ctx: at } = this.index.deref(expr, ctx);
    if (value?.k === "call" && callName(value) === "object" && value.args[0]) ({ expr: value, ctx: at } = this.index.deref(value.args[0].value, at));
    const record = recordOf(value);
    if (!record) return [];
    const properties = entryOf(record, "properties");
    if (properties && recordOf(this.index.deref(properties, at).expr)) {
      const required = new Set<string>();
      const list = this.index.deref(entryOf(record, "required"), at).expr;
      if (list?.k === "arr") for (const item of list.items) if (item.k === "lit") required.add(item.v);
      return (recordOf(this.index.deref(properties, at).expr) ?? []).map((entry) => {
        const type = this.text(entryOf(recordOf(this.index.deref(entry.value, at).expr), "type"), at);
        return { name: entry.key, required: required.has(entry.key), ...(type ? { type } : {}) };
      });
    }
    return record.map((entry) => {
      const chain = zodChain(entry.value);
      return { name: entry.key, required: chain.length > 0 && !chain.some((link) => /^(optional|nullish|default|nullable)$/.test(link)), ...(chain[0] ? { type: chain[0] } : {}) };
    });
  }
}

/** The method names of a zod chain from the inside out: z.string().min(1).optional() gives ["string", "min", "optional"]. */
function zodChain(expr: Expr): string[] {
  const out: string[] = [];
  let at: Expr = expr;
  for (let hops = 0; hops < 16 && at.k === "call" && at.callee.k === "field"; hops += 1) {
    out.unshift(at.callee.name);
    at = at.callee.obj;
  }
  return out;
}

function paramInputs(fn: FnIR): SurfaceInput[] {
  return fn.params
    .filter((param) => !/^(self|cls|ctx|context|_ctx|_context)$/.test(param.name) && !/\bContext\b/.test(param.type ?? "") && !param.name.startsWith("$"))
    .map((param) => ({ name: param.name, required: param.default === undefined && !param.variadic, ...(param.type ? { type: param.type } : {}) }));
}

function argAt(args: readonly Arg[], index: number, positional = false): Expr | undefined {
  const list = positional ? args.filter((arg) => arg.name === undefined) : args;
  const at = index < 0 ? list.length + index : index;
  return list[at]?.value;
}

// ---------------------------------------------------------------------------------------------------------------
// Command trees.

interface Node {
  id: string;
  rule: DeclRule;
  words: string[];
  /** A node that only roots a tree: its own word is not part of a command path. */
  root?: boolean;
  at: SourceRef;
  description?: string;
  inputs: SurfaceInput[];
  hints?: SurfaceHints;
  handler?: FnIR;
  handlerNamed: boolean;
  /** A group (click group, typer app): listed only through its commands. */
  group?: boolean;
  children: Node[];
  attached: boolean;
}

class Tree {
  readonly nodes = new Map<string, Node>();

  node(id: string, make: () => Omit<Node, "id" | "children" | "attached">): Node {
    let node = this.nodes.get(id);
    if (!node) this.nodes.set(id, (node = { id, ...make(), children: [], attached: false }));
    return node;
  }

  attach(parent: Node, child: Node): void {
    if (parent === child || parent.children.includes(child)) return;
    parent.children.push(child);
    child.attached = true;
  }

  /** One match per command path: the root's own word is left out; a node with children and no handler is a namespace, not an entry. */
  matches(program: ProgramFacts): DeclMatch[] {
    const out: DeclMatch[] = [];
    const emit = (node: Node, path: string[]): void => {
      if (!path.length || node.group) return;
      if (node.children.length && !node.handlerNamed) return;
      out.push({
        rule: node.rule.id,
        kind: node.rule.kind,
        name: path.join(" "),
        at: node.at,
        ...(node.description ? { description: node.description } : {}),
        inputs: node.inputs,
        ...(node.hints ? { hints: node.hints } : {}),
        ...(node.handler ? { handler: node.handler } : {}),
        handlerNamed: node.handlerNamed,
        program,
      });
    };
    const walk = (node: Node, path: string[], seen: Set<Node>): void => {
      if (seen.has(node)) return;
      seen.add(node);
      emit(node, path);
      for (const child of node.children) walk(child, [...path, ...child.words], seen);
      seen.delete(node);
    };
    for (const node of this.nodes.values()) {
      if (node.attached) continue;
      const isRoot = node.root || node.group || node.children.length > 0;
      walk(node, isRoot ? [] : node.words, new Set());
    }
    return out;
  }
}

function firstWordOf(text: string): string {
  return text.trim().split(/\s+/)[0] ?? "";
}

// ---------------------------------------------------------------------------------------------------------------
// The matcher.

/** Every declaration the rules find in the programs, one per rule and name and place. */
export function matchDeclarations(programs: readonly ProgramFacts[], rules: readonly DeclRule[] = DECL_RULES): DeclMatch[] {
  const out: DeclMatch[] = [];
  const seen = new Set<string>();
  for (const program of programs) {
    const index = new ProgramIndex(program);
    const matcher = new Matcher(index, program);
    for (const rule of rules) {
      if (!rule.languages.includes(program.language)) continue;
      for (const match of matcher.apply(rule)) {
        const key = `${match.rule}\u0000${match.name}\u0000${match.at.file}:${match.at.line}`;
        if (seen.has(key)) continue;
        seen.add(key);
        out.push(match);
      }
    }
  }
  return out;
}

class Matcher {
  readonly read: Reader;

  constructor(
    readonly index: ProgramIndex,
    readonly program: ProgramFacts,
  ) {
    this.read = new Reader(index);
  }

  apply(rule: DeclRule): DeclMatch[] {
    if (rule.parent === "chain" && rule.chain) return this.chains(rule);
    if (rule.parent === "class-file-path" && rule.classFile) return this.classFiles(rule);
    if (rule.parent === "decorator-group" && rule.group) return this.groups(rule);
    if (rule.literal) return this.literals(rule);
    if (rule.call) return this.calls(rule);
    if (rule.annotation) return this.decorators(rule);
    return [];
  }

  // A part of a call or decorator: an argument, a key of an object argument, a keyword argument, an option call.
  part(part: DeclPart | undefined, args: readonly Arg[], ctx: Ctx, positional = false): Expr | undefined {
    if (!part) return undefined;
    if (part.option) {
      const test = new RegExp(part.option);
      for (const arg of args) {
        const value = this.index.deref(arg.value, ctx).expr;
        if (value?.k === "call" && test.test(callName(value) ?? "")) return value.args[0]?.value;
      }
      return undefined;
    }
    if (part.arg !== undefined) {
      const value = argAt(args, part.arg, positional);
      if (part.key === undefined || value === undefined) return value ?? (part.key !== undefined ? this.keyword(args, part.key) : undefined);
      return entryOf(recordOf(this.index.deref(value, ctx).expr), part.key) ?? this.keyword(args, part.key);
    }
    if (part.key !== undefined) {
      const keyword = this.keyword(args, part.key);
      if (keyword) return keyword;
      for (const arg of args) {
        const found = entryOf(recordOf(this.index.deref(arg.value, ctx).expr), part.key);
        if (found) return found;
      }
    }
    return undefined;
  }

  keyword(args: readonly Arg[], key: string): Expr | undefined {
    const test = keyTest(key);
    return args.find((arg) => arg.name !== undefined && test(arg.name))?.value;
  }

  // ---- calls: server.tool, registerTool, addTool, NewTool.
  calls(rule: DeclRule): DeclMatch[] {
    const test = new RegExp(rule.call!);
    const registered = new Map<string, { handler?: FnIR }>();
    if (rule.register) {
      const register = new RegExp(rule.register.call);
      eachExpr(this.program, (expr, ctx) => {
        if (expr.k !== "call" || !register.test(callName(expr) ?? "")) return;
        const decl = this.index.deref(argAt(expr.args, rule.register!.decl), ctx);
        if (decl.expr?.k !== "call" || !test.test(callName(decl.expr) ?? "")) return;
        const handler = this.index.handlerOf(argAt(expr.args, rule.register!.handler), ctx);
        registered.set(siteKey(decl.expr), handler ? { handler } : {});
      });
    }
    const out: DeclMatch[] = [];
    eachExpr(this.program, (expr, ctx) => {
      if (expr.k !== "call" || !test.test(callName(expr) ?? "")) return;
      const name = this.read.text(this.part(rule.name, expr.args, ctx), ctx);
      if (!name) return;
      const at = expr.at;
      let description: string | undefined;
      let hints: SurfaceHints | undefined;
      let inputs: SurfaceInput[] = [];
      let handlerExpr: Expr | undefined;
      if (rule.overloaded) {
        const rest = expr.args.slice(1);
        handlerExpr = rest.length ? rest[rest.length - 1]!.value : undefined;
        for (const arg of rest.slice(0, -1)) {
          const value = this.index.deref(arg.value, ctx).expr;
          if (!value) continue;
          if (description === undefined && (value.k === "lit" || value.k === "concat" || value.k === "fmt")) description = this.read.text(value, ctx);
          else if (this.read.isHintObject(value, ctx)) hints = this.read.hints(value, ctx);
          else if (value.k === "obj" || value.k === "call") inputs = this.read.schemaInputs(value, ctx);
        }
      } else {
        description = this.read.text(this.part(rule.description, expr.args, ctx), ctx);
        hints = this.read.hints(this.part(rule.hints, expr.args, ctx), ctx);
        inputs = this.read.schemaInputs(this.part(rule.inputs, expr.args, ctx), ctx);
        handlerExpr = this.part(rule.handler, expr.args, ctx);
      }
      if (rule.inputOptions) inputs = [...inputs, ...this.optionInputs(rule.inputOptions, expr.args, ctx)];
      if (rule.hintOption) hints = { ...hints, ...this.optionHints(rule.hintOption, expr.args, ctx) };
      let handler = handlerExpr ? this.index.handlerOf(handlerExpr, ctx) : undefined;
      let handlerNamed = handlerExpr !== undefined;
      const bound = registered.get(siteKey(expr));
      if (bound) {
        handlerNamed = true;
        handler ??= bound.handler;
      }
      out.push({
        rule: rule.id,
        kind: rule.kind,
        name: rule.firstWord ? firstWordOf(name) : name,
        at,
        ...(description ? { description } : {}),
        inputs,
        ...(hints && Object.keys(hints).length ? { hints } : {}),
        ...(handler ? { handler } : {}),
        handlerNamed,
        program: this.program,
      });
    });
    return out;
  }

  optionInputs(spec: NonNullable<DeclRule["inputOptions"]>, args: readonly Arg[], ctx: Ctx): SurfaceInput[] {
    const call = new RegExp(spec.call);
    const required = new RegExp(spec.required);
    const out: SurfaceInput[] = [];
    for (const arg of args) {
      const value = this.index.deref(arg.value, ctx).expr;
      if (value?.k !== "call") continue;
      const match = call.exec(callName(value) ?? "");
      if (!match) continue;
      const name = this.read.text(value.args[0]?.value, ctx);
      if (!name) continue;
      const isRequired = value.args.slice(1).some((option) => option.value.k === "call" && required.test(callName(option.value) ?? ""));
      out.push({ name, required: isRequired, ...(match[1] ? { type: match[1].toLowerCase() } : {}) });
    }
    return out;
  }

  optionHints(source: string, args: readonly Arg[], ctx: Ctx): SurfaceHints {
    const test = new RegExp(source);
    const out: SurfaceHints = {};
    for (const arg of args) {
      const value = this.index.deref(arg.value, ctx).expr;
      if (value?.k !== "call") continue;
      const match = test.exec(callName(value) ?? "");
      const name = match?.[1] ? hintName(match[1]) : undefined;
      const flag = this.read.bool(value.args[0]?.value, ctx);
      if (name && flag !== undefined) out[name] = flag;
      // mcp.WithToolAnnotation(mcp.ToolAnnotation{ReadOnlyHint: mcp.ToBoolPtr(true)})
      if (!match) Object.assign(out, this.read.hints(value.args[0]?.value, ctx) ?? {});
    }
    return out;
  }

  // ---- decorators: @mcp.tool.
  decorators(rule: DeclRule): DeclMatch[] {
    const test = new RegExp(rule.annotation!);
    const out: DeclMatch[] = [];
    for (const fn of this.program.fns) {
      for (const annotation of fn.annotations) {
        if (!test.test(annotation.name)) continue;
        const ctx: Ctx = { file: fn.file, ...optionalFn(this.index.moduleFn(fn.file)) };
        const name = this.nameOf(rule, annotation.args, ctx, fn);
        if (!name) continue;
        const description = this.read.text(this.part(rule.description, annotation.args, ctx, true), ctx);
        const hints = this.read.hints(this.part(rule.hints, annotation.args, ctx, true), ctx);
        out.push({
          rule: rule.id,
          kind: rule.kind,
          name,
          at: annotation.at,
          ...(description ? { description } : {}),
          inputs: rule.inputs?.fn ? paramInputs(fn) : [],
          ...(hints ? { hints } : {}),
          handler: fn,
          handlerNamed: true,
          program: this.program,
        });
      }
    }
    return out;
  }

  /** A decorator's name part: a positional argument, a keyword, else the function's own name. */
  nameOf(rule: DeclRule, args: readonly Arg[], ctx: Ctx, fn: FnIR): string | undefined {
    const { arg, key } = rule.name;
    const explicit = (arg !== undefined ? this.read.text(argAt(args, arg, true), ctx) : undefined) ?? (key !== undefined ? this.read.text(this.keyword(args, key), ctx) : undefined);
    if (explicit) return explicit;
    if (!rule.name.fn) return undefined;
    return rule.dashName ? fn.name.toLowerCase().replace(/_/g, "-") : fn.name;
  }

  // ---- literals: Stainless and Speakeasy tool files, cobra and urfave/cli command trees.
  literals(rule: DeclRule): DeclMatch[] {
    const literal = rule.literal!;
    const typeTest = literal.type ? new RegExp(literal.type) : undefined;
    const matches = (expr: Expr): boolean => {
      const record = recordOf(expr);
      if (!record) return false;
      if (typeTest && !(expr.k === "new" && typeTest.test(expr.type))) return false;
      if (!typeTest && expr.k !== "obj") return false;
      return literal.requireKeys.every((key) => record.some((entry) => keyTest(key)(entry.key)));
    };
    if (rule.parent === "add-command" || literal.childrenKey) return this.literalTree(rule, matches);
    const out: DeclMatch[] = [];
    eachExpr(this.program, (expr, ctx) => {
      if (!matches(expr)) return;
      const match = this.literalMatch(rule, expr, ctx);
      if (match) out.push(match);
    });
    return out;
  }

  literalParts(rule: DeclRule, expr: Expr, ctx: Ctx): { name?: string; description?: string; hints?: SurfaceHints; inputs: SurfaceInput[]; handler?: FnIR; handlerNamed: boolean } {
    const record = recordOf(expr)!;
    const raw = rule.name.key ? this.read.text(entryOf(record, rule.name.key), ctx) : undefined;
    const name = raw && rule.firstWord ? firstWordOf(raw) : raw;
    const description = rule.description?.key ? this.read.text(entryOf(record, rule.description.key), ctx) : undefined;
    const hints = rule.hints?.key ? this.read.hints(entryOf(record, rule.hints.key), ctx) : undefined;
    let inputs = rule.inputs?.key ? this.read.schemaInputs(entryOf(record, rule.inputs.key), ctx) : [];
    if (rule.flagList) inputs = [...inputs, ...this.flagListInputs(rule.flagList, entryOf(record, rule.flagList.key), ctx)];
    let handler: FnIR | undefined;
    let handlerNamed = false;
    if (rule.handler?.key) {
      const value = entryOf(record, rule.handler.key);
      handlerNamed = value !== undefined;
      handler = this.index.handlerOf(value, ctx);
    } else if (rule.handler?.export) {
      handler = this.index.fnById.get(`${ctx.file}#${rule.handler.export}`) ?? this.index.handlerOf(this.program.constants[`${ctx.file}#${rule.handler.export}`], ctx);
      handlerNamed = handler !== undefined;
    }
    return { ...(name ? { name } : {}), ...(description ? { description } : {}), ...(hints ? { hints } : {}), inputs, ...(handler ? { handler } : {}), handlerNamed };
  }

  literalMatch(rule: DeclRule, expr: Expr, ctx: Ctx): DeclMatch | undefined {
    const parts = this.literalParts(rule, expr, ctx);
    if (!parts.name) return undefined;
    const at = (expr.k === "new" ? expr.at : undefined) ?? firstAt(expr) ?? { file: ctx.file, line: 1 };
    return {
      rule: rule.id,
      kind: rule.kind,
      name: parts.name,
      at,
      ...(parts.description ? { description: parts.description } : {}),
      inputs: parts.inputs,
      ...(parts.hints ? { hints: parts.hints } : {}),
      ...(parts.handler ? { handler: parts.handler } : {}),
      handlerNamed: parts.handlerNamed,
      program: this.program,
    };
  }

  flagListInputs(spec: NonNullable<DeclRule["flagList"]>, list: Expr | undefined, ctx: Ctx): SurfaceInput[] {
    const value = this.index.deref(list, ctx).expr;
    if (value?.k !== "arr") return [];
    const out: SurfaceInput[] = [];
    for (const item of value.items) {
      const flag = this.index.deref(item, ctx).expr;
      const record = recordOf(flag);
      const name = this.read.text(entryOf(record, spec.nameKey), ctx);
      if (!name) continue;
      const type = flag?.k === "new" ? /(\w+?)Flag$/.exec(flag.type)?.[1]?.toLowerCase() : undefined;
      out.push({ name, flag: `--${name}`, required: this.read.bool(entryOf(record, spec.requiredKey), ctx) === true, ...(type ? { type } : {}) });
    }
    return out;
  }

  literalTree(rule: DeclRule, matches: (expr: Expr) => boolean): DeclMatch[] {
    const literal = rule.literal!;
    const tree = new Tree();
    const rootType = literal.rootType ? new RegExp(literal.rootType) : undefined;
    const nodeOfLiteral = (expr: Expr, ctx: Ctx): Node => {
      const id = siteKey(expr) ?? `${ctx.file}:${firstAt(expr)?.line ?? 0}`;
      return tree.node(id, () => {
        const parts = this.literalParts(rule, expr, ctx);
        const isRoot = expr.k === "new" && rootType?.test(expr.type) === true;
        const at = (expr.k === "new" ? expr.at : undefined) ?? firstAt(expr) ?? { file: ctx.file, line: 1 };
        return {
          rule,
          words: parts.name ? [parts.name] : [],
          ...(isRoot || !parts.name ? { root: true } : {}),
          at,
          ...(parts.description ? { description: parts.description } : {}),
          inputs: parts.inputs,
          ...(parts.hints ? { hints: parts.hints } : {}),
          ...(parts.handler ? { handler: parts.handler } : {}),
          handlerNamed: parts.handlerNamed,
        };
      });
    };
    const nodeOf = (expr: Expr | undefined, ctx: Ctx): Node | undefined => {
      const { expr: value, ctx: at } = this.index.deref(expr, ctx);
      return value && matches(value) ? nodeOfLiteral(value, at) : undefined;
    };
    // Nesting under a children key (urfave/cli): items of the list are commands even when written as a bare { ... }.
    const childrenTest = literal.childrenKey ? keyTest(literal.childrenKey) : undefined;
    const nest = (parent: Node, expr: Expr, ctx: Ctx, depth: number): void => {
      if (!childrenTest || depth > DEPTH) return;
      for (const entry of recordOf(expr) ?? []) {
        if (!childrenTest(entry.key)) continue;
        const list = this.index.deref(entry.value, ctx);
        if (list.expr?.k !== "arr") continue;
        for (const item of list.expr.items) {
          const { expr: value, ctx: at } = this.index.deref(item, list.ctx);
          const record = recordOf(value);
          if (!value || !record || !literal.requireKeys.every((key) => record.some((field) => keyTest(key)(field.key)))) continue;
          const child = nodeOfLiteral(value, at);
          tree.attach(parent, child);
          nest(child, value, at, depth + 1);
        }
      }
    };
    eachExpr(this.program, (expr, ctx) => {
      if (!matches(expr)) return;
      const node = nodeOfLiteral(expr, ctx);
      nest(node, expr, ctx, 0);
    });
    if (rule.parent === "add-command") {
      const flags = rule.flags;
      const flagCall = flags ? new RegExp(flags.call) : undefined;
      const flagReceiver = flags ? new RegExp(flags.receiver) : undefined;
      const requiredCall = flags ? new RegExp(flags.required) : undefined;
      const required: Array<{ node: Node; name: string }> = [];
      eachExpr(this.program, (expr, ctx) => {
        if (expr.k !== "call" || expr.callee.k !== "field") return;
        const name = expr.callee.name;
        if (name === "AddCommand") {
          const parent = nodeOf(expr.callee.obj, ctx);
          if (!parent) return;
          for (const arg of expr.args) {
            const child = nodeOf(arg.value, ctx);
            if (child) tree.attach(parent, child);
          }
          return;
        }
        if (flagCall?.test(name) && expr.callee.obj.k === "call" && expr.callee.obj.callee.k === "field" && flagReceiver!.test(expr.callee.obj.callee.name)) {
          const node = nodeOf(expr.callee.obj.callee.obj, ctx);
          const flag = expr.args.map((arg) => this.read.text(arg.value, ctx)).find((text) => text !== undefined);
          if (node && flag && !node.inputs.some((input) => input.name === flag)) node.inputs.push({ name: flag, flag: `--${flag}`, required: false, type: name.replace(/(Var)?P?$/, "").toLowerCase() });
          return;
        }
        if (requiredCall?.test(name)) {
          let receiver = expr.callee.obj;
          if (receiver.k === "call" && receiver.callee.k === "field") receiver = receiver.callee.obj;
          const node = nodeOf(receiver, ctx);
          const flag = this.read.text(expr.args[0]?.value, ctx);
          if (node && flag) required.push({ node, name: flag });
        }
      });
      for (const { node, name } of required) for (const input of node.inputs) if (input.name === name) input.required = true;
    }
    return tree.matches(this.program);
  }

  // ---- commander chains (the logic of v1 docs-check cli-source.ts indexCommanderCli, over ProgramFacts).
  chains(rule: DeclRule): DeclMatch[] {
    const spec = rule.chain!;
    const test = {
      ctor: new RegExp(spec.ctor),
      command: new RegExp(spec.command),
      description: new RegExp(spec.description),
      option: new RegExp(spec.option),
      addOption: new RegExp(spec.addOption),
      optionCtor: new RegExp(spec.optionCtor),
      mandatory: new RegExp(spec.mandatory),
      requiredOption: new RegExp(spec.requiredOption),
      argument: new RegExp(spec.argument),
      action: new RegExp(spec.action),
      add: new RegExp(spec.add),
      name: new RegExp(spec.name),
    };
    const tree = new Tree();
    const memo = new Map<string, Node | undefined>();
    // @commander-js/extra-typings is commander with typed options: the same Command class, re-exported (resend-cli).
    const commanderFiles = new Set(this.program.files.filter((file) => this.index.importsModule(file, COMMANDER_MODULE)));
    if (!commanderFiles.size) return [];
    const evaluate = (expr: Expr | undefined, ctx: Ctx, depth = 0): Node | undefined => {
      if (!expr || depth > DEPTH * 4) return undefined;
      if (expr.k === "new") {
        if (!test.ctor.test(callName(expr) ?? "")) return undefined;
        const name = this.read.text(expr.args[0]?.value, ctx);
        return tree.node(`${expr.at.file}:${expr.at.line}:new`, () => ({ rule, words: name ? [name] : [], root: true, at: expr.at, inputs: [], handlerNamed: false }));
      }
      if (expr.k === "var") {
        const imported = this.index.imports.get(ctx.file)?.get(expr.name);
        if (imported && COMMANDER_MODULE.test(imported.from) && imported.imported === "program") {
          return tree.node("commander:program", () => ({ rule, words: [], root: true, at: { file: ctx.file, line: 1 }, inputs: [], handlerNamed: false }));
        }
        const found = this.index.resolveName(expr.name, ctx);
        if (!found?.expr) return undefined;
        return evaluate(found.expr, found.ctx, depth + 1);
      }
      if (expr.k !== "call") return undefined;
      if (expr.callee.k === "var") {
        // A function that builds and returns a command: program.addCommand(makeTagCommand()).
        const found = this.index.resolveName(expr.callee.name, ctx);
        if (!found?.fn || found.expr) return undefined;
        for (const value of found.fn.returns) {
          const node = evaluate(value, { file: found.fn.file, fn: found.fn }, depth + 1);
          if (node) return node;
        }
        return undefined;
      }
      if (expr.callee.k !== "field") return undefined;
      const key = `${expr.at.file}:${expr.at.line}:${expr.callee.name}:${chainDepth(expr)}:${this.read.text(expr.args[0]?.value, ctx) ?? ""}`;
      if (memo.has(key)) return memo.get(key);
      memo.set(key, undefined);
      const base = evaluate(expr.callee.obj, ctx, depth + 1);
      const result = base ? this.chainLink(rule, test, tree, base, expr, ctx, evaluate) : undefined;
      memo.set(key, result);
      return result;
    };
    for (const fn of this.program.fns) {
      if (!commanderFiles.has(fn.file)) continue;
      const ctx: Ctx = { file: fn.file, fn };
      for (const call of fn.calls) evaluate(call.expr, ctx);
      for (const assign of fn.assigns) evaluate(assign.value, ctx);
    }
    return tree.matches(this.program);
  }

  chainLink(
    rule: DeclRule,
    test: Record<keyof NonNullable<DeclRule["chain"]>, RegExp>,
    tree: Tree,
    current: Node,
    call: Extract<Expr, { k: "call" }>,
    ctx: Ctx,
    evaluate: (expr: Expr | undefined, ctx: Ctx) => Node | undefined,
  ): Node {
    const method = (call.callee as Extract<Expr, { k: "field" }>).name;
    const text = this.read.text(call.args[0]?.value, ctx);
    if (test.command.test(method) && text) {
      const [word = "", ...rest] = text.trim().split(/\s+/);
      const child = tree.node(`${call.at.file}:${call.at.line}:command:${text}`, () => ({ rule, words: [word], at: call.at, inputs: argumentInputs(rest.join(" ")), handlerNamed: false }));
      tree.attach(current, child);
      // command("name", "description"): a stand-alone executable subcommand; the chain stays on the parent.
      const second = call.args[1] ? this.read.text(call.args[1].value, ctx) : undefined;
      if (second !== undefined) {
        child.description ??= second;
        return current;
      }
      return child;
    }
    if (test.name.test(method) && text && !current.words.length) current.words = [text];
    else if (test.description.test(method) && text) current.description ??= text;
    else if (test.addOption.test(method)) {
      // new Option(flags, description) under configuring calls (.choices, .default, .makeOptionMandatory).
      let expr: Expr | undefined = call.args[0]?.value;
      let required = false;
      while (expr?.k === "call" && expr.callee.k === "field") {
        if (test.mandatory.test(expr.callee.name)) required = true;
        expr = expr.callee.obj;
      }
      const flags = expr?.k === "new" && test.optionCtor.test(callName(expr) ?? "") ? this.read.text(expr.args[0]?.value, ctx) : undefined;
      if (flags) {
        const option = parseOptionFlags(flags);
        const long = option.flags.find((flag) => flag.startsWith("--")) ?? option.flags[0];
        if (long) current.inputs.push({ name: long.replace(/^-+/, ""), flag: option.flags.join(", "), required });
      }
    } else if (test.option.test(method) && text) {
      const option = parseOptionFlags(text);
      // requiredOption(flags, description, default): a default satisfies it (cli-source.ts).
      const required = test.requiredOption.test(method) && call.args.length < 3;
      const long = option.flags.find((flag) => flag.startsWith("--")) ?? option.flags[0];
      if (long) current.inputs.push({ name: long.replace(/^-+/, ""), flag: option.flags.join(", "), required });
    } else if (test.argument.test(method) && text) current.inputs.push(...argumentInputs(text));
    else if (test.action.test(method)) {
      current.handlerNamed = true;
      const handler = this.index.handlerOf(call.args[0]?.value, ctx);
      if (handler) current.handler = handler;
    } else if (test.add.test(method)) {
      const child = evaluate(call.args[0]?.value, ctx);
      if (child) {
        child.root = false;
        tree.attach(current, child);
      }
    }
    return current;
  }

  // ---- oclif: a command class per file under a commands folder.
  classFiles(rule: DeclRule): DeclMatch[] {
    const spec = rule.classFile!;
    const base = new RegExp(spec.base);
    const out: DeclMatch[] = [];
    for (const cls of this.program.classes) {
      const segments = cls.file.split("/");
      const dirIndex = segments.lastIndexOf(spec.dir);
      if (dirIndex < 0 || dirIndex === segments.length - 1) continue;
      const run = cls.methods.map((id) => this.index.fnById.get(id)).find((fn) => fn?.name === spec.run);
      if (!run && !cls.bases.some((name) => base.test(name))) continue;
      if (!run) continue;
      const words = segments.slice(dirIndex + 1);
      words[words.length - 1] = words[words.length - 1]!.replace(/\.[cm]?[jt]sx?$/, "");
      if (words[words.length - 1] === "index") words.pop();
      if (!words.length) continue;
      const ctx: Ctx = { file: cls.file, ...optionalFn(this.index.moduleFn(cls.file)) };
      const description = this.read.text(cls.constants[spec.descriptionKey], ctx);
      out.push({
        rule: rule.id,
        kind: rule.kind,
        name: words.join(" "),
        at: cls.at,
        ...(description ? { description } : {}),
        inputs: this.classInputs(cls, spec.flagKeys, ctx),
        handler: run,
        handlerNamed: true,
        program: this.program,
      });
    }
    return out;
  }

  classInputs(cls: ClassIR, keys: readonly string[], ctx: Ctx): SurfaceInput[] {
    const out: SurfaceInput[] = [];
    for (const key of keys) {
      for (const entry of recordOf(this.index.deref(cls.constants[key], ctx).expr) ?? []) {
        const value = this.index.deref(entry.value, ctx).expr;
        const options = value?.k === "call" ? recordOf(this.index.deref(value.args[0]?.value, ctx).expr) : undefined;
        const type = value?.k === "call" ? callName(value) : undefined;
        out.push({ name: entry.key, ...(key === "flags" ? { flag: `--${entry.key}` } : {}), required: this.read.bool(entryOf(options, "required"), ctx) === true, ...(type ? { type } : {}) });
      }
    }
    return out;
  }

  // ---- click and typer: decorators hung under groups.
  groups(rule: DeclRule): DeclMatch[] {
    const spec = rule.group!;
    const annotation = new RegExp(rule.annotation!);
    const rootTest = spec.root ? new RegExp(spec.root) : undefined;
    const groupTest = spec.groupAnnotation ? new RegExp(spec.groupAnnotation) : undefined;
    const ctorTest = spec.ctor ? new RegExp(spec.ctor) : undefined;
    const addTest = spec.add ? new RegExp(spec.add) : undefined;
    const inputTest = spec.inputAnnotation ? new RegExp(spec.inputAnnotation) : undefined;
    const module = /^click$/;
    const tree = new Tree();
    const fnNodes = new Map<FnIR, Node>();

    const decoratedNode = (fn: FnIR, args: readonly Arg[], at: SourceRef, group: boolean): Node =>
      tree.node(`fn:${fn.id}`, () => {
        const ctx: Ctx = { file: fn.file, ...optionalFn(this.index.moduleFn(fn.file)) };
        const name = this.nameOf(rule, args, ctx, fn) ?? fn.name;
        const description = this.read.text(this.keyword(args, "help"), ctx);
        return {
          rule,
          words: [name],
          at,
          ...(description ? { description } : {}),
          inputs: inputTest ? this.decoratorInputs(fn, inputTest, ctx) : rule.inputs?.fn ? paramInputs(fn) : [],
          handler: fn,
          handlerNamed: !group,
          ...(group ? { group: true } : {}),
        };
      });

    /** The group node a decorator's receiver names: a click group function, or a typer.Typer() value. Null for the root receiver. */
    const groupOf = (receiver: string, ctx: Ctx): Node | null | undefined => {
      if (rootTest?.test(receiver)) return null;
      const found = this.index.resolveName(receiver, ctx);
      if (found?.fn && !found.expr) {
        const node = fnNodes.get(found.fn);
        return node ?? undefined;
      }
      const value = found?.expr ? this.index.deref(found.expr, found.ctx).expr : undefined;
      if (value?.k === "call" && ctorTest?.test(callName(value) ?? "")) {
        const id = `typer:${siteKey(value)}`;
        return tree.node(id, () => ({ rule, words: [], group: true, at: value.at, inputs: [], handlerNamed: false }));
      }
      return undefined;
    };

    // Groups first (click: functions decorated @x.group()), in source order so a parent exists before its children.
    if (groupTest) {
      for (let pass = 0; pass < 2; pass += 1) {
        for (const fn of this.program.fns) {
          for (const deco of fn.annotations) {
            const [receiver, last] = splitDecorator(deco.name);
            if (!groupTest.test(last)) continue;
            const ctx: Ctx = { file: fn.file, ...optionalFn(this.index.moduleFn(fn.file)) };
            const parent = groupOf(receiver, ctx);
            const node = decoratedNode(fn, deco.args, deco.at, true);
            fnNodes.set(fn, node);
            if (parent) tree.attach(parent, node);
          }
        }
      }
    }
    for (const fn of this.program.fns) {
      for (const deco of fn.annotations) {
        if (!annotation.test(deco.name)) continue;
        const [receiver, last] = splitDecorator(deco.name);
        if (groupTest?.test(last)) continue;
        const ctx: Ctx = { file: fn.file, ...optionalFn(this.index.moduleFn(fn.file)) };
        const parent = groupOf(receiver, ctx);
        // A receiver this rule cannot place: a typer rule needs its Typer() value; a click command with an unknown
        // receiver (a group imported from a module the read did not resolve) counts when the file imports click.
        if (parent === undefined && (ctorTest || !this.index.importsModule(fn.file, module) || this.receiverIsTyper(receiver, ctx))) continue;
        const node = decoratedNode(fn, deco.args, deco.at, false);
        fnNodes.set(fn, node);
        if (parent) tree.attach(parent, node);
      }
    }
    if (addTest) {
      eachExpr(this.program, (expr, ctx) => {
        if (expr.k !== "call" || expr.callee.k !== "field" || !addTest.test(expr.callee.name)) return;
        const receiver = dottedText(expr.callee.obj);
        const parent = receiver ? groupOf(receiver, ctx) : undefined;
        if (!parent) return;
        const target = argAt(expr.args, 0, true);
        let child: Node | undefined;
        if (target?.k === "var") {
          const group = groupOf(target.name, ctx);
          child = group ?? undefined;
          if (!child) {
            const fn = this.index.handlerOf(target, ctx);
            child = fn ? fnNodes.get(fn) : undefined;
          }
        }
        if (!child) return;
        const name = this.read.text(this.keyword(expr.args, "name"), ctx) ?? this.read.text(argAt(expr.args, 1, true), ctx);
        if (name) child.words = [name];
        tree.attach(parent, child);
      });
    }
    return tree.matches(this.program);
  }

  receiverIsTyper(receiver: string, ctx: Ctx): boolean {
    const found = this.index.resolveName(receiver, ctx);
    const value = found?.expr ? this.index.deref(found.expr, found.ctx).expr : undefined;
    return value?.k === "call" && callName(value) === "Typer";
  }

  decoratorInputs(fn: FnIR, test: RegExp, ctx: Ctx): SurfaceInput[] {
    const out: SurfaceInput[] = [];
    for (const deco of fn.annotations) {
      const match = test.exec(deco.name);
      if (!match) continue;
      const texts = deco.args.filter((arg) => arg.name === undefined).map((arg) => this.read.text(arg.value, ctx)).filter((text): text is string => text !== undefined);
      const requiredFlag = this.read.bool(this.keyword(deco.args, "required"), ctx);
      if (match[1] === "argument") {
        const name = texts[0];
        if (name) out.push({ name, required: requiredFlag !== false });
        continue;
      }
      const flags = texts.filter((text) => text.startsWith("-"));
      const dest = texts.find((text) => !text.startsWith("-"));
      const long = flags.find((flag) => flag.startsWith("--")) ?? flags[0];
      const name = dest ?? long?.replace(/^-+/, "").replace(/-/g, "_");
      if (name) out.push({ name, ...(flags.length ? { flag: flags.join(", ") } : {}), required: requiredFlag === true });
    }
    return out;
  }
}

function splitDecorator(name: string): [string, string] {
  const dot = name.lastIndexOf(".");
  return dot < 0 ? ["", name] : [name.slice(0, dot), name.slice(dot + 1)];
}

function siteKey(expr: Expr): string {
  const at = "at" in expr && expr.at ? expr.at : firstAt(expr);
  return `${at?.file ?? ""}:${at?.line ?? 0}:${expr.k}:${callName(expr) ?? ""}`;
}

function chainDepth(expr: Expr): number {
  let depth = 0;
  let at: Expr = expr;
  while (at.k === "call" && at.callee.k === "field" && depth < 64) {
    depth += 1;
    at = at.callee.obj;
  }
  return depth;
}

// commander option and argument specs (v1 docs-check cli-source.ts parseOptionFlags and argCount).

/** The flags of a commander option spec: "-f, --folder <id>" gives ["-f", "--folder"]. */
export function parseOptionFlags(spec: string): { flags: string[]; takesValue: boolean; optionalValue: boolean; variadic: boolean } {
  const flags = [...spec.matchAll(/(?:^|[\s,|])(--?[A-Za-z0-9][\w-]*)/g)].map((match) => match[1]!);
  const value = /([<[])([^>\]]*)[>\]]/.exec(spec);
  return { flags, takesValue: Boolean(value), optionalValue: value?.[1] === "[", variadic: Boolean(value && value[2]!.endsWith("...")) };
}

/** The positional arguments of a spec: "<title> [body...]" gives title (required) and body. */
function argumentInputs(spec: string): SurfaceInput[] {
  return [...spec.matchAll(/([<[])([^>\]]*)[>\]]/g)].map((match) => ({ name: match[2]!.replace(/\.\.\.$/, ""), required: match[1] === "<" }));
}
