// Function summaries: what each function sends (verb, path, query, body), in terms of its own parameters,
// and what it returns. Computed bottom-up over the call graph's components; inside a component the members
// are iterated to a fixpoint capped at 8 rounds, and at the cap every member is incomplete with an unread
// site of reason budget. A call to a function of a lower component is instantiated by reading the callee's
// body with the call's arguments bound (positional, keyword, the callee's own defaults, variadic arguments
// collected into a list), so a loop over a variadic argument and a branch on an argument read exactly; a
// call inside the component reuses the member's current summary with the arguments substituted. Request
// facts are emitted only at public functions and at functions nothing calls; a pass-through wrapper (a send
// whose whole path is a parameter) produces nothing and counts toward a generic client when it is public.
// Lambdas handed to a call the reader cannot bind (new Promise(executor), list.forEach(cb), p.then(cb)) run
// as part of the caller, with the closure they were written in. A verb-named or transport-like call that
// binds to nothing is never a fact: it is a pending unread site of the function that emits, with the path
// that function's call passed (reason name-guess-only when only the method's name speaks for the verb).
import { asVerb, cleanPath, routeShape, unifyHoles, type HttpVerb } from "../../match/route.js";
import { regionOf, type ProducerOutput } from "../assemble.js";
import type { Arg, CallGuard, ClassIR, Expr, FnIR, ProgramFacts } from "../facts.js";
import { requestId, weakestProvenance, type ParamRef, type Provenance, type RequestFact, type Segment, type SourceRef, type UnreadReason, type UnreadSite, type ViaStep } from "../model.js";
import type { SinkRow, ValueSource } from "../sinks/types.js";
import { clip, SNIPPET_MAX } from "../text.js";
import { languageInfo } from "../../lang.js";
import { isBareVerb, isDataReceiver, isServerReceiver } from "../../routes/normalize.js";
import { CTOR_NAMES, callResolver, locallyBound, looksLikeTransport, type CallBinding, type CallGraph, type CallResolver } from "./callgraph.js";
import { dottedText, exprText, isSelfExpr, isSuperExpr, lastName, programIndex, typeName, type ProgramIndex } from "./program.js";
import {
  BUDGET,
  capValue,
  MAX_ALTS,
  MAX_DEPTH,
  absent,
  applyFn,
  contextReads,
  depthMark,
  evaluate,
  isAbsent,
  isKnownAlt,
  joinValues,
  lambdaObject,
  libraryClassOf,
  psr17Request,
  litStr,
  makeStr,
  navigate,
  mendedMembers,
  noteDepthCut,
  noteDepth,
  objectBuiltBy,
  own,
  provenanceOf,
  record,
  substitute,
  toStr,
  valueKey,
  weaken,
  type CallExpr,
  type EvalEnv,
  type FnValue,
  type Part,
  type StrVal,
  type Value,
} from "./values.js";

export interface SummarySend {
  /**
   * A parameter verb with a `default` takes the default when the caller's value lacks the verb. With
   * `callerDecides`, a generic transport (fetch, axios(config)) was handed an options object that is the
   * caller's: the default applies only where a caller is seen passing no verb, and at a public method,
   * where no caller is seen, the verb is unknown (verb-unknown), never the transport's default.
   */
  verb: { value: HttpVerb; from: Provenance } | { param: ParamRef; default?: HttpVerb; callerDecides?: true } | { table: Record<string, HttpVerb>; key: ParamRef };
  /** Holes may be params of the summarized function. */
  path: StrVal;
  query?: Value;
  body?: Value;
  operationId?: StrVal;
  site: SourceRef;
  via: ViaStep[];
  /**
   * The send happens only when each of these parameters equals one of its literals (or, negated, none):
   * a sink inside `if method == "GET"` of a transport that takes the verb from its caller. A caller that
   * passes a literal keeps or drops the send (substituteSend); one that passes its own parameter hands the
   * guard on. Optional; absent is unconditional.
   */
  guard?: SendGuard[];
}

export interface SendGuard {
  ref: ParamRef;
  eq: string[];
  negate?: boolean;
}

export interface Summary {
  fn: string;
  sends: SummarySend[];
  /** In terms of the function's own params. */
  returns?: Value;
  /** Every call in the body was resolved or is known not to send. */
  complete: boolean;
  unread: UnreadSite[];
  /**
   * Sinks below this function read with no verb or path, not yet an unread site of anyone (BodyResult.pending).
   * Kept so a call inside the same component of the call graph (fetch_retry handing itself to a promise
   * callback) still sees them: without them such a function read as quiet and its sends were never followed.
   */
  pending?: UnreadSite[];
  /** The function hands its caller's URL to a verb-named call the reader cannot bind. Optional. */
  passThrough?: boolean;
}

/** The evaluator's producer output, plus the public pass-through wrappers the judgment weighs as generic-client evidence. */
export interface EvaluatorOutput extends ProducerOutput {
  passThrough: SourceRef[];
}

/** Rounds of the fixpoint inside one component of the call graph. */
export const MAX_ROUNDS = 8;

/** Library collections whose get and delete are lookups, never requests. */
const COLLECTIONS = new Set(["Map", "Set", "WeakMap", "WeakSet", "URLSearchParams", "Headers", "FormData", "ReadonlyMap", "ReadonlySet", "Record"]);

/** The function a call runs, how it was bound, and what replaces the call's own arguments. */
interface Target {
  fn: FnIR;
  rule: string;
  closure?: ReadonlyMap<string, Value>;
  /** f.call(thisArg, ...args): the arguments after thisArg. */
  args?: readonly Arg[];
  /** f.apply(thisArg, list): the list's values. */
  values?: readonly Value[];
}

const SELF_PARAMS = new Set(["self", "cls"]);

/** A value nothing can be read from: unknown (not an absent value), or text with an unknown part in every alternative. */
function unreadable(value: Value): boolean {
  if (value.t === "unknown") return !isAbsent(value);
  return value.t === "str" && value.v.alts.length > 0 && value.v.alts.every((alt) => alt.some((part) => "unknown" in part));
}

/** The conditional arm an assignment runs in, as a key ("-" for none). */
function armKey(assign: FnIR["assigns"][number]): string {
  return assign.branch === undefined ? "-" : `${assign.branch}:${assign.arm ?? ""}`;
}

/** The names a method body uses for its own instance: this, self, $this, and a Go receiver's name. */
/**
 * The name a body uses for its own instance when the frontend set no FnIR.selfName. Every tree-sitter
 * frontend lowers the instance to `self` (Java and C# `this`, PHP `$this`, Ruby `self`, a Go receiver),
 * so a base constructor's stored fields must land on `self.<key>` there; the TypeScript compiler
 * frontend keeps `this`.
 */
function instanceVar(language: ProgramFacts["language"]): string {
  return languageInfo(language).frontend === "tree-sitter" ? "self" : "this";
}

function selfNamesOf(fn: FnIR): string[] {
  return fn.selfName !== undefined ? ["this", "self", "$this", fn.selfName] : ["this", "self", "$this"];
}

/** `self.path` or `this.path` assigned in a method: the field name, else undefined. */
function storedField(target: string, fn: FnIR): string | undefined {
  const member = /^([A-Za-z_$][\w$]*)\.([A-Za-z_$][\w$]*)$/.exec(target);
  return member && selfNamesOf(fn).includes(member[1]!) ? member[2] : undefined;
}

interface BodyResult {
  sends: SummarySend[];
  returns?: Value;
  unread: UnreadSite[];
  /** Sinks read with no verb, below this body: an unread site of whichever function emits. */
  pending: UnreadSite[];
  complete: boolean;
  /** A depth or fixpoint cap was reached somewhere below. */
  budget: boolean;
  /** The body hands its caller's URL to a call the reader cannot bind (a public generic-client method). */
  passThrough?: boolean;
  /** A constructor's body only: the fields it stores on its instance (`self.path = path`), in its bindings' terms. */
  stored?: Record<string, Value>;
}

/** The name a function has in a fact's impl and an unread site: "Customers.create". */
export function implOf(fn: FnIR): string {
  return fn.owner ? `${fn.owner}.${fn.name}` : fn.name;
}

function snippetOf(text: string): string {
  return clip(text, SNIPPET_MAX);
}

/**
 * The static text before the first hole or unknown part, as a path, when it reads as one. Unlike the dialect
 * engine's staticPrefix (dialects/run.ts), which gets a path cleanPath already accepted, this starts from the
 * raw literal part of a value: a host, a query or a lone "/" may still be in it.
 */
function staticPrefix(path: StrVal): string | undefined {
  const alt = path.alts[0];
  if (!alt) return undefined;
  let text = "";
  for (const part of alt) {
    if (!("lit" in part)) break;
    text += part.lit;
  }
  text = text.replace(/[?#].*$/, "");
  if (!/[A-Za-z]/.test(text) || !text.includes("/")) return undefined;
  const cleaned = cleanPath(text.endsWith("/") && text.length > 1 ? text.slice(0, -1) : text);
  return cleaned?.path;
}

/**
 * An alternative whose path comes from the caller: holes only with at least one parameter (`url`), or a
 * prefix with a parameter glued to its end (`BASE + path`, `this.base + "/v1" + path`). The parameter is
 * not a whole segment, so the request's path is the caller's, and the function is a pass-through.
 */
function isBareParamAlt(full: readonly Part[]): boolean {
  // Only the path counts: `"/search?q=" + query` puts the parameter in the query, not in the path.
  const alt: Part[] = [];
  for (const part of full) {
    if ("lit" in part && /[?#]/.test(part.lit)) {
      const head = part.lit.split(/[?#]/, 1)[0]!;
      if (head) alt.push({ lit: head });
      break;
    }
    alt.push(part);
  }
  if (alt.length === 0) return false;
  if (alt.every((part) => "hole" in part) && alt.some((part) => "hole" in part && part.param !== undefined)) return true;
  const last = alt[alt.length - 1]!;
  if (!("hole" in last) || last.param === undefined) return false;
  const before = alt[alt.length - 2];
  return before === undefined || "hole" in before || ("lit" in before && !before.lit.endsWith("/"));
}

/**
 * The alternative with a query or fragment the reader cannot see cut off: `"/x/" + id + "?" + qs(params)`
 * sends /x/{id} whatever the query string holds. An alternative whose query is all known stays whole, so
 * its query keys are read.
 */
export function queryCut(alt: readonly Part[]): readonly Part[] {
  const at = alt.findIndex((part) => "lit" in part && /[?#]/.test(part.lit));
  if (at < 0) return alt;
  const text = (alt[at] as { lit: string }).lit;
  const mark = text.search(/[?#]/);
  // A fragment is never sent (Speakeasy keys two operations on one path as /x#initiate and /x#verify).
  const fragment = text[mark] === "#";
  if (!fragment && alt.slice(at + 1).every((part) => !("unknown" in part))) return alt;
  const head = text.slice(0, mark);
  return head ? [...alt.slice(0, at), { lit: head }] : alt.slice(0, at);
}

/**
 * An absolute URL whose host the reader cannot see (`https://${options.requestHost}/bounces`) still names its
 * path: the scheme and host become a placeholder host, the path stays.
 */
export function hostCut(alt: readonly Part[]): readonly Part[] {
  const first = alt[0];
  if (!first || !("lit" in first)) return alt;
  const scheme = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.exec(first.lit);
  if (!scheme) return alt;
  let unseen = false;
  for (let at = 0; at < alt.length; at += 1) {
    const part = alt[at]!;
    if ("lit" in part) {
      const slash = part.lit.indexOf("/", at === 0 ? scheme[0].length : 0);
      if (slash < 0) continue;
      return unseen ? [{ lit: `https://host${part.lit.slice(slash)}` }, ...alt.slice(at + 1)] : alt;
    }
    if ("unknown" in part) unseen = true;
  }
  return alt;
}

/**
 * A URL whose whole first part the reader cannot see, followed by a literal that starts with "/"
 * (`Configuration::getHostString($hostSettings, ...) . '/projects/' . $id`, ory client-php): the unseen part is
 * the scheme and host, read as an origin hole as `{baseUrl}/x` is, never as a path segment.
 */
export function originCut(alt: readonly Part[]): readonly Part[] {
  const [first, second] = alt;
  if (!first || !second || !("lit" in second)) return alt;
  // `$this->baseUri . $path` with baseUri "https://api.checkout.com/" and path "payments" (checkout-sdk-php): a
  // base-URL hole glued to a segment with no "/" between is the origin, and the segment starts the path.
  if ("hole" in first && BASE_URL_NAME.test(first.hole) && /^[A-Za-z0-9_~-]/.test(second.lit)) return [first, { lit: `/${second.lit}` }, ...alt.slice(2)];
  if (!("unknown" in first) || !second.lit.startsWith("/") || second.lit.startsWith("//")) return alt;
  return [{ hole: "origin" }, ...alt.slice(1)];
}

/** A hole named for a base URL or host (baseUri, base_url, apiBase, host, serverUrl, endpoint). */
const BASE_URL_NAME = /^(?:_*)(?:api_?)?(?:base_?(?:ur[il]|path)?|host(?:_?name)?|origin|server_?ur[il]|endpoint|root_?ur[il])$/i;

function cutQueries(path: StrVal): StrVal {
  const cut = (alt: readonly Part[]): readonly Part[] => queryCut(hostCut(originCut(alt)));
  return path.alts.some((alt) => cut(alt) !== alt) ? makeStr(path.alts.map(cut), path.open, path.from, path.chain) : path;
}

/** A path that is one segment, the caller's parameter: `${base}/${path}`. */
function callerSegment(alt: readonly Part[]): boolean {
  const parts = alt.map((part, at): Part => (at === 0 && "lit" in part ? { lit: part.lit.replace(/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\/[^/]*/, "") } : part));
  const rest = parts.filter((part) => !("lit" in part && /^\/*$/.test(part.lit)));
  const only = rest.length === 1 ? rest[0]! : undefined;
  return only !== undefined && "hole" in only && only.param !== undefined;
}

function renderAlt(alt: readonly Part[]): string {
  return alt.map((part) => ("lit" in part ? part.lit : "hole" in part ? `{${part.hole.replace(/[^A-Za-z0-9_]/g, "") || "param"}}` : "{?}")).join("");
}

function verbKey(verb: SummarySend["verb"]): string {
  if ("value" in verb) return `v${verb.value}:${verb.from}`;
  if ("param" in verb) return `p${verb.param.index}.${verb.param.name}.${(verb.param.keyPath ?? []).join(".")}:${verb.default ?? ""}${verb.callerDecides ? "?" : ""}`;
  return `t${verb.key.index}`;
}

function guardKey(guard: readonly SendGuard[] | undefined): string {
  return (guard ?? []).map((one) => `${one.ref.index}.${one.ref.name}.${(one.ref.keyPath ?? []).join(".")}${one.negate ? "!" : "="}${one.eq.join(",")}`).join("&");
}

function sendKey(send: SummarySend): string {
  return [verbKey(send.verb), valueKey({ t: "str", v: send.path }), valueKey(send.query), valueKey(send.body), `${send.site.file}:${send.site.line}`, guardKey(send.guard)].join("|");
}

/** The one literal text a value is, or undefined (a parameter, an unknown, several alternatives with parts). */
function literalTexts(value: Value): string[] | undefined {
  if (value.t !== "str" || value.v.open) return undefined;
  const texts: string[] = [];
  for (const alt of value.v.alts) {
    if (!alt.every((part) => "lit" in part)) return undefined;
    texts.push(alt.map((part) => ("lit" in part ? part.lit : "")).join(""));
  }
  return texts.length > 0 ? texts : undefined;
}

/**
 * The caller's options object: a parameter, or an object built on one (`{ query, ...options }`) that does
 * not set the key itself. It may hold the key or not, so the row's default is only one alternative.
 */
function optionFromCaller(holder: Value, key: string): boolean {
  return holder.t === "param" || (holder.t === "obj" && holder.base !== undefined && own(holder.entries, key) === undefined);
}

/** Whether a guard can hold for any of the literal texts. */
function guardHolds(texts: readonly string[], eq: readonly string[], negate: boolean | undefined): boolean {
  return texts.some((text) => eq.includes(text) !== Boolean(negate));
}

/**
 * A guard read in the environment of the call it sits on: "never" when a literal the caller passed rules
 * it out, else the guards on this function's own parameters that the callers must settle.
 */
export function readGuards(guards: readonly CallGuard[] | undefined, env: EvalEnv): "never" | SendGuard[] {
  const out: SendGuard[] = [];
  for (const guard of guards ?? []) {
    const value = evaluate(guard.test, env);
    const texts = literalTexts(value);
    if (texts) {
      if (!guardHolds(texts, guard.eq, guard.negate)) return "never";
      continue;
    }
    if (value.t === "param") out.push({ ref: value.ref, eq: guard.eq, ...(guard.negate ? { negate: true } : {}) });
  }
  return out;
}

/** A value with every provenance set to literal: two reads of one request compare equal whatever they went through. */
function plain(value: Value | undefined): Value | undefined {
  if (value === undefined) return undefined;
  if (value.t === "str") return { t: "str", v: { ...value.v, from: "literal" } };
  if (value.t === "obj") {
    const entries = record<Value>();
    for (const [key, entry] of Object.entries(value.entries)) entries[key] = plain(entry)!;
    return { t: "obj", entries, open: value.open, ...(value.base ? { base: value.base } : {}) };
  }
  if (value.t === "arr") return { t: "arr", items: value.items.map((item) => plain(item)!), open: value.open };
  return value;
}

/** The request a send makes, without how it was read: verb, path, query, body, site. */
function requestKey(send: SummarySend): string {
  const verb = "value" in send.verb ? `v${send.verb.value}` : verbKey(send.verb);
  return [verb, valueKey(plain({ t: "str", v: send.path })), valueKey(plain(send.query)), valueKey(plain(send.body)), `${send.site.file}:${send.site.line}`, guardKey(send.guard)].join("|");
}

function summaryKey(summary: Pick<Summary, "sends" | "returns" | "complete" | "unread" | "pending">): string {
  const sites = (list: readonly UnreadSite[] | undefined): string[] => (list ?? []).map((site) => `${site.site.file}:${site.site.line}:${site.reason}`).sort();
  return JSON.stringify([summary.sends.map(sendKey).sort(), valueKey(summary.returns), summary.complete, sites(summary.unread), sites(summary.pending)]);
}

/**
 * The verbs a value can be. Literal alternatives that are verbs give values; a parameter gives a
 * parameter verb, with the literal as its default when the value is `verb ?? GET`. Anything else is no verb.
 */
function verbsOf(value: Value): Array<SummarySend["verb"]> {
  if (value.t === "param") return [{ param: value.ref }];
  if (value.t !== "str") return [];
  const verbs: HttpVerb[] = [];
  const params: ParamRef[] = [];
  for (const alt of value.v.alts) {
    if (alt.length === 1 && "hole" in alt[0]! && alt[0]!.param) {
      params.push(alt[0]!.param);
      continue;
    }
    let text = "";
    let literal = true;
    for (const part of alt) {
      if (!("lit" in part)) literal = false;
      else text += part.lit;
    }
    const verb = literal ? asVerb(text.trim()) : undefined;
    if (!verb) return [];
    if (!verbs.includes(verb)) verbs.push(verb);
  }
  if (params.length === 1) return [verbs[0] !== undefined ? { param: params[0]!, default: verbs[0] } : { param: params[0]! }];
  if (params.length > 1) return [];
  return verbs.map((verb) => ({ value: verb, from: value.v.from }));
}

function weakenSend(send: SummarySend, from: Provenance): SummarySend {
  return {
    ...send,
    verb: "value" in send.verb ? { value: send.verb.value, from: weakestProvenance([send.verb.from, from]) } : send.verb,
    path: { ...send.path, from: weakestProvenance([send.path.from, from]) },
    ...(send.query ? { query: weaken(send.query, from) } : {}),
    ...(send.body ? { body: weaken(send.body, from) } : {}),
  };
}

function extend(current: Value | undefined, add: Value): Value {
  if (current === undefined || (current.t === "unknown" && (current.why === "absent" || current.why === "null"))) return add;
  if (current.t === "arr") return { t: "arr", items: [...current.items, ...(add.t === "arr" ? add.items : [add])], open: current.open || (add.t === "arr" && add.open) };
  if (current.t === "obj" && add.t === "obj") {
    const base = current.base ?? add.base;
    return { t: "obj", entries: { ...current.entries, ...add.entries }, open: current.open || add.open, ...(base ? { base } : {}) };
  }
  const left = toStr(current);
  const right = toStr(add);
  const alts: Part[][] = [];
  let open = left.open || right.open;
  for (const a of left.alts) for (const b of right.alts) if (alts.length < MAX_ALTS) alts.push([...a, ...b]);
  if (left.alts.length * right.alts.length > MAX_ALTS) open = true;
  return { t: "str", v: makeStr(alts, open, weakestProvenance([left.from, right.from]), [...left.chain, ...right.chain]) };
}

/** A result `closed` keeps, with what its reading depended on. */
interface KeptResult {
  result: BodyResult;
  /** The functions the reading called, one bit each. */
  reach: Uint32Array;
  /** How far below its own depth the reading went. */
  below: number;
  /** The lowest component above the one being iterated that the reading reached. */
  until: number;
  /** The reading used a summary. */
  touched: boolean;
  /** The depth cap cut something: the result is kept for the depth it was read at only (its key ends in @depth). */
  cut: boolean;
}

class Engine {
  readonly facts: ProgramFacts;
  readonly graph: CallGraph;
  readonly index: ProgramIndex;
  readonly resolve: CallResolver;
  readonly rows: Map<string, SinkRow>;
  /** Generators whose runtime rows are in use: the rows sinkRowsOf kept for the detected generator. */
  readonly generators: ReadonlySet<string>;
  readonly summaries = new Map<string, Summary>();
  readonly componentOf = new Map<string, number>();
  /** The component being iterated: calls into it use current summaries. */
  current = -1;
  readonly stack = new Set<string>();
  readonly memo = new Map<string, BodyResult>();
  /** Set when a result used a summary of the component being iterated; such a result is not memoized. */
  touched = false;
  /** Functions some other function calls: they emit nothing unless public. */
  readonly called = new Set<string>();
  /**
   * Functions whose own summary (read with its parameters as themselves) sends nothing, leaves no sink unread
   * and is complete. A call of one in a body is not followed for sends unless it is handed a function: its
   * value, when an expression needs it, is still read through valueOfCall.
   */
  readonly quiet = new Set<string>();
  /** Name-guess sites whose path is still the caller's parameter: reported by the callers, not here. */
  readonly bareSites = new WeakSet<UnreadSite>();
  /**
   * Results that used a summary only through cycles closed inside their own reading (a helper pair that calls
   * itself, below the component being iterated), by the memo's key. `memo` never keeps a touched result, so
   * every caller of such a helper read its whole body again. One is reused only where reading again must give
   * the same: no function it reached is on the stack, and the depth cap is as far away as it needs.
   */
  readonly closed = new Map<string, KeptResult>();
  /** mendedMembers() when `closed` was last looked at. */
  private mended = mendedMembers();
  /** How many times `closed` was dropped. */
  private drops = 0;
  /** Keys read at least once with a result `memo` did not keep. */
  readonly unkept = new Set<string>();
  /** Each function's bit in a reach set. */
  readonly slotOf = new Map<string, number>();
  readonly words: number;
  /** The slots of the functions being read, outermost first (the same functions as `stack`). */
  readonly frames: number[] = [];
  private readonly reachSets: Uint32Array[] = [];
  /** The result so far used a summary whose value depends on where it was read from. */
  tied = false;
  /** The outermost stack position a cycle closed on, in the reading so far. */
  lowest = Number.POSITIVE_INFINITY;
  /** The lowest component above the one being iterated that the reading so far reached: it holds until that one is iterated. */
  until = Number.POSITIVE_INFINITY;
  bodies = 0;
  reuses = 0;
  audit: ((kept: BodyResult, again: BodyResult, key: string) => void) | undefined;

  constructor(facts: ProgramFacts, graph: CallGraph, sinks: readonly SinkRow[]) {
    this.facts = facts;
    this.graph = graph;
    this.index = programIndex(facts);
    this.resolve = callResolver(facts, sinks);
    facts.fns.forEach((fn, at) => this.slotOf.set(fn.id, at));
    this.words = (facts.fns.length >>> 5) + 1;
    this.rows = new Map(sinks.map((row) => [row.id, row]));
    this.generators = new Set(sinks.flatMap((row) => (row.generator ? [row.generator] : [])));
    graph.sccs.forEach((component, at) => {
      for (const id of component) this.componentOf.set(id, at);
    });
    for (const call of graph.calls) if ("fn" in call.target && call.target.fn !== call.caller) this.called.add(call.target.fn);
  }

  /** True when request facts are emitted at this function: it is public, or nothing calls it. */
  emits(fn: FnIR): boolean {
    return fn.visibility === "public" || !this.called.has(fn.id);
  }

  env(fn: FnIR, bindings: ReadonlyMap<string, Value>, depth: number): EvalEnv {
    return {
      fn,
      facts: this.facts,
      summaries: this.summaries,
      bindings,
      depth,
      instantiate: (call, env) => this.valueOfCall(call, env),
      apply: (value, args, env) => this.valueOfApply(value, args, env),
      construct: (call, cls, env) => this.construct(call, cls, env),
      generators: this.generators,
    };
  }

  /**
   * What the class's constructor (its own or the nearest base's) stores on the instance a `new` site builds:
   * its body run with the site's arguments. Undefined when the package defines no constructor for the class
   * or it stores nothing.
   */
  construct(call: Extract<CallExpr, { k: "new" }>, cls: ClassIR, env: EvalEnv): Record<string, Value> | undefined {
    let ctor: FnIR | undefined;
    for (const name of CTOR_NAMES) {
      ctor = this.index.methodOf(cls, name, call.args);
      if (ctor) break;
    }
    if (!ctor) return undefined;
    const result = this.instantiateWith(ctor, this.bindArgs(ctor, call.args, env), env);
    // A field the site stores something unreadable in (`new Sprite(nameFromAnywhere)`) is read from the class,
    // where it is a hole named after the field: an unknown would make a readable path unreadable.
    const stored = record<Value>();
    for (const [key, value] of Object.entries(result.stored ?? {})) if (!unreadable(value)) stored[key] = value;
    return Object.keys(stored).length ? stored : undefined;
  }

  /**
   * The instance a method call runs on, when it carries what its constructor stored: `Request(path=p).perform()`
   * and, inside perform, `self.make_request()` (self is bound to it). Only a receiver whose class is the
   * method's own class or a subclass of it; undefined for every other call.
   */
  private receiverState(callee: FnIR, call: CallExpr, env: EvalEnv): Value | undefined {
    if (callee.owner === undefined || callee.isStatic || call.k !== "call" || call.callee.k !== "field") return undefined;
    const receiver = call.callee.obj;
    if (isSuperExpr(receiver) || (receiver.k !== "var" && receiver.k !== "param" && receiver.k !== "new")) return undefined;
    const value = evaluate(receiver, env);
    if (value.t !== "instance" || !value.fields) return undefined;
    const owner = this.index.classOf(callee);
    const cls = this.index.classById.get(value.cls);
    if (!owner || !cls || (cls.id !== owner.id && !this.index.basesOf(cls).some((base) => base.id === owner.id))) return undefined;
    return value;
  }

  /** The return value of a function value run with argument values (`promise.then(cb)`). */
  valueOfApply(value: FnValue, args: readonly Value[], env: EvalEnv): Value | undefined {
    const fn = this.index.fnById.get(value.fn);
    if (!fn) return undefined;
    const result = this.instantiateWith(fn, this.bindValues(fn, args), env, value.closure);
    if (result.budget && result.returns === undefined) return { t: "unknown", why: BUDGET };
    return result.returns === undefined ? { t: "unknown", why: "no return value" } : weaken(result.returns, "summary", { at: env.fn.at, symbol: implOf(fn), rule: "callback" });
  }

  /** The callee's parameters bound to argument values, by position. */
  bindValues(callee: FnIR, args: readonly Value[]): Map<string, Value> {
    const values = new Map<string, Value>();
    const params = [...callee.params].sort((a, b) => a.index - b.index);
    const self = this.implicitSelf(callee);
    let rest = params;
    if (self !== undefined) {
      const value = this.selfValue(callee);
      if (value) values.set(self, value);
      rest = params.slice(1);
    }
    let next = 0;
    for (const param of rest) {
      if (param.variadic) {
        values.set(param.name, param.keyword ? { t: "obj", entries: record<Value>(), open: true } : { t: "arr", items: args.slice(next), open: false });
        next = args.length;
        continue;
      }
      const value = args[next];
      next += 1;
      values.set(param.name, value ?? (param.default ? evaluate(param.default, this.env(callee, values, 1)) : absent()));
    }
    return values;
  }

  /** The instance a method's `self` or `cls` parameter stands for. */
  private selfValue(fn: FnIR): Value | undefined {
    const cls = this.index.classOf(fn);
    return cls ? { t: "instance", cls: cls.id } : undefined;
  }

  private implicitSelf(fn: FnIR): string | undefined {
    const first = [...fn.params].sort((a, b) => a.index - b.index)[0];
    if (!first || fn.owner === undefined) return undefined;
    return SELF_PARAMS.has(first.name) || first.name === fn.selfName ? first.name : undefined;
  }

  /** Parameters as themselves: what the summary is written in. A default joins the parameter as an alternative. */
  symbolicBindings(fn: FnIR): Map<string, Value> {
    const bindings = new Map<string, Value>();
    const self = this.implicitSelf(fn);
    for (const param of fn.params) {
      if (param.name === self) {
        const value = this.selfValue(fn);
        if (value) bindings.set(param.name, value);
        continue;
      }
      const ref: Value = { t: "param", ref: { index: param.index, name: param.name } };
      bindings.set(param.name, param.default ? joinValues([ref, evaluate(param.default, this.env(fn, new Map(), 1))]) : ref);
    }
    return bindings;
  }

  /** The callee's parameters bound to a call's arguments. */
  bindArgs(callee: FnIR, args: readonly Arg[], env: EvalEnv): Map<string, Value> {
    const values = new Map<string, Value>();
    const params = [...callee.params].sort((a, b) => a.index - b.index);
    const self = this.implicitSelf(callee);
    let rest = params;
    if (self !== undefined) {
      const value = this.selfValue(callee);
      if (value) values.set(self, value);
      rest = params.slice(1);
    }
    const positional: Value[] = [];
    const named = new Map<string, Value>();
    let spread = false;
    for (const arg of args) {
      const value = evaluate(arg.value, env);
      if (arg.spread) {
        if (value.t === "arr" && !value.open) positional.push(...value.items);
        else if (value.t === "obj" && !value.open) for (const [key, entry] of Object.entries(value.entries)) named.set(key, entry);
        else spread = true;
      } else if (arg.name !== undefined) {
        named.set(arg.name, value);
      } else {
        positional.push(value);
      }
    }
    let next = 0;
    const used = new Set<string>();
    for (const param of rest) {
      if (param.variadic && param.keyword) continue; // **kwargs, below
      if (param.variadic) {
        values.set(param.name, { t: "arr", items: positional.slice(next), open: spread });
        next = positional.length;
        continue;
      }
      if (named.has(param.name)) {
        values.set(param.name, named.get(param.name)!);
        used.add(param.name);
        continue;
      }
      if (!param.keyword && next < positional.length) {
        values.set(param.name, positional[next]!);
        next += 1;
        continue;
      }
      if (spread) {
        values.set(param.name, { t: "unknown", why: "spread argument" });
        continue;
      }
      values.set(param.name, param.default ? evaluate(param.default, this.env(callee, values, env.depth + 1)) : absent());
    }
    const kwargs = rest.find((param) => param.variadic && param.keyword);
    if (kwargs) {
      const entries = record<Value>();
      for (const [key, value] of named) if (!used.has(key)) entries[key] = value;
      values.set(kwargs.name, { t: "obj", entries, open: spread });
    }
    return values;
  }

  /** The value of a call expression: the callee's return value, instantiated. Undefined when it binds to no function. */
  valueOfCall(call: CallExpr, env: EvalEnv): Value | undefined {
    const target = this.targetOf(call, env);
    if (!target) return undefined;
    const result = this.instantiateTarget(target, call, env);
    if (result.budget && result.returns === undefined) return { t: "unknown", why: BUDGET };
    return result.returns === undefined ? { t: "unknown", why: "no return value" } : weaken(result.returns, "summary", { at: call.at, symbol: implOf(target.fn), rule: target.rule });
  }

  /**
   * The function a call reaches: a binding of the call graph's rules; a function value in scope (a callback,
   * with the closure it was written in); `f.call(thisArg, ...args)` and `f.apply(thisArg, args)` of a function
   * value; or the callee read as a value (a method of an object literal, a field that holds a lambda).
   */
  targetOf(call: CallExpr, env: EvalEnv): Target | undefined {
    const binding: CallBinding | undefined = this.resolve(env.fn, call);
    if (binding) {
      if (!("fn" in binding.target)) return undefined;
      const fn = this.index.fnById.get(binding.target.fn);
      return fn ? { fn, rule: binding.rule } : undefined;
    }
    if (call.k !== "call") return undefined;
    const callee = call.callee;
    if (callee.k === "var" || callee.k === "param") {
      const bound = env.bindings.get(callee.name);
      if (bound?.t !== "fn") return undefined;
      const fn = this.index.fnById.get(bound.fn);
      return fn ? { fn, rule: "callback", ...(bound.closure ? { closure: bound.closure } : {}) } : undefined;
    }
    if (callee.k !== "field") return undefined;
    if (callee.name === "call" || callee.name === "apply") {
      const value = evaluate(callee.obj, env);
      if (value.t !== "fn") return undefined;
      const fn = this.index.fnById.get(value.fn);
      if (!fn) return undefined;
      const closure = value.closure ? { closure: value.closure } : {};
      if (callee.name === "call") return { fn, rule: "fn-call", args: call.args.slice(1), ...closure };
      const list = call.args[1] ? evaluate(call.args[1].value, env) : absent();
      return { fn, rule: "fn-call", values: list.t === "arr" ? list.items : [], ...closure };
    }
    // A callee read as a value: core.url.encodePathParam (an object literal's method), this.client (a field
    // holding the package's default fetch wrapper). Only chains of names; a call result is never re-read.
    if (dottedText(callee) === undefined) return undefined;
    const value = evaluate(callee, env);
    if (value.t !== "fn") return undefined;
    const fn = this.index.fnById.get(value.fn);
    return fn ? { fn, rule: "value", ...(value.closure ? { closure: value.closure } : {}) } : undefined;
  }

  /** A target's sends and return value: its arguments (or argument values) bound, its closure under them. */
  instantiateTarget(target: Target, call: CallExpr, env: EvalEnv): BodyResult {
    const bindings = target.values ? this.bindValues(target.fn, target.values) : this.bindArgs(target.fn, target.args ?? call.args, env);
    const self = this.receiverState(target.fn, call, env);
    if (self) for (const name of selfNamesOf(target.fn)) if (!bindings.has(name)) bindings.set(name, self);
    return this.instantiateWith(target.fn, bindings, env, target.closure);
  }

  /** The callee's sends and return value with the call's arguments bound. */
  instantiate(callee: FnIR, call: CallExpr, env: EvalEnv): BodyResult {
    return this.instantiateWith(callee, this.bindArgs(callee, call.args, env), env);
  }

  /** The callee's sends and return value with these bindings; a closure fills the names the parameters leave. */
  instantiateWith(callee: FnIR, bindings: Map<string, Value>, env: EvalEnv, closure?: ReadonlyMap<string, Value>): BodyResult {
    const depth = env.depth + 1;
    if (depth > MAX_DEPTH) {
      noteDepthCut();
      return { sends: [], unread: [], pending: [], complete: false, budget: true };
    }
    // The cap above is checked before anything kept is looked up, so every call counts toward the depth reached.
    noteDepth(depth);
    if (closure) for (const [name, value] of closure) if (!bindings.has(name)) bindings.set(name, value);
    const component = this.componentOf.get(callee.id);
    const inComponent = component === this.current;
    const slot = this.slotOf.get(callee.id);
    if (inComponent || this.stack.has(callee.id)) {
      // Inside the component being iterated (or a cycle): the member's current summary, arguments substituted.
      this.touched = true;
      const summary = this.summaries.get(callee.id);
      // A cycle outside the component being iterated reads a summary that is settled (a component below) or
      // not there yet (one above, until it is iterated: `until`), and the result then depends on nothing above
      // the frame the cycle closes on. A summary of the component being iterated is tied to this reading.
      const position = slot === undefined ? -1 : this.frames.indexOf(slot);
      if (inComponent || position < 0 || component === undefined || (component > this.current) !== (summary === undefined)) this.tied = true;
      else {
        if (position < this.lowest) this.lowest = position;
        if (component > this.current && component < this.until) this.until = component;
      }
      if (!summary) return { sends: [], unread: [], pending: [], complete: false, budget: false };
      const bind = (ref: ParamRef): Value | undefined => bindings.get(ref.name);
      const sends = summary.sends.flatMap((send) => substituteSend(send, bind));
      return { sends, ...(summary.returns ? { returns: substitute(summary.returns, bind) } : {}), unread: [], pending: inComponent ? [...(summary.pending ?? [])] : [], complete: summary.complete, budget: !summary.complete && summary.unread.some((site) => site.reason === "budget") };
    }
    const height = this.frames.length;
    const reach = this.reachAt(height);
    // A function of a component above the one being iterated is read through its summary once that component
    // is iterated, and may be quiet after it: what is read here holds until then.
    if (slot === undefined || component === undefined) this.tied = true;
    else {
      reach[slot >>> 5]! |= 1 << (slot & 31);
      if (component > this.current && component < this.until) this.until = component;
    }
    const key = `${callee.id}|${[...bindings].map(([name, value]) => `${name}=${valueKey(value)}`).join(",")}`;
    const short = key.length <= 4000;
    const cached = short ? this.memo.get(key) : undefined;
    if (cached) return cached;
    const kept = short ? this.keptFor(key, depth) : undefined;
    if (kept) {
      this.reuses += 1;
      if (!this.audit) {
        // What reading the body again would leave behind: touched or not, the functions it reached, its depth.
        if (kept.touched) {
          this.touched = true;
          if (height < this.lowest) this.lowest = height;
        }
        if (kept.until < this.until) this.until = kept.until;
        for (let word = 0; word < reach.length; word += 1) reach[word]! |= kept.reach[word]!;
        if (kept.cut) noteDepthCut();
        noteDepth(depth + kept.below);
        return kept.result;
      }
    }
    const outerTouched = this.touched;
    const outerTied = this.tied;
    const outerLowest = this.lowest;
    const outerUntil = this.until;
    const outerDeepest = depthMark(depth);
    const counts = contextReads();
    const cycles = counts.cycles;
    const cuts = counts.cuts;
    const drops = this.drops;
    const mended = mendedMembers();
    this.touched = false;
    this.tied = false;
    this.lowest = Number.POSITIVE_INFINITY;
    this.until = Number.POSITIVE_INFINITY;
    const inner = this.reachAt(height + 1);
    inner.fill(0);
    this.stack.add(callee.id);
    this.frames.push(slot ?? -1);
    let result: BodyResult;
    let touched: boolean;
    let tied: boolean;
    let lowest: number;
    let until: number;
    let deepest: number;
    try {
      this.bodies += 1;
      result = this.body(callee, bindings, depth, false);
    } finally {
      this.stack.delete(callee.id);
      this.frames.pop();
      touched = this.touched;
      tied = this.tied || counts.cycles !== cycles;
      lowest = this.lowest;
      until = this.until;
      deepest = depthMark(outerDeepest);
      noteDepth(deepest);
      this.touched = outerTouched || touched;
      this.tied = outerTied || tied;
      this.lowest = Math.min(outerLowest, lowest);
      this.until = Math.min(outerUntil, until);
      for (let word = 0; word < reach.length; word += 1) reach[word]! |= inner[word]!;
    }
    if (kept && this.audit) this.audit(kept.result, result, key);
    if (short) {
      if (!result.budget && !touched) {
        // A key read before with a result the memo did not keep is now in the memo: whatever was built on the
        // earlier readings may no longer be what reading again gives.
        if (this.unkept.has(key)) this.dropKept();
        this.memo.set(key, result);
      } else {
        this.unkept.add(key);
        // Every cycle closed at or below this frame, on settled summaries, and nothing read was a member still
        // being computed: the result is this key's alone, at this depth when the depth cap cut anything.
        // Not when something kept was dropped while this body was read: part of it was read before the drop.
        if (!tied && lowest >= height && !kept && this.drops === drops && mendedMembers() === mended) {
          const cut = counts.cuts !== cuts;
          this.closed.set(cut ? `${key}@${depth}` : key, { result, reach: inner.slice(), below: deepest - depth, until, touched, cut });
        }
      }
    }
    return result;
  }

  /**
   * The kept result that reading this key's body again, here and now, would give: none of the functions it
   * reached is on the stack, no component it reached has been iterated since, and the depth cap is where it
   * was (the same depth for a result the cap cut, far enough for one it did not).
   */
  private keptFor(key: string, depth: number): KeptResult | undefined {
    if (this.closed.size === 0) return undefined;
    const mended = mendedMembers();
    if (mended !== this.mended) {
      this.mended = mended;
      this.dropKept();
      return undefined;
    }
    const whole = this.closed.get(key);
    if (whole && this.current < whole.until && depth + whole.below <= MAX_DEPTH && !this.onStack(whole.reach)) return whole;
    const cut = this.closed.get(`${key}@${depth}`);
    return cut && this.current < cut.until && !this.onStack(cut.reach) ? cut : undefined;
  }

  /** What was kept may no longer be what reading again gives: none of it is used, and no body being read now is kept. */
  private dropKept(): void {
    this.closed.clear();
    this.drops += 1;
  }

  /** The functions-reached bitset of the frame at this height of the stack; one per height, reused. */
  private reachAt(height: number): Uint32Array {
    let set = this.reachSets[height];
    if (!set) {
      set = new Uint32Array(this.words);
      this.reachSets[height] = set;
    }
    return set;
  }

  /** True when a function on the stack is one a kept result reached: reading again would stop at it. */
  private onStack(reach: Uint32Array): boolean {
    for (const slot of this.frames) if (slot >= 0 && (reach[slot >>> 5]! & (1 << (slot & 31))) !== 0) return true;
    return false;
  }

  /** Read a value a sink row names: an argument, an option inside one, the callee's own name, a constant. */
  private source(source: ValueSource | undefined, call: CallExpr, env: EvalEnv, method: string): Value | undefined {
    if (!source) return undefined;
    if ("const" in source) return { t: "str", v: litStr(source.const, "constant") };
    if ("name" in source) {
      const verb = own(source.name, method) ?? own(source.name, method.toLowerCase());
      return verb === undefined ? { t: "unknown", why: `no verb for ${method}` } : { t: "str", v: litStr(verb, "constant") };
    }
    if ("receiverCtor" in source || "ctorVerb" in source) {
      const target = call.args[0] ? evaluate(call.args[0].value, env) : call.k === "call" && call.callee.k === "field" ? evaluate(call.callee.obj, env) : undefined;
      if (target?.t !== "obj") return { t: "unknown", why: "request built elsewhere" };
      if ("receiverCtor" in source) return own(target.entries, `$${source.receiverCtor}`) ?? (source.keyword === undefined ? undefined : own(target.entries, source.keyword)) ?? absent();
      return ctorVerbOf(source.ctorVerb, target, env);
    }
    if ("built" in source) {
      const spec = source.built;
      const target = spec.arg !== undefined ? argOf(call, spec.arg, env) : call.k === "call" && call.callee.k === "field" ? evaluate(call.callee.obj, env) : absent();
      if (target.t !== "obj") return { t: "unknown", why: "request built elsewhere" };
      return builtValue(spec, target.entries);
    }
    if ("arg" in source) {
      // The same argument by position or by keyword, then the row's default.
      let value = argOf(call, source.arg, env);
      if (notPassed(value) && source.keyword !== undefined) value = argOf(call, source.keyword, env);
      if (notPassed(value) && source.position !== undefined) value = argOf(call, source.position, env);
      if (notPassed(value) && source.default !== undefined) value = { t: "str", v: litStr(source.default, "constant") };
      return value;
    }
    let holder = argOf(call, source.option.arg, env);
    // Options handed over as a lambda that returns an object literal: that object.
    if (holder.t === "fn") holder = lambdaObject(holder.fn, env) ?? holder;
    const fallback = source.option.default === undefined ? undefined : ({ t: "str", v: litStr(source.option.default, "constant") } as Value);
    if (holder.t === "unknown" && (holder.why === "absent" || holder.why === "null")) return fallback ?? absent();
    const value = navigate(holder, [source.option.key]);
    if (fallback === undefined) return value;
    if (value.t === "unknown" && (value.why === "absent" || value.why.startsWith("open object"))) return fallback;
    // The options object is the caller's (`options`, or `{ query, ...options }` without the key): it may hold the
    // key or not, so the row's default is an alternative. An object literal that names the key (`{ method: verb }`)
    // gets no default.
    if (optionFromCaller(holder, source.option.key)) return joinValues([value, fallback]);
    return value;
  }

  /** The option a row reads the verb from sits in an object the caller handed over (see SummarySend.verb). */
  private verbFromCaller(row: SinkRow, call: CallExpr, env: EvalEnv): boolean {
    const source = row.verb;
    if (!("option" in source) || source.option.default === undefined) return false;
    let holder = argOf(call, source.option.arg, env);
    if (holder.t === "fn") holder = lambdaObject(holder.fn, env) ?? holder;
    return optionFromCaller(holder, source.option.key);
  }

  private sinkSends(row: SinkRow, call: CallExpr, env: EvalEnv, at: SourceRef): { sends: SummarySend[]; pending?: UnreadSite } {
    if (row.forwardsRead) return { sends: [] };
    if (row.authHostArg !== undefined && isTrue(argOf(call, row.authHostArg, env))) return { sends: [] };
    const method = call.k === "call" && call.callee.k === "field" ? call.callee.name : call.k === "call" && call.callee.k === "var" ? call.callee.name : "";
    const verbValue = this.source(row.verb, call, env, method) ?? absent();
    const url = this.source(row.url, call, env, method) ?? absent();
    const path = cutQueries(toStr(url));
    const query = this.source(row.query, call, env, method);
    const body = this.source(row.body, call, env, method);
    let verbs = verbsOf(verbValue);
    // fetch(url, options) with the caller's options: the transport's default is not the request's verb. A
    // generator's runtime row (Stainless getAPIList) keeps it: there the default is the runtime's contract.
    if (row.generator === undefined && this.verbFromCaller(row, call, env)) verbs = verbs.map((verb) => ("param" in verb && verb.default !== undefined ? { ...verb, callerDecides: true as const } : verb));
    const via: ViaStep[] = [{ at, symbol: exprTextOfCallee(call), rule: row.id }];
    // Several verbs and several paths at one sink (`hard ? "DELETE" : "POST"` with `hard ? a : b`): which
    // verb goes with which path is not known, and a cross product would invent requests. Not read.
    const tied = verbs.length > 1 && path.alts.filter(isKnownAlt).length > 1;
    if (tied) verbs = [];
    if (!verbs.length) {
      const prefix = staticPrefix(path);
      return {
        sends: [],
        pending: {
          site: at,
          callee: exprTextOfCallee(call),
          impl: implOf(env.fn),
          reason: path.alts.some(isKnownAlt) ? "verb-unknown" : "dynamic-path",
          snippet: snippetOf(tied ? `verb and path chosen together: ${exprText(call)}` : exprText(call)),
          language: this.facts.language,
          region: regionOf(prefix ?? "", at),
          ...(prefix ? { pathPrefix: prefix } : {}),
        },
      };
    }
    const sends = verbs.map(
      (verb): SummarySend => ({
        verb,
        path,
        ...(query && !isAbsent(query) ? { query } : {}),
        ...(body && !isAbsent(body) ? { body } : {}),
        site: at,
        via,
      }),
    );
    return { sends };
  }

  /** Read one function's body with these bindings: its sends, its return value, its unread sites. */
  body(fn: FnIR, start: ReadonlyMap<string, Value>, depth: number, keepUnread: boolean): BodyResult {
    const state = new Map(start);
    /** The conditional each name is being assigned in, while its assignments run on: arms by key, the value before it. */
    const open = new Map<string, { key: string; prior: Value | undefined; arms: Map<string, Value> }>();
    /** The arm each local was last assigned in ("-" outside any conditional). */
    const builtIn = new Map<string, string>();
    const sends: SummarySend[] = [];
    const unread: UnreadSite[] = [];
    const pending: UnreadSite[] = [];
    let complete = true;
    let budget = false;
    const events = eventsOf(fn);
    const env = (): EvalEnv => this.env(fn, state, depth);
    const ctor = fn.owner !== undefined && CTOR_NAMES.has(fn.name);
    const selfVar = fn.selfName ?? instanceVar(this.facts.language);

    for (const event of events) {
      if (event.assign) {
        const assign = event.assign;
        const target = assign.target;
        // `if method == "GET": req = Request(url)` with a caller's "POST" in scope: this arm never runs.
        if (assign.guard && readGuards(assign.guard, env()) === "never") continue;
        const computed = /^([A-Za-z_$][\w$]*)\[\]$/.exec(target);
        if (computed) {
          // result[fields[key]] = config[key] on a local object: keys the reader cannot name. An object built only
          // so is not readable as keys at all (it names the function that built it); one with known keys is open.
          const holder = state.get(computed[1]!);
          if (holder?.t === "obj") state.set(computed[1]!, Object.keys(holder.entries).length === 0 ? objectBuiltBy(implOf(fn)) : { ...holder, open: true });
          continue;
        }
        const member = /^([A-Za-z_$][\w$]*)\.([A-Za-z_$][\w$]*)$/.exec(target);
        if (member && !["this", "self", "$this"].includes(member[1]!)) {
          // options.method = "POST": the local object gains the entry.
          const holder = state.get(member[1]!);
          // A field set on a text value (Go `u.RawQuery = q`, JS `url.search = q` on a URL) leaves the text as it is.
          if (holder?.t === "str") continue;
          const key = member[2]!;
          let value = capValue(weaken(evaluate(assign.value, env()), "local", { at: assign.at, symbol: target, rule: "local" }), this.facts, fn.file);
          // `if (payload.react) body.html = render(...)`: inside a branch the key keeps the value it had, as one
          // alternative. Not when this arm built the holder itself (`req = Request(url); req.get_method = f`).
          if (assign.branch !== undefined && (holder?.t === "obj" || holder?.t === "param") && builtIn.get(member[1]!) !== armKey(assign)) value = joinValues([navigate(holder, [key]), value]);
          const entries = record<Value>();
          if (holder?.t === "obj") Object.assign(entries, holder.entries);
          entries[key] = value;
          // A parameter that gains a key (`payload.x = 1`) keeps its other keys: they are still the caller's.
          const base = holder?.t === "obj" ? holder.base : holder?.t === "param" ? holder.ref : undefined;
          state.set(member[1]!, { t: "obj", entries, open: holder?.t === "obj" ? holder.open : true, ...(base ? { base } : {}) });
          continue;
        }
        builtIn.set(target, armKey(assign));
        if (assign.branch === undefined) {
          open.delete(target);
          const value = weaken(evaluate(assign.value, env()), "local", { at: assign.at, symbol: target, rule: "local" });
          state.set(target, assign.append ? extend(state.get(target), value) : value);
          continue;
        }
        // Two encodings (facts.ts): with `arm`, `branch` numbers the conditional; without it, `branch`
        // numbers the arm and a run of branched assignments to one name is one conditional.
        const key = assign.arm !== undefined ? `c${assign.branch}` : "arms";
        const arm = assign.arm !== undefined ? String(assign.arm) : String(assign.branch);
        let group = open.get(target);
        if (!group || group.key !== key) {
          group = { key, prior: state.get(target), arms: new Map() };
          open.set(target, group);
        }
        // Every arm starts from the value before the conditional, not from another arm's.
        const base = group.arms.get(arm) ?? group.prior;
        const local = new Map(state);
        if (base === undefined) local.delete(target);
        else local.set(target, base);
        const value = weaken(evaluate(assign.value, this.env(fn, local, depth)), "local", { at: assign.at, symbol: target, rule: "local" });
        group.arms.set(arm, assign.append ? extend(base, value) : value);
        const branches = [...group.arms.values()];
        if (group.arms.size < 2 && group.prior !== undefined) branches.unshift(group.prior);
        state.set(target, joinValues(branches));
        continue;
      }
      const { expr, at } = event.call!;
      const here = env();
      // A call under `if method == "GET"`: a literal in scope that rules the branch out means it never runs;
      // a guard on this function's own parameter goes on every send below it, for the callers to settle.
      const guarded = readGuards(event.call!.guard, here);
      if (guarded === "never") continue;
      const withGuard = (send: SummarySend): SummarySend => (guarded.length > 0 ? { ...send, guard: [...(send.guard ?? []), ...guarded] } : send);
      const binding = this.resolve(fn, expr);
      if (binding && "sink" in binding.target) {
        const row = this.rows.get(binding.target.sink);
        if (!row) continue;
        const out = this.sinkSends(row, expr, here, at);
        sends.push(...out.sends.map(withGuard));
        if (out.pending) pending.push(out.pending);
        continue;
      }
      const target = this.targetOf(expr, here);
      const runs: Array<{ target: Target; result: BodyResult }> = [];
      if (target) {
        // A quiet base constructor still runs from a constructor (super(path)): its stored fields are this one's.
        const baseCtor = ctor && CTOR_NAMES.has(target.fn.name);
        if (!this.isQuiet(target.fn) || baseCtor || this.handsFunction(expr, here)) runs.push({ target, result: this.instantiateTarget(target, expr, here) });
        // A function the callee keeps and runs later (stripe-go GetIter(params, func(...) { c.B.CallRaw(...) })
        // stores the query in an Iter that its next() calls): when the callee's own sends never went through the
        // lambda, the lambda's sends are this function's, with the closure it was written in.
        for (const callback of this.callbacksOf(expr, here)) {
          if (this.isQuiet(callback.fn)) continue;
          const symbol = implOf(callback.fn);
          if (runs.some((run) => run.result.sends.some((send) => send.via.some((step) => step.symbol === symbol)))) continue;
          runs.push({ target: callback, result: this.instantiateWith(callback.fn, this.bindValues(callback.fn, this.callbackArgs(expr, here, callback.fn)), here, callback.closure) });
        }
      } else {
        // Functions handed to a call the reader cannot follow (new Promise(executor), list.forEach(cb),
        // promise.then(cb)) run as part of this function, with the closure they were written in.
        for (const callback of this.callbacksOf(expr, here)) {
          if (this.isQuiet(callback.fn)) continue;
          runs.push({ target: callback, result: this.instantiateWith(callback.fn, this.bindValues(callback.fn, this.callbackArgs(expr, here, callback.fn)), here, callback.closure) });
        }
      }
      for (const run of runs) {
        const result = run.result;
        if (!result.complete) complete = false;
        if (result.budget) {
          budget = true;
          if (keepUnread) unread.push(this.unreadAt(fn, expr, at, "budget", here));
        }
        for (const send of result.sends) sends.push(withGuard({ ...weakenSend(send, "summary"), via: [{ at, symbol: implOf(run.target.fn), rule: run.target.rule }, ...send.via] }));
        for (const site of result.pending) pending.push(site);
        // super().__init__(path): the base constructor's fields are this constructor's too, until it sets its own.
        if (ctor && result.stored && CTOR_NAMES.has(run.target.fn.name)) for (const [key, value] of Object.entries(result.stored)) state.set(`${selfVar}.${key}`, value);
      }
      if (target) continue;
      const unbound = this.unboundSite(fn, expr, at, here);
      if (unbound) {
        complete = false;
        if (unbound.pending) pending.push(unbound.pending);
        else if (keepUnread) unread.push(this.unreadAt(fn, expr, at, "unresolved-callee", here));
      }
    }
    const final = env();
    const returns = fn.returns.length ? joinValues(fn.returns.map((expr) => evaluate(expr, final))) : undefined;
    if (returns?.t === "unknown" && returns.why === BUDGET) budget = true;
    // A sink this body cannot read (no verb) is an unread site of the function that emits, never of a wrapper
    // its callers already account for.
    let passThrough = false;
    if (keepUnread && this.emits(fn)) {
      for (const site of pending) {
        // The caller's URL handed to a call the reader cannot bind: the callers report it with the path they
        // pass, and a public one is generic-client evidence, like a pass-through wrapper.
        if (this.bareSites.has(site)) passThrough = true;
        else unread.push({ ...site, impl: implOf(fn) });
      }
    }
    let stored: Record<string, Value> | undefined;
    if (ctor) {
      for (const [target, value] of state) {
        const field = storedField(target, fn);
        if (field === undefined) continue;
        stored ??= record<Value>();
        stored[field] = capValue(value, this.facts, fn.file);
      }
    }
    return { sends: mergeSends(sends), ...(returns ? { returns } : {}), unread, pending: uniqueSites(pending), complete, budget, ...(passThrough ? { passThrough } : {}), ...(stored ? { stored } : {}) };
  }

  /**
   * A call that binds to nothing but looks like it sends: a verb-named method of an unknown receiver
   * (`this.inner.get(url)`, `this.resend.post("/emails")`; only the name speaks for the verb, reason
   * name-guess-only) or a transport-like call (`this.http.request("GET", "/x")`, reason unresolved-callee).
   * When an argument reads as a path, or the path is the caller's parameter, the site is pending: an unread
   * site of whichever function emits, with the path that function's call passed. While the path is still a
   * bare parameter of this function its callers report it. Otherwise (`fetchWithAuth.call(this, url, req)`)
   * it stays an unread site of this function alone. A receiver that holds data (a cache, a Map, options) or
   * a router is no transport. No request fact ever comes from here.
   */
  unboundSite(fn: FnIR, call: CallExpr, at: SourceRef, env: EvalEnv): { pending?: UnreadSite; own?: true } | undefined {
    if (call.k !== "call") return undefined;
    // urllib.request.Request(url) or a PSR-17 factory call: a library object is built, nothing is sent.
    if (libraryClassOf(call, env) !== undefined || psr17Request(call, env) !== undefined) return undefined;
    const callee = call.callee;
    // Go `T(x)` with T a type of the package is a conversion, never a call (Fern Go UnmarshalJSON:
    // FulfilledAdHocExecutePromptEvent(unmarshaler.embed)); a class name read as a transport made each one unread.
    if (this.facts.language === "go" && callee.k === "var" && call.args.length === 1 && !locallyBound(callee.name, fn) && this.index.classByName(callee.name, fn.file)?.name === callee.name) return undefined;
    const verbNamed = (callee.k === "field" || callee.k === "var") && isBareVerb(callee.name) && !(callee.k === "field" && this.holdsData(callee.obj, fn));
    const undefinedMember = !verbNamed && this.callsUndefinedMember(callee, env);
    if (!verbNamed && !undefinedMember && !looksLikeTransport(call, fn)) return undefined;
    const positional = call.args.filter((arg) => !arg.spread && arg.name === undefined);
    const candidates = verbNamed ? positional.slice(0, 1) : positional;
    let path: StrVal | undefined;
    for (const arg of candidates) {
      const raw = evaluate(arg.value, env);
      // An object, a list, a function or nothing is no path (observers.delete(body), cache.get(key, opts)).
      if (raw.t === "obj" || raw.t === "arr" || raw.t === "instance" || raw.t === "fn" || (raw.t === "unknown" && (raw.why === "absent" || raw.why === "null"))) continue;
      const value = cutQueries(toStr(raw));
      if (value.alts.some((alt) => isKnownAlt(alt) && alt.some((part) => "lit" in part && part.lit.includes("/")))) {
        path = value;
        break;
      }
      // The caller's parameter: still a parameter here, or whatever the caller passed that the reader cannot see.
      const bare = value.alts.some((alt) => isKnownAlt(alt) && isBareParamAlt(alt));
      // Whatever a caller passed that the reader cannot see: only a transport-like call reads it as a path.
      const opaque = !verbNamed && value.alts.every((alt) => !isKnownAlt(alt));
      if (bare || (opaque && arg.value.k === "param")) path ??= value;
    }
    if (!path) return verbNamed || undefinedMember ? undefined : { own: true };
    const shown = path;
    const prefix = staticPrefix(shown);
    const site: UnreadSite = {
      site: at,
      callee: exprTextOfCallee(call),
      impl: implOf(fn),
      reason: verbNamed ? "name-guess-only" : "unresolved-callee",
      snippet: snippetOf(verbNamed ? `${exprTextOfCallee(call)}(${shown.alts[0] ? renderAlt(shown.alts[0]) : "?"}): the verb is only the method's name` : exprText(call)),
      language: this.facts.language,
      region: regionOf(prefix ?? "", at),
      ...(prefix ? { pathPrefix: prefix } : {}),
    };
    const known = shown.alts.filter(isKnownAlt);
    if (known.length > 0 && known.every(isBareParamAlt)) this.bareSites.add(site);
    return { pending: site };
  }

  /**
   * A method call on an instance of a package class whose whole hierarchy is in the package, and that defines
   * no member of that name (`this._client.getAPIList("/files", ...)` on a client class with no getAPIList):
   * whatever answers it at run time (a mixin, a prototype patch from outside) was not read. With a path
   * argument it is an unread site, never silence (FR-15). TypeScript and JavaScript only: a Python or Go
   * class answers unknown names through __getattr__ or embedding, which the reader models elsewhere.
   */
  callsUndefinedMember(callee: Expr, env: EvalEnv): boolean {
    if (callee.k !== "field" || (this.facts.language !== "ts" && this.facts.language !== "js")) return false;
    const receiver = evaluate(callee.obj, env);
    if (receiver.t !== "instance") return false;
    const cls = this.index.classById.get(receiver.cls);
    if (!cls) return false;
    const chain = [cls, ...this.index.basesOf(cls)];
    // A base the package does not define (EventEmitter, a library client) may supply the member.
    if (chain.reduce((count, one) => count + one.bases.length, 0) !== chain.length - 1) return false;
    const name = callee.name;
    return !this.index.methodOf(cls, name) && !this.index.fieldOf(cls, name) && !this.index.getterOf(cls, name) && !this.index.constantOf(cls, name);
  }

  /** A receiver that holds data, never a transport: a data word, a router, a local library collection. */
  holdsData(receiver: Expr, fn: FnIR): boolean {
    const last = lastName(receiver);
    return isDataReceiver(last) || isServerReceiver(dottedText(receiver) ?? last) || this.holdsCollection(receiver, fn);
  }

  /**
   * A library collection (Map, Set, URLSearchParams): a local built with new, a parameter declared as one,
   * or a field declared or built as one (this.trackPublications: Map<string, TrackPublication>).
   */
  holdsCollection(receiver: Expr, fn: FnIR): boolean {
    const collection = (value: Expr | undefined, type: string | undefined): boolean => {
      const named = typeName(type);
      if (named !== undefined && COLLECTIONS.has(named)) return true;
      return value?.k === "new" && COLLECTIONS.has(typeName(value.type) ?? "");
    };
    if (receiver.k === "var" || receiver.k === "param") {
      const param = fn.params.find((item) => item.name === receiver.name);
      if (param) return collection(undefined, param.type);
      const assigns = fn.assigns.filter((assign) => assign.target === receiver.name);
      return assigns.length > 0 && assigns.every((assign) => collection(assign.value, undefined));
    }
    if (receiver.k !== "field") return false;
    const owner = isSelfExpr(receiver.obj, fn) ? this.index.classOf(fn) : undefined;
    const field = owner ? this.index.fieldOf(owner, receiver.name) : undefined;
    return field !== undefined && collection(field.field.value, field.field.type);
  }

  /** True when the function's settled summary is quiet and it is not in the component being iterated. */
  isQuiet(fn: FnIR): boolean {
    return this.quiet.has(fn.id) && this.componentOf.get(fn.id) !== this.current;
  }

  /** True when a call hands the callee a function (a lambda, a method, a function value): the callee may run it. */
  handsFunction(call: CallExpr, env: EvalEnv): boolean {
    return call.args.some((arg) => arg.value.k === "lambda" || ((arg.value.k === "var" || arg.value.k === "param" || arg.value.k === "field") && evaluate(arg.value, env).t === "fn"));
  }

  /** Lambdas written inline as arguments of a call that binds to nothing: they run where the call is. */
  callbacksOf(call: CallExpr, env: EvalEnv): Target[] {
    const out: Target[] = [];
    for (const arg of call.args) {
      if (arg.value.k !== "lambda") continue;
      const fn = this.index.fnById.get(arg.value.fn);
      if (!fn || fn.id === env.fn.id) continue;
      const value = evaluate(arg.value, env);
      out.push({ fn, rule: "callback", ...(value.t === "fn" && value.closure ? { closure: value.closure } : {}) });
    }
    return out;
  }

  /** What a library hands its callback: the promise's value for `p.then(cb)`, values the reader cannot see otherwise. */
  callbackArgs(call: CallExpr, env: EvalEnv, callback: FnIR): Value[] {
    const values: Value[] = callback.params.map(() => ({ t: "unknown", why: "callback argument" }));
    if (call.k === "call" && call.callee.k === "field" && call.callee.name === "then" && values.length) values[0] = evaluate(call.callee.obj, env);
    return values;
  }

  unreadAt(fn: FnIR, call: CallExpr, at: SourceRef, reason: UnreadReason, env: EvalEnv): UnreadSite {
    let prefix: string | undefined;
    for (const arg of call.args) {
      const value = evaluate(arg.value, env);
      if (value.t !== "str") continue;
      prefix = staticPrefix(value.v);
      if (prefix) break;
    }
    return {
      site: at,
      callee: exprTextOfCallee(call),
      impl: implOf(fn),
      reason,
      snippet: snippetOf(exprText(call)),
      language: this.facts.language,
      region: regionOf(prefix ?? "", at),
      ...(prefix ? { pathPrefix: prefix } : {}),
    };
  }

  run(): Map<string, Summary> {
    const selfLoop = new Set(this.graph.calls.filter((call) => "fn" in call.target && call.target.fn === call.caller).map((call) => call.caller));
    this.graph.sccs.forEach((component, at) => {
      this.current = at;
      const fns = component.map((id) => this.index.fnById.get(id)).filter((fn): fn is FnIR => fn !== undefined);
      for (const fn of fns) this.summaries.set(fn.id, { fn: fn.id, sends: [], complete: true, unread: [] });
      const single = fns.length === 1 && !selfLoop.has(fns[0]!.id);
      let stable = false;
      for (let round = 1; round <= MAX_ROUNDS; round += 1) {
        let changed = false;
        for (const fn of fns) {
          const result = this.body(fn, this.symbolicBindings(fn), 0, true);
          const summary: Summary = { fn: fn.id, sends: result.sends, ...(result.returns ? { returns: result.returns } : {}), complete: result.complete && !result.budget, unread: result.unread, ...(result.pending.length ? { pending: result.pending } : {}), ...(result.passThrough ? { passThrough: true } : {}) };
          if (summaryKey(summary) !== summaryKey(this.summaries.get(fn.id)!)) changed = true;
          this.summaries.set(fn.id, summary);
          if (result.sends.length === 0 && result.pending.length === 0 && result.complete && !result.budget) this.quiet.add(fn.id);
          else this.quiet.delete(fn.id);
        }
        if (!changed || single) {
          stable = true;
          break;
        }
      }
      if (!stable) {
        for (const fn of fns) {
          const summary = this.summaries.get(fn.id)!;
          this.summaries.set(fn.id, {
            ...summary,
            complete: false,
            unread: [
              ...summary.unread,
              { site: fn.at, callee: implOf(fn), impl: implOf(fn), reason: "budget", snippet: snippetOf(`${implOf(fn)}: summary did not settle in ${MAX_ROUNDS} rounds`), language: this.facts.language, region: `file:${fn.at.file}` },
            ],
          });
        }
      }
    });
    this.current = -1;
    return this.summaries;
  }
}

/**
 * The value a `built` source names in a library request object (sinks/types.ts): the verb its class names,
 * else the entry of `keys` or the verb of a `calls` method, whichever the builder set last.
 */
function builtValue(spec: Extract<ValueSource, { built: unknown }>["built"], entries: Readonly<Record<string, Value>>): Value {
  if (spec.types) {
    const type = own(entries, "$type");
    const text = type?.t === "str" && type.v.alts.length === 1 && type.v.alts[0]!.length === 1 && "lit" in type.v.alts[0]![0]! ? type.v.alts[0]![0]!.lit : undefined;
    const verb = text === undefined ? undefined : own(spec.types, text.split(".").pop() ?? text);
    if (verb !== undefined) return { t: "str", v: litStr(verb, "constant") };
  }
  const order = Object.keys(entries);
  let at = -1;
  let found: Value | undefined;
  for (const key of spec.keys ?? []) {
    const index = order.indexOf(key);
    if (index > at) {
      at = index;
      found = entries[key];
    }
  }
  for (const [name, verb] of Object.entries(spec.calls ?? {})) {
    const index = order.indexOf(name);
    if (index > at) {
      at = index;
      found = { t: "str", v: litStr(verb, "constant") };
    }
  }
  return found ?? absent();
}

/** The verb of a library request object, by the rule its sink row states (ValueSource ctorVerb). */
function ctorVerbOf(spec: Extract<ValueSource, { ctorVerb: unknown }>["ctorVerb"], target: Extract<Value, { t: "obj" }>, env: EvalEnv): Value {
  const given = own(target.entries, `$${spec.arg}`) ?? own(target.entries, spec.keyword);
  if (given !== undefined && !isAbsent(given)) return given;
  const override = spec.override === undefined ? undefined : own(target.entries, spec.override);
  if (override?.t === "fn") return applyFn(override, [], env) ?? { t: "unknown", why: `${spec.override} the reader cannot run` };
  if (override !== undefined && !isAbsent(override)) return { t: "unknown", why: `${spec.override} the reader cannot run` };
  const data = spec.data ? (own(target.entries, `$${spec.data.arg}`) ?? own(target.entries, spec.data.keyword)) : undefined;
  return { t: "str", v: litStr(data !== undefined && !isAbsent(data) ? spec.withData : spec.withoutData, "constant") };
}

function exprTextOfCallee(call: CallExpr): string {
  return call.k === "new" ? `new ${call.type}` : exprText(call.callee, 80);
}

/** True when the argument was not passed at all; a passed null is a value (isAbsent counts both). */
function notPassed(value: Value): boolean {
  return value.t === "unknown" && value.why === "absent";
}

/** The positional (number) or keyword (string) argument of a call, evaluated. */
/** True for a value that is the literal true and nothing else (a boolean literal evaluates to the text "true"). */
function isTrue(value: Value): boolean {
  return value.t === "str" && !value.v.open && value.v.alts.length === 1 && value.v.alts[0]!.length === 1 && "lit" in value.v.alts[0]![0]! && value.v.alts[0]![0]!.lit === "true";
}

function argOf(call: CallExpr, which: number | string, env: EvalEnv): Value {
  if (typeof which === "string") {
    const arg = call.args.find((item) => item.name === which && !item.spread);
    if (arg) return evaluate(arg.value, env);
    // Python f(**params) with params a dict the reader holds: the keyword is its entry.
    for (const item of call.args) {
      if (!item.spread || item.name !== "**") continue;
      const held = evaluate(item.value, env);
      const entry = held.t === "obj" ? own(held.entries, which) : undefined;
      if (entry !== undefined) return entry;
      if (held.t !== "obj" || held.open) return { t: "unknown", why: "spread argument" };
    }
    return absent();
  }
  let position = 0;
  for (const arg of call.args) {
    // A keyword spread (**params) fills no position.
    if (arg.spread && arg.name === "**") continue;
    if (arg.spread) return { t: "unknown", why: "spread argument" };
    if (arg.name !== undefined) continue;
    if (position === which) return evaluate(arg.value, env);
    position += 1;
  }
  return absent();
}

/**
 * The same request reached twice (through a cycle, or two calls of one helper) is one send, the shortest
 * via kept. Then sends at one site through one via chain become one send whose path holds every alternative.
 */
type BodyEvent = { line: number; order: number; seq?: number; call?: FnIR["calls"][number]; assign?: FnIR["assigns"][number] };
const EVENTS = new WeakMap<FnIR, readonly BodyEvent[]>();

/**
 * A function's calls and assignments in the order they run: the frontend's own order when it gave one, else
 * source order, on one line the calls first, so `const x = call()` binds x after the call is read. Built once
 * per function; a body is read many times, once per distinct set of arguments.
 */
function eventsOf(fn: FnIR): readonly BodyEvent[] {
  const known = EVENTS.get(fn);
  if (known) return known;
  const events: BodyEvent[] = [];
  fn.calls.forEach((call, order) => events.push({ line: call.at.line, order, ...(call.seq !== undefined ? { seq: call.seq } : {}), call }));
  fn.assigns.forEach((assign, order) => events.push({ line: assign.at.line, order: order + fn.calls.length, ...(assign.seq !== undefined ? { seq: assign.seq } : {}), assign }));
  const sequenced = events.every((event) => event.seq !== undefined);
  events.sort((a, b) => (sequenced ? a.seq! - b.seq! : a.line - b.line || Number(Boolean(a.assign)) - Number(Boolean(b.assign)) || a.order - b.order));
  EVENTS.set(fn, events);
  return events;
}

/**
 * Each pending site once, by where it is and why: a cycle in the call graph hands a function's pending sites
 * back to it, and repeated copies would keep its summary changing until the fixpoint cap (reason budget).
 */
function uniqueSites(sites: readonly UnreadSite[]): UnreadSite[] {
  const seen = new Set<string>();
  const out: UnreadSite[] = [];
  for (const site of sites) {
    const key = `${site.site.file}:${site.site.line}:${site.reason}:${site.callee}:${site.pathPrefix ?? ""}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(site);
  }
  return out;
}

function mergeSends(input: readonly SummarySend[]): SummarySend[] {
  const unique = new Map<string, SummarySend>();
  for (const send of input) {
    const key = requestKey(send);
    const prior = unique.get(key);
    if (!prior || send.via.length < prior.via.length) unique.set(key, send);
  }
  const sends = [...unique.values()];
  const out: SummarySend[] = [];
  const byKey = new Map<string, number>();
  for (const send of sends) {
    const key = [verbKey(send.verb), valueKey(send.query), valueKey(send.body), `${send.site.file}:${send.site.line}`, send.via.map((step) => `${step.at.line}:${step.rule}`).join(">"), guardKey(send.guard)].join("|");
    const at = byKey.get(key);
    if (at === undefined) {
      byKey.set(key, out.length);
      out.push(send);
      continue;
    }
    const prior = out[at]!;
    out[at] = { ...prior, path: makeStr([...prior.path.alts, ...send.path.alts], prior.path.open || send.path.open, weakestProvenance([prior.path.from, send.path.from]), prior.path.chain) };
  }
  return out;
}

/** A send of a summary with the arguments of one call put in for its parameters. */
function substituteSend(send: SummarySend, bind: (ref: ParamRef) => Value | undefined): SummarySend[] {
  // The guard first: a caller's literal that rules the branch out drops the send before anything is read.
  const guard: SendGuard[] = [];
  for (const one of send.guard ?? []) {
    const bound = substitute({ t: "param", ref: one.ref }, bind);
    const texts = literalTexts(bound);
    if (texts) {
      if (!guardHolds(texts, one.eq, one.negate)) return [];
      continue;
    }
    if (bound.t === "param") guard.push({ ...one, ref: bound.ref });
  }
  const path = toStr(substitute({ t: "str", v: send.path }, bind));
  const query = send.query ? substitute(send.query, bind) : undefined;
  const body = send.body ? substitute(send.body, bind) : undefined;
  const rest = { path, ...(query ? { query } : {}), ...(body ? { body } : {}), ...(send.operationId ? { operationId: send.operationId } : {}), site: send.site, via: send.via, ...(guard.length > 0 ? { guard } : {}) };
  if ("value" in send.verb) return [{ verb: send.verb, ...rest }];
  if ("table" in send.verb) {
    const key = substitute({ t: "param", ref: send.verb.key }, bind);
    const text = key.t === "str" && key.v.alts.length === 1 && key.v.alts[0]!.length === 1 && "lit" in key.v.alts[0]![0]! ? key.v.alts[0]![0]!.lit : undefined;
    const verb = text === undefined ? undefined : own(send.verb.table, text);
    return verb ? [{ verb: { value: verb, from: weakestProvenance(["constant", key.t === "str" ? key.v.from : "constant"]) }, ...rest }] : key.t === "param" ? [{ verb: { table: send.verb.table, key: key.ref }, ...rest }] : [];
  }
  const bound = substitute({ t: "param", ref: send.verb.param }, bind);
  const fallback = send.verb.default;
  const callerDecides = send.verb.callerDecides;
  const verbs = isAbsent(bound) && fallback ? [{ value: fallback, from: "constant" as Provenance }] : verbsOf(bound);
  return verbs.map((verb) => ({
    verb: "param" in verb ? { ...verb, ...(verb.default === undefined && fallback ? { default: fallback } : {}), ...(callerDecides ? { callerDecides } : {}) } : verb,
    ...rest,
  }));
}

/** Summaries of every function, bottom-up over the call graph's components. */
export function summarize(facts: ProgramFacts, graph: CallGraph, sinks: readonly SinkRow[]): Map<string, Summary> {
  const engine = new Engine(facts, graph, sinks);
  const audit = reuseAudit;
  if (audit?.again) {
    engine.audit = (kept, again, key) => {
      if (resultText(kept) !== resultText(again)) audit.differences.push(key);
    };
  }
  const summaries = engine.run();
  if (audit) {
    audit.bodies += engine.bodies;
    audit.reuses += engine.reuses;
  }
  return summaries;
}

/**
 * A count of the work summarize does, for the tests that prove a kept result is what reading the body again
 * gives. With `again`, every result that would be reused is read again instead (what the evaluator did before
 * it kept any), and a key whose two readings differ is listed in `differences`.
 */
export interface ReuseAudit {
  again: boolean;
  /** Bodies read for a call (not the one reading per function and round of the fixpoint). */
  bodies: number;
  /** Calls answered, or with `again` answerable, by a kept result. */
  reuses: number;
  differences: string[];
}

let reuseAudit: ReuseAudit | undefined;

/** Test seam: counts into `audit` until called with undefined. Nothing in the product calls it. */
export function auditReuse(audit: ReuseAudit | undefined): void {
  reuseAudit = audit;
}

/**
 * Everything a body result says, as text. Left out, as in the memo's keys: chains (never read), and the order
 * the keys of an object value or a closure were written in (two calls that pass the same keys in another order
 * share one memo key, and every reader of the keys sorts them).
 */
function resultText(result: BodyResult): string {
  const byName = (a: [string, unknown], b: [string, unknown]): number => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0);
  return JSON.stringify(result, (key, value: unknown) => {
    if (key === "chain") return undefined;
    if (value instanceof Map) return [...(value as Map<string, unknown>)].sort(byName);
    if ((key === "entries" || key === "fields" || key === "stored") && typeof value === "object" && value !== null && !Array.isArray(value)) return Object.fromEntries(Object.entries(value).sort(byName));
    return value;
  });
}

/** One cleaned template of a path alternative, with the parameters that fill its holes in order. */
interface Template {
  path: string;
  query: string[];
  prefixUnknown: boolean;
  holes: Array<ParamRef | undefined>;
  segments: Segment[];
}

/** `{protocol}//{host}/x`, an origin built from a URL's parts, read as a URL so cleanPath drops the host. */
function originAsUrl(text: string): string {
  return text.replace(/^\{[^}]*\}\/\//, "https://");
}

/**
 * A relative reference's "./" segments name the same path (RFC 3986 5.2.4): swagger-codegen and openapi-generator
 * C# write `localVarPath = "./account"`, which RestSharp resolves against the base URL as /account.
 */
function withoutDotSegments(text: string): string {
  return text.replace(/^\.\//, "/").replace(/\/(?:\.\/)+/g, "/");
}

function templateOf(alt: readonly Part[]): Template | undefined {
  const cleaned = cleanPath(unifyHoles(withoutDotSegments(originAsUrl(renderAlt(alt)))));
  if (!cleaned) return undefined;
  const holeParts = alt.filter((part): part is { hole: string; param?: ParamRef } => "hole" in part);
  const used = new Set<number>();
  const paramFor = (name: string): ParamRef | undefined => {
    for (let at = 0; at < holeParts.length; at += 1) {
      const part = holeParts[at]!;
      if (used.has(at) || (part.hole.replace(/[^A-Za-z0-9_]/g, "") || "param") !== name) continue;
      used.add(at);
      return part.param;
    }
    return undefined;
  };
  // The host hole cleanPath strips (`{baseUrl}/x`) is consumed first so it never fills a path hole.
  const leading = /^(\{[^}]+\})+\//.exec(renderAlt(alt));
  if (leading) for (const match of leading[0].matchAll(/\{([^}]*)\}/g)) paramFor(match[1] ?? "");
  const holes: Array<ParamRef | undefined> = [];
  const segments: Segment[] = cleaned.path
    .split("/")
    .filter(Boolean)
    .map((piece): Segment => {
      const whole = /^\{([^}]*)\}$/.exec(piece);
      if (!whole) return { lit: piece };
      const param = paramFor(whole[1] ?? "");
      holes.push(param);
      return param ? { hole: whole[1] ?? "", param } : { hole: whole[1] ?? "" };
    });
  const first = alt[0];
  return { path: cleaned.path, query: cleaned.query, prefixUnknown: first !== undefined && !("lit" in first), holes, segments };
}

function keysOf(value: Value | undefined): { keys: string[]; open: boolean } {
  if (value === undefined) return { keys: [], open: false };
  if (value.t === "obj") return { keys: Object.keys(value.entries).sort(), open: value.open };
  return { keys: [], open: true };
}

/**
 * The request facts (one per path alternative with no unknown part) or the unread site one send of a
 * function gives. Exported so the client graph can tie its methods to the same fact ids.
 */
export function emitSend(facts: ProgramFacts, fn: FnIR, input: SummarySend): { requests: RequestFact[]; unread?: UnreadSite; passThrough: boolean } {
  const cut = cutQueries(input.path);
  const send = cut === input.path ? input : { ...input, path: cut };
  const impl = implOf(fn);
  const sink = send.via[send.via.length - 1];
  const callee = sink?.symbol ?? impl;
  const unreadSite = (reason: UnreadReason): UnreadSite => {
    const prefix = staticPrefix(send.path);
    return {
      site: send.site,
      callee,
      impl,
      reason,
      snippet: snippetOf(`${callee}(${send.path.alts[0] ? renderAlt(send.path.alts[0]) : "?"})`),
      language: facts.language,
      region: regionOf(prefix ?? "", send.site),
      ...(prefix ? { pathPrefix: prefix } : {}),
    };
  };
  const knownAlts = send.path.alts.filter(isKnownAlt);
  // The caller's URL, possibly rewritten by a hook the reader cannot see (req = await hook(req)): a pass-through.
  if (knownAlts.length > 0 && knownAlts.every(isBareParamAlt)) return { requests: [], passThrough: true };
  let verb: HttpVerb;
  let verbFrom: Provenance;
  if ("value" in send.verb) {
    verb = send.verb.value;
    verbFrom = send.verb.from;
  } else if ("param" in send.verb && send.verb.default && !send.verb.callerDecides) {
    verb = send.verb.default;
    verbFrom = "constant";
  } else {
    // The verb and the path are both the caller's (`fetch(base + "/" + path, { method })`): a pass-through.
    if (knownAlts.length > 0 && knownAlts.every((alt) => isBareParamAlt(alt) || callerSegment(alt))) return { requests: [], passThrough: true };
    return { requests: [], unread: unreadSite("verb-unknown"), passThrough: false };
  }
  const templates: Template[] = [];
  for (const alt of knownAlts) {
    if (isBareParamAlt(alt)) continue;
    const template = templateOf(alt);
    if (template) templates.push(template);
  }
  if (!templates.length) {
    const budget = send.path.alts.some((alt) => alt.some((part) => "unknown" in part && part.unknown === BUDGET));
    return { requests: [], unread: unreadSite(budget ? "budget" : "dynamic-path"), passThrough: false };
  }
  // `{baseUrl}/x` next to the literal default base `https://api.example.com/v1/x`: the override is not a second request.
  const known = templates.filter((template) => !template.prefixUnknown);
  const kept = templates.filter((template) => !template.prefixUnknown || !known.some((other) => other.path.endsWith(template.path)));
  const query = keysOf(send.query);
  const body = keysOf(send.body);
  const paramsFrom = [send.query, send.body].map((value) => (value?.t === "obj" ? provenanceOf(value) : undefined)).filter((item): item is Provenance => item !== undefined);
  const requests = kept.map((template): RequestFact => {
    const shape = routeShape(verb, template.path);
    const bodyRef = send.body?.t === "param" ? send.body.ref : send.body?.t === "obj" ? ("inline" as const) : undefined;
    const queryRef = send.query?.t === "param" ? send.query.ref : undefined;
    const binding = template.holes.some(Boolean) || bodyRef !== undefined || queryRef !== undefined ? { binding: { holes: template.holes, ...(bodyRef ? { body: bodyRef } : {}), ...(queryRef ? { query: queryRef } : {}) } } : {};
    const operationId = send.operationId && send.operationId.alts.length === 1 ? send.operationId.alts[0]!.map((part) => ("lit" in part ? part.lit : "")).join("") : undefined;
    return {
      id: requestId({ site: send.site, verb, shape, impl }),
      verb,
      pathTemplate: template.path,
      shape,
      segments: template.segments,
      prefixUnknown: template.prefixUnknown,
      ...(operationId ? { operationId } : {}),
      query: [...new Set([...template.query, ...query.keys])].sort(),
      body: body.keys,
      paramsOpen: query.open || body.open,
      ...binding,
      impl,
      site: send.site,
      via: send.via.length ? send.via : [{ at: send.site, rule: "evaluator" }],
      provenance: {
        verb: verbFrom,
        path: send.path.from,
        ...(operationId && send.operationId ? { operationId: send.operationId.from } : {}),
        ...(paramsFrom.length ? { params: weakestProvenance(paramsFrom) } : {}),
      },
      alternatives: send.path.alts.length,
      language: facts.language,
      region: regionOf(template.path, send.site),
    };
  });
  return { requests, passThrough: false };
}

/**
 * Facts are emitted at public methods and at functions nothing calls; pass-through wrappers are dropped.
 * One fact per (site, verb, shape): when two emitting functions reach the same request (a public method
 * that calls another public method), the one nearest the sink keeps it.
 */
export function sendsOf(facts: ProgramFacts, summaries: ReadonlyMap<string, Summary>, graph: CallGraph): EvaluatorOutput {
  const called = new Set<string>();
  for (const call of graph.calls) if ("fn" in call.target && call.target.fn !== call.caller) called.add(call.target.fn);
  const candidates: RequestFact[] = [];
  const unread: UnreadSite[] = [];
  const unreadKeys = new Set<string>();
  const passThrough: SourceRef[] = [];
  const addUnread = (site: UnreadSite): void => {
    const key = `${site.site.file}:${site.site.line}:${site.impl}:${site.reason}`;
    if (unreadKeys.has(key)) return;
    unreadKeys.add(key);
    unread.push(site);
  };
  for (const fn of facts.fns) {
    const summary = summaries.get(fn.id);
    if (!summary) continue;
    for (const site of summary.unread) addUnread(site);
    if (fn.visibility !== "public" && called.has(fn.id)) continue;
    let wrapper = false;
    for (const send of summary.sends) {
      const out = emitSend(facts, fn, send);
      if (out.passThrough) wrapper = true;
      if (out.unread) addUnread(out.unread);
      for (const fact of out.requests) candidates.push(fact);
    }
    if ((wrapper || summary.passThrough) && fn.visibility === "public") passThrough.push(fn.at);
  }
  // Two public methods that reach one request: the outer one goes through the inner one (its via names the
  // inner impl), and only the inner one, nearest the sink, keeps the fact. Two sibling methods that send the
  // same request through a shared helper (retrieve and retrieveCurrent both GET /v1/account) each keep theirs.
  const groups = new Map<string, RequestFact[]>();
  for (const fact of candidates) {
    const key = `${fact.site.file}:${fact.site.line}|${fact.shape}`;
    const group = groups.get(key);
    if (group) group.push(fact);
    else groups.set(key, [fact]);
  }
  const ids = new Set<string>();
  const requests: RequestFact[] = [];
  for (const fact of candidates) {
    const group = groups.get(`${fact.site.file}:${fact.site.line}|${fact.shape}`)!;
    const outer = group.some((other) => other !== fact && other.impl !== fact.impl && fact.via.some((step) => step.symbol === other.impl));
    if (outer || ids.has(fact.id)) continue;
    ids.add(fact.id);
    requests.push(fact);
  }
  return { producer: "evaluator", requests, unread, passThrough };
}
