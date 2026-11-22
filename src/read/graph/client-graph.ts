// The client graph: every public call path a user of the SDK can type, walked from the entry the
// consumer constructs or imports, and the request facts each path reaches. From a client class it
// follows constructor fields (this.emails = new Emails(this), self.v1 = V1Services(...)), typed field
// declarations, getters that return a new resource (TypeScript getters, Python @property and
// @cached_property), string-keyed lazy tables (stripe-python _subservices read by __getattr__) and base
// classes. From a module entry it takes the exported functions, the static and class methods of the
// exported resource classes, objects of functions, namespace exports, re-exports and the lazy names a
// module __getattr__ serves. Private functions a public method calls are reached through the call graph.
// Iterative, with a cap on classes and methods, so a cycle of resources (a.b.a) or a huge SDK ends.
import type { LanguageId } from "../../lang.js";
import type { CallGraph } from "../eval/callgraph.js";
import { programIndex, typeName, type ProgramIndex } from "../eval/program.js";
import { emitSend, implOf, type Summary } from "../eval/summaries.js";
import type { ClassIR, Expr, FnIR, ProgramFacts } from "../facts.js";
import { pythonModuleFile } from "../frontends/python.js";
import type { EntryPlan, MethodNode, RequestFact } from "../model.js";
import { exprsOf } from "./entry.js";

/** Languages whose facts are narrowed to what the client graph reaches (design 4.1). Landing B adds its languages here. */
export const CLIENT_GRAPH_LANGUAGES: ReadonlySet<LanguageId> = new Set<LanguageId>(["ts", "js", "python"]);

export interface ClientGraph {
  entry?: EntryPlan;
  methods: MethodNode[];
  /** FnIR ids of the public methods and of every function they call. */
  reachedFns: Set<string>;
}

/** Addition to design 2.12: the call graph for reach, and the facts sendsOf kept, so method requests carry the kept ids. */
export interface ClientGraphOptions {
  graph?: CallGraph;
  emitted?: readonly RequestFact[];
}

/** Classes expanded at most; methods listed at most. Bounds on output, not on depth. */
const MAX_CLASSES = 5000;
const MAX_METHODS = 50_000;
/** Call paths longer than this many segments are not followed (a.b.a.b...). */
const MAX_PATH_SEGMENTS = 10;

const HIDDEN = /^(constructor|__init__|__new__|__getattr__|__getattribute__|__call__|__repr__|__str__|__enter__|__exit__|__aenter__|__aexit__|__del__|__eq__|__hash__|<init>|<module>)$/;

function isPublicName(name: string): boolean {
  return !name.startsWith("_") && !name.startsWith("#") && !name.startsWith("<") && !HIDDEN.test(name);
}

function join(prefix: string, name: string): string {
  return prefix ? `${prefix}.${name}` : name;
}

/** The literal strings of an expression, in order (a lazy-table row: ["stripe._customer_service", "CustomerService"]). */
function literalsOf(expr: Expr): string[] {
  const out: string[] = [];
  for (const item of exprsOf([expr])) if (item.k === "lit") out.push(item.v);
  return out.reverse();
}

class Walk {
  readonly idx: ProgramIndex;
  readonly methods: MethodNode[] = [];
  readonly methodFns: FnIR[] = [];
  private readonly expanded = new Set<string>();
  private readonly paths = new Set<string>();
  private readonly queue: Array<{ cls: ClassIR; prefix: string; statics: boolean }> = [];
  private readonly emittedBySite = new Map<string, string>();
  private readonly emittedIds: Set<string> | undefined;

  constructor(
    readonly facts: ProgramFacts,
    readonly summaries: ReadonlyMap<string, Summary>,
    options: ClientGraphOptions,
  ) {
    this.idx = programIndex(facts);
    if (options.emitted) {
      this.emittedIds = new Set(options.emitted.map((fact) => fact.id));
      for (const fact of options.emitted) this.emittedBySite.set(`${fact.site.file}:${fact.site.line}|${fact.shape}`, fact.id);
    }
  }

  /** The class `name` defined in a file, or re-exported by it. */
  classIn(file: string, name: string): ClassIR | undefined {
    return this.facts.classes.find((cls) => cls.file === file && cls.name === name) ?? this.idx.classByName(name, file);
  }

  /**
   * Python: the class an import of the file binds `name` to, through the whole dotted module name
   * (two services of one name in stripe/treasury and stripe/test_helpers/treasury stay apart).
   */
  importedClass(name: string, fromFile: string): ClassIR | undefined {
    if (this.facts.language !== "python") return undefined;
    const imp = this.idx.importOf(fromFile, name);
    if (!imp || imp.imported === "*") return undefined;
    const file = pythonModuleFile(this.facts.files, fromFile, imp.from);
    return file ? this.classIn(file, imp.imported) : undefined;
  }

  /** A class by a type or constructor name as a file sees it, else the one class of the package with that name. */
  classNamed(raw: string, fromFile: string): ClassIR | undefined {
    const bare = typeName(raw);
    const imported = bare ? this.importedClass(bare, fromFile) : undefined;
    if (imported) return imported;
    const found = this.idx.classByName(raw, fromFile);
    if (found) return found;
    const name = typeName(raw);
    if (!name) return undefined;
    const all = this.facts.classes.filter((cls) => cls.name === name);
    return all.length === 1 ? all[0] : (all.find((cls) => cls.exported) ?? undefined);
  }

  /** The resource class an expression builds: new X(...), X(...) on a package class, or the first such inside it. */
  classBuiltBy(expr: Expr, fromFile: string): ClassIR | undefined {
    for (const item of exprsOf([expr])) {
      if (item.k === "new") {
        const cls = this.classNamed(item.type, fromFile);
        if (cls) return cls;
      }
      if (item.k === "call" && item.callee.k === "var") {
        const cls = this.idx.classByName(item.callee.name, fromFile);
        if (cls && cls.name === typeName(item.callee.name)) return cls;
      }
    }
    return undefined;
  }

  /** A lazy-table row: [module, class] names the class in that module; otherwise the first literal that names a class. */
  lazyTarget(names: readonly string[], fromFile: string): ClassIR | undefined {
    if (names.length >= 2 && this.facts.language === "python") {
      const file = pythonModuleFile(this.facts.files, fromFile, names[0]!);
      const found = file ? this.classIn(file, names[1]!) : undefined;
      if (found) return found;
    }
    return names.map((name) => this.classNamed(name.split(".").pop() ?? name, fromFile)).find((found) => found !== undefined);
  }

  enqueue(cls: ClassIR | undefined, prefix: string, statics: boolean): void {
    if (!cls || this.expanded.size >= MAX_CLASSES) return;
    if (prefix.split(".").length > MAX_PATH_SEGMENTS) return;
    this.queue.push({ cls, prefix, statics });
  }

  /** A class and its bases, nearest first. */
  hierarchy(cls: ClassIR): ClassIR[] {
    return [cls, ...this.idx.basesOf(cls)];
  }

  /** Methods of a class and its bases a user can call, each name once (an override hides its base). */
  callable(cls: ClassIR, statics: boolean): FnIR[] {
    const seen = new Set<string>();
    const out: FnIR[] = [];
    for (const one of this.hierarchy(cls)) {
      const getters = new Set(one.getters.map((getter) => getter.name));
      const listed = one.methods.map((id) => this.idx.fnById.get(id)).filter((fn): fn is FnIR => fn !== undefined);
      const own = listed.length ? listed : this.facts.fns.filter((fn) => fn.file === one.file && fn.owner === one.name);
      for (const fn of own) {
        if (seen.has(fn.name)) continue;
        seen.add(fn.name);
        if (fn.visibility !== "public" || !isPublicName(fn.name) || getters.has(fn.name)) continue;
        if (statics && !fn.isStatic) continue;
        out.push(fn);
      }
    }
    return out;
  }

  addMethod(callPath: string, fn: FnIR, aliasOf?: string): void {
    if (this.methods.length >= MAX_METHODS || this.paths.has(callPath)) return;
    this.paths.add(callPath);
    const summary = this.summaries.get(fn.id);
    const requests = new Set<string>();
    let unread = summary?.unread.length ?? 0;
    for (const send of summary?.sends ?? []) {
      const out = emitSend(this.facts, fn, send);
      if (out.unread) unread += 1;
      for (const fact of out.requests) {
        const kept = this.emittedBySite.get(`${fact.site.file}:${fact.site.line}|${fact.shape}`);
        if (kept) requests.add(kept);
        else if (!this.emittedIds || this.emittedIds.has(fact.id)) requests.add(fact.id);
      }
    }
    this.methods.push({
      callPath,
      impl: implOf(fn),
      params: fn.params.map((param) => ({ name: param.name, optional: param.default !== undefined || param.variadic, variadic: param.variadic, ...(param.type ? { type: param.type } : {}) })),
      ...(fn.isStatic ? { isStatic: true } : {}),
      ...(fn.isAsync ? { isAsync: true } : {}),
      ...(aliasOf ? { aliasOf } : {}),
      requests: [...requests],
      unread,
    });
    this.methodFns.push(fn);
  }

  /** One class at one prefix: its methods, then the resources it holds. */
  expand(cls: ClassIR, prefix: string, statics: boolean): void {
    for (const fn of this.callable(cls, statics)) this.addMethod(join(prefix, fn.name), fn);
    if (statics) return;
    for (const one of this.hierarchy(cls)) {
      for (const field of one.fields) {
        if (!isPublicName(field.name)) continue;
        const built = field.value ? this.classBuiltBy(field.value, one.file) : undefined;
        const typed = !built && field.type ? this.classNamed(field.type, one.file) : undefined;
        this.enqueue(built ?? typed, join(prefix, field.name), false);
      }
      for (const getter of one.getters) {
        if (!isPublicName(getter.name)) continue;
        for (const value of getter.returns) {
          const built = this.classBuiltBy(value, one.file);
          if (built) {
            this.enqueue(built, join(prefix, getter.name), false);
            break;
          }
        }
      }
      // stripe-python: _subservices = {"customers": ["stripe._customer_service", "CustomerService"]} read by __getattr__.
      const table = one.lazyTable?.table;
      if (table?.k === "obj") {
        for (const entry of table.entries) {
          if (!isPublicName(entry.key)) continue;
          this.enqueue(this.lazyTarget(literalsOf(entry.value), one.file), join(prefix, entry.key), false);
        }
      }
    }
  }

  run(): void {
    while (this.queue.length > 0 && this.methods.length < MAX_METHODS) {
      const next = this.queue.shift()!;
      const key = `${next.cls.id}|${next.statics}`;
      if (this.expanded.has(key)) continue;
      this.expanded.add(key);
      this.expand(next.cls, next.prefix, next.statics);
    }
  }

  /** What one export name of a module entry gives: a function, a class (static or instance surface), an object of functions, a namespace. */
  exportTarget(name: string, id: string): void {
    const fn = this.idx.fnById.get(id);
    if (fn) {
      if (fn.visibility === "public") this.addMethod(name, fn);
      return;
    }
    const cls = this.idx.classById.get(id);
    if (cls) {
      // A resource class of a module SDK is called on the class (resend.Emails.send); a client class is constructed first.
      const statics = this.callable(cls, true);
      this.enqueue(cls, name, statics.length > 0);
      return;
    }
    if (id.endsWith("#*")) {
      const file = id.slice(0, -2);
      for (const one of this.facts.fns) if (one.file === file && one.owner === undefined && one.visibility === "public" && isPublicName(one.name)) this.addMethod(join(name, one.name), one);
      for (const one of this.facts.classes) if (one.file === file && one.exported) this.exportTarget(join(name, one.name), one.id);
      return;
    }
    const constant = Object.hasOwn(this.facts.constants, id) ? this.facts.constants[id] : undefined;
    if (!constant) {
      // A lazy name a module __getattr__ serves may be a whole module file: its public functions and classes.
      if (this.facts.files.includes(id)) this.exportTarget(name, `${id}#*`);
      return;
    }
    if (constant.k === "obj") {
      const file = id.slice(0, id.lastIndexOf("#"));
      for (const entry of constant.entries) {
        if (!isPublicName(entry.key)) continue;
        if (entry.value.k === "lambda") {
          const target = this.idx.fnById.get(entry.value.fn);
          if (target) this.addMethod(join(name, entry.key), target);
        } else if (entry.value.k === "var") {
          const target = this.idx.moduleFn(file, entry.value.name) ?? this.idx.importedFn(file, entry.value.name);
          if (target) this.addMethod(join(name, entry.key), target);
        }
      }
      return;
    }
    const built = this.classBuiltBy(constant, id.slice(0, id.lastIndexOf("#")));
    if (built) this.enqueue(built, name, false);
  }

  fromEntry(entry: EntryPlan): void {
    const names = this.facts.entry.names;
    if (entry.kind === "class") {
      const id = entry.exportName !== undefined && Object.hasOwn(names, entry.exportName) ? names[entry.exportName] : undefined;
      const root = (id ? this.idx.classById.get(id) : undefined) ?? (entry.exportName ? this.classNamed(entry.exportName, this.facts.files[0] ?? "") : undefined);
      this.enqueue(root, "", false);
      this.run();
      return;
    }
    for (const [name, id] of Object.entries(names)) if (name !== "default" && isPublicName(name)) this.exportTarget(name, id);
    for (const [name, id] of Object.entries(this.facts.entry.lazy)) if (isPublicName(name) && !Object.hasOwn(names, name)) this.exportTarget(name, id);
    for (const file of this.facts.entry.reexports) {
      for (const fn of this.facts.fns) if (fn.file === file && fn.owner === undefined && fn.visibility === "public" && isPublicName(fn.name) && !Object.hasOwn(names, fn.name)) this.addMethod(fn.name, fn);
    }
    this.run();
  }

  /** The public methods and every function they reach through the call graph. */
  reached(graph: CallGraph | undefined): Set<string> {
    const out = new Set(this.methodFns.map((fn) => fn.id));
    if (!graph) return out;
    const edges = new Map<string, string[]>();
    for (const call of graph.calls) {
      if (!("fn" in call.target)) continue;
      const list = edges.get(call.caller);
      if (list) list.push(call.target.fn);
      else edges.set(call.caller, [call.target.fn]);
    }
    const stack = [...out];
    while (stack.length > 0) {
      const id = stack.pop()!;
      for (const next of edges.get(id) ?? []) {
        if (out.has(next)) continue;
        out.add(next);
        stack.push(next);
      }
    }
    return out;
  }
}

/**
 * Walks from the entry: constructor fields, getters that return `new X`, string-keyed lazy tables, re-exports,
 * static resource classes of a module entry. Private methods a public method calls are reached.
 */
export function clientGraph(facts: ProgramFacts, summaries: ReadonlyMap<string, Summary>, entry: EntryPlan | undefined, options: ClientGraphOptions = {}): ClientGraph {
  if (!entry) return { methods: [], reachedFns: new Set() };
  const walk = new Walk(facts, summaries, options);
  walk.fromEntry(entry);
  return { entry, methods: walk.methods, reachedFns: walk.reached(options.graph) };
}

/** The request fact ids a client graph's methods reach. */
export function reachedRequests(graph: ClientGraph): Set<string> {
  const out = new Set<string>();
  for (const method of graph.methods) for (const id of method.requests) out.add(id);
  return out;
}
