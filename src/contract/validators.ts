/**
 * Schema validation for the contract. The only file that imports ajv (DECISIONS.md, 2026-11-25).
 *
 * How a schema is compiled.
 *
 * - The judge asks for a handle by the document pointer of a schema. Nothing is compiled then.
 * - On the first `validate(value, direction)` the raw node at that pointer is copied into the
 *   form the validator reads (`dialectNode` at every node, see below) and registered with ajv
 *   under its own id. Every `$ref` in the copy is rewritten to the id of the copy of its target,
 *   and that target is copied and registered the same way. Nothing is inlined: a component used
 *   by 400 operations is one registered schema and one compiled function per direction.
 * - Errors are mapped back to document pointers by object identity: ajv runs with `verbose`, so
 *   each error carries the copy node that holds the failing keyword, and a WeakMap gives the
 *   document pointer that node was copied from.
 *
 * What is rewritten, and why (confirmed against ajv 8.20.0 on 2026-11-25):
 *
 * - `nullable: true` (OpenAPI 3.0) and `x-nullable: true` (Swagger 2). ajv reads `nullable` only
 *   next to `type` and throws on a node that has it without one (1,075 of 3,281 Stripe schemas).
 *   The copy wraps the node: anyOf [ { type: "null" }, node ]. The wrapper's own errors are dropped.
 * - Boolean `exclusiveMinimum` and `exclusiveMaximum` (draft 4) become the numeric form.
 * - Keywords next to a `$ref` are dropped in 3.0 and Swagger 2 (the reference replaces the node).
 * - `required` loses readOnly properties in a request and writeOnly properties in a response,
 *   and a property that must not travel in that direction is reported when it is present.
 * - `unevaluatedProperties`, `unevaluatedItems`, `$dynamicRef` and `contentSchema` are not
 *   asserted. They are dropped from the copy and listed by `SchemaHandle.notJudged`.
 * - Only JSON Schema assertion and applicator keywords are copied. Annotations, `example`, `xml`,
 *   `discriminator` and every `x-` key stay out, so ajv never sees a word it does not know.
 *
 * A schema ajv cannot compile is never a finding about a subject: the handle validates nothing
 * and says so through `notJudged` (keyword "compile").
 */
import { Ajv, type ErrorObject, type Options, type ValidateFunction } from "ajv";
import { Ajv2020 } from "ajv/dist/2020.js";
import type { Dialect, SourceDocument } from "../source/document.js";
import { isRecord, type JsonValue } from "../source/json.js";
import { escapePointerPart, pointerChild, type JsonPointer } from "../source/pointers.js";
import type { ContractOptions, Direction, NotJudged, SchemaHandle, SchemaIssue, ValidatorPool } from "./types.js";

type Node = Readonly<Record<string, unknown>>;

/* ------------------------------------------------------------------ formats */

const DAYS = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

function isDate(text: string): boolean {
  const found = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  if (!found) return false;
  const year = Number(found[1]);
  const month = Number(found[2]);
  const day = Number(found[3]);
  if (month < 1 || month > 12 || day < 1) return false;
  const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
  return day <= (month === 2 && !leap ? 28 : DAYS[month - 1]!);
}

/** RFC 3339. "T" may be lower case or a space, as section 5.6 allows; a leap second is accepted. */
function isDateTime(text: string): boolean {
  const found = /^(\d{4}-\d{2}-\d{2})[Tt ](\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(?:[Zz]|[+-](\d{2}):?(\d{2}))$/.exec(text);
  if (!found || !isDate(found[1]!)) return false;
  if (Number(found[2]) > 23 || Number(found[3]) > 59 || Number(found[4]) > 60) return false;
  return found[5] === undefined || (Number(found[5]) <= 23 && Number(found[6]) <= 59);
}

function isIpv4(text: string): boolean {
  const parts = text.split(".");
  return parts.length === 4 && parts.every((part) => /^(?:0|[1-9]\d{0,2})$/.test(part) && Number(part) <= 255);
}

function isIpv6(text: string): boolean {
  let body = text;
  const zone = body.indexOf("%");
  if (zone >= 0) body = body.slice(0, zone);
  const halves = body.split("::");
  if (halves.length > 2) return false;
  const groups = (side: string): string[] | undefined => {
    if (side === "") return [];
    const out = side.split(":");
    return out.every((group) => group !== "") ? out : undefined;
  };
  const left = groups(halves[0]!);
  const right = halves.length === 2 ? groups(halves[1]!) : [];
  if (!left || !right) return false;
  const all = [...left, ...right];
  let count = all.length;
  const last = all[all.length - 1];
  if (last !== undefined && last.includes(".")) {
    if (!isIpv4(last)) return false;
    all.pop();
    count += 1;
  }
  if (!all.every((group) => /^[0-9a-fA-F]{1,4}$/.test(group))) return false;
  return halves.length === 2 ? count <= 7 : count === 8;
}

type FormatCheck = { type: "string"; validate: (text: string) => boolean } | { type: "number"; validate: (value: number) => boolean };

/** The checks behind ASSERTED_FORMATS. Loose where real APIs are loose: a false red costs more than a miss. */
const FORMAT_CHECKS: Readonly<Record<string, FormatCheck>> = {
  date: { type: "string", validate: isDate },
  "date-time": { type: "string", validate: isDateTime },
  uuid: { type: "string", validate: (text) => /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/.test(text) },
  email: { type: "string", validate: (text) => /^[^\s@]+@[^\s@]+$/.test(text) },
  uri: { type: "string", validate: (text) => /^[a-zA-Z][a-zA-Z0-9+.-]*:[^\s]*$/.test(text) },
  ipv4: { type: "string", validate: isIpv4 },
  ipv6: { type: "string", validate: isIpv6 },
  int32: { type: "number", validate: (value) => Number.isInteger(value) && value >= -2147483648 && value <= 2147483647 },
  int64: { type: "number", validate: (value) => Number.isInteger(value) },
  byte: { type: "string", validate: (text) => /^[A-Za-z0-9+/]*={0,2}$/.test(text.replace(/[\r\n]/g, "")) },
};

/** The formats asserted when formats is "assert". Any other format passes. */
export const ASSERTED_FORMATS: readonly string[] = Object.keys(FORMAT_CHECKS);

/* --------------------------------------------------------- the node rewrite */

const JSON_TYPES = new Set(["string", "number", "integer", "boolean", "object", "array", "null"]);

/** Assertion keywords copied as written (after a shape check). */
const PLAIN = ["const", "multipleOf", "maximum", "minimum", "maxLength", "minLength", "maxItems", "minItems", "uniqueItems",
  "maxProperties", "minProperties", "minContains", "maxContains", "dependentRequired", "format"] as const;
const NUMERIC = new Set(["multipleOf", "maximum", "minimum", "maxLength", "minLength", "maxItems", "minItems", "maxProperties", "minProperties", "minContains", "maxContains"]);
/** Keywords whose value is one schema. */
const ONE_SCHEMA = ["additionalProperties", "additionalItems", "contains", "propertyNames", "not", "if", "then", "else"] as const;
/** Keywords whose value is a list of schemas. */
const SCHEMA_LIST = ["allOf", "anyOf", "oneOf", "prefixItems"] as const;
/** Keywords whose value is a map of schemas. */
const SCHEMA_MAP = ["properties", "patternProperties", "dependentSchemas"] as const;
/** Present in a document, never asserted here. */
const NOT_JUDGED = ["unevaluatedProperties", "unevaluatedItems", "$dynamicRef", "contentSchema"] as const;

/** The custom keyword that reports a readOnly property in a request and a writeOnly one in a response. */
const FORBIDDEN = "x-lockstep-forbidden";
interface ForbiddenEntry { name: string; keyword: "readOnly" | "writeOnly"; pointer: string }

const usesDraft2020 = (dialect: Dialect): boolean => dialect === "openapi3.1" || dialect === "openapi3.2";

function isNullable(node: Node): boolean {
  return node.nullable === true || node["x-nullable"] === true;
}

/**
 * The assertion keywords of one node in the form the validator reads. Subschemas are returned
 * as they are (the pool copies them); `$ref` is returned as written.
 */
function rewriteNode(node: Node, dialect: Dialect): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (typeof node.$ref === "string") {
    out.$ref = node.$ref;
    // OpenAPI 3.0 and Swagger 2: the reference replaces the object it sits in.
    if (!usesDraft2020(dialect)) return out;
  }
  const nullable = isNullable(node);

  const type = node.type;
  if (typeof type === "string") {
    if (JSON_TYPES.has(type)) out.type = type;
  } else if (Array.isArray(type)) {
    const known = type.filter((entry): entry is string => typeof entry === "string" && JSON_TYPES.has(entry));
    if (known.length > 0 && known.length === type.length) out.type = known;
  }
  // A nullable enum that does not list null still accepts null: that is what its author meant.
  if (Array.isArray(node.enum)) out.enum = nullable && !node.enum.includes(null) ? [...(node.enum as unknown[]), null] : node.enum;
  for (const key of PLAIN) {
    const value = node[key];
    if (value === undefined) continue;
    if (NUMERIC.has(key) && typeof value !== "number") continue;
    if (key === "format" && typeof value !== "string") continue;
    if (key === "uniqueItems" && typeof value !== "boolean") continue;
    if (key === "dependentRequired" && !isRecord(value)) continue;
    out[key] = value;
  }
  if (typeof node.pattern === "string") out.pattern = node.pattern;
  if (Array.isArray(node.required)) {
    // A boolean `required` (draft 3, and every Swagger 2 parameter object) is not this keyword.
    const names = node.required.filter((name): name is string => typeof name === "string");
    if (names.length > 0) out.required = names;
  }
  // Draft 4 wrote the exclusive bounds as booleans beside minimum and maximum.
  for (const [exclusive, bound] of [["exclusiveMinimum", "minimum"], ["exclusiveMaximum", "maximum"]] as const) {
    const value = node[exclusive];
    if (typeof value === "number") out[exclusive] = value;
    else if (value === true && typeof node[bound] === "number") {
      out[exclusive] = node[bound];
      delete out[bound];
    }
  }
  for (const key of ONE_SCHEMA) if (isRecord(node[key]) || typeof node[key] === "boolean") out[key] = node[key];
  for (const key of SCHEMA_LIST) if (Array.isArray(node[key]) && (node[key] as unknown[]).length > 0) out[key] = node[key];
  for (const key of SCHEMA_MAP) if (isRecord(node[key])) out[key] = node[key];
  if (isRecord(node.dependencies)) out.dependencies = node.dependencies;
  const items = node.items;
  if (isRecord(items) || typeof items === "boolean") out.items = items;
  else if (Array.isArray(items)) {
    // The tuple form. Draft 2020-12 renamed it: items became prefixItems, additionalItems became items.
    if (usesDraft2020(dialect)) {
      if (out.prefixItems === undefined) out.prefixItems = items;
      if (out.additionalItems !== undefined) out.items = out.additionalItems;
      delete out.additionalItems;
    } else out.items = items;
  }
  if (usesDraft2020(dialect)) delete out.additionalItems;
  return out;
}

/** The properties of `node` that must not travel in `direction`, read from the property nodes as written. */
function forbiddenHere(node: Node, direction: Direction, follow: (value: unknown) => { node: Node; pointer?: string } | undefined, at?: string): ForbiddenEntry[] {
  const keyword = direction === "request" ? "readOnly" : "writeOnly";
  const out: ForbiddenEntry[] = [];
  if (!isRecord(node.properties)) return out;
  for (const [name, raw] of Object.entries(node.properties)) {
    const own = isRecord(raw) && raw[keyword] === true;
    const target = own ? undefined : follow(raw);
    if (!own && target?.node[keyword] !== true) continue;
    const pointer = own ? (at === undefined ? "" : pointerChild(at, "properties", name, keyword)) : target?.pointer === undefined ? "" : pointerChild(target.pointer, keyword);
    out.push({ name, keyword, pointer });
  }
  return out;
}

function applyDirection(out: Record<string, unknown>, forbidden: readonly ForbiddenEntry[], inherited: ReadonlySet<string>): void {
  if (Array.isArray(out.required)) {
    const cut = new Set([...forbidden.map((entry) => entry.name), ...inherited]);
    const kept = (out.required as string[]).filter((name) => !cut.has(name));
    if (kept.length > 0) out.required = kept;
    else delete out.required;
  }
  if (forbidden.length > 0) out[FORBIDDEN] = forbidden;
}

function wrapNullable(inner: Record<string, unknown>): Record<string, unknown> {
  return { anyOf: [{ type: "null" }, inner] };
}

/**
 * One node, not recursive: OpenAPI 3.0 and Swagger 2 keywords rewritten to what the validator
 * understands (nullable, x-nullable, boolean exclusiveMinimum and exclusiveMaximum; annotations
 * such as example are left out), and required lists cut by direction: a readOnly property is not
 * required in a request, a writeOnly property is not required in a response. A nullable node comes
 * back wrapped: anyOf [ { type: "null" }, node ]. Subschemas and `$ref` are returned as written.
 */
export function dialectNode(node: Readonly<Record<string, unknown>>, dialect: Dialect, direction: Direction): Record<string, unknown> {
  const out = rewriteNode(node, dialect);
  applyDirection(out, forbiddenHere(node, direction, () => undefined), new Set());
  return isNullable(node) ? wrapNullable(out) : out;
}

/* ------------------------------------------------------------------ the pool */

interface Entry {
  id: string;
  pointer: JsonPointer;
  direction: Direction;
  /** Ids of the entries this one references. */
  refs: Set<string>;
  notJudged: NotJudged[];
  built: boolean;
  compiled?: ValidateFunction | null;
}

const key = (pointer: string, direction: Direction): string => `${direction} ${pointer}`;

function safeRegExp(notes: (pattern: string) => void) {
  const engine = (pattern: string, flags: string): RegExp => {
    try {
      return new RegExp(pattern, flags);
    } catch {
      // A pattern written for an engine without the unicode flag (an escaped "-" outside a class, for one).
      try {
        return new RegExp(pattern, flags.replace("u", ""));
      } catch {
        notes(pattern);
        return /[\s\S]*/;
      }
    }
  };
  return Object.assign(engine, { code: "new RegExp" });
}

function jsonParams(params: Record<string, unknown>): Record<string, JsonValue> | undefined {
  const out: Record<string, JsonValue> = {};
  let any = false;
  for (const [name, value] of Object.entries(params)) {
    if (value === undefined) continue;
    try {
      out[name] = JSON.parse(JSON.stringify(value)) as JsonValue;
      any = true;
    } catch {
      // Not JSON: left out.
    }
  }
  return any ? out : undefined;
}

class Pool implements ValidatorPool {
  private readonly ajv: Ajv | Ajv2020;
  private readonly entries = new Map<string, Entry>();
  private readonly byId = new Map<string, Entry>();
  private readonly handles = new Map<string, SchemaHandle>();
  /** The copy node to the document pointer it was copied from. */
  private readonly origin = new WeakMap<object, JsonPointer>();
  private readonly badPatterns = new Set<string>();
  private count = 0;
  private ms = 0;

  constructor(private readonly doc: SourceDocument, formats: "assert" | "annotate") {
    const options: Options = {
      strict: false,
      // The copies are built here from a closed keyword list; the document is not a meta-schema instance.
      validateSchema: false,
      logger: false,
      allErrors: true,
      verbose: true,
      addUsedSchema: false,
      validateFormats: formats === "assert",
      formats: formats === "assert" ? (FORMAT_CHECKS as Options["formats"]) : {},
      code: { regExp: safeRegExp((pattern) => this.badPatterns.add(pattern)) },
    };
    this.ajv = usesDraft2020(doc.dialect) ? new Ajv2020(options) : new Ajv(options);
    this.ajv.addKeyword({
      keyword: FORBIDDEN,
      schemaType: "array",
      errors: true,
      validate: function forbidden(schema: readonly ForbiddenEntry[], data: unknown): boolean {
        if (!isRecord(data)) return true;
        const hit = schema.filter((entry) => Object.hasOwn(data, entry.name));
        if (hit.length === 0) return true;
        (forbidden as { errors?: Partial<ErrorObject>[] }).errors = hit.map((entry) => ({
          keyword: FORBIDDEN,
          params: { property: entry.name, keyword: entry.keyword, pointer: entry.pointer },
          message: `must not be sent: "${entry.name}" is ${entry.keyword}`,
        }));
        return false;
      },
    });
  }

  compiled(): number {
    return this.count;
  }

  compileMs(): number {
    return this.ms;
  }

  /** Every keyword left unasserted in a schema this pool compiled, once each, in pointer order. */
  notJudgedAll(): readonly NotJudged[] {
    const seen = new Map<string, NotJudged>();
    for (const entry of this.entries.values()) {
      if (entry.compiled === undefined) continue;
      for (const item of this.notJudged(entry.pointer, entry.direction)) {
        const id = `${item.pointer}\u0000${item.keyword}`;
        if (!seen.has(id)) seen.set(id, item);
      }
    }
    return [...seen.values()].sort((a, b) => (a.pointer < b.pointer ? -1 : a.pointer > b.pointer ? 1 : a.keyword < b.keyword ? -1 : a.keyword > b.keyword ? 1 : 0));
  }

  /** `value` with a chain of local `$ref` followed, and where it ended. Undefined when a reference does not resolve. */
  private follow(value: unknown, at?: string): { node: Node; pointer?: string } | undefined {
    let node = value;
    let pointer = at;
    for (let hops = 0; hops < 32; hops += 1) {
      if (!isRecord(node)) return undefined;
      const ref = node.$ref;
      if (typeof ref !== "string") return { node, ...(pointer === undefined ? {} : { pointer }) };
      if (!ref.startsWith("#")) return undefined;
      pointer = ref;
      node = this.doc.get(ref);
    }
    return undefined;
  }

  deref(node: unknown): Node {
    return this.follow(node)?.node ?? {};
  }

  handle(pointer: JsonPointer): SchemaHandle {
    const known = this.handles.get(pointer);
    if (known) return known;
    const handle: SchemaHandle = {
      pointer,
      validate: (value, direction) => this.validate(pointer, direction, value),
      node: () => this.follow(this.doc.get(pointer), pointer)?.node ?? {},
      deref: (node) => this.deref(node),
      notJudged: (direction = "response") => this.notJudged(pointer, direction),
    };
    this.handles.set(pointer, handle);
    return handle;
  }

  private entry(pointer: JsonPointer, direction: Direction): Entry {
    const id = key(pointer, direction);
    let entry = this.entries.get(id);
    if (!entry) {
      entry = { id: `lockstep://${direction}/${this.entries.size}`, pointer, direction, refs: new Set(), notJudged: [], built: false };
      this.entries.set(id, entry);
      this.byId.set(entry.id, entry);
    }
    return entry;
  }

  /** The entry for (pointer, direction), with everything it references registered too. */
  private ensure(pointer: JsonPointer, direction: Direction): Entry {
    const root = this.entry(pointer, direction);
    if (root.built) return root;
    const queue: Entry[] = [root];
    while (queue.length > 0) {
      const next = queue.pop()!;
      if (!next.built) this.build(next, queue);
    }
    return root;
  }

  private build(entry: Entry, queue: Entry[]): void {
    entry.built = true;
    const raw = this.doc.get(entry.pointer);
    let schema: unknown;
    if (raw === undefined) {
      entry.notJudged.push({ keyword: "$ref", pointer: entry.pointer, detail: "the pointer does not resolve" });
      schema = {};
    } else {
      schema = this.copy(raw, entry.pointer, entry, queue, new Set());
    }
    // ajv takes an object or a boolean; a boolean root is wrapped so the entry has a node of its own.
    this.ajv.addSchema(typeof schema === "boolean" ? { allOf: [schema] } : (schema as object), entry.id);
  }

  /** The id of the entry a `$ref` points at, queued for building when it is new. */
  private refId(target: JsonPointer, entry: Entry, queue: Entry[]): string {
    const found = this.entry(target, entry.direction);
    if (!found.built) queue.push(found);
    entry.refs.add(found.id);
    return found.id;
  }

  private copy(raw: unknown, pointer: JsonPointer, entry: Entry, queue: Entry[], inherited: ReadonlySet<string>): unknown {
    if (typeof raw === "boolean") return raw;
    if (!isRecord(raw)) return {};
    const dialect = this.doc.dialect;
    const direction = entry.direction;
    for (const keyword of NOT_JUDGED) if (raw[keyword] !== undefined) entry.notJudged.push({ keyword, pointer: pointerChild(pointer, keyword) });

    const out = rewriteNode(raw, dialect);
    this.origin.set(out, pointer);

    if (typeof out.$ref === "string") {
      const ref = out.$ref;
      const target = ref.startsWith("#") ? this.doc.get(ref) : undefined;
      if (target === undefined) {
        // An unresolved reference accepts anything and is listed as not judged: never a false red.
        entry.notJudged.push({ keyword: "$ref", pointer: pointerChild(pointer, "$ref"), detail: `${ref} does not resolve inside the document` });
        delete out.$ref;
      } else {
        out.$ref = this.refId(ref as JsonPointer, entry, queue);
      }
    }

    // Direction. A property declared in a sibling allOf branch counts for this node's required list.
    const follow = (value: unknown) => this.follow(value);
    const forbidden = forbiddenHere(raw, direction, follow, pointer);
    const fromBranches = new Set<string>(inherited);
    const branchNames = new Set<string>(forbidden.map((item) => item.name));
    if (Array.isArray(raw.allOf)) {
      for (const branch of raw.allOf) {
        const followed = this.follow(branch);
        if (!followed) continue;
        for (const item of forbiddenHere(followed.node, direction, follow)) {
          fromBranches.add(item.name);
          branchNames.add(item.name);
        }
      }
    }
    applyDirection(out, forbidden, fromBranches);

    for (const keyword of ONE_SCHEMA) {
      if (out[keyword] !== undefined) out[keyword] = this.copy(out[keyword], pointerChild(pointer, keyword), entry, queue, new Set());
    }
    for (const keyword of SCHEMA_LIST) {
      const list = out[keyword];
      if (!Array.isArray(list)) continue;
      // After the tuple rename the copy's prefixItems came from the document's items.
      const from = keyword === "prefixItems" && raw.prefixItems === undefined ? "items" : keyword;
      const passed = keyword === "allOf" ? branchNames : new Set<string>();
      out[keyword] = list.map((item, index) => this.copy(item, pointerChild(pointer, from, index), entry, queue, passed));
    }
    for (const keyword of SCHEMA_MAP) {
      const map = out[keyword];
      if (!isRecord(map)) continue;
      const copied: Record<string, unknown> = {};
      for (const [name, value] of Object.entries(map)) copied[name] = this.copy(value, pointerChild(pointer, keyword, name), entry, queue, new Set());
      out[keyword] = copied;
    }
    if (isRecord(out.dependencies)) {
      const copied: Record<string, unknown> = {};
      for (const [name, value] of Object.entries(out.dependencies)) {
        copied[name] = Array.isArray(value) ? value : this.copy(value, pointerChild(pointer, "dependencies", name), entry, queue, new Set());
      }
      out.dependencies = copied;
    }
    if (out.items !== undefined) {
      const from = Array.isArray(raw.items) && !Array.isArray(out.items) ? "additionalItems" : "items";
      out.items = Array.isArray(out.items)
        ? out.items.map((item, index) => this.copy(item, pointerChild(pointer, "items", index), entry, queue, new Set()))
        : this.copy(out.items, pointerChild(pointer, from), entry, queue, new Set());
    }
    return isNullable(raw) ? wrapNullable(out) : out;
  }

  private compile(entry: Entry): ValidateFunction | null {
    if (entry.compiled !== undefined) return entry.compiled;
    const started = performance.now();
    try {
      entry.compiled = this.ajv.getSchema(entry.id) ?? null;
      if (entry.compiled === null) entry.notJudged.push({ keyword: "compile", pointer: entry.pointer, detail: "the validator has no schema under this id" });
    } catch (error) {
      entry.compiled = null;
      entry.notJudged.push({ keyword: "compile", pointer: entry.pointer, detail: error instanceof Error ? error.message : String(error) });
    }
    this.ms += performance.now() - started;
    this.count += 1;
    return entry.compiled;
  }

  private notJudged(pointer: JsonPointer, direction: Direction): readonly NotJudged[] {
    const root = this.ensure(pointer, direction);
    const seen = new Set<string>();
    const out: NotJudged[] = [];
    const stack = [root];
    while (stack.length > 0) {
      const entry = stack.pop()!;
      if (seen.has(entry.id)) continue;
      seen.add(entry.id);
      out.push(...entry.notJudged);
      for (const id of entry.refs) {
        const next = this.byId.get(id);
        if (next) stack.push(next);
      }
    }
    return out;
  }

  private validate(pointer: JsonPointer, direction: Direction, value: unknown): SchemaIssue[] {
    const entry = this.ensure(pointer, direction);
    const check = this.compile(entry);
    if (!check) return [];
    if (check(value)) return [];
    return this.issues(check.errors ?? [], pointer);
  }

  private issues(errors: readonly ErrorObject[], fallback: JsonPointer): SchemaIssue[] {
    const out: SchemaIssue[] = [];
    const seen = new Set<string>();
    for (const error of errors) {
      let issue: SchemaIssue;
      if (error.keyword === FORBIDDEN) {
        const params = error.params as { property: string; keyword: string; pointer: string };
        issue = {
          instancePath: `${error.instancePath}/${escapePointerPart(params.property)}`,
          schemaPointer: (params.pointer || fallback) as JsonPointer,
          keyword: params.keyword,
          message: error.message ?? "must not be sent",
          params: { property: params.property },
        };
      } else {
        const parent: unknown = error.parentSchema;
        const at = isRecord(parent) ? this.origin.get(parent) : undefined;
        // No origin: the node is one this file made (the null branch of a nullable wrap, the wrap itself).
        if (isRecord(parent) && at === undefined) continue;
        const base = at ?? fallback;
        const child = pointerChild(base, error.keyword);
        const params = jsonParams(error.params as Record<string, unknown>);
        issue = {
          instancePath: error.instancePath,
          schemaPointer: this.doc.get(child) !== undefined ? child : this.keywordPointer(base, error.keyword),
          keyword: error.keyword,
          message: error.message ?? `fails ${error.keyword}`,
          ...(params ? { params } : {}),
        };
      }
      const id = `${issue.instancePath}\u0000${issue.schemaPointer}\u0000${issue.keyword}\u0000${JSON.stringify(issue.params ?? null)}`;
      if (seen.has(id)) continue;
      seen.add(id);
      out.push(issue);
    }
    return out;
  }

  /** Where the document writes a keyword the copy renamed. Falls back to the node. */
  private keywordPointer(base: JsonPointer, keyword: string): JsonPointer {
    const renamed: Record<string, readonly string[]> = {
      type: ["nullable", "x-nullable"],
      prefixItems: ["items"],
      items: ["additionalItems"],
      exclusiveMinimum: ["minimum"],
      exclusiveMaximum: ["maximum"],
    };
    for (const candidate of renamed[keyword] ?? []) {
      const child = pointerChild(base, candidate);
      if (this.doc.get(child) !== undefined) return child;
    }
    return base;
  }
}

/** A handle for a value the document declares without a schema: a path parameter named only in the template. */
export function plainStringHandle(pointer: JsonPointer): SchemaHandle {
  const node: Node = Object.freeze({ type: "string" });
  return {
    pointer,
    validate: (value) => (typeof value === "string" ? [] : [{ instancePath: "", schemaPointer: pointer, keyword: "type", message: "must be string", params: { type: "string" } }]),
    node: () => node,
    deref: (value) => (isRecord(value) ? value : {}),
    notJudged: () => [],
  };
}

export function createValidatorPool(doc: SourceDocument, options: Pick<ContractOptions, "formats"> = {}): ValidatorPool {
  return new Pool(doc, options.formats ?? "assert");
}
