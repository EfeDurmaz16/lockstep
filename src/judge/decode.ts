/**
 * The decode judge: what the subject handed back, against the response it received itself.
 *
 * Pure: no clock, no random, no I/O. The wire body is read from the recorded exchange; the
 * returned value is `Outcome.value` (or `Outcome.items` for an iterate call).
 *
 * No field is ignored. Ids and timestamps are compared, because the value is compared with the
 * response of the same call and never with another run.
 *
 * Words:
 * - wire: the JSON body of the recorded response.
 * - value: what the subject returned for the call.
 * - declared: a property the response schema names at that level. Where a level names none (a
 *   free-form object), every key the wire carries is compared.
 * - response map: how the subject's keys relate to wire keys (SubjectCapabilities.responseMap).
 */
import { decodeBody } from "../contract/params.js";
import { pickResponse } from "../contract/responses.js";
import type { Contract, ContractOperation, SchemaHandle } from "../contract/types.js";
import { isRecord } from "../source/json.js";
import { escapePointerPart, type JsonPointer } from "../source/pointers.js";
import type { Matcher } from "../cases/types.js";
import { bodyText, type Exchange } from "../wirekit/exchange.js";
import type { Outcome, TypedError } from "../wirekit/protocol.js";
import type { JudgeContext, RawIssue } from "./types.js";

const SHOWN = 120;
/** At most this many issues for one call: a list of 10,000 broken rows is one cause, not 10,000. */
const MAX_ISSUES = 50;

/* ------------------------------------------------------------------ wire */

type ReviverContext = { source?: string } | undefined;

/**
 * JSON.parse, except that an integer literal a double cannot hold exactly comes back as a bigint
 * (the reviver's `context.source`, Node 21 and later). Without it an int64 above 2^53 would be
 * rounded on both sides of the comparison and a changed value would look equal.
 */
export function parseWireJson(text: string): { ok: true; value: unknown } | { ok: false } {
  if (text.trim() === "") return { ok: false };
  const reviver = function (this: unknown, _key: string, value: unknown, context?: ReviverContext): unknown {
    if (typeof value === "number" && !Number.isSafeInteger(value) && context?.source !== undefined && /^-?\d+$/.test(context.source)) return BigInt(context.source);
    return value;
  };
  try {
    return { ok: true, value: (JSON.parse as (text: string, reviver: unknown) => unknown)(text, reviver) };
  } catch {
    return { ok: false };
  }
}

/** Words for an excerpt that are not a JSON value ("5 items"). */
class Phrase {
  constructor(readonly text: string) {}
}

function show(value: unknown, ctx: JudgeContext): string {
  let text: string;
  if (value === undefined) text = "absent";
  else if (value instanceof Phrase) text = value.text;
  else if (typeof value === "bigint") text = value.toString();
  else {
    try {
      text = JSON.stringify(value, (_key, inner: unknown) => (typeof inner === "bigint" ? inner.toString() : inner)) ?? String(value);
    } catch {
      text = String(value);
    }
  }
  const clean = ctx.redact(text);
  return clean.length > SHOWN ? `${clean.slice(0, SHOWN)}...` : clean;
}

/** `expected` and `observed` of one issue; never equal, also after clipping and redaction. */
function sides(expected: unknown, observed: unknown, ctx: JudgeContext): { expected: string; observed: string } {
  const a = show(expected, ctx);
  const b = show(observed, ctx);
  return { expected: a, observed: a === b ? `${b} (another value; the part shown is the same)` : b };
}

/* ---------------------------------------------------------------- schema */

/** A schema node with the pointer of that node in the document. Shared with types-ts.ts; not public. */
export interface SchemaAt {
  handle: SchemaHandle;
  node: Readonly<Record<string, unknown>>;
  pointer: JsonPointer;
}

function child(at: SchemaAt, raw: unknown, ...tokens: Array<string | number>): SchemaAt {
  if (isRecord(raw) && typeof raw.$ref === "string" && raw.$ref.startsWith("#")) return { handle: at.handle, node: at.handle.deref(raw), pointer: raw.$ref as JsonPointer };
  let pointer: string = at.pointer;
  for (const token of tokens) pointer = `${pointer}/${escapePointerPart(String(token))}`;
  return { handle: at.handle, node: isRecord(raw) ? raw : {}, pointer: pointer as JsonPointer };
}

/** The node itself and every allOf, oneOf and anyOf branch below it, each with its own pointer. */
function branches(at: SchemaAt, depth = 0): SchemaAt[] {
  const out: SchemaAt[] = [at];
  if (depth > 8) return out;
  for (const word of ["allOf", "oneOf", "anyOf"] as const) {
    const list = at.node[word];
    if (!Array.isArray(list)) continue;
    list.forEach((raw: unknown, index) => out.push(...branches(child(at, raw, word, index), depth + 1)));
  }
  return out;
}

/** The properties declared at this level, or undefined when the level declares none. */
export function declaredProperties(at: SchemaAt | undefined): Map<string, SchemaAt> | undefined {
  if (!at) return undefined;
  const out = new Map<string, SchemaAt>();
  for (const branch of branches(at)) {
    if (!isRecord(branch.node.properties)) continue;
    for (const [name, raw] of Object.entries(branch.node.properties)) if (!out.has(name)) out.set(name, child(branch, raw, "properties", name));
  }
  return out.size ? out : undefined;
}

export function itemSchema(at: SchemaAt | undefined): SchemaAt | undefined {
  if (!at) return undefined;
  for (const branch of branches(at)) if (isRecord(branch.node.items)) return child(branch, branch.node.items, "items");
  return undefined;
}

function formatOf(at: SchemaAt | undefined): string | undefined {
  if (!at) return undefined;
  for (const branch of branches(at)) if (typeof branch.node.format === "string") return branch.node.format;
  return undefined;
}

/* ------------------------------------------------------------- comparing */

type KeyMode = "identity" | "key-normalized";

interface Walk {
  ctx: JudgeContext;
  keys: KeyMode;
  target: JudgeContext["subject"]["target"];
  operationKey: string;
  exchange?: number;
  /** exact matcher: a key the value holds and the expectation does not is a difference. */
  closed: boolean;
  issues: RawIssue[];
  seen: Set<string>;
}

function pointerText(path: ReadonlyArray<string | number>): string {
  return path.map((token) => `/${escapePointerPart(String(token))}`).join("");
}

function raise(walk: Walk, code: RawIssue["code"], kind: string, path: ReadonlyArray<string | number>, expected: unknown, observed: unknown, at?: SchemaAt): void {
  // One issue per cause: the same code at the same place in every row of a list is reported for the first row.
  const cause = `${code} ${path.map((token) => (typeof token === "number" ? "*" : `/${token}`)).join("")}`;
  if (walk.seen.has(cause) || walk.issues.length >= MAX_ISSUES) return;
  walk.seen.add(cause);
  walk.issues.push({
    code, kind, stage: "decode", side: "result", operationKey: walk.operationKey,
    at: { in: "result", pointer: pointerText(path) },
    ...(at ? { schemaPointer: at.pointer } : {}),
    ...sides(expected, observed, walk.ctx),
    ...(walk.exchange !== undefined ? { exchange: walk.exchange } : {}),
    ...(walk.keys === "key-normalized" ? { responseMap: "key-normalized" as const } : {}),
  });
}

const normalKey = (key: string): string => key.toLowerCase().replace(/[_-]/g, "");

/** The Python attribute a wire name becomes in a typed model: fooBar and foo-bar are foo_bar. */
function pythonName(wire: string): string {
  return wire.replace(/([a-z0-9])([A-Z])/g, "$1_$2").replace(/[^A-Za-z0-9_]/g, "_").toLowerCase();
}

/** The key of `value` that holds wire key `wire`, or undefined. */
function findKey(walk: Walk, value: Readonly<Record<string, unknown>>, wire: string): string | undefined {
  if (Object.hasOwn(value, wire)) return wire;
  if (walk.keys === "key-normalized") {
    const wanted = normalKey(wire);
    return Object.keys(value).sort().find((key) => normalKey(key) === wanted);
  }
  if (walk.target === "python") {
    // Python models are compared by alias: the host dumps a model by field name, and the field of
    // wire name "postalCode" is postal_code; a name that is a keyword gets a trailing "_".
    const name = pythonName(wire);
    for (const candidate of [name, `${name}_`, `${wire}_`]) if (Object.hasOwn(value, candidate)) return candidate;
  }
  return undefined;
}

/** null, false, 0, "", [] and {}: what a Go field holds when nothing was decoded into it. */
function isZero(value: unknown): boolean {
  if (value === null || value === undefined || value === false || value === 0 || value === "") return true;
  if (typeof value === "bigint") return value === 0n;
  if (Array.isArray(value)) return value.length === 0;
  return isRecord(value) && Object.keys(value).length === 0;
}

function bigintEqual(walk: Walk, wire: bigint, value: unknown): boolean {
  if (typeof value === "bigint") return value === wire;
  if (typeof value === "string") return value === wire.toString();
  if (typeof value !== "number" || !Number.isInteger(value)) return false;
  if (BigInt(value) === wire) return true;
  // The double nearest to the wire integer. A TypeScript subject held this number itself, so the
  // integer changed inside the subject. For every other subject the value crossed the worker
  // protocol as JSON, which rounds the same way, so the rounding cannot be pinned on the subject.
  if (value === Number(wire)) return walk.target !== "ts";
  return false;
}

function scalarEqual(walk: Walk, wire: unknown, value: unknown, at: SchemaAt | undefined): boolean {
  if (typeof wire === "bigint") return bigintEqual(walk, wire, value);
  if (wire === value) return true;
  if (walk.target === "go" && wire === null && isZero(value)) return true;
  if (typeof wire === "string" && typeof value === "string") {
    const format = formatOf(at);
    if (format === "date-time") {
      // The same instant written another way ("Z" and "+00:00", with and without ".000").
      const a = Date.parse(wire);
      const b = Date.parse(value);
      return !Number.isNaN(a) && a === b;
    }
    return false;
  }
  // The Python host hands a Decimal over as text.
  if (walk.target === "python" && typeof wire === "number" && typeof value === "string" && value.trim() !== "" && Number(value) === wire) return true;
  return false;
}

function changed(walk: Walk, path: ReadonlyArray<string | number>, wire: unknown, value: unknown, at?: SchemaAt): void {
  const last = path[path.length - 1];
  raise(walk, "LS-DEC-VALUE-CHANGED", last === "id" ? "wrong-id" : "value-changed", path, wire, value, at);
}

function compare(walk: Walk, wire: unknown, value: unknown, present: boolean, at: SchemaAt | undefined, path: ReadonlyArray<string | number>): void {
  if (!present || value === undefined) {
    // Go: a field left out of the encoded struct is the zero value, which is what a wire null or zero decodes to.
    if (walk.target === "go" && isZero(wire)) return;
    raise(walk, "LS-DEC-FIELD-DROPPED", "field-dropped", path, wire, undefined, at);
    return;
  }
  if (Array.isArray(wire)) {
    if (!Array.isArray(value)) {
      if (walk.target === "go" && value === null && wire.length === 0) return;
      changed(walk, path, wire, value, at);
      return;
    }
    if (value.length < wire.length) raise(walk, "LS-DEC-ITEMS-DROPPED", "items-dropped", path, new Phrase(`${wire.length} items`), new Phrase(`${value.length} items`), at);
    else if (value.length > wire.length) raise(walk, "LS-DEC-VALUE-CHANGED", "value-changed", path, new Phrase(`${wire.length} items`), new Phrase(`${value.length} items`), at);
    const items = itemSchema(at);
    for (let index = 0; index < Math.min(wire.length, value.length); index += 1) compare(walk, wire[index], value[index], true, items, [...path, index]);
    return;
  }
  if (isRecord(wire)) {
    if (!isRecord(value)) {
      if (walk.target === "go" && value === null && Object.keys(wire).length === 0) return;
      changed(walk, path, wire, value, at);
      return;
    }
    const declared = declaredProperties(at);
    const used = new Set<string>();
    for (const key of Object.keys(wire)) {
      if (declared && !declared.has(key)) continue;
      const found = findKey(walk, value, key);
      if (found !== undefined) used.add(found);
      compare(walk, wire[key], found === undefined ? undefined : value[found], found !== undefined, declared?.get(key), [...path, key]);
    }
    if (walk.closed) {
      for (const key of Object.keys(value).sort()) if (!used.has(key) && value[key] !== undefined) raise(walk, "LS-DEC-VALUE-CHANGED", "value-changed", [...path, key], undefined, value[key]);
    }
    return;
  }
  if (!scalarEqual(walk, wire, value, at)) changed(walk, path, wire, value, at);
}

/* --------------------------------------------------------- result shapes */

/**
 * The value to compare, by target.
 * CLI: the `--json` output; a host that hands the text over unparsed is parsed here.
 * MCP: `structuredContent` (its `result` member when the server wraps one), else the first text
 * block parsed as JSON. The kernel hosts already do both; this covers a result handed over whole.
 */
function resultValue(value: unknown, target: Walk["target"]): unknown {
  if (target === "cli" && typeof value === "string") {
    const parsed = parseWireJson(value);
    return parsed.ok ? parsed.value : value;
  }
  if (target === "mcp" && isRecord(value) && (isRecord(value.structuredContent) || Array.isArray(value.content))) {
    if (isRecord(value.structuredContent)) return "result" in value.structuredContent ? value.structuredContent.result : value.structuredContent;
    const block = (value.content as unknown[]).find((part) => isRecord(part) && part.type === "text" && typeof part.text === "string");
    if (isRecord(block)) {
      const parsed = parseWireJson(block.text as string);
      if (parsed.ok) return parsed.value;
    }
  }
  return value;
}

function isEmptyResult(value: unknown): boolean {
  return value === null || value === undefined || value === "" || (isRecord(value) && Object.keys(value).length === 0);
}

function hasContent(wire: unknown): boolean {
  if (wire === null || wire === undefined) return false;
  if (Array.isArray(wire)) return wire.length > 0;
  if (isRecord(wire)) return Object.keys(wire).length > 0;
  return true;
}

interface WireBody {
  value: unknown;
  schema?: SchemaAt;
}

/** The handle's schema with the pointer of the node `handle.node()` returns: a top-level $ref followed in the document. */
export function rootSchema(contract: Contract, handle: SchemaHandle): SchemaAt {
  let pointer: JsonPointer = handle.pointer;
  for (let hops = 0; hops < 16; hops += 1) {
    const raw = contract.doc.get(pointer);
    if (!isRecord(raw) || typeof raw.$ref !== "string" || !raw.$ref.startsWith("#")) break;
    pointer = raw.$ref as JsonPointer;
  }
  return { handle, node: handle.node(), pointer };
}

/** The JSON body of a 2xx response and the schema the contract declares for its status. */
function wireBody(contract: Contract, operation: ContractOperation, exchange: Exchange): WireBody | undefined {
  const response = exchange.response;
  if (!response || response.status < 200 || response.status >= 300) return undefined;
  const parsed = parseWireJson(bodyText(response));
  if (!parsed.ok) return undefined;
  const picked = pickResponse(operation, response.status).response;
  const decoded = picked ? decodeBody(picked.media, response) : undefined;
  const handle = decoded?.ok ? decoded.media.schema : undefined;
  return { value: parsed.value, ...(handle ? { schema: rootSchema(contract, handle) } : {}) };
}

/** Where the rows of a list page are: the pagination fact's path, else the body itself, else its one array member. */
function itemsPathOf(operation: ContractOperation, wire: unknown): ReadonlyArray<string | number> | undefined {
  const declared = operation.node.pagination?.value.itemsPath;
  if (declared) return declared;
  if (Array.isArray(wire)) return [];
  if (!isRecord(wire)) return undefined;
  const arrays = Object.keys(wire).filter((key) => Array.isArray(wire[key]));
  return arrays.length === 1 ? [arrays[0]!] : undefined;
}

function at(value: unknown, path: ReadonlyArray<string | number>): unknown {
  let current = value;
  for (const token of path) {
    if (Array.isArray(current) && typeof token === "number") current = current[token];
    else if (isRecord(current)) current = current[String(token)];
    else return undefined;
  }
  return current;
}

function schemaAt(schema: SchemaAt | undefined, path: ReadonlyArray<string | number>): SchemaAt | undefined {
  let current = schema;
  for (const token of path) current = typeof token === "number" ? itemSchema(current) : declaredProperties(current)?.get(token);
  return current;
}

/* ------------------------------------------------------------------ judge */

function judgeError(error: TypedError, last: Exchange, ctx: JudgeContext, operationKey: string): RawIssue[] {
  // The host could not make the call (load failed, timed out): nothing the subject decoded.
  if (!error.isSdkError) return [];
  const status = last.response?.status;
  if (status === undefined) return [];
  const base = { stage: "decode" as const, side: "result" as const, operationKey, exchange: last.seq };
  const thrown = `${error.className}: ${error.message}`;
  if (status >= 200 && status < 300) {
    const forward = ctx.case?.expect.mustNotThrow === true;
    return [{
      ...base,
      code: forward ? "LS-DEC-FORWARD-COMPAT" : "LS-DEC-THREW-ON-SUCCESS",
      kind: forward ? "forward-compat" : "threw-on-success",
      at: { in: "result" },
      ...sides(`a value for the ${status} response`, thrown, ctx),
    }];
  }
  if (status >= 400 && error.status !== status) {
    return [{
      ...base, code: "LS-DEC-ERROR-STATUS-LOST", kind: "error-status-lost", at: { in: "status" },
      expected: `an error that carries status ${status}`,
      observed: error.status === undefined ? ctx.redact(`${error.className} with no status`) : `${ctx.redact(error.className)} with status ${error.status}`,
    }];
  }
  return [];
}

function matcherOf(ctx: JudgeContext): Matcher {
  return ctx.case?.expect.decoded ?? { kind: "wire-projection" };
}

/**
 * Judges what one call returned.
 *
 * `last` is the last exchange of the call window. `window` is every exchange of the window, in
 * order; it is read only for an iterate call, whose items are compared with the rows of every page
 * (DESIGN 3.7 has three parameters; the fourth is optional and defaults to the last exchange alone).
 */
export function judgeDecode(outcome: Outcome, last: Exchange, ctx: JudgeContext, window: readonly Exchange[] = [last]): RawIssue[] {
  const operationKey = ctx.call.operationKey;
  if (outcome.kind === "error") return judgeError(outcome.error, last, ctx, operationKey);
  // raw hands the response over unread and stream hands chunks over: neither is a decoded value.
  if (ctx.call.mode === "raw" || ctx.call.mode === "stream") return [];
  const status = last.response?.status;
  if (status === undefined) return [];
  if (status >= 400) {
    return [{
      code: "LS-DEC-ERROR-SWALLOWED", kind: "error-swallowed", stage: "decode", side: "result", operationKey, at: { in: "status" }, exchange: last.seq,
      expected: `an error for the ${status} response`,
      observed: `a returned value: ${show(outcome.value, ctx)}`,
    }];
  }
  if (status < 200 || status >= 300) return [];

  const operation = ctx.contract.operation(operationKey as ContractOperation["key"]);
  const map = ctx.subject.capabilities.responseMap;
  const matcher = matcherOf(ctx);
  const walk: Walk = {
    ctx, keys: map === "key-normalized" ? "key-normalized" : "identity", target: ctx.subject.target, operationKey,
    exchange: last.seq, closed: false, issues: [], seen: new Set(),
  };
  const value = resultValue(outcome.value, walk.target);

  if (matcher.kind === "exact" || matcher.kind === "subset") {
    // The case's author wrote the expected value down; it is compared whatever the response map says.
    walk.closed = matcher.kind === "exact";
    compare(walk, matcher.value, value, true, undefined, []);
    return walk.issues;
  }

  const body = operation ? wireBody(ctx.contract, operation, last) : undefined;

  if (ctx.call.mode === "iterate" || matcher.kind === "items") {
    const pages = ctx.call.mode === "iterate" ? [...window].sort((a, b) => a.seq - b.seq) : [last];
    const rows: unknown[] = [];
    let rowsPath: ReadonlyArray<string | number> | undefined;
    let rowSchema: SchemaAt | undefined;
    if (operation) {
      for (const page of pages) {
        const read = wireBody(ctx.contract, operation, page);
        if (!read) continue;
        const path = itemsPathOf(operation, read.value);
        const found = path ? at(read.value, path) : undefined;
        if (!path || !Array.isArray(found)) continue;
        rowsPath ??= path;
        rowSchema ??= itemSchema(schemaAt(read.schema, path));
        rows.push(...found);
      }
    }
    const returned = outcome.items ?? (Array.isArray(value) ? value : rowsPath ? at(value, rowsPath) : undefined);
    const wanted = matcher.kind === "items" ? matcher.count : Math.min(rows.length, ctx.call.limit ?? Number.POSITIVE_INFINITY);
    const path = rowsPath ?? [];
    if (!Array.isArray(returned)) {
      if (wanted > 0) {
        raise(walk, "LS-DEC-ITEMS-DROPPED", "items-dropped", path, new Phrase(`${wanted} items`), isEmptyResult(returned) ? new Phrase("no items") : returned);
        // Where the rows sit in the returned value was read by the wire's keys. Under an unknown map
        // that is a guess unless the value is empty, so the issue says it depends on the map.
        const last = walk.issues[walk.issues.length - 1];
        if (map === "unknown" && last && !isEmptyResult(returned)) last.responseMap = "unknown";
      }
      return walk.issues;
    }
    if (returned.length < wanted) raise(walk, "LS-DEC-ITEMS-DROPPED", "items-dropped", path, new Phrase(`${wanted} items`), new Phrase(`${returned.length} items`), rowSchema);
    if (map !== "unknown" && rowsPath) {
      for (let index = 0; index < Math.min(rows.length, returned.length); index += 1) compare(walk, rows[index], returned[index], true, rowSchema, [...path, index]);
    }
    return walk.issues;
  }

  if (!body) return [];
  if (hasContent(body.value) && (value === null || value === undefined || (map === "unknown" && isEmptyResult(value)))) {
    raise(walk, "LS-DEC-EMPTY-RESULT", "empty-result", [], body.value, value, body.schema);
    return walk.issues;
  }
  if (map === "unknown") return walk.issues;
  compare(walk, body.value, value, true, body.schema, []);
  return walk.issues;
}
