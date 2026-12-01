// The value domain of the reader: a string is a set of alternative templates, each a list of literal
// parts, holes (named after the parameter or field that fills them) and unknown parts. Alternatives
// come from branches (a ? b : c, if/elif assignments) and are capped at MAX_ALTS. Every value carries
// the weakest provenance used to compute it: only literals give literal, a local gives local, an enum
// member or a constant gives constant, a function summary gives summary. Nothing here guesses from a
// name: an identifier the evaluator cannot follow is a hole or an unknown part, never a verb.
import type { Arg, ClassIR, EnumIR, Expr, FnIR, ProgramFacts } from "../facts.js";
import { weakestProvenance, type ParamRef, type Provenance, type ViaStep } from "../model.js";
import { clip } from "../text.js";
import { dottedText, isClassSelfExpr, isSelfExpr, isSuperExpr, programIndex } from "./program.js";
import { CTOR_NAMES, ctorArgSites, fieldClass } from "./callgraph.js";
import type { Summary } from "./summaries.js";

export type Part = { lit: string } | { hole: string; param?: ParamRef } | { unknown: string };

export interface StrVal {
  /** Alternative values, each a list of parts. At most MAX_ALTS; `open` is true when more were cut. */
  alts: Part[][];
  open: boolean;
  /** Weakest provenance used to compute this value. */
  from: Provenance;
  chain: ViaStep[];
}

export const MAX_ALTS = 16;
export const MAX_DEPTH = 12;
/**
 * Nodes one object or list value may hold. A struct that keeps itself in its own fields (Go
 * `c.Emails = &EmailsSvc{client: c}`, 25 times in resend-go) would otherwise double with every assignment.
 */
export const MAX_VALUE_NODES = 256;

export type Value =
  | { t: "str"; v: StrVal }
  /**
   * An object. `open`: it may hold keys not listed. `base`: the keys it does not list are read off this
   * parameter (`{ ...payload }`, then `body.html = x`), so `body.replyTo` is still the caller's `payload.replyTo`.
   */
  | { t: "obj"; entries: Record<string, Value>; open: boolean; base?: ParamRef }
  | { t: "arr"; items: Value[]; open: boolean }
  | { t: "param"; ref: ParamRef }
  /**
   * ClassIR.id: an instance, or the class itself when a static member is read through it. `fields`: what
   * the constructor stored on it at the `new` site that built it (`Request(path=p, verb="get")` runs
   * `self.path = path`), in the terms of that site; a field it does not list is read from the class.
   */
  | { t: "instance"; cls: string; fields?: Record<string, Value> }
  /**
   * A function value. `closure` holds the values its body reads from the function it was written in (the
   * names it uses that were bound where the lambda was evaluated), so a callback run later still sees them.
   */
  | { t: "fn"; fn: string; closure?: ReadonlyMap<string, Value> }
  | { t: "unknown"; why: string };

export type CallExpr = Extract<Expr, { k: "call" | "new" }>;
export type FnValue = Extract<Value, { t: "fn" }>;

export interface EvalEnv {
  fn: FnIR;
  facts: ProgramFacts;
  summaries: ReadonlyMap<string, Summary>;
  bindings: ReadonlyMap<string, Value>;
  depth: number;
  /**
   * How a call to a function of the package is instantiated (summaries.ts passes it): the callee's return
   * value with the call's arguments bound, provenance summary. Undefined when the call binds to no function;
   * the evaluator then folds a pure string builtin or reads the object a lambda argument returns.
   */
  instantiate?: (call: CallExpr, env: EvalEnv) => Value | undefined;
  /**
   * How a function value is run with argument values (summaries.ts passes it): `promise.then(cb)` runs cb
   * with the promise's value. Undefined without an engine; the evaluator then reads the object a lambda returns.
   */
  apply?: (fn: FnValue, args: readonly Value[], env: EvalEnv) => Value | undefined;
  /** Generators whose runtime rows apply to this program (from the sink rows in use); gates RUNTIME_HELPERS. */
  generators?: ReadonlySet<string>;
  /**
   * What a package class's constructor stores on its instance for this `new` site (summaries.ts passes it):
   * the fields its body assigns, in the call's terms. Undefined without an engine or when it stores nothing.
   */
  construct?: (call: Extract<CallExpr, { k: "new" }>, cls: ClassIR, env: EvalEnv) => Record<string, Value> | undefined;
}

/**
 * How many times a read depended on where it was made from, in two counts summaries.ts compares before and
 * after a body. `cycles`: a class member or module constant seen while it was still being computed; a result
 * with one in it is never reused for another caller. `cuts`: the depth cap was reached; such a result is the
 * same only at the depth it was read at.
 */
const contextCounts = { cycles: 0, cuts: 0 };

export function contextReads(): Readonly<{ cycles: number; cuts: number }> {
  return contextCounts;
}

export function noteDepthCut(): void {
  contextCounts.cuts += 1;
}

/**
 * Counts the members and constants whose value was first cut by the depth cap (so not kept) and later read
 * whole and kept. A result read while it was cut may no longer be what reading again gives: summaries.ts
 * drops what it kept when the count moves.
 */
let membersMended = 0;

export function mendedMembers(): number {
  return membersMended;
}

const cutMembers = new WeakMap<ProgramFacts, Set<string>>();

/** The deepest depth an environment was made at since the mark was last set (summaries.ts sets it per body). */
let deepestDepth = 0;

/** Sets the mark and returns the one before it. */
export function depthMark(next: number): number {
  const before = deepestDepth;
  deepestDepth = next;
  return before;
}

export function noteDepth(depth: number): void {
  if (depth > deepestDepth) deepestDepth = depth;
}

/** Why a value is unknown because a cap was reached. */
export const BUDGET = "budget";
/** A value that is not there: a missing argument, null, undefined, None. Dropped from alternatives. */
const ABSENT = "absent";
const NULL = "null";
/** Why the boolean false is unknown as text: it is a value, and a falsy one (truthOf). */
const FALSE = "false";
const MAX_CHAIN = 8;

/** An own entry of a record, never one inherited from Object.prototype (`constructor`, `toString`). */
export function own<T>(record: Readonly<Record<string, T>>, key: string): T | undefined {
  return Object.hasOwn(record, key) ? record[key] : undefined;
}

/** A record with no prototype, so a source key named `__proto__` or `constructor` is an ordinary key. */
export function record<T>(): Record<string, T> {
  return Object.create(null) as Record<string, T>;
}

// ---------------------------------------------------------------------------
// Strings

function partKey(part: Part): string {
  if ("lit" in part) return `l${part.lit}`;
  if ("hole" in part) return `h${part.hole}${part.param ? `@${part.param.index}.${part.param.name}.${(part.param.keyPath ?? []).join(".")}` : ""}`;
  return `u${part.unknown}`;
}

function altKey(alt: readonly Part[]): string {
  return alt.map(partKey).join("\u0001");
}

/** Adjacent literals merged, empty literals dropped. */
function normalizeAlt(alt: readonly Part[]): Part[] {
  const out: Part[] = [];
  for (const part of alt) {
    if ("lit" in part) {
      if (part.lit === "") continue;
      const last = out[out.length - 1];
      if (last && "lit" in last) out[out.length - 1] = { lit: last.lit + part.lit };
      else out.push({ lit: part.lit });
    } else {
      out.push(part);
    }
  }
  return out;
}

function capChain(chain: readonly ViaStep[]): ViaStep[] {
  return chain.length > MAX_CHAIN ? chain.slice(0, MAX_CHAIN) : [...chain];
}

/** A string value from alternatives: normalized, deduplicated, cut at MAX_ALTS. */
export function makeStr(alts: readonly (readonly Part[])[], open: boolean, from: Provenance, chain: readonly ViaStep[] = []): StrVal {
  const seen = new Set<string>();
  const out: Part[][] = [];
  let cut = open;
  for (const alt of alts) {
    const normal = normalizeAlt(alt);
    const key = altKey(normal);
    if (seen.has(key)) continue;
    if (out.length >= MAX_ALTS) {
      cut = true;
      break;
    }
    seen.add(key);
    out.push(normal);
  }
  return { alts: out, open: cut, from, chain: capChain(chain) };
}

export function litStr(text: string, from: Provenance = "literal", chain: readonly ViaStep[] = []): StrVal {
  return makeStr([[{ lit: text }]], false, from, chain);
}

function strValue(v: StrVal): Value {
  return { t: "str", v };
}

/** Cross product of two strings, cut at MAX_ALTS (open true when cut). */
/**
 * True when `left` ends in an absolute URL literal whose path ends in a version segment with no closing slash
 * and `right` starts with a path word: "https://api.together.xyz/v1" + "models" would send /v1models, so the
 * code joins them with a slash the reader did not see (the base it really uses is normalized with a trailing
 * slash somewhere the reader cannot follow). Only a version segment: "https://x.test/api/v" + "2" and a host
 * still being built ("https://api." + "descope.com") are left as they are.
 */
function needsSlash(left: readonly Part[], right: readonly Part[]): boolean {
  const last = left[left.length - 1];
  const first = right[0];
  if (!last || !first || !("lit" in last) || !("lit" in first)) return false;
  return /^[a-z][a-z0-9+.-]*:\/\/[^/?#]+(\/[^?#]*)?\/v\d+(?:alpha\d*|beta\d*)?$/i.test(last.lit) && /^[A-Za-z_]/.test(first.lit);
}

/** Two parts lists joined, with the slash needsSlash says the code relies on. */
function glue(left: readonly Part[], right: readonly Part[]): Part[] {
  return needsSlash(left, right) ? [...left, { lit: "/" }, ...right] : [...left, ...right];
}

export function concatStr(a: StrVal, b: StrVal): StrVal {
  const alts: Part[][] = [];
  let open = a.open || b.open;
  outer: for (const left of a.alts) {
    for (const right of b.alts) {
      if (alts.length >= MAX_ALTS) {
        open = true;
        break outer;
      }
      alts.push(glue(left, right));
    }
  }
  return makeStr(alts, open, weakestProvenance([a.from, b.from]), [...a.chain, ...b.chain]);
}

export function concatAll(values: readonly StrVal[]): StrVal {
  let out = litStr("");
  for (const value of values) out = concatStr(out, value);
  return out;
}

/** The hole name a parameter reference gives: the last key, else the parameter name. Source text is named by lex.ts holeNameOf. */
export function holeName(ref: ParamRef): string {
  const keys = ref.keyPath ?? [];
  return keys.length ? keys[keys.length - 1]! : ref.name;
}

/** Any value seen as a string: a parameter is a hole, anything not a string is an unknown part. */
export function toStr(value: Value): StrVal {
  switch (value.t) {
    case "str":
      return value.v;
    case "param":
      return makeStr([[{ hole: holeName(value.ref), param: value.ref }]], false, "literal");
    case "unknown":
      return makeStr([[{ unknown: value.why }]], false, "literal");
    default:
      return makeStr([[{ unknown: value.t }]], false, "literal");
  }
}

/** True when the alternative holds no unknown part. */
export function isKnownAlt(alt: readonly Part[]): boolean {
  return alt.every((part) => !("unknown" in part));
}

/** The text of an all-literal alternative, or undefined. */
export function litText(alt: readonly Part[]): string | undefined {
  let text = "";
  for (const part of alt) {
    if (!("lit" in part)) return undefined;
    text += part.lit;
  }
  return text;
}

/** One literal text when every alternative of the value is the same literal. */
export function singleLiteral(value: Value): string | undefined {
  if (value.t !== "str" || value.v.alts.length !== 1) return undefined;
  return litText(value.v.alts[0]!);
}

/** A value that is not there (a missing argument, null, undefined, None), as opposed to one the reader could not read. */
export function isAbsent(value: Value): boolean {
  return value.t === "unknown" && (value.why === ABSENT || value.why === NULL);
}

function sameRef(a: ParamRef | undefined, b: ParamRef | undefined): boolean {
  return a !== undefined && b !== undefined && a.index === b.index && a.name === b.name && (a.keyPath ?? []).join("\u0001") === (b.keyPath ?? []).join("\u0001");
}

const BUILT_BY = "object built by ";

/**
 * An object whose keys a function computed at run time (renameFields: `result[fields[key]] = config[key]`):
 * no key of it can be named. Its why names the function, so a reviewer is told what was not followed.
 */
export function objectBuiltBy(fn: string): Value {
  return unknown(`${BUILT_BY}${fn}`);
}

/** The function an objectBuiltBy value names, else undefined. */
export function builtByOf(value: Value): string | undefined {
  return value.t === "unknown" && value.why.startsWith(BUILT_BY) ? value.why.slice(BUILT_BY.length) : undefined;
}

/** An object value; `base` only when given. */
function objValue(entries: Record<string, Value>, open: boolean, base?: ParamRef): Extract<Value, { t: "obj" }> {
  return { t: "obj", entries, open, ...(base ? { base } : {}) };
}

export function absent(): Value {
  return { t: "unknown", why: ABSENT };
}

function unknown(why: string): Value {
  return { t: "unknown", why: clip(why, 80) };
}

/** The value with its provenance made no stronger than `from`, and a step added to its chain. */
export function weaken(value: Value, from: Provenance, step?: ViaStep): Value {
  switch (value.t) {
    case "str":
      return strValue({ ...value.v, from: weakestProvenance([value.v.from, from]), chain: capChain(step ? [...value.v.chain, step] : value.v.chain) });
    case "obj": {
      const entries = record<Value>();
      for (const [key, entry] of Object.entries(value.entries)) entries[key] = weaken(entry, from, step);
      return objValue(entries, value.open, value.base);
    }
    case "arr":
      return { t: "arr", items: value.items.map((item) => weaken(item, from, step)), open: value.open };
    case "instance": {
      if (!value.fields) return value;
      const fields = record<Value>();
      for (const [key, entry] of Object.entries(value.fields)) fields[key] = weaken(entry, from, step);
      return { t: "instance", cls: value.cls, fields };
    }
    default:
      return value;
  }
}

/** The weakest provenance of every string inside the value; undefined when it holds none. */
export function provenanceOf(value: Value): Provenance | undefined {
  switch (value.t) {
    case "str":
      return value.v.from;
    case "obj": {
      const all = Object.values(value.entries).map(provenanceOf).filter((item): item is Provenance => item !== undefined);
      return all.length ? weakestProvenance(all) : undefined;
    }
    case "arr": {
      const all = value.items.map(provenanceOf).filter((item): item is Provenance => item !== undefined);
      return all.length ? weakestProvenance(all) : undefined;
    }
    default:
      return undefined;
  }
}

/** The value of `a ? b : c`, `a ?? b`, or a name assigned in several arms: the union of the branches. */
export function joinValues(values: readonly Value[]): Value {
  const present = values.filter((value) => !isAbsent(value));
  if (present.length === 0) return values[0] ?? absent();
  if (present.length === 1) return present[0]!;
  // An object with computed keys in one branch is not readable in the join: as a string alternative next to a
  // parameter, it would read as "the parameter as given" (step.config or renameFields(step.config, TABLE)).
  const built = present.find((value) => builtByOf(value) !== undefined);
  if (built) return built;
  if (present.every((value) => value.t === "str" || value.t === "param" || value.t === "unknown")) {
    const strs = present.map(toStr);
    return strValue(makeStr(strs.flatMap((item) => item.alts), strs.some((item) => item.open), weakestProvenance(strs.map((item) => item.from)), strs.flatMap((item) => item.chain)));
  }
  if (present.every((value) => value.t === "obj")) {
    const objs = present as Array<Extract<Value, { t: "obj" }>>;
    const keys = new Set(objs.flatMap((obj) => Object.keys(obj.entries)));
    const entries = record<Value>();
    let open = objs.some((obj) => obj.open);
    // Every branch spreads the same parameter: a key one branch does not write is that parameter's key there.
    const base = objs.every((obj) => sameRef(obj.base, objs[0]!.base)) ? objs[0]!.base : undefined;
    for (const key of keys) {
      const branch = objs.map((obj) => own(obj.entries, key) ?? (base ? navigate(obj, [key]) : absent()));
      if (branch.some(isAbsent)) open = true;
      entries[key] = joinValues(branch);
    }
    return objValue(entries, open, base);
  }
  if (present.every((value) => value.t === "arr")) {
    const arrs = present as Array<Extract<Value, { t: "arr" }>>;
    const first = arrs[0]!;
    // Lists of one length join element by element; lists of different lengths (a list a loop may or may not
    // have grown) hold any of the elements, so the join is open.
    if (arrs.every((arr) => arr.items.length === first.items.length)) {
      return { t: "arr", items: first.items.map((_, at) => joinValues(arrs.map((arr) => arr.items[at]!))), open: arrs.some((arr) => arr.open) };
    }
    const items: Value[] = [];
    const seen = new Set<string>();
    for (const item of arrs.flatMap((arr) => arr.items)) {
      const key = valueKey(item);
      if (!seen.has(key)) items.push(item);
      seen.add(key);
    }
    return { t: "arr", items, open: true };
  }
  const params = present.filter((value) => value.t === "param");
  const rest = present.filter((value) => value.t !== "param");
  // options ?? {}: the parameter is the value; an empty literal object adds nothing.
  if (params.length === 1 && rest.every((value) => value.t === "obj" && Object.keys(value.entries).length === 0)) return params[0]!;
  const first = present[0]!;
  if (first.t === "instance" && present.every((value) => value.t === "instance" && value.cls === first.cls)) return joinInstances(present as Array<Extract<Value, { t: "instance" }>>);
  if (first.t === "fn" && present.every((value) => value.t === "fn" && value.fn === first.fn)) return first;
  return unknown("branches of different kinds");
}

/**
 * Instances of one class: their stored fields joined key by key when every one lists the same keys, else the
 * bare instance (a field one branch stored and another did not is read from the class).
 */
function joinInstances(values: ReadonlyArray<Extract<Value, { t: "instance" }>>): Value {
  const first = values[0]!;
  const keys = first.fields ? Object.keys(first.fields).sort().join("\u0001") : undefined;
  if (keys === undefined || !values.every((value) => value.fields && Object.keys(value.fields).sort().join("\u0001") === keys)) return { t: "instance", cls: first.cls };
  const fields = record<Value>();
  for (const key of Object.keys(first.fields!)) fields[key] = joinValues(values.map((value) => value.fields![key]!));
  return { t: "instance", cls: first.cls, fields };
}

/** The value under a key path: an object entry, or a parameter with the key added to its path. */
export function navigate(value: Value, keyPath: readonly string[] | undefined): Value {
  let at = value;
  for (const key of keyPath ?? []) {
    if (at.t === "obj") at = own(at.entries, key) ?? (at.base ? { t: "param", ref: { ...at.base, keyPath: [...(at.base.keyPath ?? []), key] } } : at.open ? unknown(`open object without ${key}`) : absent());
    else if (at.t === "param") at = { t: "param", ref: { ...at.ref, keyPath: [...(at.ref.keyPath ?? []), key] } };
    else if (at.t === "instance" && at.fields && own(at.fields, key) !== undefined) at = own(at.fields, key)!;
    // "[]": each element of a list (a for-of variable); a known list's element is any of its items.
    else if (at.t === "arr" && key === "[]") at = at.items.length ? joinValues(at.items) : unknown("element of an empty list");
    // "0", "1": a position of a list or tuple (Python unpacking `url, headers = f()`).
    else if (at.t === "arr" && /^\d+$/.test(key)) at = Number(key) < at.items.length ? at.items[Number(key)]! : at.open ? unknown(`position ${key}`) : absent();
    else if (isAbsent(at)) return at;
    else if (URL_PARTS.has(key) && (at.t === "str" || at.t === "unknown")) at = strValue(makeStr([[{ hole: key }]], false, "literal"));
    else return unknown(`no key ${key}`);
  }
  return at;
}

/**
 * Replace the parameters inside a value by what `bind` gives for them (a summary instantiated at a call).
 * A parameter `bind` leaves undefined stays as it is.
 */
export function substitute(value: Value, bind: (ref: ParamRef) => Value | undefined): Value {
  switch (value.t) {
    case "param": {
      const base = bind({ index: value.ref.index, name: value.ref.name });
      return base === undefined ? value : navigate(base, value.ref.keyPath);
    }
    case "str": {
      let alts: Part[][] = [];
      let open = value.v.open;
      const froms: Provenance[] = [value.v.from];
      for (const alt of value.v.alts) {
        let partial: Part[][] = [[]];
        for (const part of alt) {
          if ("hole" in part && part.param) {
            const bound = substitute({ t: "param", ref: part.param }, bind);
            const asStr = toStr(bound);
            froms.push(asStr.from);
            if (asStr.open) open = true;
            const next: Part[][] = [];
            for (const head of partial) for (const tail of asStr.alts) if (next.length < MAX_ALTS) next.push(glue(head, tail));
            if (partial.length * asStr.alts.length > MAX_ALTS) open = true;
            partial = next;
          } else {
            partial = partial.map((head) => glue(head, [part]));
          }
        }
        alts = alts.concat(partial);
      }
      return strValue(makeStr(alts, open, weakestProvenance(froms), value.v.chain));
    }
    case "obj": {
      const entries = record<Value>();
      // The spread parameter bound at the call: an object's keys come first, the object's own entries win.
      const base = value.base ? substitute({ t: "param", ref: value.base }, bind) : undefined;
      if (base?.t === "obj") Object.assign(entries, base.entries);
      for (const [key, entry] of Object.entries(value.entries)) entries[key] = substitute(entry, bind);
      return objValue(entries, value.open, base?.t === "param" ? base.ref : base?.t === "obj" ? base.base : undefined);
    }
    case "arr":
      return { t: "arr", items: value.items.map((item) => substitute(item, bind)), open: value.open };
    case "instance": {
      if (!value.fields) return value;
      const fields = record<Value>();
      for (const [key, entry] of Object.entries(value.fields)) fields[key] = substitute(entry, bind);
      return { t: "instance", cls: value.cls, fields };
    }
    default:
      return value;
  }
}

/**
 * A value bounded to MAX_VALUE_NODES nodes. A larger object becomes the instance of its package class when
 * its `$type` names one (the evaluator binds calls on it by type, never by its field values), else unknown.
 */
export function capValue(value: Value, facts: ProgramFacts, fromFile: string): Value {
  if (value.t === "instance") {
    if (!value.fields) return value;
    const fields = record<Value>();
    for (const [key, entry] of Object.entries(value.fields)) fields[key] = capValue(entry, facts, fromFile);
    return { t: "instance", cls: value.cls, fields };
  }
  if (value.t !== "obj" && value.t !== "arr") return value;
  let nodes = 0;
  const stack: Value[] = [value];
  while (stack.length > 0) {
    const at = stack.pop()!;
    nodes += 1;
    if (nodes > MAX_VALUE_NODES) break;
    if (at.t === "obj") for (const key of Object.keys(at.entries)) stack.push(at.entries[key]!);
    else if (at.t === "arr") for (const item of at.items) stack.push(item);
  }
  if (nodes <= MAX_VALUE_NODES) return value;
  const typed = value.t === "obj" ? own(value.entries, "$type") : undefined;
  const type = typed ? singleLiteral(typed) : undefined;
  const cls = type === undefined ? undefined : programIndex(facts).classByName(type, fromFile);
  return cls ? { t: "instance", cls: cls.id } : unknown(`budget: a value of more than ${MAX_VALUE_NODES} nodes`);
}

/** A stable text of a value without its chains, for memo keys and fixpoint comparison. */
/** valueKey of each value once: a value is never changed after it is built, and the memo keys repeat it. */
const VALUE_KEYS = new WeakMap<Value, string>();

export function valueKey(value: Value | undefined): string {
  if (value === undefined) return "-";
  if (value.t === "param" || (value.t === "instance" && !value.fields) || value.t === "unknown") return keyOfValue(value);
  const known = VALUE_KEYS.get(value);
  if (known !== undefined) return known;
  const key = keyOfValue(value);
  VALUE_KEYS.set(value, key);
  return key;
}

function keyOfValue(value: Value): string {
  switch (value.t) {
    case "str":
      return `s[${value.v.alts.map(altKey).sort().join("|")}${value.v.open ? "+" : ""}:${value.v.from}]`;
    case "obj":
      return `o{${Object.keys(value.entries)
        .sort()
        .map((key) => `${key}=${valueKey(own(value.entries, key))}`)
        .join(",")}${value.open ? "+" : ""}${value.base ? `...${valueKey({ t: "param", ref: value.base })}` : ""}}`;
    case "arr":
      return `a[${value.items.map(valueKey).join(",")}${value.open ? "+" : ""}]`;
    case "param":
      return `p${value.ref.index}.${value.ref.name}.${(value.ref.keyPath ?? []).join(".")}`;
    case "instance":
      return value.fields
        ? `i${value.cls}{${Object.keys(value.fields)
            .sort()
            .map((key) => `${key}=${valueKey(own(value.fields!, key))}`)
            .join(",")}}`
        : `i${value.cls}`;
    case "fn":
      return value.closure?.size ? `f${value.fn}(${[...value.closure].map(([name, bound]) => `${name}=${valueKey(bound)}`).join(",")})` : `f${value.fn}`;
    case "unknown":
      return `u${value.why}`;
  }
}

// ---------------------------------------------------------------------------
// Closures

const freeNameCache = new WeakMap<ProgramFacts, Map<string, ReadonlySet<string>>>();

/**
 * The names a function's body (and every lambda written inside it) reads as plain variables. A closure keeps
 * only these, so two evaluations of one lambda compare equal when what it reads is equal.
 */
function freeNames(facts: ProgramFacts, fnId: string): ReadonlySet<string> {
  let byFn = freeNameCache.get(facts);
  if (!byFn) {
    byFn = new Map();
    freeNameCache.set(facts, byFn);
  }
  const known = byFn.get(fnId);
  if (known) return known;
  const index = programIndex(facts);
  const names = new Set<string>();
  const seenFns = new Set<string>();
  const fnQueue = [fnId];
  while (fnQueue.length && seenFns.size < 64) {
    const fn = index.fnById.get(fnQueue.pop()!);
    if (!fn || seenFns.has(fn.id)) continue;
    seenFns.add(fn.id);
    const stack: Expr[] = [...fn.assigns.map((assign) => assign.value), ...fn.calls.map((call) => call.expr), ...fn.returns];
    for (const param of fn.params) if (param.default) stack.push(param.default);
    for (let steps = 0; stack.length && steps < 20_000; steps += 1) {
      const expr = stack.pop()!;
      switch (expr.k) {
        case "var":
          names.add(expr.name);
          break;
        case "lambda":
          fnQueue.push(expr.fn);
          break;
        case "concat":
          stack.push(...expr.parts);
          break;
        case "fmt":
          stack.push(expr.template, ...expr.args.map((arg) => arg.value));
          break;
        case "field":
          stack.push(expr.obj);
          break;
        case "call":
          stack.push(expr.callee, ...expr.args.map((arg) => arg.value));
          break;
        case "new":
          stack.push(...expr.args.map((arg) => arg.value));
          break;
        case "cond":
          stack.push(...expr.branches);
          break;
        case "obj":
          stack.push(...expr.entries.map((entry) => entry.value), ...expr.spreads);
          break;
        case "arr":
          stack.push(...expr.items);
          break;
        case "loopJoin":
          stack.push(expr.seed, expr.each, expr.over);
          break;
        default:
          break;
      }
    }
  }
  byFn.set(fnId, names);
  return names;
}

/** The value of a lambda expression: the function and the bindings of the names it reads. */
function lambdaValue(fnId: string, env: EvalEnv): FnValue {
  if (env.bindings.size === 0) return { t: "fn", fn: fnId };
  const closure = new Map<string, Value>();
  for (const name of freeNames(env.facts, fnId)) {
    const bound = env.bindings.get(name);
    if (bound !== undefined) closure.set(name, bound);
  }
  return closure.size ? { t: "fn", fn: fnId, closure } : { t: "fn", fn: fnId };
}

// ---------------------------------------------------------------------------
// Format strings

type FmtPiece = { lit: string } | { arg: number | string } | { slot: string };

const PRINTF = /^%(?:\[(\d+)\])?[-+# 0]*(?:\d+|\*)?(?:\.(?:\d+|\*))?([a-zA-Z])/;
/** Ruby's named references in a printf format: `%<name>s` (formatted) and `%{name}`, filled from keyword arguments. */
const PRINTF_NAMED = /^%(?:<(\w+)>[-+# 0]*(?:\d+)?(?:\.\d+)?[a-zA-Z]|\{(\w+)\})/;
const PERCENT_NAMED = /^%\(([A-Za-z_][A-Za-z0-9_]*)\)[-+# 0]*\d*(?:\.\d+)?[a-zA-Z]/;

/** Split a format template into literal pieces and argument references. */
function fmtPieces(style: "printf" | "brace" | "percent" | "template", text: string): FmtPiece[] {
  const pieces: FmtPiece[] = [];
  let lit = "";
  let next = 0;
  const flush = (): void => {
    if (lit) pieces.push({ lit });
    lit = "";
  };
  for (let i = 0; i < text.length; ) {
    const ch = text[i]!;
    if ((style === "printf" || style === "percent") && ch === "%") {
      if (text[i + 1] === "%") {
        lit += "%";
        i += 2;
        continue;
      }
      const rest = text.slice(i);
      const named = style === "percent" ? PERCENT_NAMED.exec(rest) : null;
      if (named) {
        flush();
        pieces.push({ arg: named[1]! });
        i += named[0].length;
        continue;
      }
      const byName = style === "printf" ? PRINTF_NAMED.exec(rest) : null;
      if (byName) {
        flush();
        pieces.push({ arg: (byName[1] ?? byName[2])! });
        i += byName[0].length;
        continue;
      }
      const match = PRINTF.exec(rest);
      if (match) {
        flush();
        const index = match[1] ? Number(match[1]) - 1 : next;
        next = index + 1;
        pieces.push({ arg: index });
        i += match[0].length;
        continue;
      }
    }
    if ((style === "brace" || style === "template") && ch === "{") {
      if (text[i + 1] === "{") {
        lit += "{";
        i += 2;
        continue;
      }
      const close = text.indexOf("}", i);
      if (close > i) {
        flush();
        const inner = text.slice(i + 1, close);
        i = close + 1;
        if (style === "template") {
          if (inner.startsWith("?") || inner.startsWith("&")) continue; // a query expansion adds no path segment
          const name = inner.replace(/^[+#./;]/, "").split(/[,:*]/)[0] ?? "";
          pieces.push({ slot: name });
          continue;
        }
        const head = inner.split(/[:!]/)[0]!.split(/[.[]/)[0]!.trim();
        if (head === "") {
          pieces.push({ arg: next });
          next += 1;
        } else if (/^\d+$/.test(head)) {
          pieces.push({ arg: Number(head) });
        } else {
          pieces.push({ arg: head });
        }
        continue;
      }
    }
    if ((style === "brace" || style === "template") && ch === "}" && text[i + 1] === "}") {
      lit += "}";
      i += 2;
      continue;
    }
    if (style === "template" && ch === "$" && text[i + 1] === "{") {
      const close = text.indexOf("}", i);
      if (close > i) {
        flush();
        pieces.push({ arg: next });
        next += 1;
        i = close + 1;
        continue;
      }
    }
    lit += ch;
    i += 1;
  }
  flush();
  return pieces;
}

/**
 * A format string's value. `slotHoles`: a template slot whose argument is no known string is a hole named
 * after the slot (a generator's path helper encodes whatever the caller passes into that one segment).
 */
function evalFmt(expr: Extract<Expr, { k: "fmt" }>, env: EvalEnv, slotHoles = false): Value {
  const template = toStr(evaluate(expr.template, env));
  const { positional, named, rest } = splitArgs(expr.args, env);
  const alts: Part[][] = [];
  let open = template.open;
  const froms: Provenance[] = [template.from];
  const chain: ViaStep[] = [...template.chain];
  for (const alt of template.alts) {
    const text = litText(alt);
    if (text === undefined) {
      alts.push([{ unknown: "format template not a literal" }]);
      continue;
    }
    const pieces = fmtPieces(expr.style, text);
    let slot = 0;
    const strs: StrVal[] = pieces.map((piece) => {
      if ("lit" in piece) return litStr(piece.lit);
      if ("slot" in piece) {
        const byName = named.get(piece.slot);
        if (byName && slotHoles && !toStr(byName).alts.every(isKnownAlt)) return makeStr([[{ hole: piece.slot || "param" }]], false, "literal");
        if (byName) return toStr(byName);
        const byOrder = positional[slot];
        slot += 1;
        return byOrder ? toStr(byOrder) : makeStr([[{ hole: piece.slot || "param" }]], false, "literal");
      }
      const value = typeof piece.arg === "number" ? positional[piece.arg] : named.get(piece.arg);
      if (!value && rest && typeof piece.arg === "number" && rest.from !== undefined && piece.arg >= rest.from) return makeStr([[{ hole: rest.name }]], false, "literal");
      if (!value && rest?.keywords && typeof piece.arg === "string" && piece.arg !== "") return makeStr([[{ hole: piece.arg }]], false, "literal");
      return value ? toStr(value) : makeStr([[{ unknown: `format argument ${String(piece.arg)}` }]], false, "literal");
    });
    const joined = concatAll(strs);
    froms.push(joined.from);
    chain.push(...joined.chain);
    if (joined.open) open = true;
    for (const part of joined.alts) alts.push(part);
  }
  return strValue(makeStr(alts, open, weakestProvenance(froms), chain));
}

/**
 * Positional and keyword argument values; a lone tuple or dict argument is spread (Python `%`). `rest`: the
 * last positional argument is a spread of a list the reader cannot expand (Go `fmt.Sprintf(format, args...)`
 * in stripe-go FormatURLPath): each placeholder from there on takes one of its elements, a value the caller
 * supplies, so it reads as a hole named after the list instead of an unknown part. The same for a Python
 * `**mapping` the reader cannot expand (stytch-python `url.format(**encoded_data)`, a dict comprehension of
 * the caller's data): each named placeholder it does not fill otherwise is a hole named after the placeholder.
 */
type RestArgs = { from?: number; name: string; keywords?: boolean };
function splitArgs(args: readonly Arg[], env: EvalEnv): { positional: Value[]; named: Map<string, Value>; rest?: RestArgs } {
  const positional: Value[] = [];
  const named = new Map<string, Value>();
  let rest: RestArgs | undefined;
  for (const [i, arg] of args.entries()) {
    const value = evaluate(arg.value, env);
    if (arg.spread) {
      if (value.t === "arr") positional.push(...value.items);
      else if (value.t === "obj") for (const [key, entry] of Object.entries(value.entries)) named.set(key, entry);
      else if (arg.name === "**" && (arg.value.k === "var" || arg.value.k === "param")) rest = { ...rest, name: arg.value.name, keywords: true };
      else if (i === args.length - 1 && (arg.value.k === "var" || arg.value.k === "param")) rest = { ...rest, from: positional.length, name: arg.value.name };
      else positional.push(unknown("spread argument"));
    } else if (arg.name !== undefined) {
      named.set(arg.name, value);
    } else {
      positional.push(value);
    }
  }
  if (positional.length === 1 && named.size === 0) {
    const only = positional[0]!;
    if (only.t === "arr") return { positional: [...only.items], named };
    if (only.t === "obj") return { positional: [], named: new Map(Object.entries(only.entries)) };
  }
  return rest ? { positional, named, rest } : { positional, named };
}

// ---------------------------------------------------------------------------
// Pure string builtins

type Builtin =
  | "identity"
  | "value"
  | "second"
  | "upper"
  | "lower"
  | "trim"
  | "printf"
  | "brace"
  | "path-join"
  | "url-join"
  | "concat"
  | "join-go"
  | "join-php"
  | "replace-go"
  | "env";

/** Module functions, matched on the last two (or one) segments of the dotted callee. */
const MODULE_BUILTINS = new Map<string, Builtin>([
  // Promise.resolve(x) is x for a reader: an awaited value and a plain one send the same request.
  ["Promise.resolve", "value"],
  // JSON.stringify(body) sends body's keys: the body value itself, so its keys are read.
  ["JSON.stringify", "value"],
  // Go: url.Parse(s) is the URL s; url.JoinPath(base, elems...) joins with slashes.
  ["url.Parse", "identity"],
  ["url.JoinPath", "path-join"],
  // Python: typing.cast(T, x) is x (resend-python request dispatch).
  ["typing.cast", "second"],
  // An environment lookup with a default (os.environ.get("RESEND_API_URL", "https://api.resend.com")): the
  // default, which is what the SDK sends to unless the user overrides it; without one, a hole named after it.
  ["environ.get", "env"],
  ["os.getenv", "env"],
  ["os.Getenv", "env"],
  // Ruby: ENV.fetch("NAME", default) (the Ruby frontend writes ENV["NAME"] || default the same way).
  ["ENV.fetch", "env"],
  ["strings.ToUpper", "upper"],
  ["strings.ToLower", "lower"],
  ["strings.TrimSpace", "trim"],
  ["strings.Join", "join-go"],
  ["strings.Replace", "replace-go"],
  ["strings.ReplaceAll", "replace-go"],
  ["fmt.Sprintf", "printf"],
  ["fmt.Sprint", "concat"],
  ["url.PathEscape", "identity"],
  ["url.QueryEscape", "identity"],
  ["strconv.Itoa", "identity"],
  ["strconv.FormatInt", "identity"],
  ["path.Join", "path-join"],
  ["path.join", "path-join"],
  ["posixpath.join", "path-join"],
  ["url.join", "path-join"],
  ["parse.quote", "identity"],
  ["parse.quote_plus", "identity"],
  ["urllib.quote", "identity"],
  ["parse.urljoin", "url-join"],
  ["String.format", "printf"],
  ["String.Format", "brace"],
  ["Uri.EscapeDataString", "identity"],
  ["HttpUtility.UrlEncode", "identity"],
  ["WebUtility.UrlEncode", "identity"],
  // ASP.NET QueryHelpers.AddQueryString(uri, query): the URI with a query string appended; the path is the URI.
  ["QueryHelpers.AddQueryString", "identity"],
  ["URLEncoder.encode", "identity"],
  // Java: OkHttp HttpUrl.parse(s) and HttpUrl.get(s) are the URL s; java.net URI.create(s) is s.
  ["HttpUrl.parse", "identity"],
  ["HttpUrl.get", "identity"],
  ["URI.create", "identity"],
  ["CGI.escape", "identity"],
  // Ruby: URI.parse(s) and URI(s) are the URI s; URI.join(base, path) resolves path against base.
  ["URI.parse", "identity"],
  ["URI.join", "url-join"],
  ["URI.encode_www_form_component", "identity"],
  ["URI.encode_uri_component", "identity"],
  ["ERB::Util.url_encode", "identity"],
  ["Addressable::URI.parse", "identity"],
]);

/** Receiverless functions. */
const FREE_BUILTINS = new Map<string, Builtin>([
  ["encodeURIComponent", "identity"],
  ["encodeURI", "identity"],
  ["quote", "identity"],
  ["quote_plus", "identity"],
  ["rawurlencode", "identity"],
  ["urlencode", "identity"],
  ["str", "identity"],
  ["String", "identity"],
  ["strval", "identity"],
  ["sprintf", "printf"],
  ["strtoupper", "upper"],
  ["strtolower", "lower"],
  ["trim", "trim"],
  // PHP ltrim($path, '/'): the path shape is the same once slashes are collapsed. Not rtrim, which trims a base URL.
  ["ltrim", "identity"],
  ["implode", "join-php"],
  ["urljoin", "url-join"],
  ["cast", "second"],
  // Ruby: Kernel#URI(s), and ERB::Util#url_encode in a class that includes ERB::Util.
  ["URI", "identity"],
  ["url_encode", "identity"],
]);

/**
 * Runtime helpers of known generators, folded before the call is followed into the package's own body,
 * which builds the same string with machinery a reader cannot follow (regular expressions, percent-encoding
 * tables). Each applies only when its generator's sink rows are in use (EvalEnv.generators).
 * - Stainless Python: path_template("/files/{file_id}", file_id=file_id) is a brace format.
 * - Speakeasy TypeScript: pathToFunc("/accounts/{id}/transfers")(pathParams) fills each {name} from the
 *   params object, and encodeSimple("id", payload.id, opts) is the value it encodes.
 * - Stainless TypeScript: multipartFormRequestOptions({ body, ...options }, client) and its maybe- form send
 *   the same options with the body as multipart form fields under the same keys: the options object itself.
 */
type RuntimeHelper = { generator: string; kind: "brace" | "curried-template" | "second" | "first" | "base" } | { generator: string; kind: "template"; arg: number };
const RUNTIME_HELPERS = new Map<string, RuntimeHelper>([
  ["path_template", { generator: "stainless", kind: "brace" }],
  ["multipartFormRequestOptions", { generator: "stainless", kind: "first" }],
  ["maybeMultipartFormRequestOptions", { generator: "stainless", kind: "first" }],
  ["pathToFunc", { generator: "speakeasy", kind: "curried-template" }],
  ["encodeSimple", { generator: "speakeasy", kind: "second" }],
  // Speakeasy Ruby: base_url = Utils.template_url(url, params) is the server's base URL (a hole the path cleaner
  // drops), and Utils.generate_url(Request, base_url, "/x/{id}", request) fills each {name} from the request.
  ["template_url", { generator: "speakeasy", kind: "base" }],
  ["generate_url", { generator: "speakeasy", kind: "template", arg: 2 }],
  // Speakeasy PHP 1.x: Utils::generateUrl($baseUrl, '/x/{id}', Request::class, $request) fills the {name}
  // holes of its second argument (shippo-php-sdk: 70 sends).
  ["generateUrl", { generator: "speakeasy", kind: "template", arg: 1 }],
  // Fern PHP RawClient::encodePathParam($v) percent-encodes one path segment. Followed as a body, its
  // is_bool branch (`$v ? 'true' : 'false'`) put /true and /false segments into 113 intercom-php shapes.
  ["encodePathParam", { generator: "fern", kind: "first" }],
]);

/** Methods on a string (or array) value. */
const METHOD_BUILTINS = new Map<string, Builtin | "format" | "formatted" | "join" | "replace" | "concat-method" | "receiver" | "split">([
  // Python and Ruby s.split("/"): the pieces of the text (splitValue).
  ["split", "split"],
  ["toUpperCase", "upper"],
  ["upper", "upper"],
  ["ToUpper", "upper"],
  ["upcase", "upper"],
  ["toLowerCase", "lower"],
  ["lower", "lower"],
  ["ToLower", "lower"],
  ["downcase", "lower"],
  ["trim", "trim"],
  ["strip", "trim"],
  ["Trim", "trim"],
  // C# path.TrimStart('/') and TrimEnd('/'): the path shape is the same once slashes are collapsed.
  ["TrimStart", "receiver"],
  ["TrimEnd", "receiver"],
  // Python path.lstrip("/"), for the same reason. Not rstrip: base_url.rstrip("/") is a base URL, never the path.
  ["lstrip", "receiver"],
  ["toString", "receiver"],
  ["to_s", "receiver"],
  ["ToString", "receiver"],
  ["format", "format"],
  ["formatted", "formatted"],
  ["join", "join"],
  ["replace", "replace"],
  ["replaceAll", "replace"],
  ["Replace", "replace"],
  ["sub", "replace"],
  ["gsub", "replace"],
  ["concat", "concat-method"],
  // Go: u.String() on a URL value is its text.
  ["String", "receiver"],
  // OkHttp HttpUrl: url.newBuilder().addPathSegments("v1/calls").addPathSegment(id).build() on a URL value
  // is that URL with the segments joined by "/". Only on a string value (STRING_ONLY_METHODS).
  ["newBuilder", "receiver"],
  ["build", "receiver"],
  ["addPathSegment", "path-join"],
  ["addPathSegments", "path-join"],
  ["addEncodedPathSegment", "path-join"],
  ["addEncodedPathSegments", "path-join"],
  // A query parameter added to a URL value is not part of its path template.
  ["addQueryParameter", "receiver"],
  ["addEncodedQueryParameter", "receiver"],
  ["setQueryParameter", "receiver"],
  // PSR-7 UriInterface: $uri->withQuery($q) and withFragment($f) on a URI value keep its path.
  ["withQuery", "receiver"],
  ["withFragment", "receiver"],
]);

/** Method builtins that apply to a string receiver only: on anything else they are a library's own method. */
const STRING_ONLY_METHODS = new Set(["withQuery", "withFragment", "newBuilder", "build", "addPathSegment", "addPathSegments", "addEncodedPathSegment", "addEncodedPathSegments", "addQueryParameter", "addEncodedQueryParameter", "setQueryParameter"]);

/** Methods whose receiver must be a value in scope (a local, a parameter, a field), never a module name. */
const VALUE_METHOD_BUILTINS = new Map<string, "url-join">([
  // Go: base.Parse(ref) and base.ResolveReference(ref) resolve ref against the base URL.
  ["Parse", "url-join"],
  ["ResolveReference", "url-join"],
]);

function mapLits(value: StrVal, fn: (text: string) => string): StrVal {
  return makeStr(
    value.alts.map((alt) => alt.map((part) => ("lit" in part ? { lit: fn(part.lit) } : part))),
    value.open,
    value.from,
    value.chain,
  );
}

function trimStr(value: StrVal): StrVal {
  return makeStr(
    value.alts.map((alt) =>
      alt.map((part, index) => {
        if (!("lit" in part)) return part;
        let text = part.lit;
        if (index === 0) text = text.trimStart();
        if (index === alt.length - 1) text = text.trimEnd();
        return { lit: text };
      }),
    ),
    value.open,
    value.from,
    value.chain,
  );
}

/** a + sep + b with no doubled separator at the joint (path.join, url.join). */
function joinPair(a: StrVal, b: StrVal, sep: string): StrVal {
  const alts: Part[][] = [];
  let open = a.open || b.open;
  for (const left of a.alts) {
    for (const right of b.alts) {
      if (alts.length >= MAX_ALTS) {
        open = true;
        break;
      }
      const l = [...left];
      const r = [...right];
      const lastLeft = l[l.length - 1];
      const firstRight = r[0];
      const leftEnds = lastLeft !== undefined && "lit" in lastLeft && lastLeft.lit.endsWith(sep);
      const rightStarts = firstRight !== undefined && "lit" in firstRight && firstRight.lit.startsWith(sep);
      if (l.length === 0) alts.push(r);
      else if (r.length === 0) alts.push(l);
      else if (leftEnds && rightStarts) alts.push([...l, { lit: (firstRight as { lit: string }).lit.slice(sep.length) }, ...r.slice(1)]);
      else if (leftEnds || rightStarts) alts.push([...l, ...r]);
      else alts.push([...l, { lit: sep }, ...r]);
    }
  }
  return makeStr(alts, open, weakestProvenance([a.from, b.from]), [...a.chain, ...b.chain]);
}

function joinItems(items: readonly Value[], sep: string, open: boolean): Value {
  if (open) return unknown("join of an open list");
  let out: StrVal | undefined;
  for (const item of items) {
    const part = toStr(item);
    out = out === undefined ? part : concatStr(concatStr(out, litStr(sep)), part);
  }
  return strValue(out ?? litStr(""));
}

function replaceStr(receiver: StrVal, search: string, replacement: StrVal): StrVal {
  if (search === "") return receiver;
  const alts: Part[][] = [];
  let open = receiver.open || replacement.open;
  for (const alt of receiver.alts) {
    for (const value of replacement.alts) {
      if (alts.length >= MAX_ALTS) {
        open = true;
        break;
      }
      const out: Part[] = [];
      for (const part of alt) {
        if (!("lit" in part)) {
          out.push(part);
          continue;
        }
        const pieces = part.lit.split(search);
        pieces.forEach((piece, index) => {
          if (index > 0) out.push(...value);
          out.push({ lit: piece });
        });
      }
      alts.push(out);
    }
  }
  return makeStr(alts, open, weakestProvenance([receiver.from, replacement.from]), [...receiver.chain, ...replacement.chain]);
}

/** The source and flags of a regular expression value (`/\/$/` lowers to new RegExp("\\/$", "")). */
/**
 * A pattern from the source being read that the evaluator may run on that source's literals: no backreference,
 * and no group repeated by *, + or {n,} that itself holds a repeat or an alternation ((a+)+$, (a|aa)*), the
 * shapes whose backtracking has no bound. One such line used to hold the reader until its deadline.
 */
export function safePattern(source: string): boolean {
  if (/\\[1-9]|\\k</.test(source)) return false;
  const groups: boolean[] = [];
  for (let at = 0; at < source.length; at += 1) {
    const char = source[at]!;
    if (char === "\\") {
      at += 1;
      continue;
    }
    if (char === "[") {
      for (at += 1; at < source.length && source[at] !== "]"; at += 1) if (source[at] === "\\") at += 1;
      continue;
    }
    if (char === "(") {
      groups.push(false);
      continue;
    }
    if (char === ")") {
      const inner = groups.pop() ?? false;
      if (inner && /[*+{]/.test(source[at + 1] ?? "")) return false;
      if (inner && groups.length) groups[groups.length - 1] = true;
      continue;
    }
    if ((char === "*" || char === "+" || char === "{" || char === "|") && groups.length) groups[groups.length - 1] = true;
  }
  return true;
}

function regexOf(value: Value): RegExp | undefined {
  if (value.t !== "obj" || singleLiteral(own(value.entries, "$type") ?? absent()) !== "RegExp") return undefined;
  const source = singleLiteral(own(value.entries, "$0") ?? absent());
  const flags = singleLiteral(own(value.entries, "$1") ?? strValue(litStr(""))) ?? "";
  if (source === undefined || source.length > 200 || !safePattern(source)) return undefined;
  try {
    return new RegExp(source, flags.replace(/[^gimsuy]/g, ""));
  } catch {
    return undefined;
  }
}

/**
 * A regular expression replace on the literal parts of each alternative. A pattern anchored at the start
 * (or end) applies to the first (or last) part only, and only when that part is a literal; a hole is left
 * as it is (`(base || "https://x").replace(/\/$/, "")` keeps the hole). A part the pattern matches and the
 * replacement is not a literal becomes unknown.
 */
function regexReplace(receiver: StrVal, re: RegExp, replacement: Value): StrVal {
  const text = singleLiteral(replacement);
  const startAnchor = re.source.startsWith("^");
  const endAnchor = /(^|[^\\])\$$/.test(re.source);
  const alts = receiver.alts.map((alt) => {
    let replacedOnce = false;
    return alt.map((part, at): Part => {
      if (!("lit" in part)) return part;
      if (startAnchor && at !== 0) return part;
      if (endAnchor && at !== alt.length - 1) return part;
      if (!re.global && replacedOnce) return part;
      re.lastIndex = 0;
      if (!re.test(part.lit)) return part;
      replacedOnce = true;
      re.lastIndex = 0;
      return text === undefined ? { unknown: "replace with a function or a computed value" } : { lit: part.lit.replace(re, text) };
    });
  });
  return makeStr(alts, receiver.open, receiver.from, receiver.chain);
}

function applyBuiltin(kind: Builtin, args: readonly Value[], call: CallExpr, env: EvalEnv): Value {
  const first = args[0] ?? absent();
  switch (kind) {
    case "identity":
      return isAbsent(first) ? first : strValue(toStr(first));
    case "value":
      return first;
    case "second":
      return args[1] ?? absent();
    case "env": {
      const fallback = args[1];
      if (fallback && !isAbsent(fallback)) return fallback;
      return strValue(makeStr([[{ hole: singleLiteral(first) ?? "env" }]], false, "literal"));
    }
    case "upper":
      return strValue(mapLits(toStr(first), (text) => text.toUpperCase()));
    case "lower":
      return strValue(mapLits(toStr(first), (text) => text.toLowerCase()));
    case "trim":
      return strValue(trimStr(toStr(first)));
    case "printf":
    case "brace": {
      const [template, ...rest] = call.args;
      if (!template) return unknown("format without a template");
      return evalFmt({ k: "fmt", style: kind, template: template.value, args: rest }, env);
    }
    case "concat":
      return strValue(concatAll(args.map(toStr)));
    case "path-join": {
      let out: StrVal | undefined;
      for (const arg of args) out = out === undefined ? toStr(arg) : joinPair(out, toStr(arg), "/");
      return strValue(out ?? litStr(""));
    }
    case "url-join": {
      const base = toStr(first);
      // Go base.ResolveReference(&url.URL{Path: p, RawQuery: q}): the reference is its Path.
      const reference = args[1]?.t === "obj" ? own(args[1].entries, "Path") : undefined;
      const path = toStr(reference ?? args[1] ?? absent());
      // urljoin(base, "/x") keeps only the path; a relative path is added under the base.
      const absolutePath = path.alts.length > 0 && path.alts.every((alt) => alt[0] !== undefined && "lit" in alt[0] && alt[0].lit.startsWith("/"));
      return strValue(absolutePath ? path : joinPair(base, path, "/"));
    }
    case "join-go": {
      const sep = singleLiteral(args[1] ?? absent());
      return first.t === "arr" && sep !== undefined ? joinItems(first.items, sep, first.open) : unknown("join");
    }
    case "join-php": {
      const sep = singleLiteral(first);
      const list = args[1] ?? absent();
      return list.t === "arr" && sep !== undefined ? joinItems(list.items, sep, list.open) : unknown("join");
    }
    case "replace-go": {
      // strings.Replace(path, "{"+"id"+"}", fmt.Sprintf("%v", id), -1): the openapi-generator Go path fill.
      const search = singleLiteral(args[1] ?? absent());
      if (search === undefined || first.t !== "str") return unknown("replace with a computed pattern");
      return strValue(replaceStr(first.v, search, toStr(args[2] ?? absent())));
    }
  }
}

function argValues(call: CallExpr, env: EvalEnv): Value[] {
  const values: Value[] = [];
  for (const arg of call.args) {
    const value = evaluate(arg.value, env);
    if (arg.spread) {
      if (value.t === "arr") values.push(...value.items);
      else values.push(unknown("spread argument"));
    } else {
      values.push(value);
    }
  }
  return values;
}

/** True when the first name of a dotted callee is a value in scope (a local or a parameter), not a module. */
function headIsValue(callee: Expr, env: EvalEnv): boolean {
  let at = callee;
  while (at.k === "field") at = at.obj;
  if (at.k === "param") return true;
  if (at.k !== "var") return true;
  return env.bindings.has(at.name) || env.fn.params.some((param) => param.name === at.name) || isSelfExpr(at, env.fn);
}

/** Run a function value with argument values: through the engine when there is one, else the object a lambda returns. */
export function applyFn(fn: FnValue, args: readonly Value[], env: EvalEnv): Value | undefined {
  const viaEngine = env.apply?.(fn, args, env);
  if (viaEngine) return viaEngine;
  return lambdaObject(fn.fn, env, fn.closure, args);
}

/**
 * Methods every promise and every function has: p.then(cb) is cb run with p's value, p.catch(cb) and
 * p.finally(cb) are p's value, f.bind(x) is f, f.call(x, ...args) and f.apply(x, args) run f.
 */
function functionBuiltin(call: CallExpr, callee: Extract<Expr, { k: "field" }>, env: EvalEnv): Value | undefined {
  switch (callee.name) {
    case "then": {
      const receiver = evaluate(callee.obj, env);
      const first = call.args[0];
      if (!first || first.spread) return receiver;
      const cb = evaluate(first.value, env);
      if (cb.t !== "fn") return isAbsent(cb) ? receiver : unknown("then with a callback the reader cannot see");
      return applyFn(cb, [receiver], env) ?? unknown("then callback");
    }
    case "catch":
    case "finally":
      return call.args.length ? evaluate(callee.obj, env) : undefined;
    case "bind": {
      const target = evaluate(callee.obj, env);
      return target.t === "fn" ? target : undefined;
    }
    case "call":
    case "apply": {
      const target = evaluate(callee.obj, env);
      if (target.t !== "fn") return undefined;
      const values = argValues(call, env).slice(1);
      const args = callee.name === "apply" ? (values[0]?.t === "arr" ? values[0].items : []) : values;
      return applyFn(target, args, env);
    }
    default:
      return undefined;
  }
}

/**
 * `list.map(cb)` in TypeScript and JavaScript: cb run on each element. A list the caller passes is one element
 * standing for all of them, the parameter with "[]" added to its key path (`attachments?.map((a) => ({
 * content_type: a.contentType }))` reads content_type off every attachment), and the result is open.
 */
function arrayMap(call: CallExpr, callee: Extract<Expr, { k: "field" }>, env: EvalEnv): Value | undefined {
  if (callee.name !== "map" || (env.facts.language !== "ts" && env.facts.language !== "js")) return undefined;
  const first = call.args[0];
  if (!first || first.spread || call.args.length > 2) return undefined;
  const receiver = evaluate(callee.obj, env);
  if (receiver.t !== "param" && receiver.t !== "arr") return undefined;
  const cb = evaluate(first.value, env);
  if (cb.t !== "fn") return undefined;
  if (receiver.t === "param") {
    const element: Value = { t: "param", ref: { ...receiver.ref, keyPath: [...(receiver.ref.keyPath ?? []), "[]"] } };
    return { t: "arr", items: [applyFn(cb, [element], env) ?? unknown("map callback")], open: true };
  }
  return { t: "arr", items: receiver.items.map((item) => applyFn(cb, [item], env) ?? unknown("map callback")), open: receiver.open };
}

function helperNamed(callee: Expr, env: EvalEnv): RuntimeHelper | undefined {
  const name = callee.k === "var" ? callee.name : callee.k === "field" ? callee.name : undefined;
  const helper = name === undefined ? undefined : RUNTIME_HELPERS.get(name);
  return helper && env.generators?.has(helper.generator) ? helper : undefined;
}

/** A call of a known generator's runtime helper (path_template, pathToFunc(...)(params)), folded. */
function runtimeHelper(call: CallExpr, env: EvalEnv): Value | undefined {
  if (call.k !== "call") return undefined;
  const first = call.args[0];
  // pathToFunc(template, options)(params): the inner call names the helper, the outer one passes params.
  if (call.callee.k === "call") {
    const inner = call.callee;
    const helper = helperNamed(inner.callee, env);
    const template = inner.args[0];
    if (helper?.kind !== "curried-template" || !template || template.spread) return undefined;
    return evalFmt({ k: "fmt", style: "template", template: template.value, args: call.args }, env, true);
  }
  const helper = helperNamed(call.callee, env);
  if (!helper || !first || first.spread || first.name !== undefined) return undefined;
  if (helper.kind === "second") return call.args[1] && !call.args[1].spread ? strValue(toStr(evaluate(call.args[1].value, env))) : undefined;
  if (helper.kind === "first") return evaluate(first.value, env);
  if (helper.kind === "base") return strValue(makeStr([[{ hole: "base_url" }]], false, "literal"));
  if (helper.kind === "template") {
    const template = call.args[helper.arg];
    return template && !template.spread ? evalFmt({ k: "fmt", style: "template", template: template.value, args: [] }, env, true) : undefined;
  }
  if (helper.kind === "brace") return evalFmt({ k: "fmt", style: "brace", template: first.value, args: call.args.slice(1) }, env);
  return undefined;
}

/**
 * Python's d.get("key") and d.get("key", default) on a dict the reader holds (a parameter or an object): the
 * entry, the same value d["key"] reads; with a default, the default is an alternative (the key may be absent).
 */
function dictGet(call: CallExpr, callee: Extract<Expr, { k: "field" }>, env: EvalEnv): Value | undefined {
  if (env.facts.language !== "python" || callee.name !== "get") return undefined;
  const [key, fallback] = call.args;
  if (!key || key.spread || key.name !== undefined || key.value.k !== "lit" || call.args.length > 2) return undefined;
  const receiver = evaluate(callee.obj, env);
  if (receiver.t !== "obj" && receiver.t !== "param") return undefined;
  const found = navigate(receiver, [key.value.v]);
  const otherwise = fallback && !fallback.spread ? evaluate(fallback.value, env) : undefined;
  return otherwise && !isAbsent(otherwise) ? joinValues([found, otherwise]) : found;
}

function builtin(call: CallExpr, env: EvalEnv): Value | undefined {
  if (call.k !== "call") return undefined;
  const callee = call.callee;
  if (callee.k === "var") {
    const kind = FREE_BUILTINS.get(callee.name);
    if (!kind || env.bindings.has(callee.name)) return undefined;
    return applyBuiltin(kind, argValues(call, env), call, env);
  }
  if (callee.k !== "field") return undefined;
  const text = dottedText(callee);
  if (text && !headIsValue(callee, env)) {
    const segments = text.split(".");
    const kind = MODULE_BUILTINS.get(segments.slice(-2).join("."));
    if (kind) return applyBuiltin(kind, argValues(call, env), call, env);
  }
  const functionMethod = functionBuiltin(call, callee, env);
  if (functionMethod) return functionMethod;
  const mapped = arrayMap(call, callee, env);
  if (mapped) return mapped;
  const lookedUp = dictGet(call, callee, env);
  if (lookedUp) return lookedUp;
  const valueMethod = VALUE_METHOD_BUILTINS.get(callee.name);
  if (valueMethod && headIsValue(callee.obj, env)) {
    const base = evaluate(callee.obj, env);
    if (base.t === "str" || base.t === "param") return applyBuiltin(valueMethod, [base, ...argValues(call, env)], call, env);
  }
  const method = METHOD_BUILTINS.get(callee.name);
  if (!method) return undefined;
  const receiver = evaluate(callee.obj, env);
  if (receiver.t !== "str" && receiver.t !== "param" && receiver.t !== "arr") return undefined;
  if (STRING_ONLY_METHODS.has(callee.name) && (receiver.t !== "str" || !headIsValue(callee.obj, env))) return undefined;
  const args = argValues(call, env);
  switch (method) {
    case "receiver":
      return receiver.t === "arr" ? unknown("list as text") : strValue(toStr(receiver));
    case "format":
      return evalFmt({ k: "fmt", style: "brace", template: callee.obj, args: call.args }, env);
    case "formatted":
      return evalFmt({ k: "fmt", style: "printf", template: callee.obj, args: call.args }, env);
    case "join": {
      if (receiver.t === "arr") return joinItems(receiver.items, singleLiteral(args[0] ?? absent()) ?? ",", receiver.open);
      const sep = singleLiteral(receiver);
      const list = args[0] ?? absent();
      return sep !== undefined && list.t === "arr" ? joinItems(list.items, sep, list.open) : unknown("join");
    }
    case "replace": {
      if (receiver.t === "arr") return undefined;
      const pattern = args[0] ?? absent();
      const re = regexOf(pattern);
      if (re) return strValue(regexReplace(toStr(receiver), re, args[1] ?? absent()));
      const search = singleLiteral(pattern);
      if (search === undefined) return unknown("replace with a computed pattern");
      return strValue(replaceStr(toStr(receiver), search, toStr(args[1] ?? absent())));
    }
    case "concat-method":
      return receiver.t === "arr" ? undefined : strValue(concatAll([toStr(receiver), ...args.map(toStr)]));
    case "split":
      return splitValue(receiver, args[0]);
    default:
      return receiver.t === "arr" ? undefined : applyBuiltin(method, [receiver, ...args], call, env);
  }
}

/**
 * `s.split(sep)` with a literal separator. A literal text splits into its pieces. A parameter's text is the
 * parameter at key path "split", so each piece (`owner, name = name.split("/", 1)`, replicate-python) is still
 * the caller's value, a hole in a path, and a caller that passes text gets no key and an unknown piece.
 * Anything else is unknown, as before.
 */
function splitValue(receiver: Value, separator: Value | undefined): Value | undefined {
  const sep = separator ? singleLiteral(separator) : undefined;
  if (sep === undefined || sep === "") return undefined;
  const text = singleLiteral(receiver);
  if (text !== undefined) return { t: "arr", items: text.split(sep).map((piece) => strValue(litStr(piece))), open: false };
  if (receiver.t === "param") return { t: "param", ref: { ...receiver.ref, keyPath: [...(receiver.ref.keyPath ?? []), "split"] } };
  return undefined;
}

// ---------------------------------------------------------------------------
// Names: locals, parameters, constants, enums, class members

const fieldCache = new WeakMap<ProgramFacts, Map<string, Value>>();

function memo(facts: ProgramFacts, key: string, compute: () => Value): Value {
  let map = fieldCache.get(facts);
  if (!map) {
    map = new Map();
    fieldCache.set(facts, map);
  }
  const hit = map.get(key);
  if (hit) {
    if (hit.t === "unknown" && hit.why === "cycle") contextCounts.cycles += 1;
    return hit;
  }
  // A placeholder first, so a member that refers to itself ends instead of looping.
  map.set(key, unknown("cycle"));
  const value = compute();
  // A value cut by the depth cap depends on where it was first read; it is not kept for other readers.
  let cut = cutMembers.get(facts);
  if (hasBudget(value)) {
    map.delete(key);
    if (!cut) {
      cut = new Set();
      cutMembers.set(facts, cut);
    }
    cut.add(key);
  } else {
    map.set(key, value);
    if (cut?.delete(key)) membersMended += 1;
  }
  return value;
}

function hasBudget(value: Value): boolean {
  switch (value.t) {
    case "unknown":
      return value.why === BUDGET;
    case "str":
      return value.v.alts.some((alt) => alt.some((part) => "unknown" in part && part.unknown === BUDGET));
    case "obj":
      return Object.values(value.entries).some(hasBudget);
    case "arr":
      return value.items.some(hasBudget);
    case "instance":
      return value.fields ? Object.values(value.fields).some(hasBudget) : false;
    default:
      return false;
  }
}

/** An environment for a class-level or module-level expression of a file. */
function staticEnv(env: EvalEnv, file: string, owner?: string): EvalEnv {
  const index = programIndex(env.facts);
  noteDepth(env.depth + 1);
  return { fn: index.stubFn(file, owner), facts: env.facts, summaries: env.summaries, bindings: new Map(), depth: env.depth + 1, ...(env.instantiate ? { instantiate: env.instantiate } : {}), ...(env.construct ? { construct: env.construct } : {}) };
}

/**
 * A value read where no argument binds it (a field set from the constructor's options): its parameters
 * become holes named after the field, and alternatives with an unknown part are dropped when a known one
 * is left (`options.baseURL ?? "https://api.example.com/v1"` keeps the literal).
 */
function settle(value: Value, name: string): Value {
  if (value.t === "param") return strValue(makeStr([[{ hole: name }]], false, "literal"));
  if (value.t === "unknown") return strValue(makeStr([[{ hole: name }]], false, "literal"));
  if (value.t !== "str") return value;
  const alts = value.v.alts.map((alt) => alt.map((part): Part => ("hole" in part ? { hole: part.hole } : part)));
  const known = alts.filter((alt) => isKnownAlt(alt) && !(alt.length === 1 && "hole" in alt[0]!));
  if (known.length) return strValue(makeStr(known, value.v.open, value.v.from, value.v.chain));
  return strValue(makeStr([[{ hole: name }]], false, "literal"));
}

function memberOf(cls: ClassIR, name: string, env: EvalEnv, at: { file: string; line: number }): Value {
  const index = programIndex(env.facts);
  const constant = index.constantOf(cls, name);
  if (constant) {
    const value = memo(env.facts, `c:${constant.cls.id}#${name}`, () => evaluate(constant.expr, staticEnv(env, constant.cls.file, constant.cls.name)));
    return weaken(value, "constant", { at, symbol: `${constant.cls.name}.${name}`, rule: "constant" });
  }
  const field = index.fieldOf(cls, name);
  if (field) {
    return memo(env.facts, `f:${field.cls.id}#${name}`, () => {
      if (field.field.value) {
        const fieldEnv = staticEnv(env, field.cls.file, field.cls.name);
        const value = withCtorDefault(field.cls, field.field.value, evaluate(field.field.value, fieldEnv), fieldEnv);
        // this.client = options.fetch ?? ((input, init) => fetch(input, init)): the package's own function.
        if (value.t === "unknown" && field.field.value.k === "cond") {
          const fns = field.field.value.branches.map((branch) => evaluate(branch, fieldEnv)).filter((item): item is FnValue => item.t === "fn");
          if (fns.length && fns.every((item) => item.fn === fns[0]!.fn)) return fns[0]!;
        }
        if (value.t === "instance" || value.t === "fn" || value.t === "obj") return value;
        // this._client = client from the constructor: the class the package's `new` sites pass, or the declared one.
        const held = fieldClass(cls, name, index);
        if (held) return { t: "instance", cls: held.cls.id };
        const passed = passedValue(field.cls, field.field.value, env);
        if (passed) return passed;
        return settle(value, name);
      }
      const typed = field.field.type ? index.classByName(field.field.type, field.cls.file) : undefined;
      return typed ? { t: "instance", cls: typed.id } : strValue(makeStr([[{ hole: name }]], false, "literal"));
    });
  }
  const getter = index.getterOf(cls, name);
  if (getter) {
    return memo(env.facts, `g:${getter.cls.id}#${name}`, () => settle(joinValues(getter.getter.returns.map((expr) => evaluate(expr, staticEnv(env, getter.cls.file, getter.cls.name)))), name));
  }
  const method = index.methodOf(cls, name);
  if (method) return { t: "fn", fn: method.id };
  return strValue(makeStr([[{ hole: name }]], false, "literal"));
}

/**
 * What the package's own `new` sites pass for the constructor parameter a field is stored from, when that is
 * an object of functions or a function (typeform js-api-client: `const http = clientConstructor(args)` then
 * `new Forms(http)`, where clientConstructor returns `{ request: (args) => axios(...) }`). A local argument is
 * read through its last assignment before the site. Every site must give the same function members; a class
 * instance is fieldClass's case, and anything else (a string, an unknown) leaves the field as it was.
 */
function passedValue(cls: ClassIR, value: Expr, env: EvalEnv): Value | undefined {
  if (value.k !== "param" && value.k !== "var") return undefined;
  const index = programIndex(env.facts);
  const sites = ctorArgSites(cls, value.name, index);
  if (!sites.length || sites.length > 8) return undefined;
  let found: Value | undefined;
  let key: string | undefined;
  for (const site of sites) {
    const siteEnv: EvalEnv = { ...staticEnv(env, site.fn.file, site.fn.owner), fn: site.fn };
    let expr = site.expr;
    if (expr.k === "var" && !isSelfExpr(expr, site.fn)) {
      const name = expr.name;
      const assigns = site.fn.assigns.filter((assign) => assign.target === name);
      const last = assigns[assigns.length - 1];
      if (last) expr = last.value;
    }
    const read = evaluate(expr, siteEnv);
    if (read.t !== "fn" && read.t !== "obj") return undefined;
    const shape = read.t === "fn" ? `fn:${read.fn}` : Object.entries(read.entries).filter(([, entry]) => entry.t === "fn").map(([member, entry]) => `${member}=${(entry as FnValue).fn}`).sort().join(",");
    if (!shape || (key !== undefined && key !== shape)) return undefined;
    key = shape;
    found ??= read;
  }
  return found;
}

/**
 * A field set from a constructor parameter that has a default (`def __init__(self, baseUrl=DEFAULT_BASE_URL):
 * self.__baseUrl = baseUrl`): read where no `new` site binds it, the default is what an instance built without
 * that argument holds, so it joins the value as an alternative (settle keeps it as the known one, as for
 * `options.baseURL ?? "https://api.example.com"`).
 */
function withCtorDefault(cls: ClassIR, value: Expr, read: Value, env: EvalEnv): Value {
  if (value.k !== "param" && value.k !== "var") return read;
  const index = programIndex(env.facts);
  const ctor = [...CTOR_NAMES].map((name) => index.methodOf(cls, name)).find((fn) => fn !== undefined);
  const param = ctor?.params.find((item) => item.name === value.name);
  if (!param?.default) return read;
  // A Python default is evaluated in the class body, where a bare name is a class attribute (DEFAULT_BASE_URL).
  const attribute = param.default.k === "var" ? index.constantOf(cls, param.default.name) : undefined;
  const fallback = attribute ? evaluate(attribute.expr, staticEnv(env, attribute.cls.file, attribute.cls.name)) : evaluate(param.default, staticEnv(env, ctor!.file, cls.name));
  return joinValues([read, fallback]);
}

/** True when the class's constructor calls its base's with arguments (Java super("/v1"), C# : base(p), Ruby super(p), PHP parent::__construct(p)). */
function passesToBase(cls: ClassIR, env: EvalEnv): boolean {
  const index = programIndex(env.facts);
  const ctor = [...CTOR_NAMES].map((name) => index.methodOf(cls, name)).find((fn) => fn !== undefined);
  return ctor !== undefined && ctor.calls.some(({ expr }) => expr.k === "call" && expr.args.length > 0 && expr.callee.k === "field" && isSuperExpr(expr.callee.obj) && CTOR_NAMES.has(expr.callee.name));
}

/** A static entity a name or a dotted name refers to, without evaluating any value. */
type StaticRef = { enumIR: EnumIR } | { cls: ClassIR } | undefined;

function staticRef(expr: Expr, env: EvalEnv): StaticRef {
  const index = programIndex(env.facts);
  if (expr.k === "var") {
    if (env.bindings.has(expr.name) || env.fn.params.some((param) => param.name === expr.name)) return undefined;
    if (isClassSelfExpr(expr, env.fn) && !isSelfExpr(expr, env.fn)) {
      const cls = index.classOf(env.fn);
      if (cls) return { cls };
    }
    const enumIR = index.enumByName(expr.name, env.fn.file);
    if (enumIR) return { enumIR };
    const cls = index.classByName(expr.name, env.fn.file);
    if (cls && cls.name === expr.name) return { cls };
    return undefined;
  }
  if (expr.k === "field" && expr.obj.k === "var" && !env.bindings.has(expr.obj.name)) {
    const member = index.namespaceMember(env.fn.file, expr.obj.name, expr.name);
    if (member?.enumIR) return { enumIR: member.enumIR };
    if (member?.cls) return { cls: member.cls };
    // ClientOptions.HttpMethod.GET: an enum nested in a namespace or a class the package defines once.
    const outer = staticRef(expr.obj, env);
    if (outer && "cls" in outer) {
      const nested = index.enumByName(expr.name, outer.cls.file) ?? index.enumByName(expr.name, env.fn.file);
      if (nested) return { enumIR: nested };
    }
    if (!outer) {
      const nested = index.enumByName(expr.name, env.fn.file);
      if (nested && nested.name === expr.name) return { enumIR: nested };
    }
  }
  return undefined;
}

function evalVar(expr: Extract<Expr, { k: "var" }>, env: EvalEnv): Value {
  const index = programIndex(env.facts);
  const bound = env.bindings.get(expr.name);
  if (bound) return bound;
  if (isSelfExpr(expr, env.fn) || isSuperExpr(expr)) {
    const cls = index.classOf(env.fn);
    return cls ? { t: "instance", cls: cls.id } : unknown("self outside a class");
  }
  const constant = index.constantNamed(env.fn.file, expr.name);
  if (constant) {
    const value = memo(env.facts, `m:${constant.file}#${expr.name}`, () => evaluate(constant.expr, staticEnv(env, constant.file)));
    return weaken(value, "constant", { at: expr.at, symbol: expr.name, rule: "constant" });
  }
  const ref = staticRef(expr, env);
  if (ref && "cls" in ref) return { t: "instance", cls: ref.cls.id };
  const fn = index.moduleFn(env.fn.file, expr.name) ?? index.importedFn(env.fn.file, expr.name);
  if (fn) return { t: "fn", fn: fn.id };
  // A name nothing in the package defines (a destructured parameter, a closure variable): a hole.
  return strValue(makeStr([[{ hole: expr.name }]], false, "literal"));
}

function evalParam(expr: Extract<Expr, { k: "param" }>, env: EvalEnv): Value {
  const bound = env.bindings.get(expr.name);
  if (bound) return bound;
  if (isSelfExpr(expr, env.fn)) {
    const cls = programIndex(env.facts).classOf(env.fn);
    if (cls) return { t: "instance", cls: cls.id };
  }
  return { t: "param", ref: { index: expr.index, name: expr.name } };
}

function evalField(expr: Extract<Expr, { k: "field" }>, env: EvalEnv): Value {
  const index = programIndex(env.facts);
  const ref = staticRef(expr.obj, env);
  if (ref && "enumIR" in ref) {
    const member = own(ref.enumIR.members, expr.name);
    if (member !== undefined) {
      // Only the member's value is read, never its name: a numeric member of a verb enum is no verb.
      return weaken(strValue(litStr(String(member))), "constant", { at: expr.at, symbol: `${ref.enumIR.name}.${expr.name}`, rule: "constant" });
    }
  }
  if (expr.obj.k === "var" && !env.bindings.has(expr.obj.name)) {
    const member = index.namespaceMember(env.fn.file, expr.obj.name, expr.name);
    if (member?.constant) {
      const constant = member.constant;
      const value = memo(env.facts, `m:${constant.file}#${expr.name}`, () => evaluate(constant.expr, staticEnv(env, constant.file)));
      return weaken(value, "constant", { at: expr.at, symbol: `${expr.obj.name}.${expr.name}`, rule: "constant" });
    }
    if (member?.fn) return { t: "fn", fn: member.fn.id };
  }
  // self.prefix after `self.prefix = p` (or after super(p) stored it) in the body being run: the value it holds now.
  if ((expr.obj.k === "var" || expr.obj.k === "param") && isSelfExpr(expr.obj, env.fn)) {
    const held = env.bindings.get(`${expr.obj.name}.${expr.name}`);
    if (held !== undefined) return held;
  }
  const obj = isSuperExpr(expr.obj) ? superOf(env) : evaluate(expr.obj, env);
  switch (obj.t) {
    case "obj":
    case "param":
      return navigate(obj, [expr.name]);
    case "arr":
      return /^\d+$/.test(expr.name) ? navigate(obj, [expr.name]) : unknown(`member ${expr.name} of a list`);
    case "instance": {
      // X.prototype.m is the method m of X (compiled code calls OpenAI.prototype.buildRequest.call(this, ...)).
      if (expr.name === "prototype") return obj;
      const stored = obj.fields ? own(obj.fields, expr.name) : undefined;
      if (stored !== undefined) return stored;
      const cls = index.classById.get(obj.cls);
      return cls ? memberOf(cls, expr.name, env, expr.at) : unknown("class");
    }
    case "str":
      // url.href and url.toString() of a URL value are its text; its origin parts are holes named after them
      // (`${u.protocol}//${u.host}/settings/regions` is a path under the host).
      if (expr.name === "href") return obj;
      // Go: u.Path of a parsed URL value (url.Parse is the text) is that text; the send cuts its query.
      if (env.facts.language === "go" && expr.name === "Path") return obj;
      if (URL_PARTS.has(expr.name)) return strValue(makeStr([[{ hole: expr.name }]], false, "literal"));
      // A free name's member (`opts.path` where opts is not read): still a hole, named after the member.
      if (obj.v.alts.length === 1 && obj.v.alts[0]!.length === 1 && "hole" in obj.v.alts[0]![0]! && !obj.v.alts[0]![0]!.param) return strValue(makeStr([[{ hole: expr.name }]], false, "literal"));
      return unknown(`member ${expr.name} of a string`);
    default:
      if (isAbsent(obj)) return obj;
      // The origin parts of a URL the reader cannot see are still origin parts: never a path segment.
      if (URL_PARTS.has(expr.name)) return strValue(makeStr([[{ hole: expr.name }]], false, "literal"));
      return unknown(`member ${expr.name}`);
  }
}

/** Members of a URL value that name its origin, never its path. */
const URL_PARTS = new Set(["protocol", "host", "hostname", "origin", "port"]);

function superOf(env: EvalEnv): Value {
  const index = programIndex(env.facts);
  const cls = index.classOf(env.fn);
  const base = cls ? index.basesOf(cls)[0] : undefined;
  return base ? { t: "instance", cls: base.id } : unknown("super");
}

// ---------------------------------------------------------------------------
// Calls

/**
 * The object a lambda returns when its body is an object literal: `(o) => ({ method: 'post' })`. Its
 * parameters are the argument values when given, else unknown; its free names read the closure when given.
 */
export function lambdaObject(fnId: string, env: EvalEnv, closure?: ReadonlyMap<string, Value>, args?: readonly Value[]): Extract<Value, { t: "obj" }> | undefined {
  const index = programIndex(env.facts);
  const fn = index.fnById.get(fnId);
  if (!fn) return undefined;
  const bindings = new Map(closure ?? env.bindings);
  const params = [...fn.params].sort((a, b) => a.index - b.index);
  params.forEach((param, at) => bindings.set(param.name, args?.[at] ?? unknown("lambda parameter")));
  noteDepth(env.depth + 1);
  const inner: EvalEnv = { ...env, fn, bindings, depth: env.depth + 1 };
  const objects = fn.returns.filter((expr) => expr.k === "obj").map((expr) => evaluate(expr, inner)).filter((value): value is Extract<Value, { t: "obj" }> => value.t === "obj");
  if (!objects.length) return undefined;
  const joined = joinValues(objects);
  return joined.t === "obj" ? joined : undefined;
}

/** new URL(path) is the path; new URL(path, base) resolves path against base. */
function urlValue(expr: Extract<Expr, { k: "new" }>, env: EvalEnv): Value | undefined {
  const name = expr.type.split(".").pop();
  // JavaScript new URL(path, base); C# new Uri(baseUri, relative) puts the base first.
  if ((name !== "URL" && name !== "Uri") || programIndex(env.facts).classByName(expr.type, env.fn.file)) return undefined;
  if (expr.args.some((arg) => arg.spread || arg.name !== undefined)) return undefined;
  const values = expr.args.map((arg) => evaluate(arg.value, env));
  const [path, base] = name === "Uri" && values.length >= 2 ? [values[1], values[0]] : values;
  if (!path) return undefined;
  return base && !isAbsent(base) ? applyBuiltin("url-join", [base, path], expr, env) : strValue(toStr(path));
}

/**
 * The class a library defines that a call constructs, in a language whose constructor call has no `new`
 * (Python `urllib.request.Request(url, data=d)` gives "urllib.request.Request"). Undefined for any other call.
 */
/**
 * A call of a class a library defines, in a language whose constructor call has no `new` (Python
 * `urllib.request.Request(url, data=d)`): the library object, its arguments by position ($0, $1) and keyword,
 * as for `new Request(...)`, for a sink row's receiverCtor. Only a callee imported from a module outside
 * the package whose last name is a class name (capitalized); never a package class (the frontend writes those
 * as `new`) and never a function such as json.dumps.
 */
export function libraryClassOf(call: CallExpr, env: EvalEnv): string | undefined {
  if (call.k !== "call" || env.facts.language !== "python") return undefined;
  const text = dottedText(call.callee);
  if (text === undefined) return undefined;
  const [head, ...rest] = text.split(".");
  const last = rest.length ? rest[rest.length - 1]! : head!;
  if (!/^[A-Z][A-Za-z0-9]*$/.test(last) || env.bindings.has(head!)) return undefined;
  const index = programIndex(env.facts);
  const imp = index.importOf(env.fn.file, head!);
  if (!imp || index.isPackageImport(imp)) return undefined;
  return imp.imported === "*" || imp.imported === "default" ? [imp.from, ...rest].join(".") : [imp.from, imp.imported, ...rest].join(".");
}

function libraryConstructed(call: CallExpr, env: EvalEnv): Value | undefined {
  const type = libraryClassOf(call, env);
  if (type === undefined) return undefined;
  const entries = record<Value>();
  entries.$type = strValue(litStr(type));
  let position = 0;
  for (const arg of call.args) {
    if (arg.spread) return { t: "obj", entries, open: true };
    const value = capValue(evaluate(arg.value, env), env.facts, env.fn.file);
    if (arg.name !== undefined) entries[arg.name] = value;
    else entries[`$${position++}`] = value;
  }
  return { t: "obj", entries, open: true };
}

/** Static factories that start a library builder: java.net.http HttpRequest.newBuilder(uri), X.builder(). */
const BUILDER_FACTORIES = new Set(["newBuilder", "builder"]);

/**
 * `HttpRequest.newBuilder(uri)` where the file imports HttpRequest from a library: a library object with the
 * factory's arguments as $0, $1, like `new T(...)`, so the builder calls after it are recorded (builderStep).
 */
function libraryFactory(call: CallExpr, env: EvalEnv): Value | undefined {
  if (call.k !== "call" || call.callee.k !== "field" || call.callee.obj.k !== "var" || !BUILDER_FACTORIES.has(call.callee.name)) return undefined;
  const head = call.callee.obj.name;
  if (env.bindings.has(head) || !/^[A-Z]/.test(head)) return undefined;
  const index = programIndex(env.facts);
  const imp = index.importOf(env.fn.file, head);
  if (!imp || index.isPackageImport(imp)) return undefined;
  const entries = record<Value>();
  entries.$type = strValue(litStr(head));
  argValues(call, env).forEach((value, at) => {
    entries[`$${at}`] = value;
  });
  return { t: "obj", entries, open: true };
}

/** Namespaces whose PSR-17 request factory a PHP file names when it builds a request: the interface and php-http discovery. */
const PSR17_IMPORTS = ["Psr/Http/Message", "Http/Discovery"];

/**
 * PHP PSR-17 factories, in a file that imports the PSR-7 message interfaces or php-http discovery.
 * `$factory->createRequest($method, $uri)` (RequestFactoryInterface) is a library request object with the
 * method as $0 and the URI as $1, like `new Request($method, $uri)`, so the with*() calls after it are recorded
 * (builderStep) and a PSR-18 sendRequest row reads it (mailgun-php RequestBuilder).
 * `$factory->createUri($text)` (UriFactoryInterface) is the URI text itself (webscraping-ai-php).
 * A receiver whose value is a package instance is the package's own method and is left to it.
 */
export function psr17Request(call: CallExpr, env: EvalEnv): Value | undefined {
  if (call.k !== "call" || env.facts.language !== "php" || call.callee.k !== "field") return undefined;
  const name = call.callee.name;
  if (!((name === "createRequest" && call.args.length === 2) || (name === "createUri" && call.args.length === 1))) return undefined;
  const index = programIndex(env.facts);
  if (!index.importsOf(env.fn.file).some((imp) => PSR17_IMPORTS.some((from) => imp.from === from || imp.from.startsWith(`${from}/`)))) return undefined;
  if (evaluate(call.callee.obj, env).t === "instance") return undefined;
  if (name === "createUri") return evaluate(call.args[0]!.value, env);
  const entries = record<Value>();
  entries.$type = strValue(litStr("RequestInterface"));
  argValues(call, env).forEach((value, at) => {
    entries[`$${at}`] = value;
  });
  return { t: "obj", entries, open: true };
}

/**
 * A method called on a library object (a value with $type that no rule of the package binds): the object with
 * the call recorded as an entry named after the method, its first argument the value (`name$1` the second, an
 * empty string when there is none). Entries are copied in call order, the new one last, so a sink row's `built`
 * source can tell which was set last. `.build()` and `.headers(h)` add an entry and change nothing a row reads.
 */
function builderStep(call: CallExpr, env: EvalEnv): Value | undefined {
  if (call.k !== "call" || call.callee.k !== "field") return undefined;
  const receiver = evaluate(call.callee.obj, env);
  if (receiver.t !== "obj" || own(receiver.entries, "$type") === undefined) return undefined;
  const name = call.callee.name;
  const values = argValues(call, env);
  const replaced = (key: string): boolean => key === name || key.startsWith(`${name}$`);
  const entries = record<Value>();
  for (const [key, value] of Object.entries(receiver.entries)) if (!replaced(key)) entries[key] = value;
  entries[name] = values[0] ?? strValue(litStr(""));
  values.slice(1).forEach((value, at) => {
    entries[`${name}$${at + 1}`] = value;
  });
  return { t: "obj", entries, open: true };
}

function evalCall(expr: CallExpr, env: EvalEnv): Value {
  const helper = runtimeHelper(expr, env);
  if (helper) return helper;
  const instantiated = env.instantiate?.(expr, env);
  if (instantiated) return instantiated;
  if (expr.k === "new") {
    const url = urlValue(expr, env);
    if (url) return url;
    // A package class whose constructor stores its arguments (self.path = path): the instance with them.
    // `new Widgets()` with no arguments runs its constructor only when that hands arguments to the base's (super("/v1/widgets")).
    const named = env.construct ? programIndex(env.facts).classByName(expr.type, env.fn.file) : undefined;
    const ctorCls = named && (expr.args.length > 0 || passesToBase(named, env)) ? named : undefined;
    const fields = ctorCls ? env.construct!(expr, ctorCls, env) : undefined;
    if (ctorCls && fields) return { t: "instance", cls: ctorCls.id, fields };
    // A record literal with named fields (Go &Request{Method: "GET", Path: p}): the fields are the value.
    if (expr.args.some((arg) => arg.name !== undefined && !arg.spread)) {
      const fields = record<Value>();
      fields.$type = strValue(litStr(expr.type));
      for (const arg of expr.args) if (arg.name !== undefined && !arg.spread) fields[arg.name] = capValue(evaluate(arg.value, env), env.facts, env.fn.file);
      return { t: "obj", entries: fields, open: true };
    }
    const cls = programIndex(env.facts).classByName(expr.type, env.fn.file);
    if (cls) return { t: "instance", cls: cls.id };
    // A library object (new Request(verb, url)): its constructor arguments, for a sink row's receiverCtor.
    const entries = record<Value>();
    entries.$type = strValue(litStr(expr.type));
    argValues(expr, env).forEach((value, at) => {
      entries[`$${at}`] = value;
    });
    return { t: "obj", entries, open: true };
  }
  const folded = builtin(expr, env);
  if (folded) return folded;
  const libraryObject = libraryConstructed(expr, env) ?? libraryFactory(expr, env) ?? psr17Request(expr, env);
  if (libraryObject) return libraryObject;
  const step = builderStep(expr, env);
  if (step) return step;
  // An options helper this package does not define, handed a lambda that returns an object literal
  // (openai resolveResourceRequestOptions(options, (o) => ({ method: 'post' }))): the call's value is that
  // object merged with the object arguments, open because the helper may add more.
  const objects: Array<Extract<Value, { t: "obj" }>> = [];
  for (const arg of expr.args) {
    if (arg.value.k === "lambda") {
      const obj = lambdaObject(arg.value.fn, env);
      if (obj) objects.push(obj);
    }
  }
  if (objects.length) {
    for (const arg of expr.args) {
      if (arg.value.k !== "obj") continue;
      const obj = evaluate(arg.value, env);
      if (obj.t === "obj") objects.unshift(obj);
    }
    const entries = record<Value>();
    for (const obj of objects) Object.assign(entries, obj.entries);
    return { t: "obj", entries, open: true };
  }
  return unknown(`call ${dottedText(expr.callee) ?? expr.callee.k}`);
}

/** What a value is as a condition: known truthy, known falsy (null, undefined, ""), or not known. */
function truthOf(value: Value): "truthy" | "falsy" | "unknown" {
  if (isAbsent(value) || (value.t === "unknown" && value.why === FALSE)) return "falsy";
  if (value.t === "obj" || value.t === "arr" || value.t === "fn" || value.t === "instance") return "truthy";
  if (value.t !== "str" || value.v.open || value.v.alts.length === 0) return "unknown";
  const texts = value.v.alts.map(litText);
  if (texts.every((text) => text !== undefined && text !== "" && text !== "false" && text !== "0")) return "truthy";
  if (texts.every((text) => text === "")) return "falsy";
  return "unknown";
}

/**
 * a ? b : c with a known test is one branch; a || b and a ?? b stop at the first operand known to be truthy
 * (or present). Anything not known keeps every branch it could be as an alternative.
 */
function evalCond(expr: Extract<Expr, { k: "cond" }>, env: EvalEnv): Value {
  if (expr.test && expr.branches.length === 2) {
    const truth = truthOf(evaluate(expr.test, env));
    if (truth === "truthy") return evaluate(expr.branches[0]!, env);
    if (truth === "falsy") return evaluate(expr.branches[1]!, env);
    return joinValues(expr.branches.map((branch) => evaluate(branch, env)));
  }
  if (!expr.short) return joinValues(expr.branches.map((branch) => evaluate(branch, env)));
  const seen: Value[] = [];
  for (const branch of expr.branches) {
    const value = evaluate(branch, env);
    const truth = truthOf(value);
    if (truth === "falsy" && (expr.short === "or" || isAbsent(value))) continue;
    seen.push(value);
    if (truth === "truthy" || (expr.short === "nullish" && truth === "falsy")) break;
  }
  return seen.length ? joinValues(seen) : absent();
}

/** Bind the loop variable of a loopJoin: the first name in `each` that is not already bound. */
function loopVariable(each: Expr, env: EvalEnv): string | undefined {
  const stack: Expr[] = [each];
  while (stack.length) {
    const expr = stack.pop()!;
    switch (expr.k) {
      case "var":
        if (!env.bindings.has(expr.name)) return expr.name;
        break;
      case "param":
        return expr.name;
      case "concat":
        for (let i = expr.parts.length - 1; i >= 0; i -= 1) stack.push(expr.parts[i]!);
        break;
      case "fmt":
        for (let i = expr.args.length - 1; i >= 0; i -= 1) stack.push(expr.args[i]!.value);
        break;
      case "call":
        for (let i = expr.args.length - 1; i >= 0; i -= 1) stack.push(expr.args[i]!.value);
        break;
      case "field":
        stack.push(expr.obj);
        break;
      default:
        break;
    }
  }
  return undefined;
}

function evalLoopJoin(expr: Extract<Expr, { k: "loopJoin" }>, env: EvalEnv): Value {
  const seed = toStr(evaluate(expr.seed, env));
  const over = evaluate(expr.over, env);
  const name = loopVariable(expr.each, env);
  const sep = litStr(expr.sep);
  if (over.t === "arr") {
    let out = seed;
    for (const item of over.items) {
      const bindings = new Map(env.bindings);
      if (name) bindings.set(name, item);
      out = concatStr(concatStr(out, sep), toStr(evaluate(expr.each, { ...env, bindings })));
    }
    if (over.open) out = { ...concatStr(concatStr(out, sep), makeStr([[{ unknown: "more elements" }]], false, "literal")), open: true };
    return strValue(out);
  }
  // The collection is not known here (a parameter of the summarized helper): the seed plus one hole for it.
  const hole: Part = over.t === "param" ? { hole: holeName(over.ref), param: over.ref } : { hole: name ?? "segments" };
  const out = concatStr(concatStr(seed, sep), makeStr([[hole]], false, "literal"));
  return strValue({ ...out, open: true });
}

function evalObj(expr: Extract<Expr, { k: "obj" }>, env: EvalEnv): Value {
  const entries = record<Value>();
  let open = false;
  // The one parameter spread into the object (`{ ...payload }`): the keys the object does not write are its keys.
  let base: ParamRef | undefined;
  let bases = 0;
  // Explicit entries win over spread ones: `{ ...options, method: 'post' }` and `{ method: 'post', ...options }`
  // both send post unless the caller overrides it, which a reader of the package cannot see.
  for (const spread of expr.spreads) {
    const value = evaluate(spread, env);
    if (value.t === "obj") {
      Object.assign(entries, value.entries);
      if (value.open) open = true;
      if (value.base) {
        base = value.base;
        bases += 1;
      }
    } else if (value.t === "param") {
      open = true;
      base = value.ref;
      bases += 1;
    } else if (!isAbsent(value)) {
      open = true;
    }
  }
  for (const entry of expr.entries) entries[entry.key] = evaluate(entry.value, env);
  // Two spread parameters: a key not written could come from either, so neither is the base.
  return objValue(entries, open, bases === 1 ? base : undefined);
}

/** The value of an expression in the environment. Depth above MAX_DEPTH is unknown, reason budget. */
export function evaluate(expr: Expr, env: EvalEnv): Value {
  if (env.depth > MAX_DEPTH) {
    noteDepthCut();
    return { t: "unknown", why: BUDGET };
  }
  switch (expr.k) {
    case "lit":
      return strValue(litStr(expr.v));
    case "num":
      return strValue(litStr(String(expr.v)));
    case "bool":
      // false is a value of its own, never the text "false" (which is truthy): `x if absolute else y` with
      // absolute=False reads y alone.
      return expr.v ? strValue(litStr("true")) : { t: "unknown", why: FALSE };
    case "null":
      return { t: "unknown", why: NULL };
    case "concat":
      return strValue(concatAll(expr.parts.map((part) => toStr(evaluate(part, env)))));
    case "fmt":
      return evalFmt(expr, env);
    case "var":
      return evalVar(expr, env);
    case "param":
      return evalParam(expr, env);
    case "field":
      return evalField(expr, env);
    case "call":
    case "new":
      return evalCall(expr, env);
    case "cond":
      return evalCond(expr, env);
    case "obj":
      return evalObj(expr, env);
    case "arr":
      return { t: "arr", items: expr.items.map((item) => evaluate(item, env)), open: false };
    case "loopJoin":
      return evalLoopJoin(expr, env);
    case "lambda":
      return lambdaValue(expr.fn, env);
    case "unknown":
      return unknown(expr.text);
  }
}
