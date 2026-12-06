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
import { fieldClass, type CallGraph } from "../eval/callgraph.js";
import { programIndex, typeName, type ProgramIndex } from "../eval/program.js";
import { emitSend, implOf, type Summary } from "../eval/summaries.js";
import { builtByOf, isAbsent, joinValues, type Value } from "../eval/values.js";
import type { ClassIR, Expr, FnIR, ProgramFacts } from "../facts.js";
import type { BodyBinding, BodyFieldBinding, EntryPlan, MethodNode, MethodRoute, ParamRef, RequestFact, UnreadSite } from "../model.js";
import { exprsOf, factoryResources } from "./entry.js";

/** Languages whose facts are narrowed to what the client graph reaches (design 4.1). Landing B adds its languages here. */
export const CLIENT_GRAPH_LANGUAGES: ReadonlySet<LanguageId> = new Set<LanguageId>(["ts", "js", "python"]);

export interface ClientGraph {
  entry?: EntryPlan;
  methods: MethodNode[];
  /** FnIR ids of the public methods and of every function they call. */
  reachedFns: Set<string>;
  /**
   * For a method that reached no request of the evaluator's: the functions (by impl name) it reaches through
   * the call graph. assemble links it to a fact another producer read in one of them (a generator pack read
   * Fern's private `__retrieve`, which the public `retrieve` calls).
   */
  reach?: Map<string, MethodReach>;
}

/** What one method reaches: functions through the call graph, as "<file>#<impl>" (two classes of one name in two files stay apart), and its own body's lines (a request sent from a closure inside it). */
export interface MethodReach {
  impls: Set<string>;
  file: string;
  from: number;
  to: number;
}

/** A model ParamRef for a method parameter and a key path inside it. */
function paramRef(ref: ParamRef, keyPath: readonly string[]): ParamRef {
  return { index: ref.index, name: ref.name, ...(keyPath.length ? { keyPath: [...keyPath] } : {}) };
}

/** The parameter a value is, whole or as one key path: a param value, or a string that is one parameter hole. */
function paramOf(value: Value): ParamRef | undefined {
  if (value.t === "param") return value.ref;
  if (value.t !== "str") return undefined;
  // html: payload.react ? await render(payload.react) : payload.html: the alternatives the reader could read
  // all name one key of the argument; the others are values it computed and could not read.
  let found: ParamRef | undefined;
  for (const alt of value.v.alts) {
    const [only, ...rest] = alt;
    if (only && rest.length === 0 && "hole" in only && only.param) {
      if (found && (found.index !== only.param.index || (found.keyPath ?? []).join(".") !== (only.param.keyPath ?? []).join("."))) return undefined;
      found = only.param;
      continue;
    }
    if (!alt.every((part) => "unknown" in part)) return undefined;
  }
  return found;
}

/** What made a value unknown, as a short name for a reviewer: "call renameFields" gives renameFields. */
function opaqueWhy(value: Value): string {
  const built = builtByOf(value);
  if (built !== undefined) return built.split(".").pop() ?? built;
  if (value.t === "unknown") return value.why.replace(/^call /, "");
  if (value.t === "str") {
    const part = value.v.alts.flat().find((item) => "unknown" in item);
    if (part && "unknown" in part) return part.unknown.replace(/^call /, "");
  }
  return "not read";
}

/** The one object an element-wise or nested value stands for: an object, or a list whose elements are objects. */
function objectOf(value: Value): Extract<Value, { t: "obj" }> | undefined {
  if (value.t === "obj") return value;
  if (value.t !== "arr" || value.items.length === 0 || !value.items.every((item) => item.t === "obj")) return undefined;
  const joined = joinValues(value.items);
  return joined.t === "obj" ? joined : undefined;
}

/** The key under `root` that `path` names: root + [key] (an object), or root + [key, "[]"] (each element of a list). */
function childKey(root: ParamRef, ref: ParamRef): string | undefined {
  if (root.index !== ref.index) return undefined;
  const rootPath = root.keyPath ?? [];
  const path = ref.keyPath ?? [];
  if (!rootPath.every((key, index) => path[index] === key)) return undefined;
  const rest = path.slice(rootPath.length);
  if (rest.length === 1 && rest[0] !== "[]") return rest[0];
  if (rest.length === 2 && rest[0] !== "[]" && rest[1] === "[]") return rest[0];
  return undefined;
}

/** The object a key path is read off: the parent of a key, or of a key and its "[]" element step. */
function parentOf(ref: ParamRef): ParamRef | undefined {
  const path = ref.keyPath ?? [];
  const cut = path[path.length - 1] === "[]" ? 2 : 1;
  return path.length >= cut ? paramRef(ref, path.slice(0, -cut)) : undefined;
}

/**
 * The fields of an object value read off one parameter: each entry is a key of `base` (wire key to the key it
 * is read from), a nested object (or list of objects) of the same, or a value the reader lost (opaque).
 * Undefined when an entry is read off another parameter or another object, so the keys cannot be named
 * relative to one argument. Key order does not matter: the object is found before the entries are read.
 */
function fieldsOf(value: Extract<Value, { t: "obj" }>, base: ParamRef | undefined): { base: ParamRef; fields: BodyFieldBinding[] } | undefined {
  const entries = Object.entries(value.entries);
  const nestedOf = new Map<string, { base: ParamRef; fields: BodyFieldBinding[] }>();
  let root = base;
  for (const [wire, entry] of entries) {
    const ref = paramOf(entry);
    if (ref && !root) root = parentOf(ref);
    const inner = ref ? undefined : objectOf(entry);
    const nested = inner ? fieldsOf(inner, undefined) : undefined;
    if (nested) nestedOf.set(wire, nested);
  }
  // Only nested values: the argument is the one their keys hang off (template.id read off payload.template).
  if (!root) for (const nested of nestedOf.values()) root ??= parentOf(nested.base);
  if (!root) return undefined;
  const fields: BodyFieldBinding[] = [];
  for (const [wire, entry] of entries) {
    const ref = paramOf(entry);
    if (ref) {
      const keyPath = ref.keyPath ?? [];
      if (keyPath.length === 0 || keyPath[keyPath.length - 1] === "[]") return undefined;
      const parent = paramRef(ref, keyPath.slice(0, -1));
      if (root.index !== parent.index || (root.keyPath ?? []).join(".") !== (parent.keyPath ?? []).join(".")) return undefined;
      fields.push({ wire, from: keyPath[keyPath.length - 1]! });
      continue;
    }
    const nested = nestedOf.get(wire);
    // A nested object, or each element of a list, whose keys are read off one key of the same argument
    // (template.id off payload.template, attachments[].contentType off payload.attachments).
    const from = nested ? childKey(root, nested.base) : undefined;
    if (nested && from !== undefined) {
      fields.push({ wire, from, inner: nested.fields });
      continue;
    }
    if (entry.t === "obj" || entry.t === "arr") {
      fields.push({ wire, from: wire, opaque: opaqueWhy(entry) });
      continue;
    }
    // A constant the method writes itself is not the caller's; a lost value is sent as given.
    if (entry.t === "str" && entry.v.alts.every((alt) => alt.every((part) => "lit" in part))) continue;
    fields.push({ wire, from: wire, opaque: opaqueWhy(entry) });
  }
  return { base: root, fields };
}

/**
 * The body binding of one send, in terms of the method's own parameters. A body the reader saw and could not
 * tie to them (a FormData builder, an object whose every key it lost) is opaque on `fallback`, the parameter
 * an untraced body is placed in by convention, so the adapter never promises its keys. Undefined with no body.
 * A list of objects read off each element of a parameter (emails.batch) binds the element: `keyPath` ends in "[]".
 */
export function bodyBindingOf(value: Value | undefined, fallback?: ParamRef): BodyBinding | undefined {
  if (!value) return undefined;
  const whole = paramOf(value);
  if (whole) return { kind: "param", ref: whole };
  const lost = (): BodyBinding | undefined => (fallback ? { kind: "opaque", ref: fallback } : undefined);
  if (isAbsent(value)) return undefined;
  const object = objectOf(value);
  if (!object) return lost();
  const entries = Object.entries(object.entries);
  const params = entries.map(([wire, entry]) => ({ wire, param: paramOf(entry) }));
  // {"title": title, "body": body}: each key a whole parameter (a Python flat client).
  if (value.t === "obj" && entries.length > 0 && params.every((row) => row.param && (row.param.keyPath ?? []).length === 0) && new Set(params.map((row) => row.param!.index)).size > 1) {
    return { kind: "params", fields: params.map((row) => ({ wire: row.wire, param: row.param! })) };
  }
  const read = fieldsOf(object, undefined);
  if (!read) return lost();
  // A list body must be read off each element of one parameter, or its keys are not the caller's.
  if (value.t === "arr" && (read.base.keyPath ?? []).at(-1) !== "[]") return lost();
  const followed = read.fields.filter((field) => !field.opaque);
  // Nothing was followed to a key of the argument: the argument went through code the reader could not see.
  if (followed.length === 0) return { kind: "opaque", ref: read.base };
  return { kind: "fields", ref: read.base, fields: read.fields, rest: object.open };
}

/** The query binding of one send: the parameter whose keys become the query string. */
function queryBindingOf(value: Value | undefined): ParamRef | undefined {
  if (!value) return undefined;
  const whole = paramOf(value);
  if (whole) return whole;
  if (value.t !== "obj") return undefined;
  const read = fieldsOf(value, undefined);
  return read && read.fields.every((field) => !field.opaque && field.wire === field.from) ? read.base : undefined;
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
/** Functions one method's reach walk visits at most: a public method reaches its request in a few calls. */
const MAX_REACH = 64;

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
  /** `chain`: the classes from the entry down to this one, so a walk never re-enters a class on its own path. */
  private readonly queue: Array<{ cls: ClassIR; prefix: string; statics: boolean; aliasOf?: string; chain: readonly string[] }> = [];
  private readonly emittedBySite = new Map<string, RequestFact>();
  private readonly emittedIds: Set<string> | undefined;

  constructor(
    readonly facts: ProgramFacts,
    readonly summaries: ReadonlyMap<string, Summary>,
    options: ClientGraphOptions,
  ) {
    this.idx = programIndex(facts);
    if (options.emitted) {
      this.emittedIds = new Set(options.emitted.map((fact) => fact.id));
      for (const fact of options.emitted) this.emittedBySite.set(`${fact.site.file}:${fact.site.line}|${fact.shape}`, fact);
    }
  }

  /** The class `name` defined in a file, or re-exported by it. */
  classIn(file: string, name: string): ClassIR | undefined {
    return this.facts.classes.find((cls) => cls.file === file && cls.name === name) ?? this.idx.classByName(name, file);
  }

  /**
   * A class by a type or constructor name as a file sees it (its import, through the whole dotted module name in
   * Python, so services of one name in stripe/treasury and stripe/test_helpers/treasury stay apart), else the
   * one class of the package with that name.
   */
  classNamed(raw: string, fromFile: string): ClassIR | undefined {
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
      for (const file of this.idx.moduleFiles(fromFile, names[0]!)) {
        const found = this.classIn(file, names[1]!);
        if (found) return found;
      }
    }
    return names.map((name) => this.classNamed(name.split(".").pop() ?? name, fromFile)).find((found) => found !== undefined);
  }

  /**
   * A class to expand at a prefix. A class already on the path that leads here is a back reference (a resource
   * that keeps its client: `constructor(private readonly resend: Resend)`), never a resource: walking it again
   * under an alias re-expanded the whole client below every prefix (audiences.resend.segments.resend...).
   */
  enqueue(cls: ClassIR | undefined, prefix: string, statics: boolean, aliasOf?: string, chain: readonly string[] = []): void {
    if (!cls || this.expanded.size >= MAX_CLASSES) return;
    if (prefix.split(".").length > MAX_PATH_SEGMENTS || chain.includes(cls.id)) return;
    this.queue.push({ cls, prefix, statics, ...(aliasOf !== undefined ? { aliasOf } : {}), chain });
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
        // Ruby's initialize is the constructor, private whatever the class body says: Formo.new calls it, never a caller.
        if (this.facts.language === "ruby" && fn.name === "initialize") continue;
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
    const impl = implOf(fn);
    const requests = new Set<string>();
    const routes: MethodRoute[] = [];
    const unreadSites: UnreadSite[] = [...(summary?.unread ?? [])];
    const first = fn.params[0];
    const fallback = first ? { index: first.index, name: first.name } : undefined;
    let unread = summary?.unread.length ?? 0;
    for (const send of summary?.sends ?? []) {
      const out = emitSend(this.facts, fn, send);
      if (out.unread) unread += 1;
      // call(verb, id) { fetch(`/orders/${id}`, { method: verb }) }: the verb is the caller's, so the request is
      // read at the callers (orders.get sends GET /orders/{id} through it); this method only forwards it.
      const callerVerb = "param" in send.verb && send.verb.default === undefined;
      if (out.unread && !(callerVerb && out.unread.reason === "verb-unknown")) unreadSites.push(out.unread);
      // A GET or HEAD carries no body the reader lost; only a verb that sends one gets the opaque fallback.
      const sendsBody = !("value" in send.verb) || (send.verb.value !== "GET" && send.verb.value !== "HEAD");
      const body = bodyBindingOf(send.body, sendsBody ? fallback : undefined);
      const query = queryBindingOf(send.query);
      for (const fact of out.requests) {
        const kept = this.emittedBySite.get(`${fact.site.file}:${fact.site.line}|${fact.shape}`);
        let id: string | undefined;
        if (kept) id = kept.id;
        else if (!this.emittedIds || this.emittedIds.has(fact.id)) id = fact.id;
        if (id === undefined) continue;
        requests.add(id);
        // The fact this method's own send gives carries the binding in this method's parameters; the kept one may be another method's.
        const emittedAt = kept?.impl ?? fact.impl;
        routes.push({
          request: id,
          site: kept?.site ?? fact.site,
          shape: kept?.shape ?? fact.shape,
          path: fact.pathTemplate,
          holes: fact.binding?.holes ?? fact.segments.filter((segment) => "hole" in segment).map(() => undefined),
          ...(body ? { body } : {}),
          ...(query ? { query } : {}),
          via: emittedAt !== impl ? [emittedAt.split(".").pop() ?? emittedAt] : [],
        });
      }
    }
    const node: MethodNode = {
      callPath,
      impl,
      params: fn.params.map((param) => ({ name: param.name, optional: param.default !== undefined || param.optional === true || param.variadic, variadic: param.variadic, ...(param.type ? { type: param.type } : {}) })),
      ...(fn.isStatic ? { isStatic: true } : {}),
      ...(fn.isAsync ? { isAsync: true } : {}),
      ...(aliasOf ? { aliasOf } : {}),
      requests: [...requests],
      unread,
      file: fn.file,
      routes,
      unreadSites,
    };
    this.methods.push(node);
    this.methodFns.push(fn);
  }

  /** `this.audiences = this.segments`: a public field that holds another field of the same class. */
  aliasTarget(cls: ClassIR, field: ClassIR["fields"][number]): string | undefined {
    const value = field.value;
    if (value?.k !== "field" || value.obj.k !== "var" || !/^(this|self)$/.test(value.obj.name) || value.name === field.name) return undefined;
    return this.hierarchy(cls).some((one) => one.fields.some((other) => other.name === value.name)) ? value.name : undefined;
  }

  /** The resource a getter returns when it returns a field of the class (`return self._accounts`): what the field is built as, else its declared type. */
  fieldClass(cls: ClassIR, value: Expr): ClassIR | undefined {
    if (value.k !== "field" || value.obj.k !== "var" || !/^(this|self)$/.test(value.obj.name)) return undefined;
    for (const one of this.hierarchy(cls)) {
      const field = one.fields.find((entry) => entry.name === value.name);
      if (!field) continue;
      return (field.value ? this.classBuiltBy(field.value, one.file) : undefined) ?? (field.type ? this.classNamed(field.type, one.file) : undefined);
    }
    return undefined;
  }

  /** One class at one prefix: its methods, then the resources it holds. Under an alias every path names the original's. */
  expand(cls: ClassIR, prefix: string, statics: boolean, aliasOf: string | undefined, chain: readonly string[]): void {
    for (const fn of this.callable(cls, statics)) this.addMethod(join(prefix, fn.name), fn, aliasOf !== undefined ? join(aliasOf, fn.name) : undefined);
    if (statics) return;
    const below = [...chain, cls.id];
    for (const one of this.hierarchy(cls)) {
      for (const field of one.fields) {
        if (!isPublicName(field.name)) continue;
        const built = field.value ? this.classBuiltBy(field.value, one.file) : undefined;
        const typed = !built && field.type ? this.classNamed(field.type, one.file) : undefined;
        const resource = built ?? typed;
        this.enqueue(resource, join(prefix, field.name), false, aliasOf !== undefined ? join(aliasOf, field.name) : undefined, below);
        // Resend sets this.audiences = this.segments: the same resource under a second name, walked again as an alias.
        const target = resource ? undefined : this.aliasTarget(one, field);
        const original = target ? one.fields.find((other) => other.name === target) : undefined;
        const aliased = original?.value ? this.classBuiltBy(original.value, one.file) : original?.type ? this.classNamed(original.type, one.file) : undefined;
        if (target && aliased) this.enqueue(aliased, join(prefix, field.name), false, join(aliasOf ?? prefix, target), below);
      }
      for (const getter of one.getters) {
        if (!isPublicName(getter.name)) continue;
        for (const value of getter.returns) {
          const built = this.classBuiltBy(value, one.file) ?? this.fieldClass(cls, value);
          if (built) {
            this.enqueue(built, join(prefix, getter.name), false, aliasOf !== undefined ? join(aliasOf, getter.name) : undefined, below);
            break;
          }
        }
      }
      // stripe-python: _subservices = {"customers": ["stripe._customer_service", "CustomerService"]} read by __getattr__.
      const table = one.lazyTable?.table;
      if (table?.k === "obj") {
        for (const entry of table.entries) {
          if (!isPublicName(entry.key)) continue;
          this.enqueue(this.lazyTarget(literalsOf(entry.value), one.file), join(prefix, entry.key), false, aliasOf !== undefined ? join(aliasOf, entry.key) : undefined, below);
        }
      }
    }
  }

  run(): void {
    while (this.queue.length > 0 && this.methods.length < MAX_METHODS) {
      const next = this.queue.shift()!;
      // A class is expanded once, and once more per alias prefix: an alias walk ends with the original's paths.
      const key = next.aliasOf !== undefined ? `${next.cls.id}|${next.statics}|alias:${next.prefix}` : `${next.cls.id}|${next.statics}`;
      if (this.expanded.has(key)) continue;
      this.expanded.add(key);
      this.expand(next.cls, next.prefix, next.statics, next.aliasOf, next.chain);
    }
  }

  /** What one export name of a module entry gives: a function, a class (static or instance surface), an object of functions, a namespace. */
  exportTarget(name: string, id: string): void {
    const fn = this.idx.fnById.get(id);
    if (fn) {
      if (fn.visibility === "public") this.addMethod(name, fn);
      // A factory that returns its resources: createClient().forms.list(), walked under createClient.forms.
      for (const resource of factoryResources(fn)) this.enqueue(this.classNamed(resource.type, fn.file), join(name, resource.key), false);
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

  /**
   * Exported classes a user constructs on the same client as the root: openapi-generator and swagger-codegen
   * Python export one API class per tag (AccessRequestsApi(api_client), UsersApi(api_client)), each holding the
   * shared ApiClient in a field. When the root is such a class or that client itself, every exported class whose
   * field holds the same client is an entry too, walked under its export name. A class is never added by its
   * name alone: its field must resolve to the client by a constructor, a declared type or the default the
   * constructor builds.
   */
  siblingEntries(root: ClassIR): Array<{ cls: ClassIR; name: string }> {
    const clientOf = (cls: ClassIR): ClassIR | undefined => {
      for (const field of cls.fields) {
        const held = fieldClass(cls, field.name, this.idx)?.cls;
        if (held && held.id !== cls.id) return held;
      }
      return undefined;
    };
    const shared = clientOf(root) ?? root;
    const out: Array<{ cls: ClassIR; name: string }> = [];
    const seen = new Set<string>([root.id]);
    for (const [name, id] of Object.entries(this.facts.entry.names)) {
      if (name === "default" || !isPublicName(name) || seen.has(id)) continue;
      const cls = this.idx.classById.get(id);
      if (!cls || clientOf(cls)?.id !== shared.id) continue;
      seen.add(id);
      out.push({ cls, name });
    }
    return out;
  }

  /** The class a class entry walked from; its file is handed on with the entry. */
  rootClass?: ClassIR;

  fromEntry(entry: EntryPlan): void {
    const names = this.facts.entry.names;
    if (entry.kind === "class") {
      const id = entry.exportName !== undefined && Object.hasOwn(names, entry.exportName) ? names[entry.exportName] : undefined;
      const root = (id ? this.idx.classById.get(id) : undefined) ?? (entry.exportName ? this.classNamed(entry.exportName, this.facts.files[0] ?? "") : undefined);
      if (root) this.rootClass = root;
      this.enqueue(root, "", false);
      this.run();
      // After the root walk, so a class the root already reaches keeps its path under the root.
      if (root) for (const sibling of this.siblingEntries(root)) this.enqueue(sibling.cls, sibling.name, false);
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

  /** Per method with no request of its own: the impl names of the functions it reaches, itself included. */
  reachOf(graph: CallGraph | undefined): Map<string, MethodReach> {
    const out = new Map<string, MethodReach>();
    if (!graph) return out;
    const edges = new Map<string, string[]>();
    for (const call of graph.calls) {
      if (!("fn" in call.target)) continue;
      const list = edges.get(call.caller);
      if (list) list.push(call.target.fn);
      else edges.set(call.caller, [call.target.fn]);
    }
    this.methods.forEach((method, index) => {
      if (method.requests.length > 0) return;
      const start = this.methodFns[index]!;
      const seen = new Set<string>([start.id]);
      const stack = [start.id];
      const impls = new Set<string>();
      while (stack.length > 0 && seen.size <= MAX_REACH) {
        const id = stack.pop()!;
        const fn = this.idx.fnById.get(id);
        if (fn) impls.add(`${fn.file}#${implOf(fn)}`);
        for (const next of edges.get(id) ?? []) {
          if (seen.has(next)) continue;
          seen.add(next);
          stack.push(next);
        }
      }
      out.set(method.callPath, { impls, file: start.file, from: start.at.line, to: start.endLine ?? start.at.line });
    });
    return out;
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
  const walked: EntryPlan = walk.rootClass ? { ...entry, file: walk.rootClass.file } : entry;
  return { entry: walked, methods: walk.methods, reachedFns: walk.reached(options.graph), reach: walk.reachOf(options.graph) };
}

/** The request fact ids a client graph's methods reach. */
export function reachedRequests(graph: ClientGraph): Set<string> {
  const out = new Set<string>();
  for (const method of graph.methods) for (const id of method.requests) out.add(id);
  return out;
}
