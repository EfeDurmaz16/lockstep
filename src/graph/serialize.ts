import { createHash, hash as hashOnce } from "node:crypto";
import { bodyEncodingForContentType, type ApiIR } from "../ir.js";
import type { OperationKey } from "../match/key.js";
import type { Dialect, Digest } from "../source/document.js";
import { isRecord, type JsonObject } from "../source/json.js";
import { decodePointerPart, pointerChild, pointerParent, type JsonPointer } from "../source/pointers.js";
import { DIAGNOSTIC_CODES, type Diagnostic } from "./diagnostics.js";
import { graphFromLegacyIr, legacyFileMeta } from "./from-legacy.js";
import { CanonicalHasher, digestOfTriples, graphDigest, graphRecordTriples, nodeDigest } from "./hash.js";
import { sentMedia } from "./resolve.js";
import { mediaKindOf } from "./responses.js";
import { defaultParamStyle } from "./lower.js";
import { breadcrumbName, componentOwner, sameAsGroups, structuralDigest } from "./schema.js";
import { retryFacts } from "./semantics/retry.js";
import {
  GRAPH_FORMAT,
  type ApiGraph,
  type AuthModel,
  type AuthRequirementUse,
  type Doc,
  type ErrorTypeDecl,
  type ErrorTypeId,
  type EventCatalog,
  type NameHint,
  type OperationNode,
  type ParamDecl,
  type ResponseDecl,
  type ResponseId,
  type TypeDecl,
  type TypeId,
} from "./types.js";

/**
 * The graph file: one JSON record per line, so no step holds a string larger
 * than one record.
 *
 *   line 1   {"format":"lockstep.graph/2","api":...,"source":...}
 *   records  {"k":"type","v":TypeDecl}       in the graph's type order
 *            {"k":"response","v":ResponseDecl}
 *            {"k":"errorType","v":ErrorTypeDecl}
 *            {"k":"op","v":OperationNode}     in document order
 *            {"k":"auth","v":AuthModel}       one
 *            {"k":"events","v":EventCatalog}  one
 *            {"k":"diag","v":Diagnostic}      in the graph's order
 *   last     {"k":"end","digest":"sha256:...","records":n,"lines":"sha256:..."}
 *
 * `digest` is graphDigest, the semantic digest. `lines` is sha256 over every
 * byte before the end line, so a file whose header or diagnostics were edited
 * is refused too, though neither is in graphDigest.
 *
 * A record holds every fact of its node, spelled compactly. Keys keep their
 * names; what the reader can work out again is left out, and the reader puts it
 * back with the same rule the writer checked it against:
 *
 * - Derived fields. A decl's `structural` is structuralDigest of its shape and
 *   `sameAs` is the grouping finish() applies; a media `kind` is mediaKindOf of
 *   its media type; an operation's retry facts are retryFacts of its route,
 *   parameters and responses; `successDescription` is its success response's
 *   description; an inherited `auth` is the API's default.
 * - Pointers. A pointer or origin is left out when it is the one the record's
 *   own pointer predicts (a component's pointer from its id, an inline decl's
 *   from its parent decl and breadcrumb step, a field's from its parent and wire
 *   name, a use's origin from the field, parameter or media that holds it).
 *   Otherwise it is written relative to that prediction: "2/allOf/1" drops two
 *   reference tokens and appends the rest. A value that starts with "#" is a
 *   whole pointer; one that starts with "=" is a string that is not a pointer.
 * - Names a breadcrumb predicts. A TypeRef to the inline decl at the use's own
 *   site leaves out its id; an inline decl's hint (role, words, owner) follows
 *   from its parent; a field's doc is the description of the decl it names.
 * - Defaults. `nullable`, `required` and `empty` false, `access` readWrite,
 *   enum `open` false, object `extra` open, `operationId.authored` true, empty
 *   arrays, default parameter styles.
 *
 * A prediction is used only where it equals the value, so nothing depends on
 * the rules being complete: a value the rules miss is written. A key the node
 * does not have but a rule would restore is listed under "-". A Map is written
 * as an object of its entries sorted by key and a Set as an array sorted by each
 * value's canonical digest, so a graph is written the same way every time.
 *
 * The compact spelling replaced the plain one before any kit held a graph file,
 * so the reader accepts this spelling only and migrates nothing but a v1 ir.json.
 */

export const GRAPH_FILE = "graph.ndjson";

/** Receives the file a line at a time. Each line ends with "\n". */
export interface GraphSink {
  write(line: string): void;
}

type RecordKind = "type" | "response" | "errorType" | "op" | "auth" | "events" | "diag";

/** Maps and Sets in a fixed order; everything else as JSON.stringify writes it. */
function replacer(_key: string, value: unknown): unknown {
  if (value instanceof Map) {
    return Object.fromEntries([...value].map(([key, item]) => [String(key), item] as const).sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0)));
  }
  if (value instanceof Set) {
    return [...value]
      .map((item) => ({ item, key: new CanonicalHasher().update(item).digest() }))
      .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
      .map((entry) => entry.item);
  }
  return value;
}

function lineJson(value: unknown): string {
  return JSON.stringify(value, replacer);
}

function recordLine(kind: RecordKind, value: unknown): string {
  return `{"k":${JSON.stringify(kind)},"v":${lineJson(value)}}`;
}

/* ------------------------------------------------------------------------
 * Pointers next to a prediction
 * --------------------------------------------------------------------- */

/** The escaped reference tokens: "#" has none, "#/a/b" has "a" and "b". Undefined for anything else. */
function tokensOf(pointer: string): string[] | undefined {
  if (pointer === "#") return [];
  return pointer.startsWith("#/") ? pointer.slice(2).split("/") : undefined;
}

function pointerFrom(tokens: readonly string[]): JsonPointer {
  return (tokens.length ? `#/${tokens.join("/")}` : "#") as JsonPointer;
}

/** `actual` spelled next to the pointer the reader will predict: relative when that is shorter, else whole. */
function writePointer(expected: unknown, actual: unknown): unknown {
  if (typeof actual !== "string") return actual;
  if (!actual.startsWith("#")) return `=${actual}`;
  const base = typeof expected === "string" ? tokensOf(expected) : undefined;
  const target = tokensOf(actual);
  if (!base || !target) return actual;
  let common = 0;
  while (common < base.length && common < target.length && base[common] === target[common]) common += 1;
  let relative = String(base.length - common);
  for (const token of target.slice(common)) relative += `/${token}`;
  return relative.length < actual.length ? relative : actual;
}

/** The inverse of writePointer. */
function readPointer(expected: unknown, written: unknown): unknown {
  if (typeof written !== "string" || written.startsWith("#")) return written;
  if (written.startsWith("=")) return written.slice(1);
  const match = /^(\d+)(\/[\s\S]*)?$/.exec(written);
  const base = typeof expected === "string" ? tokensOf(expected) : undefined;
  if (!match || !base || Number(match[1]) > base.length) throw new Error(`${GRAPH_FILE} has a relative pointer ${JSON.stringify(written)} with no pointer to read it against`);
  const rest = match[2] ? match[2].slice(1).split("/") : [];
  return pointerFrom([...base.slice(0, base.length - Number(match[1])), ...rest]);
}

/* ------------------------------------------------------------------------
 * Slots: one rule per key, shared by the writer and the reader
 * --------------------------------------------------------------------- */

type Compact = Record<string, unknown>;
type NodeValues = Record<string, unknown>;

/** Keys the node does not have although a rule would restore them. */
const ABSENT = "-";
/** The node's key order, written only when restored keys would not fall back into their places. */
const ORDER = "~";

/**
 * One key of a node. `expect` is what the reader restores when the key is left
 * out; it may read only keys that come earlier in the slot list, because the
 * reader fills `node` in that order. `write` and `read` respell a written value.
 */
interface Slot<C> {
  readonly key: string;
  readonly expect?: (node: NodeValues, ctx: C) => unknown;
  readonly write?: (value: unknown, expected: unknown, node: NodeValues, ctx: C) => unknown;
  readonly read?: (written: unknown, expected: unknown, node: NodeValues, ctx: C) => unknown;
}

interface Shape<C> {
  /** In dependency order. */
  readonly slots: readonly Slot<C>[];
  /** The key order of the node as the lowerer builds it; restored keys are placed by it. */
  readonly order: readonly string[];
}

/** Equal as the file would write them: arrays item by item, objects key by key in their own order. */
function sameJsonValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  if (a instanceof Map || a instanceof Set || b instanceof Map || b instanceof Set) return lineJson(a) === lineJson(b);
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    return a.every((item, index) => sameJsonValue(item, b[index]));
  }
  const left = Object.keys(a).filter((key) => (a as NodeValues)[key] !== undefined);
  const right = Object.keys(b).filter((key) => (b as NodeValues)[key] !== undefined);
  return left.length === right.length && left.every((key, index) => key === right[index] && sameJsonValue((a as NodeValues)[key], (b as NodeValues)[key]));
}

function cloneJson<T>(value: T): T {
  return value !== null && typeof value === "object" ? structuredClone(value) : value;
}

/** A rule table's slots by key, the slots that can restore a key, and its node order by rank, built once per table. */
interface CompiledShape {
  readonly slots: ReadonlyMap<string, Slot<never>>;
  readonly restoring: readonly Slot<never>[];
  readonly rank: ReadonlyMap<string, number>;
}

const COMPILED = new WeakMap<object, CompiledShape>();

function compiledShape(shape: Shape<never>): CompiledShape {
  let found = COMPILED.get(shape);
  if (!found) {
    found = {
      slots: new Map(shape.slots.map((slot) => [slot.key, slot] as const)),
      restoring: shape.slots.filter((slot) => slot.expect !== undefined),
      rank: new Map(shape.order.map((key, index) => [key, index] as const)),
    };
    COMPILED.set(shape, found);
  }
  return found;
}

/** The compact record of `node`: written keys in the node's own order, then the absent list. */
function packNode<C>(value: object, shape: Shape<C>, ctx: C): Compact {
  const node = value as NodeValues;
  if (Object.hasOwn(node, ABSENT) || Object.hasOwn(node, ORDER)) {
    throw new Error(`graph node has a key ${JSON.stringify(Object.hasOwn(node, ABSENT) ? ABSENT : ORDER)}, which the graph file reserves`);
  }
  const compiled = compiledShape(shape as Shape<never>);
  const slots = compiled.slots as ReadonlyMap<string, Slot<C>>;
  const out: Compact = {};
  // The node's keys that hold a value, and whether every one of them was written.
  const keys: string[] = [];
  let leftOut = false;
  for (const key of Object.keys(node)) {
    const item = node[key];
    if (item === undefined) continue;
    keys.push(key);
    const slot = slots.get(key);
    const expected = slot?.expect?.(node, ctx);
    if (expected !== undefined && sameJsonValue(item, expected)) {
      leftOut = true;
      continue;
    }
    out[key] = slot?.write ? slot.write(item, expected, node, ctx) : item;
  }
  const absent: string[] = [];
  for (const slot of compiled.restoring as readonly Slot<C>[]) {
    if (node[slot.key] === undefined && slot.expect!(node, ctx) !== undefined) absent.push(slot.key);
  }
  // Only a key that was left out can come back in another place, so a node written whole needs no order check.
  const written = leftOut ? Object.keys(out) : undefined;
  if (absent.length) out[ABSENT] = absent;
  if (written) {
    const placed = placedOrder(written, (key) => node[key] !== undefined, shape.order, compiled.rank);
    if (placed.length !== keys.length || placed.some((key, index) => key !== keys[index])) out[ORDER] = keys;
  }
  return out;
}

/** One key of a compact record, as the node had it. */
function slotValue<C>(compact: Compact, slot: Slot<C>, node: NodeValues, ctx: C): unknown {
  const expected = slot.expect?.(node, ctx);
  if (Object.hasOwn(compact, slot.key)) return slot.read ? slot.read(compact[slot.key], expected, node, ctx) : compact[slot.key];
  if (Array.isArray(compact[ABSENT]) && (compact[ABSENT] as unknown[]).includes(slot.key)) return undefined;
  return cloneJson(expected);
}

/** The node a compact record stands for, keys in the order the node had them. */
function unpackNode<C>(value: unknown, shape: Shape<C>, ctx: C): NodeValues {
  if (!isRecord(value)) throw new Error(`${GRAPH_FILE} has a record part that is not an object`);
  const compact = value as Compact;
  const node: NodeValues = {};
  const known = new Set<string>();
  for (const slot of shape.slots) {
    known.add(slot.key);
    const item = slotValue(compact, slot, node, ctx);
    if (item !== undefined) node[slot.key] = item;
  }
  for (const key of Object.keys(compact)) if (key !== ABSENT && key !== ORDER && !known.has(key)) node[key] = compact[key];
  const keys = Array.isArray(compact[ORDER])
    ? (compact[ORDER] as unknown[]).map(String)
    : placedOrder(Object.keys(compact).filter((key) => key !== ABSENT), (key) => node[key] !== undefined, shape.order, compiledShape(shape as Shape<never>).rank);
  const out: NodeValues = {};
  for (const key of keys) if (node[key] !== undefined) out[key] = node[key];
  for (const key of Object.keys(node)) if (!(key in out)) out[key] = node[key];
  return out;
}

/**
 * The key order the reader gives a node: written keys keep the order they were
 * written in; a restored key goes in front of the first written key the node
 * order puts after it, and the rest go last.
 */
function placedOrder(written: readonly string[], present: (key: string) => boolean, order: readonly string[], rank: ReadonlyMap<string, number>): string[] {
  const writtenSet = new Set(written);
  const pending = order.filter((key) => !writtenSet.has(key) && present(key));
  const out: string[] = [];
  let next = 0;
  for (const key of written) {
    const at = rank.get(key);
    if (at !== undefined) {
      while (next < pending.length && rank.get(pending[next]!)! < at) out.push(pending[next++]!);
    }
    if (present(key)) out.push(key);
  }
  while (next < pending.length) out.push(pending[next++]!);
  return out;
}

/** A slot holding a nested node read with `shape`, its context made from the holder. */
function nestedSlot<C, D>(key: string, shape: (node: NodeValues, ctx: C) => { shape: Shape<D>; ctx: D }, options: { always?: boolean } = {}): Slot<C> {
  return {
    key,
    // A nested node every holder has is left out when its rules restore all of it.
    ...(options.always
      ? {
          expect: (node: NodeValues, ctx: C) => {
            const inner = shape(node, ctx);
            return unpackNode({}, inner.shape, inner.ctx);
          },
        }
      : {}),
    write: (value, _expected, node, ctx) => {
      if (!isRecord(value)) return value;
      const inner = shape(node, ctx);
      return packNode(value, inner.shape, inner.ctx);
    },
    read: (written, _expected, node, ctx) => {
      if (!isRecord(written)) return written;
      const inner = shape(node, ctx);
      return unpackNode(written, inner.shape, inner.ctx);
    },
  };
}

/** A slot holding an array whose items are read with `shape`, each with the item before it. Absent means empty. */
function listSlot<C, D>(key: string, shape: (node: NodeValues, ctx: C, index: number, previous: NodeValues | undefined) => { shape: Shape<D>; ctx: D }): Slot<C> {
  return {
    key,
    expect: () => [],
    write: (value, _expected, node, ctx) => {
      if (!Array.isArray(value)) return value;
      return value.map((item: unknown, index) => {
        if (!isRecord(item)) return item;
        const inner = shape(node, ctx, index, index ? (value[index - 1] as NodeValues) : undefined);
        return packNode(item, inner.shape, inner.ctx);
      });
    },
    read: (written, _expected, node, ctx) => {
      if (!Array.isArray(written)) return written;
      const out: unknown[] = [];
      written.forEach((item: unknown, index) => {
        if (!isRecord(item)) {
          out.push(item);
          return;
        }
        const inner = shape(node, ctx, index, index ? (out[index - 1] as NodeValues) : undefined);
        out.push(unpackNode(item, inner.shape, inner.ctx));
      });
      return out;
    },
  };
}

/** A pointer slot predicted from the keys before it. */
function pointerSlot<C>(key: string, expect: (node: NodeValues, ctx: C) => string | undefined): Slot<C> {
  return { key, expect, write: (value, expected) => writePointer(expected, value), read: (written, expected) => readPointer(expected, written) };
}

/** A slot whose value is `fallback` unless written. */
function defaultSlot<C>(key: string, fallback: unknown): Slot<C> {
  return { key, expect: () => fallback };
}

/** A string value, or undefined for anything else. */
function stringValue(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

/* ------------------------------------------------------------------------
 * What the rules may ask of the rest of the file
 * --------------------------------------------------------------------- */

interface FileView {
  readonly dialect: Dialect;
  hasType(id: string): boolean;
  typePointer(id: string): string | undefined;
  typeHint(id: string): NameHint | undefined;
  typeDoc(id: string): Doc | undefined;
  response(id: string): ResponseDecl | undefined;
  readonly authDefault: readonly AuthRequirementUse[];
  /** The sameAs a decl is checked against. The reader answers DEFERRED and sets it once every decl is read. */
  sameAs(id: string): string | typeof DEFERRED | undefined;
  /** The media type an operation sends its body as, by the operation's owner token (its key, in the common case). */
  bodyMedia(token: string): string | undefined;
  /** structuralDigest of a decl's shape and nullability; the writer asks twice per decl and remembers the answer. */
  structuralOf(node: NodeValues): string;
}

function declStructural(node: NodeValues): string {
  return structuralDigest({ shape: node.shape as TypeDecl["shape"], nullable: node.nullable === true });
}

const DEFERRED = Symbol("sameAs after every decl");

/** The inverse of breadcrumbName. */
function unbreadcrumb(name: string): string {
  return name.includes("~") ? name.replace(/~2/g, ".").replace(/~1/g, "/").replace(/~0/g, "~") : name;
}

function schemaBase(dialect: Dialect): string[] {
  return dialect === "swagger2" ? ["definitions"] : ["components", "schemas"];
}

/** The pointer an owner token names: a component, a component response or parameter, an event, or "METHOD path". */
function ownerPointer(token: string, dialect: Dialect): string | undefined {
  const named = /^([crpe]):([\s\S]*)$/.exec(token);
  if (named) {
    const name = unbreadcrumb(named[2]!);
    if (named[1] === "c") return pointerChild("#", ...schemaBase(dialect), name);
    if (named[1] === "r") return pointerChild("#", ...(dialect === "swagger2" ? ["responses"] : ["components", "responses"]), name);
    if (named[1] === "p") return pointerChild("#", ...(dialect === "swagger2" ? ["parameters"] : ["components", "parameters"]), name);
    return pointerChild("#", "webhooks", name);
  }
  const space = token.indexOf(" ");
  if (space <= 0) return undefined;
  return pointerChild("#", "paths", token.slice(space + 1), token.slice(0, space).toLowerCase());
}

/** The id a decl's site hands its child at `step`. */
function childId(parent: unknown, step: string): string | undefined {
  if (typeof parent !== "string") return undefined;
  if (parent.startsWith("i:")) return `${parent}/${step}`;
  return parent.startsWith("c:") ? `i:${componentOwner(parent.slice(2))}/${step}` : undefined;
}

/** An inline id split into the decl above it (when there is one), the owner token otherwise, and its last step. */
function typeParent(id: string, view: FileView): { parent?: string; token?: string; step: string } | undefined {
  if (!id.startsWith("i:")) return undefined;
  const cut = id.lastIndexOf("/");
  if (cut <= 2) return undefined;
  const above = id.slice(0, cut);
  const step = id.slice(cut + 1);
  if (view.hasType(above)) return { parent: above, step };
  if (above.startsWith("i:c:")) {
    const component = `c:${unbreadcrumb(above.slice(4))}`;
    if (view.hasType(component)) return { parent: component, step };
  }
  return { token: above.slice(2), step };
}

const MEDIA_JSON = "application/json";

/** The reference tokens one breadcrumb step adds to its parent's pointer; `body` is the media an unmarked body step stands for. */
function stepTokens(step: string, body = MEDIA_JSON): string[] {
  let match: RegExpExecArray | null;
  if ((match = /^p\.([\s\S]*)$/.exec(step))) return ["properties", unbreadcrumb(match[1]!)];
  if (step === "items") return ["items"];
  if (step === "values") return ["additionalProperties"];
  if ((match = /^(prefix|oneOf|anyOf|allOf)\.(\d+)$/.exec(step))) return [match[1] === "prefix" ? "prefixItems" : match[1]!, match[2]!];
  if ((match = /^body(?:@([\s\S]*))?$/.exec(step))) return ["requestBody", "content", match[1] === undefined ? body : unbreadcrumb(match[1]), "schema"];
  if ((match = /^res\.([^@]+)(?:@([\s\S]*))?$/.exec(step))) return ["responses", match[1]!, "content", match[2] === undefined ? MEDIA_JSON : unbreadcrumb(match[2]), "schema"];
  if ((match = /^res(?:@([\s\S]*))?$/.exec(step))) return ["content", match[1] === undefined ? MEDIA_JSON : unbreadcrumb(match[1]), "schema"];
  if (/^param\./.test(step)) return ["parameters", "0", "schema"];
  if ((match = /^header\.([\s\S]*)$/.exec(step))) {
    const parts = match[1]!.split(".");
    return parts.length === 2 ? ["responses", parts[0]!, "headers", unbreadcrumb(parts[1]!), "schema"] : ["headers", unbreadcrumb(match[1]!), "schema"];
  }
  return [];
}

/** A decl's pointer as its id predicts it. */
function predictTypePointer(id: unknown, view: FileView): string | undefined {
  if (typeof id !== "string") return undefined;
  if (id.startsWith("c:")) return pointerChild("#", ...schemaBase(view.dialect), id.slice(2));
  const place = typeParent(id, view);
  if (!place) return undefined;
  if (place.parent !== undefined) {
    const base = view.typePointer(place.parent);
    return base === undefined ? undefined : pointerChild(base, ...stepTokens(place.step));
  }
  const base = ownerPointer(place.token!, view.dialect);
  return base === undefined ? undefined : pointerChild(base, ...stepTokens(place.step, view.bodyMedia(place.token!)));
}

/** The role a response status label gives the shapes under it. */
function labelRole(label: string): NameHint["role"] {
  if (/^\d+$/.test(label)) return Number(label) >= 400 ? "error" : "response";
  return label === "4XX" || label === "5XX" || label === "default" ? "error" : "response";
}

/** A decl's name hint as its id predicts it. */
function expectedHint(id: unknown, origin: unknown, view: FileView): NameHint | undefined {
  if (typeof id !== "string") return undefined;
  if (origin === "component" && id.startsWith("c:")) return { authored: id.slice(2), role: "component", words: [id.slice(2)] };
  const place = typeParent(id, view);
  if (!place) return undefined;
  const property = /^p\.([\s\S]*)$/.exec(place.step);
  if (place.parent !== undefined) {
    const above = view.typeHint(place.parent);
    if (!above) return undefined;
    return {
      role: above.role,
      words: property ? [...above.words, unbreadcrumb(property[1]!)] : [...above.words],
      ...(above.owner !== undefined ? { owner: above.owner } : {}),
    };
  }
  const token = place.token!;
  const named = /^([crpe]):([\s\S]*)$/.exec(token);
  const owner = named ? {} : { owner: token as OperationKey };
  let match: RegExpExecArray | null;
  if (named?.[1] === "c") return { role: "component", words: [unbreadcrumb(named[2]!)] };
  if (/^body(?:@|$)/.test(place.step)) return { role: "request", words: [], ...owner };
  if ((match = /^res\.([^@]+)/.exec(place.step))) return { role: labelRole(match[1]!), words: [], ...owner };
  if (/^res(?:@|$)/.test(place.step)) return { role: "response", words: [], ...owner };
  if ((match = /^param\.[^.]*\.([\s\S]*)$/.exec(place.step))) return { role: "param", words: [unbreadcrumb(match[1]!)], ...owner };
  if ((match = /^header\.([\s\S]*)$/.exec(place.step))) {
    const parts = match[1]!.split(".");
    return parts.length === 2 ? { role: labelRole(parts[0]!), words: [unbreadcrumb(parts[1]!)], ...owner } : { role: "response", words: [unbreadcrumb(match[1]!)], ...owner };
  }
  if (place.step === "event" && named?.[1] === "e") return { role: "event", words: [unbreadcrumb(named[2]!)] };
  return undefined;
}

/* ------------------------------------------------------------------------
 * Node rules
 * --------------------------------------------------------------------- */

/** Where a use sits: the origin and, for a TypeRef, the id its site predicts. */
interface UseSite {
  readonly origin?: string;
  readonly id?: string;
}

const SCALAR_USE: Shape<UseSite> = {
  slots: [
    { key: "scalar" },
    defaultSlot("nullable", false),
    pointerSlot("origin", (_node, site) => site.origin),
  ],
  order: ["scalar", "nullable", "origin", "default", "examples"],
};

const TYPE_REF: Shape<UseSite> = {
  slots: [
    { key: "id", expect: (_node, site) => site.id },
    defaultSlot("nullable", false),
    pointerSlot("origin", (_node, site) => site.origin),
  ],
  order: ["id", "nullable", "origin"],
};

/** A use: a TypeRef has no "scalar" key, a ScalarUse always has one; anything else is kept whole under "=". */
function writeUse(use: unknown, site: UseSite): unknown {
  if (!isRecord(use)) return use;
  if ("scalar" in use) return packNode(use, SCALAR_USE, site);
  if ("id" in use && !("=" in use)) return packNode(use, TYPE_REF, site);
  return { "=": use };
}

function readUse(written: unknown, site: UseSite): unknown {
  if (!isRecord(written)) return written;
  if ("=" in written) return written["="];
  if ("scalar" in written) return unpackNode(written, SCALAR_USE, site);
  const ref = unpackNode(written, TYPE_REF, site);
  if (typeof ref.id !== "string") throw new Error(`${GRAPH_FILE} has a type reference with no id`);
  return ref;
}

/** A use every holder has: left out when it is the TypeRef its site predicts. */
function useSlot<C>(key: string, site: (node: NodeValues, ctx: C) => UseSite, options: { always?: boolean } = {}): Slot<C> {
  return {
    key,
    ...(options.always
      ? {
          expect: (node: NodeValues, ctx: C) => {
            const at = site(node, ctx);
            return at.id === undefined || at.origin === undefined ? undefined : { id: at.id, nullable: false, origin: at.origin };
          },
        }
      : {}),
    write: (value, _expected, node, ctx) => writeUse(value, site(node, ctx)),
    read: (written, _expected, node, ctx) => readUse(written, site(node, ctx)),
  };
}

function useListSlot<C>(key: string, site: (node: NodeValues, ctx: C, index: number) => UseSite): Slot<C> {
  return {
    key,
    write: (value, _expected, node, ctx) => (Array.isArray(value) ? value.map((item, index) => writeUse(item, site(node, ctx, index))) : value),
    read: (written, _expected, node, ctx) => (Array.isArray(written) ? written.map((item, index) => readUse(item, site(node, ctx, index))) : written),
  };
}

/** A node with a pointer of its own: what the facts under it are read against. */
interface Anchor {
  readonly pointer?: string;
}

const FACT: Shape<Anchor> = {
  slots: [pointerSlot("pointer", (_node, anchor) => anchor.pointer)],
  order: ["value", "source", "confidence", "pointer", "why"],
};

/** An operation's kind: read from the path, so inferred at medium confidence unless written otherwise. */
const OP_KIND: Shape<Anchor> = {
  slots: [defaultSlot("source", "inferred"), defaultSlot("confidence", "medium"), pointerSlot("pointer", (_node, anchor) => anchor.pointer), defaultSlot("why", "path")],
  order: FACT.order,
};

const DEPRECATION: Shape<Anchor> = {
  slots: [pointerSlot("pointer", (_node, anchor) => (anchor.pointer === undefined ? undefined : pointerChild(anchor.pointer, "deprecated")))],
  order: ["message", "pointer"],
};

function factSlot(key: string, anchor: (node: NodeValues) => string | undefined): Slot<unknown> {
  return nestedSlot(key, (node) => ({ shape: FACT, ctx: { pointer: anchor(node) } }));
}

function deprecationSlot(key: string, anchor: (node: NodeValues) => string | undefined): Slot<unknown> {
  return nestedSlot(key, (node) => ({ shape: DEPRECATION, ctx: { pointer: anchor(node) } }));
}

/** The ScalarUse a value is, if it is one. */
function scalarUseOf(use: unknown): NodeValues | undefined {
  return isRecord(use) && "scalar" in use ? (use as NodeValues) : undefined;
}

/** Where a decl's shape sits. */
interface DeclSite {
  readonly id?: string;
  readonly pointer?: string;
  readonly view: FileView;
}

interface FieldCtx {
  readonly decl: DeclSite;
  readonly previous?: NodeValues;
}

/** One field of an object decl. Its pointer follows the field before it (allOf members keep theirs), else the decl's properties. */
const FIELD: Shape<FieldCtx> = {
  slots: [
    { key: "wire" },
    pointerSlot("pointer", (node, { decl, previous }) => {
      const wire = stringValue(node.wire);
      if (wire === undefined) return undefined;
      const after = stringValue(previous?.pointer);
      if (after !== undefined) return pointerChild(pointerParent(after as JsonPointer), wire);
      return decl.pointer === undefined ? undefined : pointerChild(decl.pointer, "properties", wire);
    }),
    useSlot("type", (node, { decl }) => ({ origin: stringValue(node.pointer), id: childId(decl.id, `p.${breadcrumbName(String(node.wire))}`) }), { always: true }),
    defaultSlot("required", false),
    defaultSlot("access", "readWrite"),
    { key: "default", expect: (node) => scalarUseOf(node.type)?.default },
    { key: "examples", expect: (node) => scalarUseOf(node.type)?.examples },
    {
      key: "doc",
      expect: (node, { decl }) => {
        const type = node.type;
        if (!isRecord(type) || typeof type.id !== "string") return undefined;
        const description = decl.view.typeDoc(type.id)?.description;
        return description ? { description } : undefined;
      },
    },
    nestedSlot("deprecated", (node) => ({ shape: DEPRECATION, ctx: { pointer: stringValue(node.pointer) } })),
  ],
  order: ["wire", "type", "required", "access", "default", "examples", "doc", "deprecated", "pointer"],
};
const OBJECT_EXTRA: Shape<DeclSite> = {
  slots: [useSlot("values", (_node, decl) => ({ origin: decl.pointer === undefined ? undefined : pointerChild(decl.pointer, "additionalProperties"), id: childId(decl.id, "values") }), { always: true })],
  order: ["values"],
};

function under(decl: DeclSite, ...tokens: string[]): string | undefined {
  return decl.pointer === undefined ? undefined : pointerChild(decl.pointer, ...tokens);
}

const SHAPES: Record<string, Shape<DeclSite>> = {
  object: {
    slots: [
      listSlot("fields", (_node, decl, _index, previous) => ({ shape: FIELD, ctx: { decl, previous } })),
      {
        key: "extra",
        expect: () => "open",
        write: (value, _expected, _node, decl) => (isRecord(value) ? packNode(value, OBJECT_EXTRA, decl) : value),
        read: (written, _expected, _node, decl) => (isRecord(written) ? unpackNode(written, OBJECT_EXTRA, decl) : written),
      },
    ],
    order: ["kind", "fields", "extra", "requiredOneOf", "requiredUndeclared", "discriminator"],
  },
  map: {
    slots: [useSlot("values", (_node, decl) => ({ origin: under(decl, "additionalProperties"), id: childId(decl.id, "values") }), { always: true })],
    order: ["kind", "values", "keys"],
  },
  array: {
    slots: [useSlot("items", (_node, decl) => ({ origin: under(decl, "items"), id: childId(decl.id, "items") }), { always: true })],
    order: ["kind", "items", "constraints"],
  },
  tuple: {
    slots: [
      useListSlot("prefix", (_node, decl, index) => ({ origin: under(decl, "prefixItems", String(index)), id: childId(decl.id, `prefix.${index}`) })),
      useSlot("rest", (_node, decl) => ({ origin: under(decl, "items"), id: childId(decl.id, "items") })),
    ],
    order: ["kind", "prefix", "rest"],
  },
  enum: {
    slots: [defaultSlot("open", false)],
    order: ["kind", "base", "values", "open", "deprecatedValues", "format"],
  },
  union: {
    slots: [
      { key: "mode" },
      useListSlot("variants", (node, decl, index) =>
        node.mode === "oneOf" || node.mode === "anyOf"
          ? { origin: under(decl, String(node.mode), String(index)), id: childId(decl.id, `${String(node.mode)}.${index}`) }
          : { origin: decl.pointer }),
    ],
    order: ["kind", "variants", "mode", "discriminator"],
  },
  alias: {
    slots: [useSlot("target", (_node, decl) => ({ origin: decl.pointer }))],
    order: ["kind", "target"],
  },
};

const NO_SHAPE: Shape<DeclSite> = { slots: [], order: [] };

function shapeRules(shape: unknown): Shape<DeclSite> {
  return isRecord(shape) && typeof shape.kind === "string" ? SHAPES[shape.kind] ?? NO_SHAPE : NO_SHAPE;
}

const HINT_KEYS = ["authored", "role", "words", "owner"] as const;

/** A decl's name hint against the one its id predicts (none: written whole). */
const HINT: Shape<NameHint | undefined> = {
  slots: HINT_KEYS.map((key): Slot<NameHint | undefined> => ({ key, expect: (_node, expected) => expected?.[key] })),
  order: [...HINT_KEYS],
};
const TYPE_DECL: Shape<FileView> = {
  slots: [
    { key: "id" },
    { key: "origin", expect: (node) => (typeof node.id !== "string" ? undefined : node.id.startsWith("c:") ? "component" : node.id.startsWith("i:") ? "inline" : undefined) },
    pointerSlot("pointer", (node, view) => predictTypePointer(node.id, view)),
    nestedSlot("hint", (node, view) => ({ shape: HINT, ctx: expectedHint(node.id, node.origin, view) }), { always: true }),
    {
      key: "shape",
      write: (value, _expected, node, view) => (isRecord(value) ? packNode(value, shapeRules(value), { id: stringValue(node.id), pointer: stringValue(node.pointer), view }) : value),
      read: (written, _expected, node, view) => (isRecord(written) ? unpackNode(written, shapeRules(written), { id: stringValue(node.id), pointer: stringValue(node.pointer), view }) : written),
    },
    defaultSlot("nullable", false),
    deprecationSlot("deprecated", (node) => stringValue(node.pointer)) as Slot<FileView>,
    nestedSlot("hints", (node) => ({ shape: { slots: [factSlot("name", () => stringValue(node.pointer))], order: ["name"] }, ctx: undefined })),
    { key: "structural", expect: (node, view) => (isRecord(node.shape) ? view.structuralOf(node) : undefined) },
    { key: "sameAs", expect: (node, view) => (typeof node.id === "string" ? view.sameAs(node.id) : undefined) },
  ],
  order: ["id", "origin", "hint", "shape", "nullable", "doc", "examples", "default", "deprecated", "hints", "pointer", "structural", "sameAs"],
};

/** A response's owner token, status label and component name, from its id. */
function responseSite(id: unknown, view: FileView): { pointer?: string; token?: string; label?: string } {
  if (typeof id !== "string") return {};
  if (id.startsWith("c:")) {
    const name = id.slice(2);
    return { pointer: pointerChild("#", ...(view.dialect === "swagger2" ? ["responses"] : ["components", "responses"]), name), token: `r:${breadcrumbName(name)}` };
  }
  const hash = id.lastIndexOf("#");
  if (!id.startsWith("i:") || hash < 0) return {};
  const token = id.slice(2, hash);
  const label = id.slice(hash + 1);
  const op = ownerPointer(token, view.dialect);
  return { ...(op !== undefined ? { pointer: pointerChild(op, "responses", label) } : {}), token, label };
}

interface ResponseCtx {
  readonly view: FileView;
  readonly pointer?: string;
  readonly token?: string;
  readonly label?: string;
}

/** The pointer of a keyed entry next to the entry before it: its sibling under the same parent, else `first`. */
function besidePrevious(previous: NodeValues | undefined, name: string, first: string | undefined): string | undefined {
  const before = stringValue(previous?.pointer);
  return before !== undefined && before.startsWith("#/") ? pointerChild(pointerParent(before as JsonPointer), name) : first;
}

interface HeaderCtx {
  readonly response: ResponseCtx;
  readonly previous?: NodeValues;
}

const HEADER: Shape<HeaderCtx> = {
  slots: [
    { key: "wire" },
    pointerSlot("pointer", (node, { response, previous }) => {
      if (typeof node.wire !== "string") return undefined;
      return besidePrevious(previous, node.wire, response.pointer === undefined ? undefined : pointerChild(response.pointer, "headers", node.wire));
    }),
    useSlot("type", (node, { response }) => {
      const at = stringValue(node.pointer);
      const step = response.label === undefined ? `header.${breadcrumbName(String(node.wire))}` : `header.${response.label}.${breadcrumbName(String(node.wire))}`;
      return { origin: at === undefined || response.view.dialect === "swagger2" ? at : pointerChild(at, "schema"), id: response.token === undefined ? undefined : `i:${response.token}/${step}` };
    }),
    defaultSlot("required", false),
  ],
  order: ["wire", "type", "required", "pointer"],
};
const CONTENT: Shape<ResponseCtx> = {
  slots: [
    { key: "mediaType" },
    { key: "kind", expect: (node) => (typeof node.mediaType === "string" ? mediaKindOf(node.mediaType) : undefined) },
    pointerSlot("pointer", (node, response) => {
      if (response.pointer === undefined || typeof node.mediaType !== "string") return undefined;
      return response.view.dialect === "swagger2" ? pointerChild(response.pointer, "schema") : pointerChild(response.pointer, "content", node.mediaType);
    }),
    useSlot("type", (node, response) => {
      const at = stringValue(node.pointer);
      const step = response.label === undefined ? "res" : `res.${response.label}`;
      return { origin: at === undefined || response.view.dialect === "swagger2" ? at : pointerChild(at, "schema"), id: response.token === undefined ? undefined : `i:${response.token}/${step}` };
    }),
  ],
  order: ["mediaType", "kind", "type", "examples", "pointer"],
};
const RESPONSE_DECL: Shape<FileView> = {
  slots: [
    { key: "id" },
    pointerSlot("pointer", (node, view) => responseSite(node.id, view).pointer),
    listSlot("headers", (node, view, _index, previous) => ({ shape: HEADER, ctx: { response: { view, ...responseSite(node.id, view), pointer: stringValue(node.pointer) }, previous } })),
    listSlot("content", (node, view) => ({ shape: CONTENT, ctx: { view, ...responseSite(node.id, view), pointer: stringValue(node.pointer) } })),
  ],
  order: ["id", "description", "headers", "content", "pointer"],
};

/** The method and path an operation key names, without a "#<operationId>" or "#<field>" suffix. */
function keyRoute(key: unknown): { method: string; path: string } | undefined {
  if (typeof key !== "string") return undefined;
  const space = key.indexOf(" ");
  if (space <= 0) return undefined;
  const path = key.slice(space + 1);
  const hash = path.indexOf("#");
  return { method: key.slice(0, space).toLowerCase(), path: hash < 0 ? path : path.slice(0, hash) };
}

/** The owner token the lowerer named an operation's shapes with: METHOD and the path as written, read from its pointer. */
function opToken(node: NodeValues): string | undefined {
  const tokens = typeof node.pointer === "string" ? tokensOf(node.pointer) : undefined;
  if (tokens?.length === 3 && tokens[0] === "paths") return `${tokens[2]!.toUpperCase()} ${decodePointerPart(tokens[1]!)}`;
  return typeof node.key === "string" ? node.key : undefined;
}

function opPointer(node: NodeValues, ...tokens: string[]): string | undefined {
  return typeof node.pointer === "string" ? pointerChild(node.pointer, ...tokens) : undefined;
}

interface ParamCtx {
  readonly op: NodeValues;
  readonly view: FileView;
  readonly index: number;
  readonly previous?: NodeValues;
}

/** One parameter. A parameter list is an array: the next parameter sits one index after the one before it. */
const PARAM: Shape<ParamCtx> = {
  slots: [
    { key: "in" },
    { key: "wire" },
    pointerSlot("pointer", (_node, { op, index, previous }) => {
      const before = stringValue(previous?.pointer);
      const after = before === undefined ? undefined : /^(#\/[\s\S]*\/)(\d+)$/.exec(before);
      return after ? `${after[1]}${Number(after[2]) + 1}` : opPointer(op, "parameters", String(index));
    }),
    useSlot("type", (node, { op, view }) => {
      const at = stringValue(node.pointer);
      const token = opToken(op);
      return {
        origin: at === undefined || view.dialect === "swagger2" ? at : pointerChild(at, "schema"),
        id: token === undefined ? undefined : `i:${token}/param.${breadcrumbName(String(node.in))}.${breadcrumbName(String(node.wire))}`,
      };
    }),
    { key: "required", expect: (node) => node.in === "path" },
    { key: "style", expect: (node, { view }) => defaultParamStyle(node.in as ParamDecl["in"], view.dialect) },
    nestedSlot("deprecated", (node) => ({ shape: DEPRECATION, ctx: { pointer: stringValue(node.pointer) } })),
    { key: "default", expect: (node) => scalarUseOf(node.type)?.default },
    { key: "examples", expect: (node) => scalarUseOf(node.type)?.examples },
  ],
  order: ["in", "wire", "type", "required", "style", "doc", "deprecated", "default", "examples", "pointer"],
};
interface BodyMediaCtx {
  readonly op: NodeValues;
  readonly body: NodeValues;
  readonly index: number;
}

const BODY_MEDIA: Shape<BodyMediaCtx> = {
  slots: [
    { key: "mediaType" },
    { key: "kind", expect: (node) => (typeof node.mediaType === "string" ? mediaKindOf(node.mediaType) : undefined) },
    pointerSlot("pointer", (node, { op }) => (typeof node.mediaType === "string" ? opPointer(op, "requestBody", "content", node.mediaType) : undefined)),
    useSlot("type", (node, { op, body, index }) => {
      const token = opToken(op);
      return {
        origin: typeof node.pointer === "string" ? pointerChild(node.pointer, "schema") : undefined,
        id: token === undefined ? undefined : `i:${token}/${index === body.chosen ? "body" : `body@${breadcrumbName(String(node.mediaType))}`}`,
      };
    }),
  ],
  order: ["mediaType", "kind", "type", "examples", "pointer"],
};
/** The media a body sends: the first unless written. */
const CHOSEN: Slot<unknown> = defaultSlot("chosen", 0);

function bodyShape(op: NodeValues): Shape<unknown> {
  return {
    slots: [
      defaultSlot("required", false),
      CHOSEN,
      listSlot("media", (body, _ctx, index) => ({ shape: BODY_MEDIA, ctx: { op, body, index } })),
      {
        key: "encoding",
        expect: (body) => {
          const media = Array.isArray(body.media) && typeof body.chosen === "number" ? body.media[body.chosen] : undefined;
          return isRecord(media) && typeof media.mediaType === "string" ? bodyEncodingForContentType(media.mediaType) : undefined;
        },
      },
    ],
    order: ["required", "media", "chosen", "encoding"],
  };
}

function statusResponse(op: NodeValues, status: unknown): string | undefined {
  const uses = Array.isArray(op.responses) ? (op.responses as NodeValues[]) : [];
  return stringValue(uses.find((use) => use.status === status)?.response);
}

const RESPONSE_USE: Shape<NodeValues> = {
  slots: [
    { key: "status" },
    {
      key: "response",
      expect: (node, op) => {
        const token = opToken(op);
        return token === undefined ? undefined : `i:${token}#${String(node.status)}`;
      },
    },
    pointerSlot("pointer", (node, op) => opPointer(op, "responses", String(node.status))),
  ],
  order: ["status", "response", "pointer"],
};
interface CaseCtx {
  readonly op: NodeValues;
  readonly previous?: NodeValues;
}

/** The success pick: its response is the response used for its status. */
const SUCCESS: Shape<CaseCtx> = {
  slots: [{ key: "status" }, { key: "response", expect: (node, { op }) => statusResponse(op, node.status) }, defaultSlot("empty", false)],
  order: ["status", "response", "media", "mediaType", "empty"],
};

/** One error case. Error cases of one operation mostly share one error body. */
const ERROR_CASE: Shape<CaseCtx> = {
  slots: [{ key: "status" }, { key: "response", expect: (node, { op }) => statusResponse(op, node.status) }, { key: "errorType", expect: (_node, { previous }) => previous?.errorType }],
  order: ["status", "response", "errorType"],
};
/** The retry facts retryFacts gives the operation's route, parameters and responses. */
function expectedRetry(op: NodeValues, view: FileView): Partial<NodeValues> | undefined {
  if (!isRecord(op.route) || !Array.isArray(op.params) || !Array.isArray(op.responses)) return undefined;
  const responses = (op.responses as NodeValues[]).map((use) => view.response(String(use.response))).filter((decl): decl is ResponseDecl => decl !== undefined);
  return retryFacts(op.route as unknown as OperationNode["route"], op.params as unknown as ParamDecl[], responses) as unknown as NodeValues;
}

function retryShape(op: NodeValues, view: FileView): Shape<unknown> {
  const expected = expectedRetry(op, view);
  const derived = ["safe", "idempotent", "idempotencyHeader", "retryAfter"].map((key): Slot<unknown> => ({ key, expect: () => expected?.[key] }));
  return { slots: [...derived, factSlot("ownerHint", () => stringValue(op.pointer))], order: ["safe", "idempotent", "idempotencyHeader", "retryAfter", "ownerHint"] };
}

function codeSampleShape(op: NodeValues, index: number): Shape<unknown> {
  return { slots: [pointerSlot("pointer", () => opPointer(op, "x-codeSamples", String(index)))], order: ["lang", "label", "source", "pointer"] };
}

function groupingShape(op: NodeValues): Shape<unknown> {
  const hints: Shape<unknown> = {
    slots: [
      factSlot("group", () => stringValue(op.pointer)),
      factSlot("method", () => stringValue(op.pointer)),
      factSlot("lockstepName", () => stringValue(op.pointer)),
      listSlot("codeSamples", (_hints, _ctx, index) => ({ shape: codeSampleShape(op, index), ctx: undefined })),
    ],
    order: ["group", "method", "lockstepName", "codeSamples", "vendor"],
  };
  return { slots: [defaultSlot("tags", []), nestedSlot("hints", () => ({ shape: hints, ctx: undefined }))], order: ["tags", "hints"] };
}

const OPERATION: Shape<FileView> = {
  slots: [
    { key: "key" },
    pointerSlot("pointer", (node) => {
      const route = keyRoute(node.key);
      return route ? pointerChild("#", "paths", route.path, route.method) : undefined;
    }),
    nestedSlot("operationId", () => ({ shape: { slots: [defaultSlot("authored", true)], order: ["value", "authored"] }, ctx: undefined })),
    { key: "route", expect: (node) => keyRoute(node.key) },
    nestedSlot("kind", (node) => ({ shape: OP_KIND, ctx: { pointer: stringValue(node.pointer) } })),
    listSlot("params", (node, view, index, previous) => ({ shape: PARAM, ctx: { op: node, view, index, previous } })),
    nestedSlot("body", (node) => ({ shape: bodyShape(node), ctx: undefined })),
    listSlot("responses", (node) => ({ shape: RESPONSE_USE, ctx: node })),
    nestedSlot("success", (node) => ({ shape: SUCCESS, ctx: { op: node } })),
    listSlot("errors", (node, _view, _index, previous) => ({ shape: ERROR_CASE, ctx: { op: node, previous } })),
    nestedSlot("auth", (_node, view) => ({
      shape: { slots: [{ key: "requirements", expect: () => view.authDefault }, defaultSlot("inherited", true)], order: ["requirements", "inherited", "degraded"] },
      ctx: undefined,
    }), { always: true }),
    nestedSlot("retry", (node, view) => ({ shape: retryShape(node, view), ctx: undefined }), { always: true }),
    nestedSlot("grouping", (node) => ({ shape: groupingShape(node), ctx: undefined }), { always: true }),
    {
      key: "successDescription",
      expect: (node, view) => (isRecord(node.success) && typeof node.success.response === "string" ? view.response(node.success.response)?.description : undefined),
    },
    deprecationSlot("deprecated", (node) => stringValue(node.pointer)) as Slot<FileView>,
    factSlot("pagination", (node) => stringValue(node.pointer)) as Slot<FileView>,
  ],
  order: ["key", "operationId", "route", "kind", "params", "dispatch", "body", "responses", "success", "errors", "stream", "auth", "retry", "grouping", "variant", "graphql", "doc", "successDescription", "deprecated", "pointer", "pagination"],
};

/** A diagnostic: its severity is its code's unless written, and the legacy path is its pointer unless written. */
const DIAGNOSTIC: Shape<unknown> = {
  slots: [
    { key: "code" },
    { key: "severity", expect: (node) => (typeof node.code === "string" ? DIAGNOSTIC_CODES[node.code]?.severity : undefined) },
    { key: "pointer" },
    { key: "path", expect: (node) => node.pointer },
  ],
  order: ["code", "severity", "message", "pointer", "operation", "path", "method", "count"],
};

/* ------------------------------------------------------------------------
 * Writing
 * --------------------------------------------------------------------- */

function writerView(graph: ApiGraph): FileView {
  const sameAs = sameAsGroups(graph.types.values());
  const structural = new WeakMap<object, string>();
  return {
    dialect: graph.source.dialect,
    hasType: (id) => graph.types.has(id as TypeId),
    typePointer: (id) => graph.types.get(id as TypeId)?.pointer,
    typeHint: (id) => graph.types.get(id as TypeId)?.hint,
    typeDoc: (id) => graph.types.get(id as TypeId)?.doc,
    response: (id) => graph.responses.byId.get(id as ResponseId),
    authDefault: graph.auth.default,
    sameAs: (id) => sameAs.get(id as TypeId),
    bodyMedia: (token) => sentMedia(graph.operations.get(token as OperationKey)?.body)?.mediaType,
    structuralOf: (node) => {
      let digest = structural.get(node);
      if (digest === undefined) structural.set(node, (digest = declStructural(node)));
      return digest;
    },
  };
}

/** A record that repeats an earlier one: the record named by `like` (true: the parent's like, one step down), with its own id. */
const LIKE = "like";

/**
 * Which records repeat an earlier record byte for byte apart from their id, and
 * which earlier record they repeat. The lowerer builds one inline decl per use
 * of a schema that is not a component (a `$ref` into `paths`), and one response
 * per use of a response that is not a component; those copies differ only in
 * their ids, which their records predict. A repeat names the first record with
 * its bytes, or says `true` when that record is its parent's like one step down.
 * Each record's JSON is handed back in `written`, so the writer packs and spells
 * each node once. That is the text of the file's own records, held until the
 * writer has written each line; the writer drops each one as it goes.
 */
function repeatsOf<T extends { readonly id: string }>(
  nodes: Iterable<T>,
  pack: (node: T) => Compact,
  parentOf: (id: string) => { parent?: string; step: string } | undefined,
  written: Map<string, string>,
): Map<string, string | true> {
  const hashes = new Map<string, string>();
  const first = new Map<string, string>();
  for (const node of nodes) {
    const record = pack(node);
    if (Object.hasOwn(record, LIKE)) throw new Error(`graph node ${node.id} has a key ${JSON.stringify(LIKE)}, which the graph file reserves`);
    const text = lineJson(record);
    written.set(node.id, text);
    // A record leads with its id, so the record without it is the text after it; any other record is spelled again.
    const lead = `{"id":${JSON.stringify(node.id)}`;
    const after = text.startsWith(lead) ? text[lead.length] : undefined;
    const withoutId = after === "," ? `{${text.slice(lead.length + 1)}` : after === "}" ? "{}" : lineJson({ ...record, id: undefined });
    const hash = hashOnce("sha256", withoutId, "base64");
    hashes.set(node.id, hash);
    if (!first.has(hash)) first.set(hash, node.id);
  }
  const target = new Map<string, string>();
  for (const [id, hash] of hashes) {
    const original = first.get(hash)!;
    if (original !== id) target.set(id, original);
  }
  const out = new Map<string, string | true>();
  for (const [id, original] of target) {
    const place = parentOf(id);
    const above = place?.parent !== undefined ? target.get(place.parent) : undefined;
    out.set(id, above !== undefined && childId(above, place!.step) === original ? true : original);
  }
  return out;
}

/** A repeat's target, written as [n, rest] (the first n characters of the record's own id, then rest) when that is shorter. */
function writeLike(id: string, like: string | true): unknown {
  if (like === true) return true;
  let common = 0;
  while (common < id.length && common < like.length && id[common] === like[common]) common += 1;
  const short = [common, like.slice(common)];
  return lineJson(short).length < lineJson(like).length ? short : like;
}

function readLike(id: string, written: unknown): string | true | undefined {
  if (written === true || typeof written === "string") return written;
  if (Array.isArray(written) && typeof written[0] === "number" && typeof written[1] === "string") return id.slice(0, written[0]) + written[1];
  return undefined;
}

/** The lines of the file, end line included, and the digest the end line carries. */
function* fileLines(graph: ApiGraph, out: { digest?: Digest }): Generator<string> {
  const bytes = createHash("sha256");
  const triples: Array<[string, string, Digest]> = [];
  const view = writerView(graph);
  let records = 0;
  const hashed = (text: string): string => {
    bytes.update(`${text}\n`, "utf8");
    return text;
  };
  yield hashed(`{"format":${JSON.stringify(GRAPH_FORMAT)},"api":${lineJson(graph.api)},"source":${lineJson(graph.source)}}`);
  const packedTypes = new Map<string, string>();
  const packedResponses = new Map<string, string>();
  /** The record repeatsOf spelled for this node, taken out of the table so it can be collected once its line is written. */
  const taken = (table: Map<string, string>, id: string): string => {
    const record = table.get(id)!;
    table.delete(id);
    return record;
  };
  const typeRepeats = repeatsOf(graph.types.values(), (decl) => packNode(decl, TYPE_DECL, view), (id) => typeParent(id, view), packedTypes);
  const responseRepeats = repeatsOf(graph.responses.byId.values(), (decl) => packNode(decl, RESPONSE_DECL, view), () => undefined, packedResponses);
  // graphDigest's node triples, collected as the records go by so no node is hashed twice.
  for (const decl of graph.types.values()) {
    triples.push(["type", decl.id, nodeDigest(decl)]);
    records += 1;
    const like = typeRepeats.get(decl.id);
    const record = taken(packedTypes, decl.id);
    yield hashed(like !== undefined ? recordLine("type", { id: decl.id, [LIKE]: writeLike(decl.id, like) }) : `{"k":"type","v":${record}}`);
  }
  for (const decl of graph.responses.byId.values()) {
    triples.push(["response", decl.id, nodeDigest(decl)]);
    records += 1;
    const like = responseRepeats.get(decl.id);
    const record = taken(packedResponses, decl.id);
    yield hashed(like !== undefined ? recordLine("response", { id: decl.id, [LIKE]: writeLike(decl.id, like) }) : `{"k":"response","v":${record}}`);
  }
  for (const decl of graph.errorTypes.values()) {
    triples.push(["errorType", decl.id, nodeDigest(decl)]);
    records += 1;
    yield hashed(recordLine("errorType", decl));
  }
  for (const op of graph.operations.values()) {
    triples.push(["op", op.key, nodeDigest(op)]);
    records += 1;
    yield hashed(recordLine("op", packNode(op, OPERATION, view)));
  }
  records += 2;
  yield hashed(recordLine("auth", graph.auth));
  yield hashed(recordLine("events", graph.events));
  for (const row of graph.diagnostics) {
    records += 1;
    yield hashed(recordLine("diag", packNode(row, DIAGNOSTIC, undefined)));
  }
  const digest = digestOfTriples([...graphRecordTriples(graph), ...triples]);
  out.digest = digest;
  yield `{"k":"end","digest":${JSON.stringify(digest)},"records":${records},"lines":${JSON.stringify(`sha256:${bytes.digest("hex")}`)}}`;
}

/** The file's lines without line breaks, end line last. */
export function graphLines(graph: ApiGraph): Iterable<string> {
  return { [Symbol.iterator]: () => fileLines(graph, {}) };
}

/**
 * What graph.ndjson would weigh and the digest its end line would carry, from one pass over the graph: every
 * node is packed once and hashed once, and no line is kept. `inspect` reads both, so it never hashes the graph
 * a second time for the digest.
 */
export function measureGraph(graph: ApiGraph): { digest: Digest; bytes: number } {
  let bytes = 0;
  const digest = writeGraph(graph, { write: (line) => void (bytes += Buffer.byteLength(line)) });
  return { digest, bytes };
}

/** Writes the file one line at a time ("\n" after each) and returns graphDigest. */
export function writeGraph(graph: ApiGraph, sink: GraphSink): Digest {
  const out: { digest?: Digest } = {};
  for (const line of fileLines(graph, out)) sink.write(`${line}\n`);
  return out.digest!;
}

/* ------------------------------------------------------------------------
 * Reading
 * --------------------------------------------------------------------- */

function describeFormat(value: JsonObject): string {
  if (typeof value.format === "string") return `format ${JSON.stringify(value.format)}`;
  const keys = Object.keys(value).slice(0, 6);
  return keys.length ? `a JSON object with keys ${keys.join(", ")}` : "an empty JSON object";
}

function refuse(found: string): never {
  throw new Error(`not a Lockstep graph file: found ${found}; this version reads ${GRAPH_FORMAT} (${GRAPH_FILE}) and a v1 ir.json`);
}

function parseLine(line: string, number: number): JsonObject {
  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch {
    throw new Error(`${GRAPH_FILE} line ${number} is not JSON`);
  }
  if (!isRecord(value)) throw new Error(`${GRAPH_FILE} line ${number} is not a JSON object`);
  return value;
}

function restoreAuth(value: JsonObject): AuthModel {
  const schemes = isRecord(value.schemes) ? value.schemes : {};
  return { ...(value as unknown as AuthModel), schemes: new Map(Object.entries(schemes)) as AuthModel["schemes"] };
}

function readNdjson(text: string): ApiGraph {
  const all = text.split("\n");
  if (all.at(-1) === "") all.pop();
  const head = parseLine(all[0] ?? "", 1);
  const bytes = createHash("sha256");
  bytes.update(`${all[0]}\n`, "utf8");
  const compact: Record<RecordKind, JsonObject[]> = { type: [], response: [], errorType: [], op: [], auth: [], events: [], diag: [] };
  let records = 0;
  let end: JsonObject | undefined;
  for (let index = 1; index < all.length; index += 1) {
    const line = all[index]!;
    if (end) throw new Error(`${GRAPH_FILE} has data after its end record (line ${index + 1})`);
    const row = parseLine(line, index + 1);
    if (row.k === "end") {
      end = row;
      continue;
    }
    bytes.update(`${line}\n`, "utf8");
    records += 1;
    const value = row.v;
    if (!isRecord(value)) throw new Error(`${GRAPH_FILE} line ${index + 1} has no record value`);
    if (typeof row.k !== "string" || !Object.hasOwn(compact, row.k)) throw new Error(`${GRAPH_FILE} line ${index + 1} has an unknown record kind ${JSON.stringify(row.k)}`);
    compact[row.k as RecordKind].push(value);
  }
  if (!end) throw new Error(`${GRAPH_FILE} is truncated: it has no end record`);
  if (end.records !== records) throw new Error(`${GRAPH_FILE} is truncated or padded: it holds ${records} records and its end record says ${String(end.records)}`);
  if (end.lines !== `sha256:${bytes.digest("hex")}`) {
    throw new Error(`${GRAPH_FILE} was changed after it was written: its bytes do not match the end record`);
  }
  const auth = compact.auth.at(-1);
  const events = compact.events.at(-1);
  if (!auth || !events) throw new Error(`${GRAPH_FILE} has no ${auth ? "events" : "auth"} record`);
  const graph = decodeGraph(head, compact, restoreAuth(auth), events as unknown as EventCatalog);
  const digest = graphDigest(graph);
  if (end.digest !== digest) throw new Error(`${GRAPH_FILE} digest mismatch: the end record says ${String(end.digest)} and the records hash to ${digest}`);
  return graph;
}

/** The records back into a graph. Responses first (operations read them), then decls, each after the decl above it. */
function decodeGraph(head: JsonObject, compact: Record<RecordKind, JsonObject[]>, auth: AuthModel, events: EventCatalog): ApiGraph {
  const source = head.source as ApiGraph["source"];
  const written = new Map<string, JsonObject>();
  for (const record of compact.type) {
    if (typeof record.id !== "string") throw new Error(`${GRAPH_FILE} has a type record with no id`);
    written.set(record.id, record);
  }
  const writtenResponses = new Map<string, JsonObject>();
  for (const record of compact.response) {
    if (typeof record.id !== "string") throw new Error(`${GRAPH_FILE} has a response record with no id`);
    writtenResponses.set(record.id, record);
  }
  const types = new Map<TypeId, TypeDecl>();
  const responses = new Map<ResponseId, ResponseDecl>();
  const reading = new Set<string>();
  const opsByKey = new Map<string, JsonObject>();
  for (const record of compact.op) if (typeof record.key === "string") opsByKey.set(record.key, record);
  const view: FileView = {
    dialect: source.dialect,
    hasType: (id) => written.has(id),
    typePointer: (id) => decodedDecl(id)?.pointer,
    typeHint: (id) => decodedDecl(id)?.hint,
    typeDoc: (id) => (written.has(id) ? fullType(id).doc as Doc | undefined : undefined),
    response: (id) => responses.get(id as ResponseId),
    authDefault: auth.default,
    sameAs: () => DEFERRED,
    structuralOf: declStructural,
    bodyMedia: (token) => {
      // Read from the operation record as written: media types and the chosen index are never respelled.
      const body = opsByKey.get(token)?.body;
      if (!isRecord(body) || !Array.isArray(body.media)) return undefined;
      const chosen = slotValue(body, CHOSEN, {}, undefined);
      const media = typeof chosen === "number" ? body.media[chosen] : undefined;
      return isRecord(media) && typeof media.mediaType === "string" ? media.mediaType : undefined;
    },
  };
  const later: TypeDecl[] = [];
  /** The record a repeat stands for: the earlier record it names, with its own id. */
  function fullRecord(records: ReadonlyMap<string, JsonObject>, id: string, target: string | undefined): JsonObject {
    const record = records.get(id)!;
    if (!Object.hasOwn(record, LIKE)) return record;
    const original = target === undefined ? undefined : records.get(target);
    if (!original || Object.hasOwn(original, LIKE)) throw new Error(`${GRAPH_FILE}: ${id} repeats ${JSON.stringify(record[LIKE])}, which is not a record of its own`);
    return { ...original, id };
  }
  function repeatTarget(records: ReadonlyMap<string, JsonObject>, id: string, depth = 0): string | undefined {
    const like = readLike(id, records.get(id)?.[LIKE]);
    if (typeof like === "string") return like;
    if (like !== true || depth > 10_000) return undefined;
    const place = typeParent(id, view);
    const above = place?.parent !== undefined ? repeatTarget(records, place.parent, depth + 1) : undefined;
    return above === undefined ? undefined : childId(above, place!.step);
  }
  function fullType(id: string): JsonObject {
    return fullRecord(written, id, repeatTarget(written, id));
  }
  function decodedDecl(id: string): TypeDecl | undefined {
    const done = types.get(id as TypeId);
    if (done) return done;
    if (!written.has(id)) return undefined;
    const record = fullType(id);
    if (reading.has(id)) throw new Error(`${GRAPH_FILE}: the decl ${id} is read against itself`);
    reading.add(id);
    const decl = unpackNode(record, TYPE_DECL, view);
    reading.delete(id);
    if (decl.sameAs === DEFERRED) {
      delete decl.sameAs;
      later.push(decl as unknown as TypeDecl);
    }
    types.set(id as TypeId, decl as unknown as TypeDecl);
    return decl as unknown as TypeDecl;
  }
  for (const id of writtenResponses.keys()) {
    const decl = unpackNode(fullRecord(writtenResponses, id, repeatTarget(writtenResponses, id)), RESPONSE_DECL, view) as unknown as ResponseDecl;
    responses.set(decl.id, decl);
  }
  // In file order: a decl read early as some child's parent keeps its place.
  const ordered = new Map<TypeId, TypeDecl>();
  for (const id of written.keys()) ordered.set(id as TypeId, decodedDecl(id)!);
  const sameAs = sameAsGroups(ordered.values());
  for (const decl of later) {
    const representative = sameAs.get(decl.id);
    if (representative !== undefined) (decl as { sameAs?: TypeId }).sameAs = representative as TypeId;
  }
  const errorTypes = new Map<ErrorTypeId, ErrorTypeDecl>();
  for (const record of compact.errorType) errorTypes.set(record.id as ErrorTypeId, record as unknown as ErrorTypeDecl);
  const operations = new Map<OperationKey, OperationNode>();
  for (const record of compact.op) {
    const op = unpackNode(record, OPERATION, view) as unknown as OperationNode;
    operations.set(op.key, op);
  }
  return {
    format: GRAPH_FORMAT,
    api: head.api as ApiGraph["api"],
    source,
    types: ordered,
    operations,
    responses: { byId: responses },
    errorTypes,
    auth,
    events,
    diagnostics: compact.diag.map((row) => unpackNode(row, DIAGNOSTIC, undefined) as unknown as Diagnostic),
  };
}

/**
 * Accepts graph.ndjson and a v1 ir.json (a JSON object with `resources` and `schemas`), which it migrates through graphFromLegacyIr.
 * Refuses an unknown format with a message that names the format it found. Verifies the end record.
 */
export function readGraph(text: string): ApiGraph {
  const body = text.trimStart();
  const newline = body.indexOf("\n");
  const first = (newline === -1 ? body : body.slice(0, newline)).trim();
  let head: unknown;
  try {
    head = JSON.parse(first);
  } catch {
    head = undefined;
  }
  if (isRecord(head) && "format" in head) {
    if (head.format === GRAPH_FORMAT) return readNdjson(body);
    refuse(describeFormat(head));
  }
  let whole: unknown;
  try {
    whole = JSON.parse(body);
  } catch {
    refuse("text that is neither JSON lines nor one JSON document");
  }
  if (!isRecord(whole)) refuse(Array.isArray(whole) ? "a JSON array" : `a JSON ${typeof whole}`);
  if (Array.isArray(whole.resources) && isRecord(whole.schemas)) {
    const api = whole as unknown as ApiIR;
    return graphFromLegacyIr(api, legacyFileMeta(api, text));
  }
  return refuse(describeFormat(whole));
}
