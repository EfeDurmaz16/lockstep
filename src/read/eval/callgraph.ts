// Which function or sink row each call of a package binds to. Seven cheap rules, tried in a fixed order;
// the first that binds wins and is recorded on the call, so every request fact can say how each step of
// its via chain was bound. A call with a receiver is never bound by a unique name (postmark-gem's
// `options.delete(:inbound)` must not become HttpClient#delete). Calls that bind to nothing and look like
// a transport are listed; the old transport word lists are used for that flag only, never for a verb.
// Tarjan's algorithm over the function-to-function edges gives the strongly connected components,
// callees first, the order summaries are computed in.
import type { LanguageId } from "../../lang.js";
import { isBareVerb, isDataReceiver, isRequestName, isServerReceiver, isTransportName, isTransportReceiver } from "../../routes/normalize.js";
import type { ClassIR, Expr, FnIR, ProgramFacts } from "../facts.js";
import type { SourceRef } from "../model.js";
import type { SinkRow } from "../sinks/types.js";
import { dottedText, exprText, fromMatches, isClassSelfExpr, isSelfExpr, isSuperExpr, lastName, programIndex, typeName, type ProgramIndex } from "./program.js";
import type { CallExpr } from "./values.js";

export type ResolutionRule = "self-call" | "same-class" | "field-ctor" | "field-declared-type" | "import" | "unique-receiverless" | "sink-row";

export interface ResolvedCall {
  caller: string;
  at: SourceRef;
  target: { fn: string } | { sink: string };
  rule: ResolutionRule;
}

export interface CallGraph {
  calls: ResolvedCall[];
  unresolved: Array<{ caller: string; at: SourceRef; text: string }>;
  /** Bottom-up: a component comes after every component it calls. */
  sccs: string[][];
}

/** What one call binds to and by which rule. */
export interface CallBinding {
  target: { fn: string } | { sink: string };
  rule: ResolutionRule;
}

export type CallResolver = (fn: FnIR, call: CallExpr) => CallBinding | undefined;

/** Languages where a receiverless call inside a class is a call on the instance (Java `send()`, Ruby `get`). */
const RECEIVERLESS_SELF = new Set<LanguageId>(["java", "csharp", "ruby"]);

function family(language: LanguageId): string {
  return language === "js" ? "ts" : language;
}

/** The sink rows that apply to a language: its own rows, and the TypeScript rows for JavaScript. */
export function sinkRowsFor(language: LanguageId, sinks: readonly SinkRow[]): SinkRow[] {
  return sinks.filter((row) => family(row.language) === family(language));
}

const regexCache = new Map<string, RegExp>();
function regex(source: string): RegExp {
  let re = regexCache.get(source);
  if (!re) {
    re = new RegExp(source);
    regexCache.set(source, re);
  }
  return re;
}

/** The module's own name from an import specifier: "node:https" gives "https", "@scope/pkg" gives "pkg". */
function moduleBase(from: string): string {
  const bare = from.startsWith("node:") ? from.slice(5) : from;
  return bare.split("/").filter(Boolean).pop() ?? bare;
}

/** True when the name is a parameter or a local of the function: a call through it is dynamic. */
function locallyBound(name: string, fn: FnIR): boolean {
  return fn.params.some((param) => param.name === name) || fn.assigns.some((assign) => assign.target === name);
}

/** The class a constructor-like value builds: new T(...), or T(...) where T is a class of the package (Python). */
function ctorClass(value: Expr | undefined, file: string, index: ProgramIndex): ClassIR | undefined {
  if (!value) return undefined;
  if (value.k === "new") return index.classByName(value.type, file);
  if (value.k === "call" && value.callee.k === "var") {
    const cls = index.classByName(value.callee.name, file);
    return cls && cls.name === value.callee.name ? cls : undefined;
  }
  if (value.k === "cond") {
    for (const branch of value.branches) {
      const cls = ctorClass(branch, file, index);
      if (cls) return cls;
    }
  }
  return undefined;
}

/** The class of a receiver chain such as this.client or this.api.http, and the rule its last hop used. */
function receiverClass(expr: Expr, fn: FnIR, index: ProgramIndex, depth = 0): { cls: ClassIR; rule: "field-ctor" | "field-declared-type" } | undefined {
  if (expr.k !== "field" || depth > 6) return undefined;
  const owner = isSelfExpr(expr.obj, fn) ? index.classOf(fn) : receiverClass(expr.obj, fn, index, depth + 1)?.cls;
  if (!owner) return undefined;
  const field = index.fieldOf(owner, expr.name);
  if (field) {
    const built = ctorClass(field.field.value, field.cls.file, index);
    if (built) return { cls: built, rule: "field-ctor" };
    const declared = field.field.type ? index.classByName(field.field.type, field.cls.file) : undefined;
    if (declared) return { cls: declared, rule: "field-declared-type" };
  }
  const getter = index.getterOf(owner, expr.name);
  if (getter) {
    for (const value of getter.getter.returns) {
      const built = ctorClass(value, getter.cls.file, index);
      if (built) return { cls: built, rule: "field-ctor" };
    }
  }
  return undefined;
}

/** Names a sink row's receiver pattern is tested against: the receiver's last name, its class or type, its module. */
function receiverCandidates(expr: Expr, fn: FnIR, index: ProgramIndex): string[] {
  const out = new Set<string>();
  const last = lastName(expr);
  if (last !== undefined) out.add(last);
  if (expr.k === "var") {
    const imp = index.importOf(fn.file, expr.name);
    if (imp) {
      out.add(imp.from);
      out.add(moduleBase(imp.from));
    }
  }
  if (expr.k === "param" || expr.k === "var") {
    const typed = typeName(fn.params.find((param) => param.name === expr.name)?.type);
    if (typed) out.add(typed);
  }
  const resolved = receiverClass(expr, fn, index);
  if (resolved) out.add(resolved.cls.name);
  if (expr.k === "field") {
    const owner = isSelfExpr(expr.obj, fn) ? index.classOf(fn) : receiverClass(expr.obj, fn, index)?.cls;
    const field = owner ? index.fieldOf(owner, expr.name) : undefined;
    const typed = typeName(field?.field.type);
    if (typed) out.add(typed);
    // this.http = axios.create(...): the receiver is an instance of the library the factory came from.
    const value = field?.field.value;
    if (value?.k === "call" && value.callee.k === "field" && value.callee.obj.k === "var") {
      const imp = index.importOf(field!.cls.file, value.callee.obj.name);
      if (imp) out.add(moduleBase(imp.from));
    }
  }
  return [...out];
}

function matchSink(fn: FnIR, call: CallExpr, rows: readonly SinkRow[], index: ProgramIndex): SinkRow | undefined {
  if (call.k !== "call") return undefined;
  const callee = call.callee;
  const imports = index.importsOf(fn.file);
  if (callee.k === "var") {
    const name = callee.name;
    if (locallyBound(name, fn)) return undefined;
    for (const row of rows) {
      if (row.callee === undefined || row.callee.includes(".")) continue;
      if (row.requiresImport) {
        const imp = imports.find((item) => item.local === name && fromMatches(item.from, row.requiresImport!));
        if (!imp) continue;
        const names = new Set([name, imp.imported]);
        if (imp.imported === "default" || imp.imported === "*") names.add(moduleBase(imp.from));
        if (names.has(row.callee)) return row;
        continue;
      }
      if (name !== row.callee) continue;
      // The global (fetch) unless the file binds the name to its own package code.
      const imp = index.importOf(fn.file, name);
      if (imp && index.isPackageImport(imp)) continue;
      if (index.moduleFn(fn.file, name)) continue;
      return row;
    }
    return undefined;
  }
  if (callee.k !== "field") return undefined;
  const text = dottedText(callee);
  let candidates: string[] | undefined;
  for (const row of rows) {
    if (row.requiresImport && !imports.some((item) => fromMatches(item.from, row.requiresImport!))) continue;
    if (row.callee !== undefined) {
      if (row.callee.includes(".") && text === row.callee) return row;
      continue;
    }
    if (row.receiver === undefined || row.method === undefined) continue;
    if (!regex(row.method).test(callee.name)) continue;
    candidates ??= receiverCandidates(callee.obj, fn, index);
    const re = regex(row.receiver);
    if (candidates.some((name) => re.test(name))) return row;
  }
  return undefined;
}

/** A method of the class or its bases, as a binding. */
function methodBinding(cls: ClassIR | undefined, name: string, rule: ResolutionRule, index: ProgramIndex): CallBinding | undefined {
  const method = cls ? index.methodOf(cls, name) : undefined;
  return method ? { target: { fn: method.id }, rule } : undefined;
}

/** A resolver shared by resolveCalls and the summaries: the same rules in the same order everywhere. */
export function callResolver(facts: ProgramFacts, sinks: readonly SinkRow[]): CallResolver {
  const index = programIndex(facts);
  const rows = sinkRowsFor(facts.language, sinks);
  const resolve = resolverOf(facts, rows, index);
  // A binding depends only on the function and the call, never on argument values, and the summaries ask
  // again for every instantiation of a body: memoized per call expression and function.
  const memo = new WeakMap<CallExpr, Map<string, CallBinding | null>>();
  return (fn, call) => {
    let byFn = memo.get(call);
    if (!byFn) {
      byFn = new Map();
      memo.set(call, byFn);
    }
    const known = byFn.get(fn.id);
    if (known !== undefined) return known ?? undefined;
    const binding = resolve(fn, call);
    byFn.set(fn.id, binding ?? null);
    return binding;
  };
}

function resolverOf(facts: ProgramFacts, rows: readonly SinkRow[], index: ProgramIndex): CallResolver {
  return (fn, call) => {
    const row = matchSink(fn, call, rows, index);
    if (row) return { target: { sink: row.id }, rule: "sink-row" };
    if (call.k === "new") return undefined;
    const callee = call.callee;
    if (callee.k === "field") {
      const obj = callee.obj;
      const name = callee.name;
      if (isSelfExpr(obj, fn)) return methodBinding(index.classOf(fn), name, "self-call", index);
      if (isSuperExpr(obj)) {
        const cls = index.classOf(fn);
        for (const base of cls ? index.basesOf(cls) : []) {
          const found = methodBinding(base, name, "self-call", index);
          if (found) return found;
        }
        return undefined;
      }
      if (isClassSelfExpr(obj, fn)) return methodBinding(index.classOf(fn), name, "same-class", index);
      const viaField = receiverClass(obj, fn, index);
      if (viaField) return methodBinding(viaField.cls, name, viaField.rule, index);
      if (obj.k === "var" && !locallyBound(obj.name, fn)) {
        const member = index.namespaceMember(fn.file, obj.name, name);
        if (member?.fn) return { target: { fn: member.fn.id }, rule: "import" };
        if (member?.cls) return methodBinding(member.cls, name, "import", index);
        // A static call on a class the file defines or imports: Utils.encode(...).
        const cls = index.classByName(obj.name, fn.file);
        if (cls && cls.name === obj.name && (cls.file === fn.file || index.importOf(fn.file, obj.name))) return methodBinding(cls, name, "import", index);
      }
      return undefined; // never by unique name
    }
    if (callee.k !== "var") return undefined;
    const name = callee.name;
    if (locallyBound(name, fn)) return undefined;
    if (fn.owner !== undefined && RECEIVERLESS_SELF.has(facts.language)) {
      const self = methodBinding(index.classOf(fn), name, "self-call", index);
      if (self) return self;
    }
    // The import rule covers a name bound in the file's own module scope as well as one an import binds.
    const own = index.moduleFn(fn.file, name);
    if (own) return { target: { fn: own.id }, rule: "import" };
    const imported = index.importedFn(fn.file, name);
    if (imported) return { target: { fn: imported.id }, rule: "import" };
    if (index.importOf(fn.file, name)) return undefined; // bound to a library
    const all = index.fnsNamed(name);
    if (all.length === 1 && all[0]!.owner === undefined) return { target: { fn: all[0]!.id }, rule: "unique-receiverless" };
    return undefined;
  };
}

/**
 * True when an unbound call looks like it sends a request: a receiverless request word or bare verb
 * (`request(...)`, `get(...)`), or a request word or verb on the instance or on a transport receiver.
 * A receiver whose last word holds data (options, params, cache) never looks like a transport.
 */
export function looksLikeTransport(call: CallExpr, fn: FnIR): boolean {
  if (call.k !== "call") return false;
  const callee = call.callee;
  // A name whose last word holds data builds data (resolveRequestOptions, buildRequestBody): it sends nothing.
  if ((callee.k === "var" || callee.k === "field") && isDataReceiver(callee.name)) return false;
  if (callee.k === "var") return isRequestName(callee.name) || isBareVerb(callee.name);
  if (callee.k !== "field") return false;
  const method = callee.name;
  const receiver = dottedText(callee.obj) ?? lastName(callee.obj);
  const last = lastName(callee.obj);
  if (isDataReceiver(last) || isServerReceiver(receiver)) return false;
  if (isSelfExpr(callee.obj, fn)) return isRequestName(method) || isBareVerb(method);
  if (isTransportReceiver(last) || isTransportReceiver(receiver)) return isBareVerb(method) || isRequestName(method) || isTransportName(method);
  return false;
}

/** Strongly connected components of the call edges, callees first (iterative Tarjan). */
function tarjan(nodes: readonly string[], edges: ReadonlyMap<string, readonly string[]>): string[][] {
  let counter = 0;
  const indexOf = new Map<string, number>();
  const low = new Map<string, number>();
  const onStack = new Set<string>();
  const stack: string[] = [];
  const out: string[][] = [];
  const order = new Map(nodes.map((node, at) => [node, at]));
  const visit = (node: string, work: Array<{ node: string; next: number }>): void => {
    indexOf.set(node, counter);
    low.set(node, counter);
    counter += 1;
    stack.push(node);
    onStack.add(node);
    work.push({ node, next: 0 });
  };
  for (const root of nodes) {
    if (indexOf.has(root)) continue;
    const work: Array<{ node: string; next: number }> = [];
    visit(root, work);
    while (work.length) {
      const frame = work[work.length - 1]!;
      const next = edges.get(frame.node) ?? [];
      if (frame.next < next.length) {
        const target = next[frame.next]!;
        frame.next += 1;
        if (!indexOf.has(target)) visit(target, work);
        else if (onStack.has(target)) low.set(frame.node, Math.min(low.get(frame.node)!, indexOf.get(target)!));
        continue;
      }
      work.pop();
      const parent = work[work.length - 1];
      if (parent) low.set(parent.node, Math.min(low.get(parent.node)!, low.get(frame.node)!));
      if (low.get(frame.node) === indexOf.get(frame.node)) {
        const component: string[] = [];
        for (;;) {
          const member = stack.pop()!;
          onStack.delete(member);
          component.push(member);
          if (member === frame.node) break;
        }
        component.sort((a, b) => (order.get(a) ?? 0) - (order.get(b) ?? 0));
        out.push(component);
      }
    }
  }
  return out;
}

/** Bind every call of every function; list the unbound ones that look like a transport; order the components. */
export function resolveCalls(facts: ProgramFacts, sinks: readonly SinkRow[]): CallGraph {
  const resolve = callResolver(facts, sinks);
  const calls: ResolvedCall[] = [];
  const unresolved: CallGraph["unresolved"] = [];
  const edges = new Map<string, string[]>();
  const known = new Set(facts.fns.map((fn) => fn.id));
  for (const fn of facts.fns) {
    const targets: string[] = [];
    for (const { expr, at } of fn.calls) {
      const binding = resolve(fn, expr);
      if (binding) {
        calls.push({ caller: fn.id, at, target: binding.target, rule: binding.rule });
        if ("fn" in binding.target && known.has(binding.target.fn) && !targets.includes(binding.target.fn)) targets.push(binding.target.fn);
      } else if (looksLikeTransport(expr, fn)) {
        unresolved.push({ caller: fn.id, at, text: exprText(expr) });
      }
    }
    edges.set(fn.id, targets);
  }
  return { calls, unresolved, sccs: tarjan(facts.fns.map((fn) => fn.id), edges) };
}
