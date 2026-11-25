/**
 * Values and calls the contract accepts. The generator reads the raw schema node (never the
 * lowered Shape), builds a candidate, and asks the contract's own validator whether it holds.
 * A candidate the validator rejects is repaired or rebuilt, at most MAX_TRIES validations; after
 * that the answer is a refusal with the pointer of the keyword that could not be met.
 *
 * Nothing here imports the client model, an emitter or src/ir.ts.
 */
import { decodeBody, decodeParam, encodeBody, encodeParam, queryText } from "../contract/params.js";
import type { ContractMedia, ContractOperation, ContractParam, Contract, Direction, SchemaHandle, SchemaIssue } from "../contract/types.js";
import { fromPattern } from "../graph/values.js";
import type { OperationKey } from "../match/key.js";
import { compileRoutes, matchRoute } from "../match/route.js";
import { isRecord, type JsonValue } from "../source/json.js";
import { pointerParent, pointerParts, type JsonPointer } from "../source/pointers.js";
import { seededRandom } from "../stats/sample.js";
import { bodyJson, type Exchange, type WireRequest } from "../wirekit/exchange.js";
import type { BuiltMap, CaseInput, GenMode, Generated, ValuePool, ValueWant } from "./types.js";

type Node = Readonly<Record<string, unknown>>;
type ValueMode = Exclude<GenMode, "negative">;

/** How many times one generateValue call may ask the validator. DESIGN 4.2. */
export const MAX_TRIES = 8;
const MAX_DEPTH = 14;
/** Optional properties are no longer added once a full-mode value holds this many nodes. */
const FULL_NODE_BUDGET = 300;
/** A length edge above this is not built: a megabyte string proves nothing about a client. */
const MAX_EDGE_LENGTH = 4096;
const MAX_EDGE_ITEMS = 64;

const SKIP: unique symbol = Symbol("skip");
type Built = unknown | typeof SKIP;

interface Plan {
  examples: boolean;
  /** Which oneOf or anyOf branch is tried first. */
  shift: number;
  /** Boundary mode: which edge opportunity is taken, counted in build order. -1 takes none. */
  edge: number;
  /** A branch index forced at the root composition only (encoding cases). */
  rootBranch?: number;
  optionals: "none" | "examples" | "all" | "bounded";
}

interface Ctx {
  handle: SchemaHandle;
  direction: Direction;
  random: () => number;
  plan: Plan;
  invented: string[];
  fromExample: string[];
  edgeCount: number;
  edgeHit?: string;
  nodes: number;
  visiting: Map<object, number>;
}

/* ------------------------------------------------------------ small helpers */

export function pointerInto(base: string, name: string | number): string {
  return `${base}/${String(name).replace(/~/g, "~0").replace(/\//g, "~1")}`;
}

/** Structural equality of JSON values. Key order does not count. */
export function sameJson(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a) || Array.isArray(b)) {
    return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((item, index) => sameJson(item, b[index]));
  }
  if (isRecord(a) && isRecord(b)) {
    const keys = Object.keys(a).filter((key) => a[key] !== undefined);
    const other = Object.keys(b).filter((key) => b[key] !== undefined);
    return keys.length === other.length && keys.every((key) => key in b && sameJson(a[key], b[key]));
  }
  return false;
}

function clone<T>(value: T): T {
  return value === undefined ? value : (JSON.parse(JSON.stringify(value)) as T);
}

function typeOf(node: Node): string | undefined {
  const declared = node.type;
  if (typeof declared === "string") return declared;
  if (Array.isArray(declared)) return (declared as unknown[]).find((item): item is string => typeof item === "string" && item !== "null") ?? "null";
  if (isRecord(node.properties) || Array.isArray(node.required) || node.additionalProperties !== undefined || node.minProperties !== undefined) return "object";
  if (node.items !== undefined || node.prefixItems !== undefined || node.minItems !== undefined) return "array";
  if (node.minimum !== undefined || node.maximum !== undefined || node.multipleOf !== undefined) return "number";
  return undefined;
}

function numberOf(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

/** allOf members folded into one node: properties and required are united, the first writer of any other keyword wins. */
function flatten(ctx: Pick<Ctx, "handle">, raw: unknown, depth = 0): Node {
  const node = ctx.handle.deref(raw);
  if (!Array.isArray(node.allOf) || depth > 8) return node;
  const out: Record<string, unknown> = { ...node };
  delete out.allOf;
  for (const member of node.allOf as unknown[]) mergeInto(out, flatten(ctx, member, depth + 1));
  return out;
}

function mergeInto(out: Record<string, unknown>, extra: Node): void {
  for (const [keyword, value] of Object.entries(extra)) {
    if (keyword === "properties" && isRecord(value)) out.properties = { ...value, ...(isRecord(out.properties) ? out.properties : {}) };
    else if (keyword === "required" && Array.isArray(value)) out.required = [...new Set([...(Array.isArray(out.required) ? (out.required as unknown[]) : []), ...(value as unknown[])])];
    else if (!(keyword in out)) out[keyword] = value;
  }
}

/** The branches of a composition in the order they are tried: discriminator mapping order first, a bare null branch last. */
function branchesOf(ctx: Pick<Ctx, "handle">, node: Node, keyword: "oneOf" | "anyOf"): Array<{ raw: unknown; tag?: string }> {
  const list = (node[keyword] as unknown[]).map((raw): { raw: unknown; tag?: string } => ({ raw }));
  const mapping = isRecord(node.discriminator) && isRecord(node.discriminator.mapping) ? node.discriminator.mapping : undefined;
  if (mapping) {
    const ordered: Array<{ raw: unknown; tag?: string }> = [];
    for (const [tag, target] of Object.entries(mapping)) {
      const found = list.find((entry) => isRecord(entry.raw) && entry.raw.$ref === target && !ordered.includes(entry));
      if (found) ordered.push({ ...found, tag });
    }
    for (const entry of list) if (!ordered.some((kept) => kept.raw === entry.raw)) ordered.push(entry);
    list.splice(0, list.length, ...ordered);
  }
  const isNull = (raw: unknown): boolean => ctx.handle.deref(raw).type === "null";
  return [...list.filter((entry) => !isNull(entry.raw)), ...list.filter((entry) => isNull(entry.raw))];
}

function hasExample(node: Node): boolean {
  return "example" in node || (Array.isArray(node.examples) && node.examples.length > 0) || "default" in node;
}

const BOUND_KEYWORDS = ["minimum", "maximum", "minLength", "maxLength", "minItems", "maxItems"] as const;
function isBounded(node: Node): boolean {
  return BOUND_KEYWORDS.some((keyword) => node[keyword] !== undefined);
}

/* ------------------------------------------------------------------ scalars */

const HEX = "0123456789abcdef";
function hex(random: () => number, length: number): string {
  let out = "";
  for (let i = 0; i < length; i += 1) out += HEX[Math.floor(random() * 16)];
  return out;
}

function wordOf(name: string): string {
  const word = name.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
  return word === "" ? "value" : word.slice(0, 24);
}

function patternAccepts(pattern: string, text: string): boolean {
  try {
    return new RegExp(pattern, "u").test(text);
  } catch {
    try {
      return new RegExp(pattern).test(text);
    } catch {
      return true;
    }
  }
}

function stringFor(ctx: Ctx, node: Node, name: string): string {
  const n = Math.floor(ctx.random() * 9000) + 1000;
  const format = typeof node.format === "string" ? node.format : undefined;
  const pattern = typeof node.pattern === "string" ? node.pattern : undefined;
  let text: string | undefined;
  switch (format) {
    case "uuid": {
      text = `${hex(ctx.random, 8)}-${hex(ctx.random, 4)}-4${hex(ctx.random, 3)}-a${hex(ctx.random, 3)}-${hex(ctx.random, 12)}`;
      break;
    }
    case "date-time": text = `2026-01-${String((n % 28) + 1).padStart(2, "0")}T10:30:00Z`; break;
    case "date": text = `2026-01-${String((n % 28) + 1).padStart(2, "0")}`; break;
    case "time": text = "10:30:00Z"; break;
    case "email": text = `user${n}@example.com`; break;
    case "uri": case "url": case "uri-reference": case "iri": text = `https://example.com/r/${n}`; break;
    case "hostname": text = "example.com"; break;
    case "ipv4": text = `192.0.2.${n % 250 + 1}`; break;
    case "ipv6": text = `2001:db8::${(n % 4096).toString(16)}`; break;
    case "byte": text = Buffer.from(`lockstep-${n}`).toString("base64"); break;
    case "binary": text = `lockstep-${n}`; break;
    default: break;
  }
  if (pattern !== undefined && (text === undefined || !patternAccepts(pattern, text))) {
    const literals = /^\^?\(?([\w .:/@-]+(?:\|[\w .:/@-]+)+)\)?\$?$/.exec(pattern);
    const made = literals ? literals[1]!.split("|")[0] : fromPattern(pattern);
    if (made !== undefined && patternAccepts(pattern, made)) text = made;
  }
  if (text === undefined) text = `${wordOf(name)}_${n}`;
  const min = numberOf(node.minLength);
  const max = numberOf(node.maxLength);
  if (max !== undefined && [...text].length > max) text = [...text].slice(0, max).join("");
  if (min !== undefined && [...text].length < min) {
    const padded = text + "x".repeat(min - [...text].length);
    if (pattern === undefined || patternAccepts(pattern, padded) || !patternAccepts(pattern, text)) text = padded;
    else {
      // Repeat the accepted text: a pattern such as ^[a-z]+$ still holds.
      let grown = text;
      while ([...grown].length < min && text.length > 0) grown += text;
      text = patternAccepts(pattern, grown) ? grown : padded;
    }
  }
  return text;
}

interface Range { lo?: number; hi?: number; step?: number }

function rangeOf(node: Node, integer: boolean): Range {
  let lo = numberOf(node.minimum);
  let hi = numberOf(node.maximum);
  const unit = integer ? 1 : 0.5;
  if (node.exclusiveMinimum === true && lo !== undefined) lo += unit;
  else if (typeof node.exclusiveMinimum === "number") lo = Math.max(lo ?? -Infinity, node.exclusiveMinimum + unit);
  if (node.exclusiveMaximum === true && hi !== undefined) hi -= unit;
  else if (typeof node.exclusiveMaximum === "number") hi = Math.min(hi ?? Infinity, node.exclusiveMaximum - unit);
  if (integer) {
    if (lo !== undefined) lo = Math.ceil(lo);
    if (hi !== undefined) hi = Math.floor(hi);
    if (node.format === "int32") {
      lo = Math.max(lo ?? -2147483648, -2147483648);
      hi = Math.min(hi ?? 2147483647, 2147483647);
    }
  }
  const step = numberOf(node.multipleOf);
  return { ...(lo !== undefined ? { lo } : {}), ...(hi !== undefined ? { hi } : {}), ...(step !== undefined && step > 0 ? { step } : {}) };
}

function numberFor(ctx: Ctx, node: Node, integer: boolean): number {
  const { lo, hi, step } = rangeOf(node, integer);
  const draw = Math.floor(ctx.random() * 1000);
  let value: number;
  const explicitLo = numberOf(node.minimum) !== undefined || node.exclusiveMinimum !== undefined;
  const explicitHi = numberOf(node.maximum) !== undefined || node.exclusiveMaximum !== undefined;
  if (explicitLo && lo !== undefined && hi !== undefined) {
    const span = Math.min(Math.max(hi - lo, 0), 1000);
    value = integer ? lo + (span >= 1 ? draw % (Math.floor(span) + 1) : 0) : lo + (hi - lo >= 1 ? draw % (Math.floor(span) + 1) : (hi - lo) / 2);
  } else if (explicitLo && lo !== undefined) value = lo + (draw % 100);
  else if (explicitHi && hi !== undefined) value = hi >= 100 ? 1 + (draw % 100) : hi - (draw % 100);
  else value = 1 + draw;
  if (step !== undefined) {
    const snapped = Math.ceil((value - 1e-9) / step) * step;
    value = hi !== undefined && snapped > hi ? Math.floor(hi / step) * step : snapped;
    value = Number(value.toPrecision(12));
  }
  return value;
}

/* -------------------------------------------------------------------- build */

function leaf(ctx: Ctx, path: string, value: unknown, from: "invented" | "fromExample"): unknown {
  ctx[from].push(path);
  return value;
}

/** Takes the edge when this opportunity is the one the plan names. */
function edge(ctx: Ctx, keyword: string, path: string, allowed: boolean): boolean {
  if (ctx.plan.edge < 0 && ctx.plan.edge !== -2) return false;
  if (!allowed) return false;
  const index = ctx.edgeCount;
  ctx.edgeCount += 1;
  if (index !== ctx.plan.edge || ctx.edgeHit !== undefined) return false;
  ctx.edgeHit = `${keyword}:${path}`;
  return true;
}

function build(ctx: Ctx, raw: unknown, path: string, name: string, depth: number): Built {
  if (raw === false) return SKIP;
  const base = ctx.handle.deref(raw);
  const seen = ctx.visiting.get(base) ?? 0;
  if (depth > MAX_DEPTH || seen >= 2) return SKIP;
  if (ctx.direction === "request" && base.readOnly === true) return SKIP;
  if (ctx.direction === "response" && base.writeOnly === true) return SKIP;
  ctx.visiting.set(base, seen + 1);
  try {
    return buildNode(ctx, flatten(ctx, base), path, name, depth);
  } finally {
    ctx.visiting.set(base, seen);
  }
}

function buildNode(ctx: Ctx, node: Node, path: string, name: string, depth: number): Built {
  ctx.nodes += 1;
  for (const keyword of ["oneOf", "anyOf"] as const) {
    if (!Array.isArray(node[keyword]) || (node[keyword] as unknown[]).length === 0) continue;
    const branches = branchesOf(ctx, node, keyword);
    const first = path === "" && ctx.plan.rootBranch !== undefined ? ctx.plan.rootBranch : ctx.plan.shift;
    const rest: Record<string, unknown> = { ...node };
    delete rest[keyword];
    delete rest.discriminator;
    for (let turn = 0; turn < branches.length; turn += 1) {
      const branch = branches[(first + turn) % branches.length]!;
      const merged: Record<string, unknown> = { ...rest };
      const chosen = flatten(ctx, branch.raw);
      // The branch decides the type and the constraints; the parent adds what the branch leaves open.
      for (const [key, value] of Object.entries(chosen)) {
        if (key === "properties" && isRecord(value)) merged.properties = { ...(isRecord(rest.properties) ? rest.properties : {}), ...value };
        else if (key === "required" && Array.isArray(value)) merged.required = [...new Set([...(Array.isArray(rest.required) ? (rest.required as unknown[]) : []), ...(value as unknown[])])];
        else merged[key] = value;
      }
      // oneOf wants exactly one branch: a property that names the branch (an enum or const the
      // other branches also declare, or the discriminator) is sent even when it is optional.
      if (keyword === "oneOf" && branches.length > 1 && isRecord(chosen.properties)) {
        const tag = isRecord(node.discriminator) && typeof node.discriminator.propertyName === "string" ? node.discriminator.propertyName : undefined;
        const naming = Object.entries(chosen.properties).filter(([key, raw]) => {
          const declared = ctx.handle.deref(raw);
          if (!("const" in declared) && !Array.isArray(declared.enum)) return false;
          return key === tag || branches.some((other) => other !== branch && isRecord(flatten(ctx, other.raw).properties) && key in (flatten(ctx, other.raw).properties as object));
        }).map(([key]) => key);
        if (naming.length > 0) merged.required = [...new Set([...(Array.isArray(merged.required) ? (merged.required as unknown[]) : []), ...naming])];
      }
      const marks = { invented: ctx.invented.length, fromExample: ctx.fromExample.length };
      const value = build(ctx, merged, path, name, depth + 1);
      if (value === SKIP) {
        ctx.invented.length = marks.invented;
        ctx.fromExample.length = marks.fromExample;
        continue;
      }
      const property = isRecord(node.discriminator) && typeof node.discriminator.propertyName === "string" ? node.discriminator.propertyName : undefined;
      if (property !== undefined && branch.tag !== undefined && isRecord(value)) {
        const declared = ctx.handle.deref(isRecord(merged.properties) ? merged.properties[property] : undefined);
        if (!("const" in declared) && !Array.isArray(declared.enum)) (value as Record<string, unknown>)[property] = branch.tag;
      }
      return value;
    }
    return SKIP;
  }

  const edgeTarget = ctx.plan.edge >= 0 || ctx.plan.edge === -2;
  if (ctx.plan.examples && !(edgeTarget && isBounded(node))) {
    if ("example" in node && node.example !== undefined) return leaf(ctx, path, clone(node.example), "fromExample");
    if (Array.isArray(node.examples) && node.examples.length > 0) return leaf(ctx, path, clone(node.examples[0]), "fromExample");
    if ("default" in node && node.default !== undefined) return leaf(ctx, path, clone(node.default), "fromExample");
  }
  if ("const" in node) return leaf(ctx, path, clone(node.const), "invented");
  if (Array.isArray(node.enum) && node.enum.length > 0) {
    const pick = (node.enum as unknown[]).find((item) => item !== null) ?? node.enum[0];
    return leaf(ctx, path, clone(pick), "invented");
  }

  const type = typeOf(node);
  if (type === "object") return objectFor(ctx, node, path, depth);
  if (type === "array") return arrayFor(ctx, node, path, name, depth);
  if (type === "integer" || type === "number") {
    const integer = type === "integer";
    const range = rangeOf(node, integer);
    if (edge(ctx, "minimum", path, range.lo !== undefined && numberOf(node.minimum) !== undefined)) return leaf(ctx, path, range.lo, "invented");
    if (edge(ctx, "maximum", path, range.hi !== undefined && numberOf(node.maximum) !== undefined)) return leaf(ctx, path, range.hi, "invented");
    return leaf(ctx, path, numberFor(ctx, node, integer), "invented");
  }
  if (type === "boolean") return leaf(ctx, path, true, "invented");
  if (type === "null") return leaf(ctx, path, null, "invented");
  if (type === undefined && path === "" && !isBounded(node) && node.format === undefined && node.pattern === undefined) {
    // A schema that says nothing accepts anything; an empty object is what a JSON body most often is.
    return leaf(ctx, path, {}, "invented");
  }
  const min = numberOf(node.minLength);
  const max = numberOf(node.maxLength);
  const plain = node.pattern === undefined && node.format === undefined;
  if (edge(ctx, "minLength", path, min !== undefined && min <= MAX_EDGE_LENGTH && plain)) return leaf(ctx, path, "a".repeat(min!), "invented");
  if (edge(ctx, "maxLength", path, max !== undefined && max <= MAX_EDGE_LENGTH && plain)) return leaf(ctx, path, "a".repeat(max!), "invented");
  return leaf(ctx, path, stringFor(ctx, node, name), "invented");
}

function objectFor(ctx: Ctx, node: Node, path: string, depth: number): Built {
  const properties = isRecord(node.properties) ? node.properties : {};
  const required = new Set(Array.isArray(node.required) ? (node.required as unknown[]).filter((item): item is string => typeof item === "string") : []);
  const out: Record<string, unknown> = {};
  const wanted = (name: string, raw: unknown): boolean => {
    if (required.has(name)) return true;
    const mode = ctx.plan.optionals;
    if (mode === "none") return false;
    const child = ctx.handle.deref(raw);
    if (mode === "all") return ctx.nodes < FULL_NODE_BUDGET && depth < 6;
    if (mode === "examples") return ctx.plan.examples && hasExample(child);
    return isBounded(child) && typeOf(child) !== "object";
  };
  for (const [name, raw] of Object.entries(properties)) {
    if (!wanted(name, raw)) continue;
    const marks = { invented: ctx.invented.length, fromExample: ctx.fromExample.length };
    const value = build(ctx, raw, pointerInto(path, name), name, depth + 1);
    if (value === SKIP) {
      ctx.invented.length = marks.invented;
      ctx.fromExample.length = marks.fromExample;
      continue;
    }
    out[name] = value;
  }
  const extra = node.additionalProperties;
  for (const name of required) {
    if (name in out || name in properties) continue;
    const value = build(ctx, isRecord(extra) ? extra : {}, pointerInto(path, name), name, depth + 1);
    if (value !== SKIP) out[name] = value;
  }
  const least = numberOf(node.minProperties) ?? 0;
  if (Object.keys(out).length < least) {
    for (const [name, raw] of Object.entries(properties)) {
      if (Object.keys(out).length >= least) break;
      if (name in out) continue;
      const value = build(ctx, raw, pointerInto(path, name), name, depth + 1);
      if (value !== SKIP) out[name] = value;
    }
    for (let index = 1; Object.keys(out).length < least && extra !== false && index <= least; index += 1) {
      const name = `key_${index}`;
      const value = build(ctx, isRecord(extra) ? extra : {}, pointerInto(path, name), name, depth + 1);
      if (value === SKIP) break;
      out[name] = value;
    }
  }
  if (Object.keys(out).length === 0) ctx.invented.push(path);
  return out;
}

function arrayFor(ctx: Ctx, node: Node, path: string, name: string, depth: number): Built {
  const min = numberOf(node.minItems) ?? 0;
  const max = numberOf(node.maxItems);
  let count = Math.max(min, 1);
  if (max !== undefined) count = Math.min(count, max);
  if (edge(ctx, "minItems", path, numberOf(node.minItems) !== undefined && min <= MAX_EDGE_ITEMS)) count = min;
  else if (edge(ctx, "maxItems", path, max !== undefined && max <= MAX_EDGE_ITEMS)) count = max!;
  const prefix = Array.isArray(node.prefixItems) ? (node.prefixItems as unknown[]) : Array.isArray(node.items) ? (node.items as unknown[]) : [];
  const items = Array.isArray(node.items) ? node.additionalItems : node.items;
  const itemNode = ctx.handle.deref(items);
  const choices = Array.isArray(itemNode.enum) ? (itemNode.enum as unknown[]) : undefined;
  const out: unknown[] = [];
  const singular = name.replace(/(ie)?s$/i, (_all, ie: string | undefined) => (ie ? "y" : ""));
  for (let index = 0; index < Math.max(count, Math.min(prefix.length, max ?? prefix.length)); index += 1) {
    const at = pointerInto(path, index);
    if (index >= prefix.length && choices && index < choices.length && choices[index] !== null && !hasExample(itemNode)) {
      out.push(leaf(ctx, at, clone(choices[index]), "invented"));
      continue;
    }
    const marks = { invented: ctx.invented.length, fromExample: ctx.fromExample.length };
    const value = build(ctx, index < prefix.length ? prefix[index] : items === undefined || items === true ? { type: "string" } : items, at, singular || name, depth + 1);
    if (value === SKIP) {
      ctx.invented.length = marks.invented;
      ctx.fromExample.length = marks.fromExample;
      break;
    }
    if (node.uniqueItems === true && out.some((kept) => sameJson(kept, value))) {
      if (out.length >= min) break;
    }
    out.push(value);
  }
  if (out.length === 0) ctx.invented.push(path);
  return out;
}

/* ------------------------------------------------------------------- repair */

function tokensOf(instancePath: string): string[] {
  return instancePath === "" ? [] : instancePath.slice(1).split("/").map((part) => part.replace(/~1/g, "/").replace(/~0/g, "~"));
}

function readAt(root: unknown, tokens: readonly string[]): unknown {
  let at: unknown = root;
  for (const token of tokens) {
    if (Array.isArray(at)) at = at[Number(token)];
    else if (isRecord(at)) at = at[token];
    else return undefined;
  }
  return at;
}

/** Sets or deletes (value SKIP) one place. Returns the new root. */
function writeAt(root: unknown, tokens: readonly string[], value: Built): unknown {
  if (tokens.length === 0) return value === SKIP ? root : value;
  const parent = readAt(root, tokens.slice(0, -1));
  const last = tokens[tokens.length - 1]!;
  if (Array.isArray(parent)) {
    if (value === SKIP) parent.splice(Number(last), 1);
    else parent[Number(last)] = value;
  } else if (isRecord(parent)) {
    if (value === SKIP) delete parent[last];
    else parent[last] = value;
  }
  return root;
}

const REBUILD = new Set(["type", "format", "pattern", "minLength", "maxLength", "minimum", "maximum", "exclusiveMinimum", "exclusiveMaximum", "multipleOf", "minItems", "maxItems", "uniqueItems", "minProperties"]);

/** The schema node an issue is about: the keyword's parent when the pointer ends in the keyword. */
function nodeOfIssue(handle: SchemaHandle, issue: SchemaIssue): Node {
  const parts = pointerParts(issue.schemaPointer);
  const last = parts[parts.length - 1];
  const aliases = new Set([issue.keyword, "nullable", "x-nullable", "items", "additionalItems", "minimum", "maximum"]);
  const pointer = last !== undefined && aliases.has(last) ? pointerParent(issue.schemaPointer) : issue.schemaPointer;
  return handle.deref({ $ref: pointer });
}

/** One pass over the issues, each fixed where it sits. Returns undefined when nothing could be changed. */
function repair(ctx: Ctx, value: unknown, issues: readonly SchemaIssue[]): unknown | undefined {
  let root = clone(value);
  const composed = issues.filter((issue) => issue.keyword === "oneOf" || issue.keyword === "anyOf").map((issue) => issue.instancePath);
  const under = (path: string): boolean => composed.some((prefix) => path === prefix || path.startsWith(`${prefix}/`));
  let changed = false;
  const fixer: Ctx = { ...ctx, plan: { ...ctx.plan, examples: false, edge: -1 }, invented: [], fromExample: [], visiting: new Map() };
  // Deletions last to first so array indexes stay true.
  const ordered = [...issues].sort((a, b) => (a.instancePath < b.instancePath ? 1 : a.instancePath > b.instancePath ? -1 : 0));
  for (const issue of ordered) {
    if (under(issue.instancePath)) continue;
    const tokens = tokensOf(issue.instancePath);
    const params = issue.params ?? {};
    if (issue.keyword === "required" && typeof params.missingProperty === "string") {
      const owner = nodeOfIssue(ctx.handle, issue);
      const flat = flatten(ctx, owner);
      const raw = isRecord(flat.properties) ? flat.properties[params.missingProperty] : undefined;
      const made = build(fixer, raw ?? {}, pointerInto(issue.instancePath, params.missingProperty), params.missingProperty, tokens.length + 1);
      if (made === SKIP) continue;
      root = writeAt(root, [...tokens, params.missingProperty], made);
      changed = true;
    } else if (issue.keyword === "additionalProperties" && typeof params.additionalProperty === "string") {
      root = writeAt(root, [...tokens, params.additionalProperty], SKIP);
      changed = true;
    } else if (issue.keyword === "readOnly" || issue.keyword === "writeOnly") {
      root = writeAt(root, tokens, SKIP);
      changed = true;
    } else if (issue.keyword === "enum" && Array.isArray(params.allowedValues) && params.allowedValues.length > 0) {
      root = writeAt(root, tokens, clone(params.allowedValues[0]));
      changed = true;
    } else if (issue.keyword === "const" && "allowedValue" in params) {
      root = writeAt(root, tokens, clone(params.allowedValue));
      changed = true;
    } else if (REBUILD.has(issue.keyword)) {
      const made = build(fixer, nodeOfIssue(ctx.handle, issue), issue.instancePath, tokens[tokens.length - 1] ?? "value", tokens.length);
      if (made === SKIP || sameJson(made, readAt(root, tokens))) continue;
      root = writeAt(root, tokens, made);
      changed = true;
    }
  }
  return changed ? root : undefined;
}

/* ------------------------------------------------------------ generateValue */

export interface ValueOptions {
  /** The property name the value is for; it only shapes invented strings ("email_4821"). */
  name?: string;
  /** Force this branch of a oneOf or anyOf at the root of the schema. */
  rootBranch?: number;
}

/** Added to DESIGN 3.3: `tags` carries what the mode did ("boundary:maxLength:/name", "negative:/body/amount"). */
type Ok<T> = Extract<Generated<T>, { ok: true }>;

function plansFor(mode: ValueMode, seed: number, rootBranch: number | undefined, edges: number): Plan[] {
  const base = rootBranch === undefined ? {} : { rootBranch };
  if (mode === "boundary") {
    const plans: Plan[] = [];
    for (let turn = 0; turn < Math.min(edges, 3); turn += 1) plans.push({ ...base, examples: true, shift: 0, edge: (Math.abs(seed - 1) + turn) % edges, optionals: "bounded" });
    plans.push({ ...base, examples: true, shift: 0, edge: -1, optionals: "none" });
    if (plans.length < 4) plans.push({ ...base, examples: false, shift: 0, edge: -1, optionals: "none" });
    return plans;
  }
  const optionals: Plan["optionals"] = mode === "full" ? "all" : mode === "examples" ? "examples" : "none";
  return [
    { ...base, examples: true, shift: 0, edge: -1, optionals },
    { ...base, examples: false, shift: 0, edge: -1, optionals },
    { ...base, examples: false, shift: 1, edge: -1, optionals: optionals === "all" ? "none" : optionals },
    { ...base, examples: false, shift: 2, edge: -1, optionals: "none" },
  ];
}

function describe(issue: SchemaIssue): string {
  return `${issue.keyword} at ${issue.instancePath === "" ? "the root" : issue.instancePath}: ${issue.message}`;
}

/**
 * A value that validates against `schema` in `direction`, or a typed refusal. Deterministic for a
 * seed. Source order: the node's example, its default, const or the first enum value, then a
 * value made from type and format; objects carry their required properties (all of them in
 * "full"); oneOf and anyOf take the first branch whose value passes the whole schema.
 */
export function generateValue(schema: SchemaHandle, mode: ValueMode, seed: number, direction: Direction, options: ValueOptions = {}): Generated<JsonValue> {
  const name = options.name ?? "value";
  const run = (plan: Plan, salt: string): { ctx: Ctx; value: Built } => {
    const ctx: Ctx = {
      handle: schema, direction, random: seededRandom(`${seed}:${schema.pointer}:${name}:${salt}`), plan,
      invented: [], fromExample: [], edgeCount: 0, nodes: 0, visiting: new Map(),
    };
    return { ctx, value: build(ctx, schema.node(), "", name, 0) };
  };
  let edges = 0;
  if (mode === "boundary") {
    // Count pass: -2 counts every opportunity and takes none.
    edges = run({ examples: true, shift: 0, edge: -2, optionals: "bounded", ...(options.rootBranch === undefined ? {} : { rootBranch: options.rootBranch }) }, "count").ctx.edgeCount;
  }
  let tries = 0;
  let firstIssue: SchemaIssue | undefined;
  let skipped = false;
  const seenValues: string[] = [];
  for (const plan of plansFor(mode, seed, options.rootBranch, edges)) {
    if (tries >= MAX_TRIES) break;
    const { ctx, value } = run(plan, "build");
    if (value === SKIP) {
      skipped = true;
      continue;
    }
    const text = JSON.stringify(value);
    if (seenValues.includes(text)) continue;
    seenValues.push(text);
    const issues = schema.validate(value, direction);
    tries += 1;
    const tags = ctx.edgeHit === undefined ? undefined : [`boundary:${ctx.edgeHit}`];
    const ok = (final: unknown, repaired: boolean): Ok<JsonValue> => ({
      ok: true,
      value: final as JsonValue,
      built: repaired ? builtOf(final, ctx) : { invented: ctx.invented, fromExample: ctx.fromExample, fromPool: [] },
      seed,
      ...(tags ? { tags } : {}),
    });
    if (issues.length === 0) return ok(value, false);
    firstIssue ??= issues[0];
    if (tries >= MAX_TRIES) break;
    const fixed = repair(ctx, value, issues);
    if (fixed === undefined) continue;
    const fixedText = JSON.stringify(fixed);
    if (seenValues.includes(fixedText)) continue;
    seenValues.push(fixedText);
    tries += 1;
    if (schema.validate(fixed, direction).length === 0) return ok(fixed, true);
  }
  if (firstIssue) return { ok: false, reason: `no value passes the schema after ${tries} tries: ${describe(firstIssue)}`, pointer: firstIssue.schemaPointer };
  return { ok: false, reason: skipped ? "the schema allows no value in this direction (every branch is closed, read-only, or recursive without an end)" : "no value could be built", pointer: schema.pointer };
}

/** After a repair the leaf list is rebuilt from the value: a leaf the first build took from an example stays one. */
function builtOf(value: unknown, ctx: Ctx): BuiltMap {
  const example = new Set(ctx.fromExample);
  const invented: string[] = [];
  const fromExample: string[] = [];
  const walk = (at: unknown, path: string): void => {
    if (example.has(path)) {
      fromExample.push(path);
      return;
    }
    if (Array.isArray(at) && at.length > 0) at.forEach((item, index) => walk(item, pointerInto(path, index)));
    else if (isRecord(at) && Object.keys(at).length > 0) for (const [key, item] of Object.entries(at)) walk(item, pointerInto(path, key));
    else invented.push(path);
  };
  walk(value, "");
  return { invented, fromExample, fromPool: [] };
}

/* --------------------------------------------------------------- value pool */

function singularOf(word: string): string {
  const lower = word.toLowerCase();
  if (lower.endsWith("ies")) return `${lower.slice(0, -3)}y`;
  if (lower.endsWith("ses") || lower.endsWith("xes")) return lower.slice(0, -2);
  return lower.endsWith("s") && !lower.endsWith("ss") ? lower.slice(0, -1) : lower;
}

const squash = (text: string): string => text.toLowerCase().replace(/[^a-z0-9]/g, "");

/** The literal segments of a route template in order, without version segments ("v1"). */
export function resourceWordsOf(template: string, before?: string): string[] {
  const out: string[] = [];
  for (const segment of template.split("/")) {
    if (segment === "") continue;
    if (segment.includes("{")) {
      if (before !== undefined && segment.includes(`{${before}}`)) break;
      continue;
    }
    if (/^v\d+$/i.test(segment)) continue;
    out.push(segment);
  }
  return out;
}

interface PoolEntry { resource: string; field: string; value: JsonValue }

/**
 * Ids and field values a target returned. `offer` reads a 2xx JSON response: every scalar field
 * of the body, of an object under it, and of the items of an array under it, filed under the last
 * resource word of the operation's path. `take` answers a path or query parameter: `id` with the
 * resource the parameter sits behind, `<resource>_id` and `<resource>Id` with that resource's
 * `id`, any other name with a field of the same name. The newest value that passes the wanted
 * schema wins.
 */
export function createValuePool(contract: Contract): ValuePool {
  const entries: PoolEntry[] = [];
  const file = (resource: string, value: unknown, depth: number): void => {
    if (Array.isArray(value)) {
      for (const item of value.slice(0, 50)) if (isRecord(item)) file(resource, item, depth + 1);
      return;
    }
    if (!isRecord(value)) return;
    for (const [field, item] of Object.entries(value)) {
      if (typeof item === "string" || typeof item === "number") entries.push({ resource, field: squash(field), value: item });
      else if (depth < 2 && Array.isArray(item)) file(resource, item, depth + 1);
      else if (depth < 2 && isRecord(item)) file(singularOf(field), item, depth + 1);
    }
  };
  return {
    offer(operationKey: string, exchange: Exchange): void {
      const operation = contract.operation(operationKey as OperationKey);
      const response = exchange.response;
      if (!operation || !response || response.status < 200 || response.status > 299) return;
      const body = bodyJson(response);
      if (!body.ok) return;
      const words = resourceWordsOf(operation.node.route.path);
      file(singularOf(words[words.length - 1] ?? ""), body.value, 0);
    },
    take(want: ValueWant): JsonValue | undefined {
      const name = squash(want.name);
      const behind = singularOf(want.resourceWords[want.resourceWords.length - 1] ?? "");
      const named = name.endsWith("id") && name.length > 2 ? name.slice(0, -2) : undefined;
      for (let index = entries.length - 1; index >= 0; index -= 1) {
        const entry = entries[index]!;
        const hit =
          (name === "id" && entry.field === "id" && squash(entry.resource) === squash(behind)) ||
          (named !== undefined && entry.field === "id" && squash(entry.resource) === named) ||
          (name !== "id" && entry.field === name);
        if (hit && want.schema.validate(entry.value, "request").length === 0) return entry.value;
      }
      return undefined;
    },
  };
}

/* ------------------------------------------------------------- generateCall */

/** Media kinds a case can carry as a JSON value and `encodeBody` can write. */
export const SENDABLE: ReadonlySet<string> = new Set(["json", "form", "multipart", "text", "bytes", "jsonl"]);

/** The request media type a case uses: the one generated clients send when it can be written, else the first that can. */
export function chosenMedia(operation: ContractOperation, mediaType?: string): ContractMedia | undefined {
  const media = operation.body?.media ?? [];
  if (mediaType !== undefined) return media.find((entry) => entry.mediaType === mediaType);
  const chosen = operation.node.body?.chosen;
  const first = chosen === undefined ? undefined : media[chosen];
  if (first && SENDABLE.has(first.kind)) return first;
  return media.find((entry) => SENDABLE.has(entry.kind));
}

/** The concrete path of a call with every `{name}` replaced by its encoded segment, without a base path. */
export function concretePath(operation: ContractOperation, input: Pick<CaseInput, "path">): string {
  let path = operation.node.route.path;
  for (const param of operation.params) {
    if (param.decl.in !== "path") continue;
    const segment = encodeParam(param, input.path[param.decl.wire]).pathSegment;
    path = path.split(`{${param.decl.wire}}`).join(segment ?? "");
  }
  return path;
}

/** The request a client following the document sends for this input, as the kernel records one. Added to DESIGN 3.3. */
export function wireRequestOf(operation: ContractOperation, input: CaseInput): WireRequest {
  const query: Array<[string, string]> = [];
  const headers: Array<[string, string]> = [];
  const cookies: string[] = [];
  for (const param of operation.params) {
    const { decl } = param;
    if (decl.in === "query") query.push(...(encodeParam(param, input.query[decl.wire]).query ?? []));
    else if (decl.in === "header") {
      const text = input.headers[decl.wire];
      if (text !== undefined) headers.push([decl.wire.toLowerCase(), text]);
    } else if (decl.in === "cookie") {
      const cookie = encodeParam(param, input.cookies[decl.wire]).cookie;
      if (cookie !== undefined) cookies.push(cookie);
    }
  }
  if (cookies.length > 0) headers.push(["cookie", cookies.join("; ")]);
  let bodyBase64 = "";
  let bodyBytes = 0;
  const media = input.body === undefined ? undefined : chosenMedia(operation, input.mediaType);
  if (media) {
    const encoded = encodeBody(media, input.body);
    headers.push(["content-type", encoded.contentType]);
    bodyBase64 = Buffer.from(encoded.bytes).toString("base64");
    bodyBytes = encoded.bytes.length;
  }
  return { method: operation.node.route.method.toUpperCase(), path: concretePath(operation, input), query: queryText(query), headers, bodyBase64, bodyBytes, httpVersion: "1.1" };
}

export interface CallProblem { reason: string; pointer: JsonPointer; where: string }

/**
 * The invariant of DESIGN 4.2, as a function: every parameter of the input encodes, decodes back
 * to the same value and passes its schema; every required parameter is there; the body passes the
 * schema of its media type, also after it went through the form or multipart codec. [] is a pass.
 */
export function callProblems(operation: ContractOperation, input: CaseInput): CallProblem[] {
  const problems: CallProblem[] = [];
  const request = wireRequestOf(operation, input);
  const table = compileRoutes([{ method: request.method, path: operation.node.route.path, value: operation.key }]);
  const route = matchRoute(table, request.method, request.path);
  const pathValues = route.kind === "match" ? route.params : {};
  if (route.kind !== "match") problems.push({ reason: `the path ${request.path} does not route back to ${operation.node.route.path}`, pointer: operation.node.pointer, where: "/path" });
  const maps = { path: input.path, query: input.query, header: input.headers, cookie: input.cookies } as const;
  const slot = { path: "/path", query: "/query", header: "/headers", cookie: "/cookies" } as const;
  for (const param of operation.params) {
    const { decl } = param;
    const where = pointerInto(slot[decl.in], decl.wire);
    const given = (maps[decl.in] as Record<string, unknown>)[decl.wire];
    if (given === undefined) {
      if (decl.required) problems.push({ reason: `the required ${decl.in} parameter "${decl.wire}" has no value`, pointer: decl.pointer, where });
      continue;
    }
    const decoded = decodeParam(param, request, pathValues);
    if (!decoded.ok) {
      problems.push({ reason: `the ${decl.in} parameter "${decl.wire}" does not decode back: ${decoded.detail}`, pointer: decl.pointer, where });
      continue;
    }
    if (!decoded.present) {
      problems.push({ reason: `the ${decl.in} parameter "${decl.wire}" is not on the wire after encoding`, pointer: decl.pointer, where });
      continue;
    }
    if (decl.in !== "header" && !sameJson(decoded.value, given)) {
      problems.push({ reason: `the ${decl.in} parameter "${decl.wire}" decodes back to a different value`, pointer: decl.pointer, where });
      continue;
    }
    const issues = param.schema.validate(decoded.value, "request");
    if (issues.length > 0) problems.push({ reason: `the ${decl.in} parameter "${decl.wire}" fails its schema: ${describe(issues[0]!)}`, pointer: issues[0]!.schemaPointer, where: `${where}${issues[0]!.instancePath}` });
  }
  const body = operation.body;
  if (input.body === undefined) {
    if (body?.required && body.media.length > 0) problems.push({ reason: "the required request body has no value", pointer: operation.node.pointer, where: "/body" });
    return problems;
  }
  const media = chosenMedia(operation, input.mediaType);
  if (!media) {
    problems.push({ reason: body ? `no declared request media type can be written${input.mediaType ? ` as ${input.mediaType}` : ""}` : "the operation declares no request body", pointer: operation.node.pointer, where: "/body" });
    return problems;
  }
  if (!media.schema) return problems;
  const issues = media.schema.validate(input.body, "request");
  if (issues.length > 0) {
    problems.push({ reason: `the body fails its schema: ${describe(issues[0]!)}`, pointer: issues[0]!.schemaPointer, where: `/body${issues[0]!.instancePath}` });
    return problems;
  }
  if (media.kind === "form" || media.kind === "multipart") {
    const back = decodeBody([media], request);
    if (!back.ok) problems.push({ reason: `the ${media.kind} body does not decode back: ${back.detail}`, pointer: media.pointer, where: "/body" });
    else {
      const again = media.schema.validate(back.value, "request");
      if (again.length > 0) problems.push({ reason: `the ${media.kind} body fails its schema after encoding: ${describe(again[0]!)}`, pointer: again[0]!.schemaPointer, where: `/body${again[0]!.instancePath}` });
    }
  }
  return problems;
}

export interface CallOptions {
  /** Optional parameters to add whatever the mode says, by pointer into the input ("/query/filter"). */
  include?: readonly string[];
  /** Force this branch of a oneOf or anyOf at the root of the body schema. */
  bodyBranch?: number;
  mediaType?: string;
}

function headerTextOf(param: ContractParam, value: unknown): string | undefined {
  return encodeParam(param, value).header;
}

interface Draft { input: CaseInput; built: { invented: string[]; fromExample: string[]; fromPool: string[] }; tags: string[] }

function draftCall(operation: ContractOperation, mode: ValueMode, seed: number, pool: ValuePool | undefined, options: CallOptions): Draft | { ok: false; reason: string; pointer: JsonPointer } {
  const input: CaseInput = { path: {}, query: {}, headers: {}, cookies: {} };
  const built = { invented: [] as string[], fromExample: [] as string[], fromPool: [] as string[] };
  const tags: string[] = [];
  const include = new Set(options.include ?? []);
  const slot = { path: "/path", query: "/query", header: "/headers", cookie: "/cookies" } as const;
  const note = (base: string, result: Ok<JsonValue>): void => {
    for (const path of result.built.invented) built.invented.push(`${base}${path}`);
    for (const path of result.built.fromExample) built.fromExample.push(`${base}${path}`);
    for (const tag of result.tags ?? []) tags.push(tag.replace(/^(boundary:[^:]+:)/, `$1${base}`));
  };
  // Boundary takes one edge per call: the seed picks which part of the call carries it.
  const bounded: string[] = [];
  if (mode === "boundary") {
    for (const param of operation.params) if (param.decl.required || isBounded(param.schema.node())) bounded.push(pointerInto(slot[param.decl.in], param.decl.wire));
    if (chosenMedia(operation, options.mediaType)?.schema) bounded.push("/body");
  }
  const carrier = bounded.length > 0 ? bounded[Math.abs(seed - 1) % bounded.length] : undefined;
  const modeAt = (where: string): ValueMode => (mode !== "boundary" ? mode : where === carrier ? "boundary" : "required");
  const edgeSeed = bounded.length > 0 ? Math.floor(Math.abs(seed - 1) / bounded.length) + 1 : seed;

  for (const param of operation.params) {
    const { decl } = param;
    const where = pointerInto(slot[decl.in], decl.wire);
    const target = decl.in === "path" ? input.path : decl.in === "query" ? input.query : decl.in === "cookie" ? input.cookies : undefined;
    const put = (value: unknown): void => {
      if (target) target[decl.wire] = value;
      else {
        const text = headerTextOf(param, value);
        if (text !== undefined) input.headers[decl.wire] = text;
      }
    };
    const optional = !decl.required && decl.in !== "path";
    const here = modeAt(where);
    if (optional && !include.has(where)) {
      const wanted = mode === "full" || (mode === "examples" && param.examples.length > 0) || (mode === "boundary" && where === carrier && isBounded(param.schema.node()));
      if (!wanted) continue;
    }
    if (decl.in === "path" && pool) {
      const taken = pool.take({ name: decl.wire, schema: param.schema, resourceWords: resourceWordsOf(operation.node.route.path, decl.wire) });
      if (taken !== undefined) {
        put(taken);
        built.fromPool.push(where);
        continue;
      }
    }
    if (param.examples.length > 0 && here !== "boundary") {
      put(clone(param.examples[0]));
      built.fromExample.push(where);
      continue;
    }
    const made = generateValue(param.schema, here, here === "boundary" ? edgeSeed : seed, "request", { name: decl.wire });
    if (!made.ok) {
      if (optional) continue;
      return { ok: false, reason: `the ${decl.in} parameter "${decl.wire}": ${made.reason}`, pointer: made.pointer };
    }
    put(made.value);
    note(where, made);
  }

  const media = chosenMedia(operation, options.mediaType);
  if (operation.body && operation.body.media.length > 0) {
    if (!media) {
      if (operation.body.required) return { ok: false, reason: `unsupported media type: ${operation.body.media.map((entry) => entry.mediaType).join(", ")}`, pointer: operation.body.media[0]!.pointer };
    } else {
      if (operation.body.media.length > 1) input.mediaType = media.mediaType;
      const here = modeAt("/body");
      if (media.examples.length > 0 && here === "examples" && options.bodyBranch === undefined) {
        input.body = clone(media.examples[(Math.abs(seed) + media.examples.length - 1) % media.examples.length]);
        built.fromExample.push("/body");
      } else if (!media.schema) {
        input.body = media.kind === "json" || media.kind === "form" || media.kind === "multipart" ? {} : media.kind === "jsonl" ? [] : "lockstep";
        built.invented.push("/body");
      } else {
        const made = generateValue(media.schema, here, here === "boundary" ? edgeSeed : seed, "request", { name: "body", ...(options.bodyBranch === undefined ? {} : { rootBranch: options.bodyBranch }) });
        if (!made.ok) return { ok: false, reason: `the ${media.mediaType} body: ${made.reason}`, pointer: made.pointer };
        input.body = made.value;
        note("/body", made);
      }
    }
  }
  return { input, built, tags };
}

/* ----------------------------------------------------------------- negative */

interface Plant { kind: "drop-required" | "wrong-type" | "unknown-field"; where: string; apply(input: CaseInput): void }

function plantsFor(operation: ContractOperation, input: CaseInput): Plant[] {
  const plants: Plant[] = [];
  const slot = { path: "/path", query: "/query", header: "/headers", cookie: "/cookies" } as const;
  for (const param of operation.params) {
    const { decl } = param;
    if (decl.in === "path") continue;
    const where = pointerInto(slot[decl.in], decl.wire);
    const mapOf = (target: CaseInput): Record<string, unknown> => (decl.in === "query" ? target.query : decl.in === "header" ? target.headers : target.cookies) as Record<string, unknown>;
    if (mapOf(input)[decl.wire] === undefined) continue;
    if (decl.required) plants.push({ kind: "drop-required", where, apply: (target) => { delete mapOf(target)[decl.wire]; } });
    const type = typeOf(param.schema.node());
    if ((type === "integer" || type === "number" || type === "boolean") && param.contentMediaType === undefined) {
      plants.push({ kind: "wrong-type", where, apply: (target) => { mapOf(target)[decl.wire] = "not-a-number"; } });
    }
  }
  const media = input.body === undefined ? undefined : chosenMedia(operation, input.mediaType);
  if (media?.schema && media.kind === "json") {
    const handle = media.schema;
    const walk = (raw: unknown, value: unknown, path: string, depth: number): void => {
      if (depth > 4) return;
      const node = flatten({ handle }, raw);
      if (Array.isArray(node.oneOf) || Array.isArray(node.anyOf)) return;
      if (isRecord(value) && typeOf(node) === "object") {
        const properties = isRecord(node.properties) ? node.properties : {};
        const required = Array.isArray(node.required) ? (node.required as unknown[]) : [];
        for (const name of required) {
          if (typeof name === "string" && name in value) plants.push({ kind: "drop-required", where: pointerInto(path, name), apply: (target) => { writeAt(target, tokensOf(pointerInto(path, name)), SKIP); } });
        }
        if (node.additionalProperties === false) {
          const where = pointerInto(path, "lockstep_unknown_field");
          plants.push({ kind: "unknown-field", where, apply: (target) => { writeAt(target, tokensOf(where), "x"); } });
        }
        for (const [name, child] of Object.entries(value)) if (name in properties) walk(properties[name], child, pointerInto(path, name), depth + 1);
        return;
      }
      const type = typeOf(node);
      if (Array.isArray(node.type) || node.nullable === true || "const" in node || Array.isArray(node.enum)) return;
      if (typeof value === "string" && type === "string") plants.push({ kind: "wrong-type", where: path, apply: (target) => { writeAt(target, tokensOf(path), 12345); } });
      else if (typeof value === "number" && (type === "integer" || type === "number")) plants.push({ kind: "wrong-type", where: path, apply: (target) => { writeAt(target, tokensOf(path), "not-a-number"); } });
      else if (typeof value === "boolean" && type === "boolean") plants.push({ kind: "wrong-type", where: path, apply: (target) => { writeAt(target, tokensOf(path), "not-a-boolean"); } });
    };
    walk(handle.node(), input.body, "/body", 0);
  }
  return plants;
}

/** The planted fault must be the only one, and it must sit where the tag says. */
function plantedAlone(operation: ContractOperation, input: CaseInput, plant: Plant): boolean {
  const problems = callProblems(operation, input);
  if (problems.length === 0) return false;
  const parent = plant.kind === "wrong-type" ? plant.where : plant.where.slice(0, plant.where.lastIndexOf("/"));
  return problems.every((problem) => problem.where === plant.where || problem.where === parent || problem.where.startsWith(`${plant.where}/`));
}

/* -------------------------------------------------------------------- calls */

/**
 * One call the contract accepts. Path parameters come from the pool first, then a declared
 * example, then a generated value; query, header and cookie parameters are sent when required,
 * when the mode is "full", or in "examples" when the parameter declares an example. The body is
 * always sent when the operation declares one that can be written.
 *
 * The invariant is checked here before anything is returned: for every mode except "negative" an
 * ok result has no `callProblems`. "negative" returns a call that was valid until exactly one
 * fault was planted (a required field dropped, a scalar of the wrong type, an unknown field where
 * additionalProperties is false); the tags name it: "negative:<pointer into the input>" and
 * "negative-kind:<kind>".
 *
 * No header is invented: a header (an idempotency key included) is in the input only when the
 * operation declares it and the mode sends it.
 */
export function generateCall(operation: ContractOperation, mode: GenMode, seed: number, pool?: ValuePool, options: CallOptions = {}): Generated<CaseInput> {
  if (mode === "negative") {
    // The smallest valid call first; the fullest when the smallest has nothing a fault can be planted in.
    let refusal: Generated<CaseInput> | undefined;
    for (const from of ["required", "full"] as const) {
      const base = generateCall(operation, from, seed, pool, options);
      if (!base.ok) {
        refusal ??= base;
        continue;
      }
      const plants = plantsFor(operation, base.value);
      for (let turn = 0; turn < plants.length; turn += 1) {
        const plant = plants[(Math.abs(seed - 1) + turn) % plants.length]!;
        const input = clone(base.value);
        plant.apply(input);
        if (!plantedAlone(operation, input, plant)) continue;
        return { ok: true, value: input, built: base.built, seed, tags: [`negative:${plant.where}`, `negative-kind:${plant.kind}`] };
      }
    }
    if (refusal) return refusal;
    return { ok: false, reason: "the operation has no place where one fault can be planted (no required field, no typed scalar, no closed object)", pointer: operation.node.pointer };
  }
  const draft = draftCall(operation, mode, seed, pool, options);
  if ("ok" in draft) return draft;
  const problems = callProblems(operation, draft.input);
  if (problems.length > 0) {
    // An optional parameter that cannot make the round trip is left out; anything else is a refusal.
    let input = draft.input;
    let left = problems;
    for (const problem of problems) {
      const param = operation.params.find((entry) => !entry.decl.required && entry.decl.in !== "path" && problem.where.startsWith(pointerInto({ query: "/query", header: "/headers", cookie: "/cookies", path: "/path" }[entry.decl.in], entry.decl.wire)));
      if (!param || (options.include ?? []).some((where) => problem.where.startsWith(where))) continue;
      input = clone(input);
      delete ((param.decl.in === "query" ? input.query : param.decl.in === "header" ? input.headers : input.cookies) as Record<string, unknown>)[param.decl.wire];
    }
    if (input !== draft.input) left = callProblems(operation, input);
    if (left.length > 0) return { ok: false, reason: left[0]!.reason, pointer: left[0]!.pointer };
    const kept = (paths: readonly string[]): string[] => paths.filter((path) => readAt(input, tokensOf(path)) !== undefined);
    return { ok: true, value: input, built: { invented: kept(draft.built.invented), fromExample: kept(draft.built.fromExample), fromPool: kept(draft.built.fromPool) }, seed, ...(draft.tags.length ? { tags: draft.tags } : {}) };
  }
  return { ok: true, value: draft.input, built: draft.built, seed, ...(draft.tags.length ? { tags: draft.tags } : {}) };
}

/**
 * Not public. A value for one subschema of `handle`, not validated: serialize.ts builds list
 * items with it and then validates the whole page against the response schema.
 */
export function buildUnchecked(handle: SchemaHandle, raw: unknown, direction: Direction, seed: number, name: string): JsonValue | undefined {
  for (const examples of [true, false]) {
    const ctx: Ctx = {
      handle, direction, random: seededRandom(`${seed}:${handle.pointer}:${name}:item`), plan: { examples, shift: 0, edge: -1, optionals: "all" },
      invented: [], fromExample: [], edgeCount: 0, nodes: 0, visiting: new Map(),
    };
    const value = build(ctx, raw, "", name, 1);
    if (value !== SKIP) return value as JsonValue;
  }
  return undefined;
}

/** Not public. The node with its allOf members folded in, for a walk over a schema next to a value. */
export function flatNode(handle: SchemaHandle, raw: unknown): Readonly<Record<string, unknown>> {
  return flatten({ handle }, raw);
}

/** Not public. The declared JSON type of a node, inferred from its keywords when `type` is absent. */
export function nodeType(node: Readonly<Record<string, unknown>>): string | undefined {
  return typeOf(node);
}
