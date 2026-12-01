// Which function or sink row each call of a package binds to. The seven cheap rules of design 4.6 and
// three class rules added for TypeScript sources (a typed parameter, a local built with new, a field a
// constructor parameter fills), tried in a fixed order; the first that binds wins and is recorded on the
// call, so every request fact can say how each step of its via chain was bound. A sink row marked fallback
// is tried last. A lambda handed to a call gets a `callback` edge: it runs as part of the caller. A call with a receiver is never bound by a unique name (postmark-gem's
// `options.delete(:inbound)` must not become HttpClient#delete). Calls that bind to nothing and look like
// a transport are listed; the old transport word lists are used for that flag only, never for a verb.
// Tarjan's algorithm over the function-to-function edges gives the strongly connected components,
// callees first, the order summaries are computed in.
import type { LanguageId } from "../../lang.js";
import { isBareVerb, isDataReceiver, isRequestName, isServerReceiver, isTransportName, isTransportReceiver } from "../../routes/normalize.js";
import type { Arg, ClassIR, Expr, FnIR, ProgramFacts, ImportIR } from "../facts.js";
import type { SourceRef } from "../model.js";
import type { SinkRow } from "../sinks/types.js";
import { cachedRegex } from "../text.js";
import { dottedText, exprText, fromMatches, isClassSelfExpr, isSelfExpr, isSuperExpr, lastName, programIndex, typeName, type ProgramIndex } from "./program.js";
import type { CallExpr } from "./values.js";

/**
 * The seven rules of design 4.6, plus four this stage added: a receiver that is a parameter with a declared
 * type (`client: OpenAI`), a local built from `new T()`, a field set from a constructor parameter whose
 * class every `new` site of the package agrees on (`new Widgets(this.http)`), and `callback`, the edge
 * from a function to a lambda it hands to another call (the lambda runs as part of it and emits nothing alone).
 */
export type ResolutionRule =
  | "self-call"
  | "same-class"
  | "field-ctor"
  | "field-declared-type"
  | "param-declared-type"
  | "local-ctor"
  | "ctor-arg"
  | "import"
  | "unique-receiverless"
  | "sink-row"
  | "callback";

type ClassRule = "field-ctor" | "field-declared-type" | "param-declared-type" | "local-ctor" | "ctor-arg";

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

/** The module's own name from an import specifier: "node:https" gives "https", "@scope/pkg" gives "pkg". */
function moduleBase(from: string): string {
  const bare = from.startsWith("node:") ? from.slice(5) : from;
  return bare.split("/").filter(Boolean).pop() ?? bare;
}

/** True when the name is a parameter or a local of the function: a call through it is dynamic. */
export function locallyBound(name: string, fn: FnIR): boolean {
  return fn.params.some((param) => param.name === name) || fn.assigns.some((assign) => assign.target === name);
}

/** The class a constructor-like value builds: new T(...), or T(...) where T is a class of the package (Python). */
function ctorClass(value: Expr | undefined, file: string, index: ProgramIndex, scope?: FnIR): ClassIR | undefined {
  if (!value) return undefined;
  if (value.k === "new") return index.classByName(value.type, file);
  if (value.k === "call" && value.callee.k === "var") {
    const cls = index.classByName(value.callee.name, file);
    if (cls && cls.name === value.callee.name) return cls;
    return scope ? localClassValue(value.callee.name, scope, index) : undefined;
  }
  // okta-python: user_config.get("requestExecutor", RequestExecutor)(config, ...) builds the package class
  // named as the default of a mapping lookup unless the caller configured another one.
  if (value.k === "call" && value.callee.k === "call" && value.callee.callee.k === "field" && value.callee.callee.name === "get") {
    const fallback = value.callee.args.filter((arg) => arg.name === undefined && !arg.spread)[1]?.value;
    if (fallback?.k === "var") {
      const cls = index.classByName(fallback.name, file);
      return cls && cls.name === fallback.name ? cls : undefined;
    }
  }
  if (value.k === "cond") {
    for (const branch of value.branches) {
      const cls = ctorClass(branch, file, index);
      if (cls) return cls;
    }
  }
  return undefined;
}

/**
 * The package class a local names when the function calls the local to build an object:
 * `impl = http_client or HTTPClient; self._http_client = impl(...)` (okta-python). The assignments must
 * name one class between them; the caller's own value (a parameter) is the configured override.
 */
function localClassValue(name: string, fn: FnIR, index: ProgramIndex): ClassIR | undefined {
  let found: ClassIR | undefined;
  for (const assign of fn.assigns) {
    if (assign.target !== name) continue;
    const options = assign.value.k === "cond" ? assign.value.branches : [assign.value];
    for (const option of options) {
      if (option.k !== "var") continue;
      const cls = index.classByName(option.name, fn.file);
      if (!cls || cls.name !== option.name) continue;
      if (found && found.id !== cls.id) return undefined;
      found = cls;
    }
  }
  return found;
}

const MAX_CLASS_HOPS = 10;

/**
 * A Python typing.Protocol: a structural type with no implementation. A field or parameter declared with one
 * holds whatever class the constructor's callers pass (postmark-python BounceManager(client: HTTPClient) is
 * built with the ServerClient), so the passed class wins over the declared one.
 */
function isProtocol(cls: ClassIR): boolean {
  return cls.bases.some((base) => /(^|\.)Protocol(\[.*\])?$/.test(base));
}

/**
 * The class of a receiver such as this.client, this.api.http, a typed parameter or a local built with new,
 * and the rule its last hop used. Never by a name alone: every hop is a constructor, a declared type or the
 * classes the package's own `new` sites pass.
 */
function receiverClass(expr: Expr, fn: FnIR, index: ProgramIndex, depth = 0): { cls: ClassIR; rule: ClassRule } | undefined {
  if (depth > MAX_CLASS_HOPS) return undefined;
  // new Request(path).perform(), and Python's Request(path=p).perform(): the class the expression builds.
  if (expr.k === "new") {
    const built = index.classByName(expr.type, fn.file);
    return built ? { cls: built, rule: "local-ctor" } : undefined;
  }
  if (expr.k === "param" || expr.k === "var") {
    if (isSelfExpr(expr, fn) || isSuperExpr(expr) || isClassSelfExpr(expr, fn)) return undefined;
    const param = fn.params.find((item) => item.name === expr.name);
    if (param) {
      const declared = param.type ? index.classByName(param.type, fn.file) : undefined;
      if (declared && !isProtocol(declared)) return { cls: declared, rule: "param-declared-type" };
      // A constructor's own parameter (constructor(http) { http.request(...) }): the class its sites pass.
      const owner = fn.owner !== undefined && CTOR_NAMES.has(fn.name) ? index.classOf(fn) : undefined;
      const position = owner ? callerParams(fn).findIndex((item) => item.name === expr.name) : -1;
      const passed = owner && position >= 0 ? passedAt(owner, position, index, depth + 1) : undefined;
      if (passed) return { cls: passed, rule: "ctor-arg" };
      return declared ? { cls: declared, rule: "param-declared-type" } : undefined;
    }
    if (expr.k !== "var") return undefined;
    // A local: every assignment builds the same class (const client = new Core(o)) or reads a receiver of it.
    const assigns = fn.assigns.filter((assign) => assign.target === expr.name);
    if (!assigns.length) return undefined;
    let found: ClassIR | undefined;
    let protocol: ClassIR | undefined;
    for (const assign of assigns) {
      if (assign.value.k === "var" && assign.value.name === expr.name) continue; // T = T in an arm that leaves it
      const cls = ctorClass(assign.value, fn.file, index) ?? (assign.value.k === "field" || assign.value.k === "param" || assign.value.k === "var" ? receiverClass(assign.value, fn, index, depth + 1)?.cls : undefined);
      // `t = transport` (a Protocol-typed parameter) in one arm, `t = HttpxTransport(...)` in the other: the
      // Protocol names no implementation, so the concrete class the package builds is what the local holds.
      if (cls && isProtocol(cls)) {
        protocol ??= cls;
        continue;
      }
      // `t = transport` from the function's own untyped parameter: the caller's override, as for a Protocol.
      const value = assign.value;
      if (!cls && (value.k === "param" || value.k === "var") && fn.params.some((item) => item.name === value.name)) continue;
      if (!cls || (found && found.id !== cls.id)) return undefined;
      found = cls;
    }
    found ??= protocol;
    return found ? { cls: found, rule: "local-ctor" } : undefined;
  }
  if (expr.k !== "field") return undefined;
  const owner = isSelfExpr(expr.obj, fn) ? index.classOf(fn) : receiverClass(expr.obj, fn, index, depth + 1)?.cls;
  return owner ? fieldClass(owner, expr.name, index, depth) : undefined;
}

/**
 * The class a field of `owner` holds: built in the class (this.f = new T), declared (f: T), or passed to the
 * constructor by every `new` site of the package. Also how the evaluator reads `this.f` as an instance.
 */
export function fieldClass(owner: ClassIR, name: string, index: ProgramIndex, depth = 0): { cls: ClassIR; rule: ClassRule } | undefined {
  const field = index.fieldOf(owner, name);
  if (field) {
    const built = ctorClass(field.field.value, field.cls.file, index, ownCtor(field.cls, index));
    if (built) return { cls: built, rule: "field-ctor" };
    const declared = field.field.type ? index.classByName(field.field.type, field.cls.file) : undefined;
    if (declared && !isProtocol(declared)) return { cls: declared, rule: "field-declared-type" };
    const passed = ctorParamClass(field.cls, field.field.value, index, depth + 1);
    if (passed) return { cls: passed, rule: "ctor-arg" };
    const fallback = ctorDefaultClass(field.cls, field.field.value, index);
    if (fallback) return { cls: fallback, rule: "field-ctor" };
    if (declared) return { cls: declared, rule: "field-declared-type" };
  }
  const getter = index.getterOf(owner, name);
  if (getter) {
    for (const value of getter.getter.returns) {
      const built = ctorClass(value, getter.cls.file, index);
      if (built) return { cls: built, rule: "field-ctor" };
    }
  }
  if (field || getter || depth > MAX_CLASS_HOPS) return undefined;
  // A mixin uses a field only the class that mixes it in sets (okta-python: class Client(AgentPoolsApi, ...)
  // sets self._request_executor; AgentPoolsApi's methods call it). Every subclass that holds the field must
  // agree on its class.
  let found: { cls: ClassIR; rule: ClassRule } | undefined;
  for (const sub of tablesOf(index).descendants.get(owner.id) ?? []) {
    if (!index.fieldOf(sub, name)) continue;
    const held = fieldClass(sub, name, index, depth + 1);
    if (!held || (found && found.cls.id !== held.cls.id)) return undefined;
    found = held;
  }
  return found;
}

// ---------------------------------------------------------------------------
// Constructor arguments: the class a field set from a constructor parameter holds

interface NewSite {
  fn: FnIR;
  args: readonly Arg[];
}

interface ClassTables {
  /** Class id to the `new` (or Python constructor call) sites of the package that build it. */
  sites: Map<string, NewSite[]>;
  /** Class id to its subclasses, at any depth. */
  descendants: Map<string, ClassIR[]>;
  /** `${class id}#${position}` to the class every site passes there; null when none or they disagree. */
  passed: Map<string, ClassIR | null>;
}

const classTables = new WeakMap<ProgramFacts, ClassTables>();

function tablesOf(index: ProgramIndex): ClassTables {
  let tables = classTables.get(index.facts);
  if (tables) return tables;
  const sites = new Map<string, NewSite[]>();
  for (const fn of index.facts.fns) {
    for (const { expr } of fn.calls) {
      const cls = ctorClass(expr, fn.file, index);
      if (!cls) continue;
      const list = sites.get(cls.id);
      if (list) list.push({ fn, args: expr.args });
      else sites.set(cls.id, [{ fn, args: expr.args }]);
    }
  }
  const descendants = new Map<string, ClassIR[]>();
  for (const cls of index.facts.classes) {
    for (const base of index.basesOf(cls)) {
      const list = descendants.get(base.id);
      if (list) list.push(cls);
      else descendants.set(base.id, [cls]);
    }
  }
  tables = { sites, descendants, passed: new Map() };
  classTables.set(index.facts, tables);
  return tables;
}

/** Names a class's constructor has, in every language the reader reads. */
export const CTOR_NAMES: ReadonlySet<string> = new Set(["constructor", "__init__", "initialize", "__construct", "<init>"]);

/** Per program: the first constructor-named function of each owner name and file, in facts.fns order. */
const ctorsByOwner = new WeakMap<ProgramFacts, Map<string, FnIR>>();

function ctorByOwner(facts: ProgramFacts, owner: string, file: string): FnIR | undefined {
  let table = ctorsByOwner.get(facts);
  if (!table) {
    table = new Map();
    for (const fn of facts.fns) {
      if (fn.owner === undefined || !CTOR_NAMES.has(fn.name)) continue;
      const key = `${fn.owner}\u0000${fn.file}`;
      if (!table.has(key)) table.set(key, fn);
    }
    ctorsByOwner.set(facts, table);
  }
  return table.get(`${owner}\u0000${file}`);
}

/** The class's own constructor, if it declares one. */
function ownCtor(cls: ClassIR, index: ProgramIndex): FnIR | undefined {
  for (const id of cls.methods) {
    const fn = index.fnById.get(id);
    if (fn && CTOR_NAMES.has(fn.name)) return fn;
  }
  // A constructor the class lists nowhere, found by owner and file (one table per program, not a scan per call).
  return ctorByOwner(index.facts, cls.name, cls.file);
}

/** Parameters a caller fills, in order: a Python self or cls is left out. */
function callerParams(fn: FnIR): FnIR["params"] {
  const params = [...fn.params].sort((a, b) => a.index - b.index);
  return fn.owner !== undefined && params[0] && (params[0].name === "self" || params[0].name === "cls") ? params.slice(1) : params;
}

/** The class a field holds when the constructor sets it from one of its parameters (this.http = http). */
function ctorParamClass(cls: ClassIR, value: Expr | undefined, index: ProgramIndex, depth: number): ClassIR | undefined {
  if (!value || (value.k !== "param" && value.k !== "var")) return undefined;
  const ctor = ownCtor(cls, index);
  if (!ctor) return undefined;
  const position = callerParams(ctor).findIndex((param) => param.name === value.name);
  return position < 0 ? undefined : passedAt(cls, position, index, depth);
}

/**
 * The class a constructor builds for a parameter or local it stores in a field, when no caller passes one:
 * `if api_client is None: api_client = ApiClient()` then `self.api_client = api_client` (openapi-generator
 * Python). Every assignment of the name in the constructor that builds a class must build the same one.
 */
function ctorDefaultClass(cls: ClassIR, value: Expr | undefined, index: ProgramIndex): ClassIR | undefined {
  if (!value || (value.k !== "param" && value.k !== "var")) return undefined;
  const ctor = ownCtor(cls, index);
  if (!ctor) return undefined;
  let found: ClassIR | undefined;
  for (const assign of ctor.assigns) {
    if (assign.target !== value.name) continue;
    const built = ctorClass(assign.value, ctor.file, index);
    if (!built) continue;
    if (found && found.id !== built.id) return undefined;
    found = built;
  }
  return found;
}

/** The class of an argument expression at a `new` site, inside the function that holds the site. */
function argClass(expr: Expr, fn: FnIR, index: ProgramIndex, depth: number): ClassIR | undefined {
  if (isSelfExpr(expr, fn)) return index.classOf(fn);
  const built = ctorClass(expr, fn.file, index);
  if (built) return built;
  const typed = receiverClass(expr, fn, index, depth);
  if (typed) return typed.cls;
  // A constructor handing its own parameter on (new Widgets(http) inside Client(http)): that class's sites.
  if ((expr.k === "param" || expr.k === "var") && fn.owner !== undefined && CTOR_NAMES.has(fn.name)) {
    const position = callerParams(fn).findIndex((param) => param.name === expr.name);
    const owner = index.classOf(fn);
    if (position >= 0 && owner) return passedAt(owner, position, index, depth + 1);
  }
  return undefined;
}

/**
 * The argument expressions the package's own `new` sites of `cls` pass for one constructor parameter, each
 * with the function that holds the site (positional, or by keyword). Sites that spread their arguments are
 * left out. The evaluator reads a field the constructor stores from that parameter as what the sites pass
 * when no class does (typeform js-api-client: `new Forms(http)` with `http` an object of functions).
 */
export function ctorArgSites(cls: ClassIR, param: string, index: ProgramIndex): Array<{ fn: FnIR; expr: Expr }> {
  const ctor = ownCtor(cls, index);
  if (!ctor) return [];
  const position = callerParams(ctor).findIndex((item) => item.name === param);
  if (position < 0) return [];
  const out: Array<{ fn: FnIR; expr: Expr }> = [];
  for (const site of tablesOf(index).sites.get(cls.id) ?? []) {
    const found = argAtPosition(site.args, position, param);
    if (found) out.push({ fn: site.fn, expr: found });
  }
  return out;
}

/** The argument a call passes for a parameter: at its position among the positional ones, else by its keyword. */
function argAtPosition(args: readonly Arg[], position: number, name: string | undefined): Expr | undefined {
  let positional = 0;
  for (const arg of args) {
    if (arg.spread) break;
    if (arg.name !== undefined) continue;
    if (positional === position) return arg.value;
    positional += 1;
  }
  return name !== undefined ? args.find((arg) => !arg.spread && arg.name === name)?.value : undefined;
}

/**
 * The one class every `new` site of the package passes at a constructor position of `cls`: sites of the
 * class itself and of subclasses that keep its constructor, or that hand the parameter on through super(...).
 * Sites the reader cannot type are left out; two sites that disagree give nothing.
 */
function passedAt(cls: ClassIR, position: number, index: ProgramIndex, depth: number): ClassIR | undefined {
  if (depth > MAX_CLASS_HOPS) return undefined;
  const tables = tablesOf(index);
  const key = `${cls.id}#${position}`;
  if (tables.passed.has(key)) return tables.passed.get(key) ?? undefined;
  tables.passed.set(key, null); // a cycle ends here
  let found: ClassIR | undefined;
  let disagree = false;
  // Sites that pass classes of one hierarchy (ConnectionREST here, its subclass ConnectionGRPC there) pass
  // their nearest common class: what every site's argument is. Unrelated classes disagree.
  const consider = (candidate: ClassIR | undefined): void => {
    if (!candidate || disagree) return;
    if (!found || found.id === candidate.id) {
      found ??= candidate;
      return;
    }
    const lineage = (item: ClassIR): ClassIR[] => [item, ...index.basesOf(item)];
    const common = lineage(candidate).find((item) => lineage(found!).some((other) => other.id === item.id));
    if (common) found = common;
    else disagree = true;
  };
  // Python passes constructor arguments by keyword too (super().__init__(transport=t), Api(api_client=c)).
  const name = (() => {
    const ctor = ownCtor(cls, index);
    return ctor ? callerParams(ctor)[position]?.name : undefined;
  })();
  const argAt = (args: readonly Arg[], at: number): Expr | undefined => argAtPosition(args, at, name);
  const sitesOf = (target: ClassIR, at: number): void => {
    for (const site of tables.sites.get(target.id) ?? []) {
      const value = argAt(site.args, at);
      if (value) consider(argClass(value, site.fn, index, depth + 1));
    }
  };
  sitesOf(cls, position);
  for (const sub of tables.descendants.get(cls.id) ?? []) {
    // The nearest class with a constructor between sub and cls decides how sub's arguments reach cls.
    const chain = [sub, ...index.basesOf(sub)];
    const nearest = chain.find((item) => item.id === cls.id || ownCtor(item, index) !== undefined);
    if (nearest?.id === cls.id) {
      sitesOf(sub, position);
      continue;
    }
    if (nearest?.id !== sub.id) continue; // an intermediate class's own sites are counted when it is visited
    const subCtor = ownCtor(sub, index)!;
    // Python's super().__init__(...) first: its inner super() is a call with no arguments of its own.
    const superCall =
      subCtor.calls.find(({ expr }) => expr.k === "call" && expr.callee.k === "field" && expr.callee.name === "__init__" && expr.callee.obj.k === "call") ??
      subCtor.calls.find(({ expr }) => expr.k === "call" && expr.callee.k === "var" && expr.callee.name === "super");
    const handed = superCall ? argAt(superCall.expr.args, position) : undefined;
    if (!handed) continue;
    const subPosition = handed.k === "param" || handed.k === "var" ? callerParams(subCtor).findIndex((param) => param.name === handed.name) : -1;
    if (subPosition >= 0) consider(passedAt(sub, subPosition, index, depth + 1));
    else consider(argClass(handed, subCtor, index, depth + 1));
  }
  const result = disagree ? undefined : found;
  tables.passed.set(key, result ?? null);
  return result;
}

/**
 * A base class written in `file` that a library defines, named with its module as the library spells it
 * ("httpx2.Client" for `httpx2.Client` or for `Client` imported from httpx2), or nothing when the base is the
 * package's own or not imported. Never the bare name, so a package's own Client base matches no library row.
 */
function libraryBase(base: string, file: string, index: ProgramIndex): string[] {
  const [head, ...rest] = base.split(".");
  const imp = head ? index.importOf(file, head) : undefined;
  if (!imp || index.isPackageImport(imp)) return [];
  if (rest.length) return [[imp.from, ...rest].join(".")];
  return imp.imported === "*" || imp.imported === "default" ? [] : [`${imp.from}.${imp.imported}`];
}

/** Names a sink row's receiver pattern is tested against: the receiver's last name, its class or type, its module. */
function receiverCandidates(expr: Expr, fn: FnIR, index: ProgramIndex): string[] {
  const out = new Set<string>();
  const last = lastName(expr);
  if (last !== undefined) out.add(last);
  // this._request(...) inside the class a row names (RequestSender): the instance's own class. A class built on
  // a library class (class ApiClient(httpx2.Client), PagerDuty) sends through it: self.post() is the library's.
  if (isSelfExpr(expr, fn)) {
    const own = index.classOf(fn);
    if (own) {
      out.add(own.name);
      for (const cls of [own, ...index.basesOf(own)]) for (const base of cls.bases) for (const name of libraryBase(base, cls.file, index)) out.add(name);
    }
  }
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

const importedMemo = new WeakMap<readonly ImportIR[], Map<string, boolean>>();

/** True when one of a file's imports names the module a sink row requires. Asked per row for every call of the file. */
function importsModule(imports: readonly ImportIR[], want: string): boolean {
  if (imports.length === 0) return false;
  let known = importedMemo.get(imports);
  if (!known) {
    known = new Map();
    importedMemo.set(imports, known);
  }
  let answer = known.get(want);
  if (answer === undefined) {
    answer = imports.some((item) => fromMatches(item.from, want));
    known.set(want, answer);
  }
  return answer;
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
        if (!importsModule(imports, row.requiresImport)) continue;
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
    // Ruby: a receiverless call inside a class is a call on self (`get "/items"` in a class that includes HTTParty).
    if (fn.owner !== undefined && index.facts.language === "ruby") {
      const onSelf: CallExpr = { ...call, callee: { k: "field", obj: { k: "var", name: "self", at: callee.at }, name, at: callee.at } };
      return matchSink(fn, onSelf, rows, index);
    }
    return undefined;
  }
  if (callee.k !== "field") return undefined;
  const text = dottedText(callee);
  let candidates: string[] | undefined;
  let ownMethod: boolean | undefined;
  for (const row of rows) {
    if (row.requiresImport && !importsModule(imports, row.requiresImport)) continue;
    if (row.callee !== undefined) {
      if (row.callee.includes(".") && text === row.callee) return row;
      continue;
    }
    if (row.receiver === undefined || row.method === undefined) continue;
    // A row's method names whole methods, in every language: unanchored, "_get" bound _get_page_items and
    // "NewRequest" bound NewRequestWithContext.
    if (!cachedRegex(`^(?:${row.method})$`).test(callee.name)) continue;
    // A package class that defines the method is read through its body, never a library row by its name
    // (firecrawl-php's own FirecrawlHttpClient held in $this->http, next to a GuzzleHttp import). A row for an
    // SDK's own runtime (stripe-python's _APIRequestor.request, imported from the package) binds it on purpose.
    if (row.generator === undefined && row.requiresImport !== undefined && !imports.some((item) => fromMatches(item.from, row.requiresImport!) && index.isPackageImport(item))) {
      ownMethod ??= packageDefines(callee, fn, index);
      if (ownMethod) continue;
    }
    candidates ??= receiverCandidates(callee.obj, fn, index);
    const re = cachedRegex(row.receiver);
    if (candidates.some((name) => re.test(name))) return row;
  }
  return undefined;
}

/** True when the receiver is an instance of a package class (not self) that defines the called method. */
function packageDefines(callee: Extract<Expr, { k: "field" }>, fn: FnIR, index: ProgramIndex): boolean {
  if (isSelfExpr(callee.obj, fn)) return false;
  const own = receiverClass(callee.obj, fn, index)?.cls;
  return own !== undefined && index.methodOf(own, callee.name) !== undefined;
}

/** A method of the class or its bases, as a binding. */
function methodBinding(cls: ClassIR | undefined, name: string, rule: ResolutionRule, index: ProgramIndex, args?: readonly Arg[]): CallBinding | undefined {
  const method = cls ? index.methodOf(cls, name, args) : undefined;
  return method ? { target: { fn: method.id }, rule } : undefined;
}

/**
 * An abstract method the class calls on itself (`this.initHttpClient()` declared without a body) bound to
 * the one subclass that defines it, or with `inherited` the one method each descendant inherits from its other bases (a Ruby mixin module calling `get`, which Octokit::Connection
 * defines and Octokit::Client, the one includer, inherits). Descendants that resolve it differently leave
 * the call unbound.
 */
function subclassMethod(cls: ClassIR, name: string, index: ProgramIndex, inherited = false): CallBinding | undefined {
  const found = new Set<string>();
  for (const sub of tablesOf(index).descendants.get(cls.id) ?? []) {
    const method = inherited ? index.methodOf(sub, name) : sub.methods.map((id) => index.fnById.get(id)).find((fn) => fn?.name === name);
    if (method) found.add(method.id);
  }
  return found.size === 1 ? { target: { fn: [...found][0]! }, rule: "self-call" } : undefined;
}

/** A resolver shared by resolveCalls and the summaries: the same rules in the same order everywhere. */
export function callResolver(facts: ProgramFacts, sinks: readonly SinkRow[]): CallResolver {
  // One resolver per program and row list: the call graph and the summaries ask about the same calls, and the
  // second to ask used to bind every one of them again.
  let bySinks = resolvers.get(facts);
  if (!bySinks) {
    bySinks = new WeakMap();
    resolvers.set(facts, bySinks);
  }
  let resolver = bySinks.get(sinks);
  if (!resolver) {
    resolver = newResolver(facts, sinks);
    bySinks.set(sinks, resolver);
  }
  return resolver;
}

const resolvers = new WeakMap<ProgramFacts, WeakMap<readonly SinkRow[], CallResolver>>();

function newResolver(facts: ProgramFacts, sinks: readonly SinkRow[]): CallResolver {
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
  const first = rows.filter((row) => !row.fallback);
  const last = rows.filter((row) => row.fallback);
  const bound = byRules(facts, index);
  return (fn, call) => {
    const row = matchSink(fn, call, first, index);
    if (row) return { target: { sink: row.id }, rule: "sink-row" };
    const binding = bound(fn, call);
    if (binding) return binding;
    // A row that only applies where no rule of the package binds the call (an injected this.fetch).
    const fallback = last.length ? matchSink(fn, call, last, index) : undefined;
    return fallback ? { target: { sink: fallback.id }, rule: "sink-row" } : undefined;
  };
}

/** The resolution rules after the sink rows: self-call, same-class, the class rules, import, unique-receiverless. */
function byRules(facts: ProgramFacts, index: ProgramIndex): CallResolver {
  return (fn, call) => {
    if (call.k === "new") return undefined;
    const callee = call.callee;
    if (callee.k === "field") {
      const obj = callee.obj;
      const name = callee.name;
      if (isSelfExpr(obj, fn)) {
        const cls = index.classOf(fn);
        return methodBinding(cls, name, "self-call", index, call.args) ?? (cls ? subclassMethod(cls, name, index) : undefined);
      }
      if (isSuperExpr(obj)) {
        const cls = index.classOf(fn);
        for (const base of cls ? index.basesOf(cls) : []) {
          const found = methodBinding(base, name, "self-call", index, call.args);
          if (found) return found;
        }
        return undefined;
      }
      if (isClassSelfExpr(obj, fn)) return methodBinding(index.classOf(fn), name, "same-class", index, call.args);
      const viaField = receiverClass(obj, fn, index);
      if (viaField) return methodBinding(viaField.cls, name, viaField.rule, index, call.args);
      if (obj.k === "var" && !locallyBound(obj.name, fn)) {
        const member = index.namespaceMember(fn.file, obj.name, name);
        if (member?.fn) return { target: { fn: member.fn.id }, rule: "import" };
        if (member?.cls) return methodBinding(member.cls, name, "import", index, call.args);
        // A static call on a class the file defines or imports: Utils.encode(...).
        const cls = index.classByName(obj.name, fn.file);
        if (cls && cls.name === obj.name && (cls.file === fn.file || index.importOf(fn.file, obj.name))) return methodBinding(cls, name, "import", index, call.args);
      }
      return undefined; // never by unique name
    }
    if (callee.k !== "var") return undefined;
    const name = callee.name;
    if (locallyBound(name, fn)) return undefined;
    if (fn.owner !== undefined && RECEIVERLESS_SELF.has(facts.language)) {
      const cls = index.classOf(fn);
      const self = methodBinding(cls, name, "self-call", index, call.args) ?? (cls && facts.language === "ruby" ? subclassMethod(cls, name, index, true) : undefined);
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
const transportMemo = new WeakMap<CallExpr, Map<string, boolean>>();

export function looksLikeTransport(call: CallExpr, fn: FnIR): boolean {
  let byFn = transportMemo.get(call);
  if (!byFn) {
    byFn = new Map();
    transportMemo.set(call, byFn);
  }
  const known = byFn.get(fn.id);
  if (known !== undefined) return known;
  const answer = transportLike(call, fn);
  byFn.set(fn.id, answer);
  return answer;
}

function transportLike(call: CallExpr, fn: FnIR): boolean {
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
  // The package method a sink row stands in for (stripe-node RequestSender._request, Speakeasy ClientSDK._do):
  // recorded as called, so the runtime's own body emits nothing of its own.
  const shadowOf = resolverOf(facts, [], programIndex(facts));
  const calls: ResolvedCall[] = [];
  const unresolved: CallGraph["unresolved"] = [];
  const edges = new Map<string, string[]>();
  const known = new Set(facts.fns.map((fn) => fn.id));
  for (const fn of facts.fns) {
    const targets: string[] = [];
    // Lambdas this function writes into a local and calls (const send = () => fetch(x); send()).
    const localLambdas = new Map<string, string>();
    for (const assign of fn.assigns) if (assign.value.k === "lambda") localLambdas.set(assign.target, assign.value.fn);
    const edge = (target: string): void => {
      if (known.has(target) && target !== fn.id && !targets.includes(target)) targets.push(target);
    };
    for (const { expr, at } of fn.calls) {
      const binding = resolve(fn, expr);
      if (binding) {
        calls.push({ caller: fn.id, at, target: binding.target, rule: binding.rule });
        if ("fn" in binding.target) edge(binding.target.fn);
        if ("sink" in binding.target) {
          const shadow = shadowOf(fn, expr);
          if (shadow && "fn" in shadow.target && known.has(shadow.target.fn)) calls.push({ caller: fn.id, at, target: shadow.target, rule: "sink-row" });
        }
      } else if (looksLikeTransport(expr, fn)) {
        unresolved.push({ caller: fn.id, at, text: exprText(expr) });
      }
      // A lambda handed to a call runs as part of this function: an edge, so it is summarized first and
      // emits nothing on its own.
      const handed = expr.args.map((arg) => arg.value).filter((value): value is Extract<Expr, { k: "lambda" }> => value.k === "lambda").map((value) => value.fn);
      if (expr.k === "call" && expr.callee.k === "var" && localLambdas.has(expr.callee.name)) handed.push(localLambdas.get(expr.callee.name)!);
      for (const target of handed) {
        if (!known.has(target) || target === fn.id) continue;
        calls.push({ caller: fn.id, at, target: { fn: target }, rule: "callback" });
        edge(target);
      }
    }
    edges.set(fn.id, targets);
  }
  return { calls, unresolved, sccs: tarjan(facts.fns.map((fn) => fn.id), edges) };
}
