import { operationRouteRef, operationsOf, type ApiIR, type Operation, type Param, type Schema } from "../ir.js";
import { parse as parseYaml } from "yaml";
import { resolveSchema } from "../schema.js";

/** The spec seen from docs: routes to match, hosts that count as "this API". */
export interface SpecIndex {
  ir: ApiIR;
  ops: Operation[];
  hosts: Set<string>;
  /** Hosts of templated servers (`https://{region}.api.acme.com`), one pattern per server. */
  hostPatterns: RegExp[];
  /** Path part of the server URL, such as `/v1`, or empty. */
  basePath: string;
  /** False when no server names a literal host (none declared, or every host is templated). */
  concreteHost: boolean;
}

/** One `servers` entry, raw: the URL template and its variables. */
export interface ServerEntry {
  url: string;
  variables?: Record<string, { default?: unknown; enum?: unknown[] }>;
}

/** Hosts that stand in for "the API" in examples and never mean another service. */
const STAND_IN_HOSTS = /(^|\.)(example\.(com|org|net)|localhost|127\.0\.0\.1|0\.0\.0\.0|your[-_]?(domain|api|host)[\w.-]*)$/i;

/** The parser's base URL when a spec declares no server at all. */
const NO_SERVER = "http://127.0.0.1";

/** Every server a spec declares (OpenAPI 3 `servers`, Swagger 2 `host`), from the raw text. */
export function specServers(specText: string): ServerEntry[] {
  let doc: unknown;
  try {
    doc = specText.trimStart().startsWith("{") ? JSON.parse(specText) : parseYaml(specText);
  } catch {
    return [];
  }
  if (!doc || typeof doc !== "object") return [];
  const root = doc as { servers?: unknown; host?: unknown; basePath?: unknown; schemes?: unknown };
  if (Array.isArray(root.servers)) {
    return root.servers
      .filter((entry): entry is { url: string; variables?: ServerEntry["variables"] } => Boolean(entry) && typeof (entry as { url?: unknown }).url === "string")
      .map((entry) => ({ url: entry.url, variables: entry.variables && typeof entry.variables === "object" ? entry.variables : undefined }));
  }
  if (typeof root.host === "string" && root.host) {
    const scheme = Array.isArray(root.schemes) && typeof root.schemes[0] === "string" ? root.schemes[0] : "https";
    return [{ url: `${scheme}://${root.host}${typeof root.basePath === "string" ? root.basePath : ""}` }];
  }
  return [];
}

function escapeRegex(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** `{region}.api.acme.com` as a pattern: each variable is its enum and default values, or one host label when it has neither. */
function hostPattern(host: string, variables: ServerEntry["variables"] = {}): RegExp {
  const body = host
    .split(/(\{[^}]+\})/)
    .map((part) => {
      const name = /^\{([^}]+)\}$/.exec(part)?.[1];
      if (!name) return escapeRegex(part.toLowerCase());
      const variable = variables[name];
      const values = [...(Array.isArray(variable?.enum) ? variable.enum : []), ...(variable?.enum ? [] : variable?.default !== undefined ? [variable.default] : [])]
        .filter((value) => value !== undefined && value !== null)
        .map((value) => escapeRegex(String(value).toLowerCase()));
      return values.length ? `(?:${[...new Set(values)].join("|")})` : "[^./:]+";
    })
    .join("");
  return new RegExp(`^${body}$`, "i");
}

/** A server URL with each variable replaced by its default (or first enum value, or a stand-in). */
function substituteDefaults(template: string, variables: ServerEntry["variables"] = {}): string {
  return template.replace(/\{([^}]+)\}/g, (_, name: string) => {
    const variable = variables[name];
    const value = variable?.default ?? (Array.isArray(variable?.enum) ? variable.enum[0] : undefined);
    return value === undefined || value === null ? "x" : String(value);
  });
}

export function buildSpecIndex(ir: ApiIR, extraHosts: string[] = [], servers?: ServerEntry[]): SpecIndex {
  const hosts = new Set<string>(extraHosts.map((host) => host.toLowerCase()));
  const hostPatterns: RegExp[] = [];
  let basePath: string | undefined;
  let concreteHost = false;
  const entries = servers ?? (ir.baseUrl && ir.baseUrl !== NO_SERVER ? [{ url: ir.baseUrl }] : []);
  for (const entry of entries) {
    const authority = /^[a-z][\w+.-]*:\/\/([^/?#]+)/i.exec(entry.url)?.[1];
    try {
      const url = new URL(substituteDefaults(entry.url, entry.variables));
      basePath ??= url.pathname.replace(/\/+$/, "");
    } catch {
      /* relative server URL: the path is the base */
      if (entry.url.startsWith("/")) basePath ??= substituteDefaults(entry.url, entry.variables).replace(/\/+$/, "");
    }
    if (!authority) continue;
    if (authority.includes("{")) hostPatterns.push(hostPattern(authority, entry.variables));
    else {
      hosts.add(authority.toLowerCase());
      hosts.add(authority.toLowerCase().replace(/:\d+$/, ""));
      concreteHost = true;
    }
  }
  return { ir, ops: operationsOf(ir), hosts, hostPatterns, basePath: basePath ?? "", concreteHost };
}

/** Whether a URL host is this API: a spec server (templated ones by pattern), a --host, or a stand-in host. */
export function hostIsApi(index: SpecIndex, host: string | undefined): boolean {
  if (!host) return true;
  const lower = host.toLowerCase();
  const bare = lower.replace(/:\d+$/, "");
  if (index.hosts.has(lower) || index.hosts.has(bare)) return true;
  if (index.hostPatterns.some((pattern) => pattern.test(lower) || pattern.test(bare))) return true;
  if (STAND_IN_HOSTS.test(bare)) return true;
  return false;
}

const DOC_PLACEHOLDER = /^(\{\{?[^}]+\}?\}|:[A-Za-z_][\w-]*|<[^>]+>|\$\{?[A-Za-z_][\w]*\}?|\[[^\]]+\]|%[A-Za-z_]+%|[A-Z][A-Z0-9_]{2,}|YOUR_[\w]+)$/;

export function isDocPlaceholder(segment: string): boolean {
  return DOC_PLACEHOLDER.test(segment);
}

function segmentsOf(path: string): string[] {
  return path.split("/").filter(Boolean);
}

function normalizePath(path: string): string {
  let out = path.replace(/\/{2,}/g, "/");
  if (out.length > 1) out = out.replace(/\/+$/, "");
  return out.startsWith("/") ? out : `/${out}`;
}

function templateRegex(segment: string): RegExp {
  const body = segment
    .split(/(\{[^}]+\})/)
    .map((part) => (part.startsWith("{") ? "[^/]+" : part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")))
    .join("");
  return new RegExp(`^${body}$`);
}

/** 0 when the segments do not match; higher is a more literal match. */
function segmentScore(spec: string, doc: string): number {
  if (spec === doc) return 3;
  const pureTemplate = /^\{[^}]+\}$/.test(spec);
  if (pureTemplate) return 2;
  if (spec.includes("{")) return isDocPlaceholder(doc) ? 0 : templateRegex(spec).test(doc) ? 2 : 0;
  return 0;
}

function pathScore(specPath: string, docPath: string): number {
  const a = segmentsOf(specPath);
  const b = segmentsOf(docPath);
  if (a.length !== b.length) return 0;
  let score = 1;
  for (let i = 0; i < a.length; i += 1) {
    const s = segmentScore(a[i]!, decodeSegment(b[i]!));
    if (!s) return 0;
    score += s;
  }
  return score;
}

function decodeSegment(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

export type RouteMatch =
  | { kind: "match"; op: Operation; path: string; pathValues: Record<string, string> }
  | { kind: "wrong-method"; template: string; allowed: string[]; path: string }
  | { kind: "none"; path: string; nearest?: { method: string; path: string } };

function candidatesFor(index: SpecIndex, path: string): string[] {
  const normal = normalizePath(path);
  const out = [normal];
  if (index.basePath && normal.startsWith(`${index.basePath}/`)) out.push(normal.slice(index.basePath.length));
  if (index.basePath && !normal.startsWith(`${index.basePath}/`)) out.push(`${index.basePath}${normal}`);
  return out;
}

function pathValues(template: string, path: string): Record<string, string> {
  const out: Record<string, string> = {};
  const a = segmentsOf(template);
  const b = segmentsOf(path);
  a.forEach((segment, i) => {
    const name = /^\{([^}]+)\}$/.exec(segment)?.[1];
    if (name && b[i] !== undefined) out[name] = decodeSegment(b[i]!);
  });
  return out;
}

export function levenshtein(a: string, b: string): number {
  if (a === b) return 0;
  const row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i += 1) {
    let prev = row[0]!;
    row[0] = i;
    for (let j = 1; j <= b.length; j += 1) {
      const temp = row[j]!;
      row[j] = Math.min(row[j]! + 1, row[j - 1]! + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = temp;
    }
  }
  return row[b.length]!;
}

/** The closest name by edit distance, case and separator blind, if it is close enough to be a rename or typo. */
export function nearestName(name: string, choices: Iterable<string>): string | undefined {
  const fold = (value: string) => value.toLowerCase().replace(/[-_\s]/g, "");
  const target = fold(name);
  let best: string | undefined;
  let bestScore = Number.POSITIVE_INFINITY;
  for (const choice of choices) {
    if (choice === name) continue;
    const folded = fold(choice);
    if (folded === target) return choice;
    const distance = levenshtein(target, folded);
    const prefix = folded.startsWith(target) || target.startsWith(folded) || (target.length >= 2 && folded.endsWith(target)) || (folded.length >= 2 && target.endsWith(folded));
    const score = prefix ? Math.min(distance, 2) - 0.5 : distance;
    if (score < bestScore) {
      bestScore = score;
      best = choice;
    }
  }
  if (!best) return undefined;
  const limit = Math.max(2, Math.floor(Math.max(target.length, fold(best).length) * 0.4));
  return bestScore <= limit ? best : undefined;
}

function templateShape(path: string): string {
  return segmentsOf(path).map((segment) => (segment.startsWith("{") || isDocPlaceholder(segment) ? "{}" : segment)).join("/");
}

export function matchRoute(index: SpecIndex, method: string, rawPath: string): RouteMatch {
  const verb = method.toLowerCase();
  let best: { op: Operation; score: number; path: string } | undefined;
  let bestTemplate: { template: string; score: number; path: string } | undefined;
  for (const path of candidatesFor(index, rawPath)) {
    for (const op of index.ops) {
      const score = pathScore(op.path, path);
      if (!score) continue;
      if (!bestTemplate || score > bestTemplate.score) bestTemplate = { template: op.path, score, path };
      if (op.method === verb && (!best || score > best.score)) best = { op, score, path };
    }
  }
  if (best && (!bestTemplate || best.score >= bestTemplate.score)) {
    return { kind: "match", op: best.op, path: best.path, pathValues: pathValues(best.op.path, best.path) };
  }
  if (bestTemplate) {
    if (best && verb === "head" && best.op.method === "get") {
      return { kind: "match", op: best.op, path: best.path, pathValues: pathValues(best.op.path, best.path) };
    }
    if (verb === "head") {
      const get = index.ops.find((op) => op.method === "get" && op.path === bestTemplate!.template);
      if (get) return { kind: "match", op: get, path: bestTemplate.path, pathValues: pathValues(get.path, bestTemplate.path) };
    }
    const allowed = index.ops.filter((op) => op.path === bestTemplate!.template).map((op) => op.method.toUpperCase());
    return { kind: "wrong-method", template: bestTemplate.template, allowed, path: bestTemplate.path };
  }
  const docPath = candidatesFor(index, rawPath).at(-1) === normalizePath(rawPath) ? normalizePath(rawPath) : (candidatesFor(index, rawPath)[1] ?? normalizePath(rawPath));
  const docSegments = segmentsOf(docPath);
  let nearest: { method: string; path: string } | undefined;
  let nearestScore = Number.POSITIVE_INFINITY;
  for (const op of index.ops) {
    const specSegments = segmentsOf(op.path);
    let distance: number;
    if (specSegments.length === docSegments.length) {
      // Segment by segment: a spec parameter accepts any value, a literal costs its edit distance.
      distance = specSegments.reduce((sum, segment, i) => sum + (segment.startsWith("{") ? 0 : levenshtein(segment, isDocPlaceholder(docSegments[i]!) ? "" : docSegments[i]!)), 0);
    } else distance = levenshtein(templateShape(docPath), templateShape(op.path)) + 2 * Math.abs(specSegments.length - docSegments.length);
    distance += op.method === verb ? 0 : 0.5;
    if (distance < nearestScore) {
      nearestScore = distance;
      nearest = { method: op.method.toUpperCase(), path: op.path };
    }
  }
  const limit = Math.max(2, Math.floor(docSegments.filter((segment) => !isDocPlaceholder(segment)).join("/").length * 0.34));
  return { kind: "none", path: normalizePath(rawPath), nearest: nearestScore <= limit ? nearest : undefined };
}

/** Formats a plain lowercase word can never satisfy. */
const ID_FORMATS = /^(uuid|guid|date|date-time|email|uri|url|ulid|int32|int64|hostname|ipv4|ipv6|byte)$/i;

export interface SwallowedSegment {
  /** The path parameter that matched, `email_id`. */
  name: string;
  /** The docs word it matched, `sending`. */
  value: string;
  template: string;
  why: "sibling-literal" | "format";
}

/**
 * A plain word sitting where the spec has a path parameter, when that is more
 * likely a route the spec lacks than an id: `POST /emails/sending` matched to
 * `/emails/{email_id}` while `/emails/batch` sits beside it, or `/segments/metrics`
 * where `{id}` is a uuid. Without this the route matches silently, or reads as
 * wrong-method when the swallowing template has other verbs.
 */
export function swallowedSegment(index: SpecIndex, template: string, path: string): SwallowedSegment | undefined {
  const spec = segmentsOf(template);
  const doc = segmentsOf(path);
  for (let i = 0; i < spec.length; i += 1) {
    const name = /^\{([^}]+)\}$/.exec(spec[i]!)?.[1];
    const value = doc[i] === undefined ? undefined : decodeSegment(doc[i]!);
    if (!name || !value || !/^[a-z][a-z_-]{2,}$/.test(value)) continue;
    const prefix = spec.slice(0, i).join("/");
    const sibling = index.ops.some((op) => {
      const other = segmentsOf(op.path);
      return other.length > i && other.slice(0, i).join("/") === prefix && !other[i]!.includes("{") && other[i] !== value;
    });
    if (sibling) return { name, value, template, why: "sibling-literal" };
    const param = index.ops.filter((op) => op.path === template).flatMap((op) => op.pathParams).find((item) => item.name === name);
    const resolved = param ? resolveSchema(param.schema, index.ir.schemas) : undefined;
    const formatFails = resolved && ((resolved.kind === "string" && resolved.format && ID_FORMATS.test(resolved.format)) || resolved.kind === "integer" || resolved.kind === "number");
    if (formatFails) return { name, value, template, why: "format" };
  }
  return undefined;
}

/** The message for a swallowed segment, shared by code blocks and prose. */
export function swallowedMessage(method: string, path: string, swallowed: SwallowedSegment): string {
  const parent = swallowed.template.split("/").slice(0, swallowed.template.split("/").findIndex((segment) => segment === `{${swallowed.name}}`)).join("/") || "/";
  const why = swallowed.why === "sibling-literal" ? `but ${parent} has literal routes beside it` : `but {${swallowed.name}} has a format a plain word cannot meet`;
  return `${method} ${path} is not in the spec; ${swallowed.value} fills {${swallowed.name}} of ${swallowed.template}, ${why}, so the docs likely name a route the spec lacks`;
}

export function opLabel(op: Operation): string {
  return operationRouteRef(op);
}

/** An object schema seen through refs and unions: the fields any variant declares. */
export interface ObjectView {
  properties: Record<string, Schema>;
  /** Required in every variant. */
  required: string[];
  /** False when nothing is declared, so any key is allowed. */
  closed: boolean;
}

/**
 * Object shapes (sorted property names) whose spec says `additionalProperties: true`
 * or gives it a schema. The IR folds that into the same `additional: true` an unset
 * keyword gets, and it copies inline and `$ref` objects as it builds operations, so
 * neither a component name nor node identity survives. The property set does.
 * Keyed by the IR's schema table, which every objectView call carries.
 *
 * Trade-off: a closed object whose property set equals an open one elsewhere in the
 * spec is read as open. That can hide a finding; it never invents one.
 */
const OPEN_SHAPES = new WeakMap<Record<string, Schema>, Set<string>>();

function shapeKey(names: Iterable<string>): string {
  return [...names].sort().join("\u0000");
}

/**
 * Every object in the raw spec that declares additionalProperties (true or a
 * schema): components, inline request and response schemas, nested properties,
 * array items, and `allOf` merges, which take the union of their parts' names.
 */
export function declaredOpenShapes(specText: string): Set<string> {
  let doc: unknown;
  try {
    doc = specText.trimStart().startsWith("{") ? JSON.parse(specText) : parseYaml(specText);
  } catch {
    return new Set();
  }
  const isRecord = (node: unknown): node is Record<string, unknown> => Boolean(node) && typeof node === "object" && !Array.isArray(node);
  const resolve = (node: unknown, depth = 0): unknown => {
    if (!isRecord(node) || typeof node.$ref !== "string" || !node.$ref.startsWith("#/") || depth > 8) return node;
    let target: unknown = doc;
    for (const raw of node.$ref.slice(2).split("/")) {
      const key = raw.replace(/~1/g, "/").replace(/~0/g, "~");
      target = isRecord(target) ? target[key] : undefined;
    }
    return target === undefined ? node : resolve(target, depth + 1);
  };
  const shape = (node: unknown, depth = 0): { names: Set<string>; open: boolean } => {
    const out = { names: new Set<string>(), open: false };
    const record = resolve(node);
    if (!isRecord(record) || depth > 8) return out;
    if (isRecord(record.properties)) for (const name of Object.keys(record.properties)) out.names.add(name);
    const extra = record.additionalProperties;
    if (extra !== undefined && extra !== false) out.open = true;
    if (Array.isArray(record.allOf)) {
      for (const part of record.allOf) {
        const inner = shape(part, depth + 1);
        for (const name of inner.names) out.names.add(name);
        out.open ||= inner.open;
      }
    }
    return out;
  };
  const shapes = new Set<string>();
  const seen = new Set<object>();
  const walk = (node: unknown): void => {
    if (!node || typeof node !== "object" || seen.has(node)) return;
    seen.add(node);
    if (Array.isArray(node)) {
      for (const item of node) walk(item);
      return;
    }
    const record = node as Record<string, unknown>;
    if (isRecord(record.properties) || Array.isArray(record.allOf) || record.additionalProperties !== undefined) {
      const found = shape(record);
      if (found.open && found.names.size) shapes.add(shapeKey(found.names));
    }
    for (const value of Object.values(record)) walk(value);
  };
  walk(doc);
  return shapes;
}

/** Read the raw spec once so objectView knows which objects the spec declares open. Returns how many shapes are open. */
export function markDeclaredOpenObjects(schemas: Record<string, Schema>, specText: string): number {
  const shapes = declaredOpenShapes(specText);
  OPEN_SHAPES.set(schemas, shapes);
  return shapes.size;
}

export function objectView(schema: Schema | undefined, schemas: Record<string, Schema>, value?: unknown, depth = 0): ObjectView | undefined {
  if (!schema || depth > 8) return undefined;
  const resolved = resolveSchema(schema, schemas);
  if (resolved.kind === "object") {
    const names = Object.keys(resolved.properties);
    const declaredOpen = names.length > 0 && Boolean(OPEN_SHAPES.get(schemas)?.has(shapeKey(names)));
    return { properties: resolved.properties, required: resolved.required, closed: names.length > 0 && !declaredOpen };
  }
  if (resolved.kind === "union") {
    const disc = resolved.discriminator;
    if (disc && value && typeof value === "object" && !Array.isArray(value)) {
      const tag = (value as Record<string, unknown>)[disc.property];
      const target = typeof tag === "string" ? disc.mapping[tag] : undefined;
      if (target && schemas[target]) return objectView({ kind: "ref", name: target }, schemas, value, depth + 1);
    }
    const views = resolved.variants
      .map((variant) => objectView(variant, schemas, value, depth + 1))
      .filter((view): view is ObjectView => Boolean(view));
    if (!views.length) return undefined;
    const properties: Record<string, Schema> = {};
    for (const view of views) for (const [name, field] of Object.entries(view.properties)) properties[name] ??= field;
    const required = views[0]!.required.filter((name) => views.every((view) => view.required.includes(name)));
    return { properties, required, closed: views.every((view) => view.closed) };
  }
  return undefined;
}

/** Allowed string values, or undefined when the schema admits any string. */
export function enumValues(schema: Schema | undefined, schemas: Record<string, Schema>, depth = 0): string[] | undefined {
  if (!schema || depth > 6) return undefined;
  const resolved = resolveSchema(schema, schemas);
  if (resolved.kind === "string") return resolved.enum?.length ? resolved.enum : undefined;
  if (resolved.kind === "union") {
    const out: string[] = [];
    let stringVariants = 0;
    for (const variant of resolved.variants) {
      const kind = resolveSchema(variant, schemas).kind;
      if (kind !== "string") continue;
      stringVariants += 1;
      const values = enumValues(variant, schemas, depth + 1);
      if (!values) return undefined;
      out.push(...values);
    }
    return stringVariants ? out : undefined;
  }
  return undefined;
}

/** Every property name anywhere under a schema, for nested docs rows whose parent is unknown. */
export function allFieldNames(schema: Schema | undefined, schemas: Record<string, Schema>, out = new Set<string>(), seen = new Set<string>(), depth = 0): Set<string> {
  if (!schema || depth > 10) return out;
  if (schema.kind === "ref") {
    if (seen.has(schema.name)) return out;
    seen.add(schema.name);
  }
  const resolved = resolveSchema(schema, schemas);
  if (resolved.kind === "object") {
    for (const [name, field] of Object.entries(resolved.properties)) {
      out.add(name);
      allFieldNames(field, schemas, out, seen, depth + 1);
    }
  } else if (resolved.kind === "array") allFieldNames(resolved.items, schemas, out, seen, depth + 1);
  else if (resolved.kind === "union") for (const variant of resolved.variants) allFieldNames(variant, schemas, out, seen, depth + 1);
  return out;
}

const VALUE_PLACEHOLDER = /^(\{\{.*\}\}|<.*>|\$\{?[A-Za-z_][\w]*\}?|YOUR_[\w]+|\.\.\.|…|xxx+|string|value)$|^\[.*\]$/i;

export function isValuePlaceholder(value: unknown): boolean {
  return typeof value === "string" && VALUE_PLACEHOLDER.test(value.trim());
}

/** A sample value for a field a fix has to add. Enums and formats first; a named placeholder otherwise. */
export function suggestValue(schema: Schema | undefined, name: string, schemas: Record<string, Schema>): unknown {
  if (!schema) return `<${name}>`;
  const resolved = resolveSchema(schema, schemas);
  if (resolved.kind === "string") {
    if (resolved.enum?.length) return resolved.enum[0];
    if (resolved.format === "email" || /email/i.test(name)) return "user@example.com";
    if (resolved.format === "date-time") return "2026-01-01T00:00:00Z";
    if (resolved.format === "date") return "2026-01-01";
    return `<${name}>`;
  }
  if (resolved.kind === "integer" || resolved.kind === "number") return 1;
  if (resolved.kind === "boolean") return true;
  if (resolved.kind === "array") return [];
  if (resolved.kind === "object") return {};
  if (resolved.kind === "union") {
    const values = enumValues(resolved, schemas);
    if (values?.length) return values[0];
  }
  return `<${name}>`;
}

export function paramExample(param: Param, schemas: Record<string, Schema>): string {
  if (param.example !== undefined) return String(param.example);
  if (param.default !== undefined) return String(param.default);
  const value = suggestValue(param.schema, param.name, schemas);
  return typeof value === "string" ? value : JSON.stringify(value);
}

export type JsonKind = "string" | "number" | "integer" | "boolean" | "array" | "object" | "null";

export function jsonKind(value: unknown): JsonKind {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  if (typeof value === "number") return Number.isInteger(value) ? "integer" : "number";
  if (typeof value === "string" || typeof value === "boolean" || typeof value === "object") return typeof value as JsonKind;
  return "string";
}

/** The JSON kinds a schema accepts, or undefined when it accepts anything. */
export function acceptedKinds(schema: Schema | undefined, schemas: Record<string, Schema>, depth = 0): Set<JsonKind> | undefined {
  if (!schema || depth > 6) return undefined;
  const resolved = resolveSchema(schema, schemas);
  const nullable = "nullable" in resolved && resolved.nullable;
  const out = new Set<JsonKind>(nullable ? ["null"] : []);
  switch (resolved.kind) {
    case "any":
    case "ref":
      return undefined;
    case "string":
      out.add("string");
      return out;
    case "number":
      out.add("number");
      out.add("integer");
      return out;
    case "integer":
      out.add("integer");
      return out;
    case "boolean":
      out.add("boolean");
      return out;
    case "array":
      out.add("array");
      return out;
    case "object":
      out.add("object");
      return out;
    case "union":
      for (const variant of resolved.variants) {
        const kinds = acceptedKinds(variant, schemas, depth + 1);
        if (!kinds) return undefined;
        for (const kind of kinds) out.add(kind);
      }
      return out;
  }
}
