/**
 * The raw-spec oracle.
 *
 * `check` used to prove a kit against a reference server compiled from the same
 * IR as the kit. A construct the parser dropped (a Swagger 2 `formData` login,
 * a multipart upload) was missing from the SDK and from the server, so the two
 * agreed and the check passed.
 *
 * This module reads the OpenAPI or Swagger document directly. It never imports
 * the IR. For each request the reference server receives it answers one
 * question: would the document, as written, accept this request? It checks the
 * route, the credential, required query and header parameters, the content
 * type, and the required fields of JSON, form and multipart bodies.
 *
 * It is deliberately lenient where the document is ambiguous (an unresolved
 * `$ref`, an unknown security scheme type, a schema with no `required`): an
 * oracle that cries wolf is ignored. Every rule it does enforce is one a real
 * server would reject.
 */
import { existsSync, readFileSync } from "node:fs";
import type { SpecOverlay } from "./overlay.js";
import { parseSpecText } from "./source/document.js";
import { loadApi } from "./source/load.js";
import { compileRoutes, matchAll, matchRoute } from "./match/route.js";

type Json = Record<string, unknown>;

/** What the reference server saw on the wire, before it routed anything. */
export interface ObservedRequest {
  method: string;
  /** URL pathname, no query string. */
  path: string;
  query: URLSearchParams;
  headers: Record<string, string | string[] | undefined>;
  body: Buffer;
}

export type ViolationKind =
  | "route"
  | "auth"
  | "parameter"
  | "body-missing"
  | "content-type"
  | "body-malformed"
  | "body-field"
  | "body-unexpected";

export interface OracleViolation {
  /** `POST /login`, with the path template the document declares. */
  operation: string;
  operationId?: string;
  kind: ViolationKind;
  message: string;
  /** On `parameter` violations: which parameter was missing. */
  parameter?: { in: "query" | "header" | "cookie"; name: string };
}

export interface RawOperation {
  /** `POST /notes/{id}/attachments` */
  key: string;
  method: string;
  path: string;
  operationId?: string;
}

export interface OracleVerdict {
  /** Absent when the request names no declared operation. */
  operation?: RawOperation;
  violations: OracleViolation[];
}

export interface RawOracle {
  dialect: "openapi" | "swagger";
  operations: RawOperation[];
  validate(request: ObservedRequest): OracleVerdict;
}

const METHODS = ["get", "put", "post", "delete", "options", "head", "patch", "trace"] as const;
/** OpenAPI says a header parameter with one of these names is ignored. */
const IGNORED_HEADER_PARAMS = new Set(["accept", "content-type", "authorization"]);

function isRecord(value: unknown): value is Json {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function unescapePointer(token: string): string {
  return decodeURIComponent(token).replace(/~1/g, "/").replace(/~0/g, "~");
}

/** Follow local `$ref` chains. An unresolved or remote ref answers undefined. */
function deref(doc: Json, node: unknown, seen: Set<string> = new Set()): Json | undefined {
  if (!isRecord(node)) return undefined;
  const ref = node.$ref;
  if (typeof ref !== "string") return node;
  if (!ref.startsWith("#/") || seen.has(ref)) return undefined;
  seen.add(ref);
  let cursor: unknown = doc;
  for (const token of ref.slice(2).split("/")) {
    if (!isRecord(cursor) && !Array.isArray(cursor)) return undefined;
    cursor = (cursor as Record<string, unknown>)[unescapePointer(token)];
  }
  return deref(doc, cursor, seen);
}

/** Keywords that only annotate; a `$ref` beside them still means the target alone. */
const ANNOTATIONS = new Set(["description", "summary", "title", "$comment", "example", "examples", "deprecated"]);

/**
 * Deref in a schema position. OpenAPI 3.1 is JSON Schema 2020-12, where a
 * `$ref` beside other keywords means both (`{ $ref, required: [...] }` is an
 * allOf). 3.0 and Swagger 2 ignore the siblings, and so does the oracle there.
 */
function derefSchema(doc: Json, node: unknown): Json | undefined {
  if (isRecord(node) && typeof node.$ref === "string" && typeof doc.openapi === "string" && doc.openapi.startsWith("3.1")) {
    const { $ref, ...siblings } = node;
    if (Object.keys(siblings).some((key) => !ANNOTATIONS.has(key))) {
      const target = deref(doc, { $ref });
      return target ? { allOf: [target, siblings] } : undefined;
    }
  }
  return deref(doc, node);
}

function pathnameOf(url: string): string {
  try {
    // Server variables (`https://{region}.example.com/v1`) are not valid URL
    // syntax; the host is irrelevant here, only the path prefix matters.
    const parsed = new URL(url.replace(/\{[^}]*\}/g, "x"), "http://lockstep.invalid");
    return parsed.pathname.replace(/\/+$/, "");
  } catch {
    return "";
  }
}

function serverPrefixes(...holders: unknown[]): string[] {
  const out: string[] = [];
  for (const holder of holders) {
    if (!isRecord(holder)) continue;
    if (typeof holder.basePath === "string") out.push(holder.basePath.replace(/\/+$/, ""));
    for (const server of Array.isArray(holder.servers) ? holder.servers : []) {
      if (isRecord(server) && typeof server.url === "string") out.push(pathnameOf(server.url));
    }
  }
  return out.filter((prefix) => prefix && prefix !== "/");
}

/**
 * Percent-decode each segment, keeping an encoded slash encoded so a
 * parameter value never splits into two segments. A client may encode literal
 * template text (`/a b` as `/a%20b`, `:activate` as `%3Aactivate`); the
 * document and the wire are compared in this one form.
 */
export function decodeSegments(path: string): string {
  return path
    .split("/")
    .map((segment) => {
      try {
        return decodeURIComponent(segment).replace(/\//g, "%2F");
      } catch {
        return segment;
      }
    })
    .join("/");
}

/**
 * The route templates one path key stands for. GitLab writes `/Packages\\(\\)`: a regex-escaped
 * path. The route it means is `/Packages()`. A client that sends the path as written reaches the
 * wire as `/Packages/(/)`, because HTTP clients turn `\` into `/`. Both are requests the document
 * accounts for; which one the live API serves is not something the document can tell the oracle.
 * Literal text is compared percent-decoded, as decodeSegments does for the wire path.
 */
function templateVariants(template: string): string[] {
  const variants = template.includes("\\") ? [template.replace(/\\([()])/g, "$1"), template.replace(/\\/g, "/")] : [template];
  return [...new Set(variants.map((variant) => decodeSegments(variant)))];
}

function mediaType(header: string | string[] | undefined): string {
  const raw = Array.isArray(header) ? header[0] : header;
  return (raw ?? "").split(";")[0]!.trim().toLowerCase();
}

function isJsonType(type: string): boolean {
  return type === "application/json" || type.endsWith("+json") || type === "text/json";
}

function mediaMatches(declared: string, sent: string): boolean {
  const want = declared.split(";")[0]!.trim().toLowerCase();
  if (want === sent || want === "*/*" || want === "*") return true;
  if (want.endsWith("/*")) return sent.startsWith(want.slice(0, -1));
  return isJsonType(want) && isJsonType(sent);
}

function headerValue(headers: ObservedRequest["headers"], name: string): string {
  const value = headers[name.toLowerCase()];
  return (Array.isArray(value) ? value[0] : value) ?? "";
}

function cookieNames(headers: ObservedRequest["headers"]): Set<string> {
  const names = new Set<string>();
  for (const part of headerValue(headers, "cookie").split(";")) {
    const eq = part.indexOf("=");
    if (eq > 0) names.add(part.slice(0, eq).trim());
  }
  return names;
}

/** A structured key (`tags[]`, `meta[color]`, `meta.color`) still carries its top-level field. */
function hasField(names: Iterable<string>, field: string): boolean {
  for (const name of names) {
    if (name === field || name.startsWith(`${field}[`) || name.startsWith(`${field}.`)) return true;
  }
  return false;
}

interface Part {
  name: string;
  filename?: string;
  size: number;
}

/** Just enough multipart parsing to list the parts: names, filenames and byte sizes. */
export function multipartParts(body: Buffer, contentType: string): Part[] | undefined {
  const match = /boundary=(?:"([^"]+)"|([^;\s]+))/i.exec(contentType);
  const boundary = match?.[1] ?? match?.[2];
  if (!boundary) return undefined;
  // latin1 keeps one char per byte, so slice lengths are byte lengths.
  const text = body.toString("latin1");
  const parts: Part[] = [];
  for (const chunk of text.split(`--${boundary}`).slice(1)) {
    if (chunk.startsWith("--")) break;
    const split = chunk.indexOf("\r\n\r\n");
    if (split === -1) continue;
    const head = chunk.slice(0, split);
    const content = chunk.slice(split + 4).replace(/\r\n$/, "");
    const disposition = /content-disposition:[^\r\n]*/i.exec(head)?.[0] ?? "";
    const name = /[;\s]name=(?:"([^"]*)"|([^;\s]+))/i.exec(disposition);
    if (!name) continue;
    const filename = /filename\*?=(?:"([^"]*)"|([^;\s]+))/i.exec(disposition);
    parts.push({
      name: name[1] ?? name[2] ?? "",
      ...(filename ? { filename: filename[1] ?? filename[2] ?? "" } : {}),
      size: content.length,
    });
  }
  return parts;
}

interface SchemeRule {
  name: string;
  describe: string;
  /** undefined: the oracle cannot judge this scheme (mutual TLS, unknown type). */
  present?: (request: ObservedRequest) => boolean;
}

function schemeRule(name: string, scheme: Json | undefined): SchemeRule {
  const type = typeof scheme?.type === "string" ? scheme.type.toLowerCase() : "";
  const authorization = (request: ObservedRequest) => headerValue(request.headers, "authorization");
  if (type === "apikey" && typeof scheme?.name === "string") {
    const key = scheme.name;
    const where = typeof scheme.in === "string" ? scheme.in.toLowerCase() : "header";
    if (where === "query") return { name, describe: `query parameter ${key}`, present: (request) => Boolean(request.query.get(key)) };
    if (where === "cookie") return { name, describe: `cookie ${key}`, present: (request) => cookieNames(request.headers).has(key) };
    return { name, describe: `header ${key}`, present: (request) => Boolean(headerValue(request.headers, key)) };
  }
  if (type === "basic") return { name, describe: "Authorization: Basic", present: (request) => /^basic\s+\S/i.test(authorization(request)) };
  if (type === "http") {
    const httpScheme = typeof scheme?.scheme === "string" ? scheme.scheme.toLowerCase() : "";
    if (httpScheme === "basic") return { name, describe: "Authorization: Basic", present: (request) => /^basic\s+\S/i.test(authorization(request)) };
    if (httpScheme === "bearer") return { name, describe: "Authorization: Bearer", present: (request) => /^bearer\s+\S/i.test(authorization(request)) };
    return { name, describe: "an Authorization header", present: (request) => Boolean(authorization(request)) };
  }
  if (type === "oauth2" || type === "openidconnect") {
    return { name, describe: "an Authorization header", present: (request) => Boolean(authorization(request)) };
  }
  return { name, describe: `scheme ${name}` };
}

interface BodyRule {
  required: boolean;
  /** Declared media type to its raw schema. */
  content: Array<{ type: string; schema: unknown }>;
}

interface CompiledOperation extends RawOperation {
  prefixes: string[];
  /** Alternatives; any one fully present satisfies. Empty: public. */
  security: SchemeRule[][];
  requiredQuery: string[];
  /** Query parameters the document marks `allowEmptyValue`. */
  allowEmpty: Set<string>;
  requiredHeaders: string[];
  requiredCookies: string[];
  body?: BodyRule;
}

function swaggerBody(doc: Json, params: Json[], op: Json): BodyRule | undefined {
  const consumes = (Array.isArray(op.consumes) ? op.consumes : Array.isArray(doc.consumes) ? doc.consumes : [])
    .filter((item): item is string => typeof item === "string");
  const bodyParam = params.find((param) => param.in === "body");
  if (bodyParam) {
    const types = consumes.length ? consumes : ["application/json"];
    return { required: bodyParam.required === true, content: types.map((type) => ({ type, schema: bodyParam.schema })) };
  }
  const form = params.filter((param) => param.in === "formData" && typeof param.name === "string");
  if (!form.length) return undefined;
  const properties: Json = {};
  const required: string[] = [];
  let hasFile = false;
  for (const param of form) {
    const file = param.type === "file";
    hasFile ||= file;
    properties[param.name as string] = file ? { type: "string", format: "binary" } : { type: param.type };
    if (param.required === true) required.push(param.name as string);
  }
  const schema = { type: "object", properties, required };
  const declared = consumes.filter((type) => /multipart\/form-data|x-www-form-urlencoded/i.test(type));
  const types = hasFile
    ? ["multipart/form-data"]
    : declared.length
      ? declared
      : ["application/x-www-form-urlencoded", "multipart/form-data"];
  return { required: required.length > 0, content: types.map((type) => ({ type, schema })) };
}

function openApiBody(doc: Json, op: Json): BodyRule | undefined {
  const body = deref(doc, op.requestBody);
  if (!body || !isRecord(body.content)) return undefined;
  const content = Object.entries(body.content).map(([type, media]) => ({
    type,
    schema: isRecord(media) ? media.schema : undefined,
  }));
  if (!content.length) return undefined;
  return { required: body.required === true, content };
}

/**
 * Names that the schema requires and the value does not carry. `anyOf` and
 * `oneOf` pass when one branch is satisfied; `readOnly` fields are response-only.
 */
export function missingRequired(doc: Json, schema: unknown, value: unknown, path = "", depth = 0): string[] {
  const node = derefSchema(doc, schema);
  if (!node || depth > 4) return [];
  const missing: string[] = [];
  for (const part of Array.isArray(node.allOf) ? node.allOf : []) missing.push(...missingRequired(doc, part, value, path, depth + 1));
  for (const keyword of ["oneOf", "anyOf"] as const) {
    const branches = Array.isArray(node[keyword]) ? (node[keyword] as unknown[]) : [];
    if (!branches.length) continue;
    const results = branches.map((branch) => missingRequired(doc, branch, value, path, depth + 1));
    if (results.every((result) => result.length > 0)) {
      // Name every way out when each is short ("file_ids or files"); otherwise the nearest branch.
      const distinct = [...new Set(results.map((result) => result.join(" and ")))];
      if (distinct.length <= 4 && results.every((result) => result.length <= 2)) missing.push(distinct.join(" or "));
      else missing.push(...results.reduce((best, next) => (next.length < best.length ? next : best)));
    }
  }
  const properties = isRecord(node.properties) ? node.properties : {};
  const requiredHere = (Array.isArray(node.required) ? node.required : [])
    .filter((name): name is string => typeof name === "string")
    .filter((name) => derefSchema(doc, properties[name])?.readOnly !== true);
  if (!isRecord(value)) {
    // `null`, `[]` or `"x"` where an object with required fields belongs
    // carries none of them. A schema that also admits the value stays silent.
    const types = Array.isArray(node.type) ? node.type : node.type === undefined ? ["object"] : [node.type];
    const admitted = (value === null && isNullable(node)) || !types.includes("object");
    if (!admitted) missing.push(...requiredHere.map((name) => (path ? `${path}.${name}` : name)));
    return [...new Set(missing)];
  }
  for (const name of requiredHere) {
    if (!(name in value)) missing.push(path ? `${path}.${name}` : name);
  }
  for (const [name, child] of Object.entries(properties)) {
    const present = value[name];
    const next = path ? `${path}.${name}` : name;
    if (isRecord(present)) missing.push(...missingRequired(doc, child, present, next, depth + 1));
    else if (Array.isArray(present)) {
      const items = derefSchema(doc, child)?.items;
      for (const [index, item] of present.slice(0, 5).entries()) {
        if (isRecord(item)) missing.push(...missingRequired(doc, items, item, `${next}[${index}]`, depth + 1));
      }
    }
  }
  return [...new Set(missing)];
}

function isNullable(node: Json | undefined): boolean {
  if (!node) return false;
  if (node.nullable === true || node["x-nullable"] === true) return true;
  if (Array.isArray(node.type) && node.type.includes("null")) return true;
  return ["oneOf", "anyOf"].some((keyword) =>
    Array.isArray(node[keyword]) && (node[keyword] as unknown[]).some((branch) => isRecord(branch) && branch.type === "null"));
}

function propertySchema(doc: Json, schema: unknown, name: string, depth = 0): Json | undefined {
  const node = derefSchema(doc, schema);
  if (!node || depth > 3) return undefined;
  const own = isRecord(node.properties) ? derefSchema(doc, node.properties[name]) : undefined;
  if (own) return own;
  for (const part of Array.isArray(node.allOf) ? node.allOf : []) {
    const found = propertySchema(doc, part, name, depth + 1);
    if (found) return found;
  }
  return undefined;
}

/**
 * Required top-level fields when the wire carries flat keys (form, multipart).
 * A form cannot carry null, so a required field the document also calls
 * nullable may legitimately be absent: the document is ambiguous and the
 * oracle stays silent.
 */
function missingFlat(doc: Json, schema: unknown, names: string[]): string[] {
  const top = new Set<string>();
  for (const name of names) {
    top.add(name);
    top.add(name.split(/[[.]/)[0]!);
  }
  const value = Object.fromEntries([...top].map((name) => [name, true]));
  return missingRequired(doc, schema, value)
    .filter((field) => !hasField(names, field))
    .filter((field) => !isNullable(propertySchema(doc, schema, field)));
}

function requiredNames(doc: Json, schema: unknown): string[] {
  return missingRequired(doc, schema, {});
}

function binaryFields(doc: Json, schema: unknown, depth = 0): string[] {
  const node = derefSchema(doc, schema);
  if (!node || depth > 3) return [];
  const out: string[] = [];
  for (const part of Array.isArray(node.allOf) ? node.allOf : []) out.push(...binaryFields(doc, part, depth + 1));
  for (const [name, raw] of Object.entries(isRecord(node.properties) ? node.properties : {})) {
    const prop = derefSchema(doc, raw);
    const item = prop?.type === "array" ? derefSchema(doc, prop.items) : prop;
    if (item?.format === "binary" || item?.type === "file" || item?.contentMediaType === "application/octet-stream") out.push(name);
  }
  return out;
}

function compileOperation(doc: Json, template: string, pathItem: Json, method: string, op: Json, dialect: RawOracle["dialect"]): CompiledOperation {
  const params = new Map<string, Json>();
  for (const raw of [...(Array.isArray(pathItem.parameters) ? pathItem.parameters : []), ...(Array.isArray(op.parameters) ? op.parameters : [])]) {
    const param = deref(doc, raw);
    if (param && typeof param.name === "string") params.set(`${String(param.in)}:${param.name}`, param);
  }
  const list = [...params.values()];
  const requiredIn = (where: string) => list
    .filter((param) => param.in === where && param.required === true)
    .map((param) => param.name as string);

  const components = isRecord(doc.components) ? doc.components : {};
  const schemes = isRecord(components.securitySchemes)
    ? components.securitySchemes
    : isRecord(doc.securityDefinitions)
      ? doc.securityDefinitions
      : {};
  const declared = Array.isArray(op.security) ? op.security : Array.isArray(doc.security) ? doc.security : [];
  const security = declared
    .filter(isRecord)
    .map((requirement) => Object.keys(requirement).map((name) => schemeRule(name, deref(doc, schemes[name]))));
  const upper = method.toUpperCase();
  const operationId = typeof op.operationId === "string" ? op.operationId : undefined;
  return {
    key: `${upper} ${template}`,
    method: upper,
    path: template,
    ...(operationId ? { operationId } : {}),
    prefixes: serverPrefixes(op, pathItem, doc),
    // An empty requirement object means "no credential is one valid choice".
    security: security.some((alternative) => alternative.length === 0) ? [] : security,
    requiredQuery: requiredIn("query"),
    allowEmpty: new Set(list.filter((param) => param.in === "query" && param.allowEmptyValue === true).map((param) => param.name as string)),
    requiredHeaders: requiredIn("header").filter((name) => !IGNORED_HEADER_PARAMS.has(name.toLowerCase())),
    requiredCookies: requiredIn("cookie"),
    body: dialect === "swagger" ? swaggerBody(doc, list, op) : openApiBody(doc, op),
  };
}

function bodyViolations(doc: Json, op: CompiledOperation, request: ObservedRequest): Array<{ kind: ViolationKind; message: string }> {
  const rule = op.body;
  if (!rule) {
    // A GET or HEAD body has no defined meaning, and many servers and proxies
    // reject or drop it. Other methods without a declared body are left alone.
    if ((op.method === "GET" || op.method === "HEAD") && request.body.length > 0) {
      return [{ kind: "body-unexpected", message: `a ${op.method} request carried a body; the spec declares none for it` }];
    }
    return [];
  }
  const out: Array<{ kind: ViolationKind; message: string }> = [];
  const accepts = rule.content.map((entry) => entry.type);
  const sent = mediaType(request.headers["content-type"]);

  if (request.body.length === 0) {
    if (!rule.required) {
      // Most real documents never write `requestBody.required: true` (Adyen
      // Checkout marks 1 of 24), yet require fields inside the body. Read
      // literally an absent body is fine; no server that requires
      // `merchantAccount` accepts a payment without one. When every declared
      // encoding requires fields, an empty request cannot satisfy any of them.
      const perType = rule.content.map((entry) => requiredNames(doc, entry.schema));
      if (!perType.length || perType.some((names) => names.length === 0)) return [];
      return [{
        kind: "body-missing",
        message: `no request body was sent; the spec leaves the body optional but requires ${perType[0]!.join(", ")} inside it (${accepts.join(" or ")})`,
      }];
    }
    const fields = requiredNames(doc, rule.content[0]?.schema);
    return [{
      kind: "body-missing",
      message: `no request body was sent; the spec requires one (${accepts.join(" or ")})${fields.length ? ` with ${fields.join(", ")}` : ""}`,
    }];
  }

  const matched = rule.content.find((entry) => mediaMatches(entry.type, sent));
  if (!matched) {
    out.push({ kind: "content-type", message: `sent content type ${sent || "(none)"}; the spec accepts ${accepts.join(" or ")}` });
  }
  // A body in the wrong encoding is still read for its fields: the caller wants
  // to know whether the credentials are missing or only mis-encoded.
  const schema = (matched ?? rule.content[0])?.schema;
  const missingMessage = (missing: string[], noun: string) => ({
    kind: "body-field" as const,
    message: `required ${noun}${missing.length === 1 ? "" : "s"} ${missing.join(", ")} missing from the request body`,
  });

  if (isJsonType(sent)) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(request.body.toString("utf8"));
    } catch {
      return [...out, { kind: "body-malformed", message: "the request body is not valid JSON" }];
    }
    const missing = missingRequired(doc, schema, parsed);
    if (missing.length) out.push(missingMessage(missing, "field"));
    return out;
  }
  if (sent === "application/x-www-form-urlencoded") {
    const names = [...new URLSearchParams(request.body.toString("utf8")).keys()];
    const missing = missingFlat(doc, schema, names);
    if (missing.length) out.push(missingMessage(missing, "form field"));
    return out;
  }
  if (sent.startsWith("multipart/")) {
    const parts = multipartParts(request.body, headerValue(request.headers, "content-type"));
    if (!parts) return [...out, { kind: "body-malformed", message: "multipart body has no boundary" }];
    const missing = missingFlat(doc, schema, parts.map((part) => part.name));
    if (missing.length) out.push(missingMessage(missing, "multipart part"));
    // A file part sent with no filename is a text field to most multipart
    // readers, but check's own proposer synthesizes a string for a binary
    // field, so the harness and the kit both send it that way. Judging it
    // would fail honest runs (Box: 3 uploads) over check's input, not the kit.
    for (const field of binaryFields(doc, schema)) {
      const sentParts = parts.filter((part) => part.name === field || part.name === `${field}[]`);
      if (sentParts.length && sentParts.every((part) => part.size === 0)) {
        out.push({ kind: "body-field", message: `file part ${field} was sent empty` });
      }
    }
    return out;
  }
  // Any other encoding (octet-stream, text): the body is present, which is all the oracle can say.
  return out;
}

export function compileRawOracle(document: unknown): RawOracle {
  const doc = isRecord(document) ? document : {};
  const dialect: RawOracle["dialect"] = typeof doc.swagger === "string" ? "swagger" : "openapi";
  const compiled: CompiledOperation[] = [];
  const paths = isRecord(doc.paths) ? doc.paths : {};
  for (const [template, rawItem] of Object.entries(paths)) {
    const pathItem = deref(doc, rawItem);
    if (!pathItem) continue;
    for (const method of METHODS) {
      const op = pathItem[method];
      if (isRecord(op)) compiled.push(compileOperation(doc, template, pathItem, method, op, dialect));
    }
  }
  const allPrefixes = [...new Set(["", ...compiled.flatMap((op) => op.prefixes)])];

  // The kernel matcher (src/match/route.ts) routes every observed request. Every server prefix any
  // operation declares may sit in front of a template; a stripped prefix counts as literal.
  const table = compileRoutes(
    compiled.flatMap((op) => templateVariants(op.path).map((path) => ({ method: op.method, path, value: op }))),
    { basePaths: allPrefixes.filter(Boolean) },
  );
  const route = (method: string, path: string): { op?: CompiledOperation; pathKnown: boolean } => {
    // Among the operations of this method whose template matches, the most specific (a literal
    // segment beats a hole, left to right). Only the exact method: HEAD does not borrow a GET.
    const op = matchAll(table, method, path).find((hit) => hit.value.method === method)?.value;
    return { op, pathKnown: op !== undefined || matchRoute(table, method, path).kind !== "none" };
  };

  return {
    dialect,
    operations: compiled.map(({ key, method, path, operationId }) => ({ key, method, path, ...(operationId ? { operationId } : {}) })),
    validate(request) {
      const method = request.method.toUpperCase();
      const { op, pathKnown } = route(method, request.path);
      if (!op) {
        // A CORS preflight or a HEAD probe is not a client bug.
        if (method === "OPTIONS" || method === "HEAD") return { violations: [] };
        return {
          violations: [{
            operation: `${method} ${request.path}`,
            kind: "route",
            message: pathKnown
              ? `the spec declares ${request.path} but not the ${method} method on it`
              : "the spec declares no such path",
          }],
        };
      }
      const found: Array<{ kind: ViolationKind; message: string; parameter?: OracleViolation["parameter"] }> = [];

      const judged = op.security.filter((alternative) => alternative.every((rule) => rule.present));
      // If any alternative cannot be judged, the request may be using it.
      if (op.security.length && judged.length === op.security.length) {
        const satisfied = judged.some((alternative) => alternative.every((rule) => rule.present!(request)));
        if (!satisfied) {
          const wanted = judged.map((alternative) => alternative.map((rule) => rule.describe).join(" and ")).join(", or ");
          found.push({ kind: "auth", message: `no credential was sent; the spec requires ${wanted}` });
        }
      }

      const queryNames = [...request.query.keys()];
      for (const name of op.requiredQuery) {
        if (!hasField(queryNames, name)) {
          found.push({ kind: "parameter", message: `required query parameter ${name} was not sent`, parameter: { in: "query", name } });
          continue;
        }
        // `?account_id=` names the parameter and carries nothing. A structured
        // key (`ids[]=1`) or a document that allows an empty value is fine.
        const structured = queryNames.some((key) => key !== name && hasField([key], name));
        if (!structured && !op.allowEmpty.has(name) && request.query.getAll(name).every((value) => value === "")) {
          found.push({ kind: "parameter", message: `required query parameter ${name} was sent empty`, parameter: { in: "query", name } });
        }
      }
      for (const name of op.requiredHeaders) {
        if (!headerValue(request.headers, name)) found.push({ kind: "parameter", message: `required header ${name} was not sent`, parameter: { in: "header", name } });
      }
      const cookies = cookieNames(request.headers);
      for (const name of op.requiredCookies) {
        if (!cookies.has(name)) found.push({ kind: "parameter", message: `required cookie ${name} was not sent`, parameter: { in: "cookie", name } });
      }

      found.push(...bodyViolations(doc, op, request));
      const operation: RawOperation = { key: op.key, method: op.method, path: op.path, ...(op.operationId ? { operationId: op.operationId } : {}) };
      return {
        operation,
        violations: found.map((item) => ({ operation: op.key, ...(op.operationId ? { operationId: op.operationId } : {}), ...item })),
      };
    },
  };
}

/** A violation, the phase of the check that provoked it, and who sent it. */
export interface RecordedViolation extends OracleViolation {
  phase: string;
  /** Distinct User-Agent families that sent the offending request. */
  agents: string[];
  count: number;
}

export interface OracleOperationLog {
  requests: number;
  phases: string[];
  violations: number;
}

/**
 * The user agents a generated kit sends. The kit names its own product, never the
 * generator, so check passes them in: `harbor-ts/0.1.0`, `harbor-python/0.1.0` and
 * `harbor-go/0.1.0` from a native kit's runtime constants, `harbor-cli/`, `harbor-mcp/`.
 */
export function kitUserAgents(files: Record<string, string>): string[] {
  const out: string[] = [];
  // A native kit (design-pr6 1.3) states each SDK's agent in its one generated runtime constants file.
  for (const [path, text] of Object.entries(files)) {
    const native = path === "sdk/core/constants.ts"
      ? /\buserAgent: "([^"]+)"/.exec(text)
      : /^src\/[^/]+\/_runtime\/_constants\.py$/.test(path)
        ? /"userAgent": "([^"]+)"/.exec(text)
        : path === "go/internal/runtime/constants.go"
          ? /\bUserAgent:\s+"([^"]+)"/.exec(text)
          : null;
    if (native?.[1]) out.push(native[1]);
  }
  // Earlier single-file kits.
  const ts = /const USER_AGENT = "([^"]+)";/.exec(files["sdk.ts"] ?? "")?.[1];
  if (ts) out.push(ts);
  const py = /_USER_AGENT = "([^"]+?)\/Python /.exec(files["sdk.py"] ?? "")?.[1];
  if (py) out.push(`${py}/Python`);
  const go = /var userAgent = "([^"]+?)\/Go /.exec(files["go/client.go"] ?? "")?.[1];
  if (go) out.push(`${go}/Go`);
  try {
    const bins = Object.keys((JSON.parse(files["package.json"] ?? "{}") as { bin?: Record<string, string> }).bin ?? {});
    for (const bin of bins) out.push(bin.endsWith("-mcp") ? `${bin}/` : `${bin}-cli/`);
  } catch {
    // No package.json: the TypeScript and Python agents still name the kit.
  }
  return out;
}

function agentOf(request: ObservedRequest, generatedAgents: readonly string[] = []): string {
  const raw = headerValue(request.headers, "user-agent");
  if (!raw) return "unknown client";
  if (/^lockstep-generated\b/i.test(raw) || generatedAgents.some((agent) => raw.startsWith(agent))) return "generated client";
  if (/^lockstep\b/i.test(raw)) return "HTTP harness";
  if (/python/i.test(raw)) return "Python";
  if (/node|undici/i.test(raw)) return "Node";
  return raw.split(/[\s/]/)[0]!.slice(0, 32);
}

/**
 * Sits between the reference server and the oracle. The server calls `observe`
 * for every request; check sets `phase` as it moves through the claims and
 * drains the violations each phase produced.
 */
/** A violation check provoked itself, set aside with the reason; never counted as a kit failure. */
export interface ExcusedViolation extends RecordedViolation {
  reason: string;
}

function rowId(row: { phase: string; operation: string; kind: string; message: string }): string {
  return `${row.phase}\u0000${row.operation}\u0000${row.kind}\u0000${row.message}`;
}

export class OracleRecorder {
  phase = "setup";
  requests = 0;
  private readonly rows = new Map<string, RecordedViolation & { agentSet: Set<string> }>();
  private readonly excusedRows = new Map<string, ExcusedViolation>();
  private readonly perOperation = new Map<string, { requests: number; phases: Set<string>; violations: number }>();

  constructor(readonly oracle: RawOracle, private readonly generatedAgents: readonly string[] = []) {}

  readonly observe = (request: ObservedRequest): void => {
    this.requests += 1;
    const verdict = this.oracle.validate(request);
    if (verdict.operation) {
      const log = this.perOperation.get(verdict.operation.key) ?? { requests: 0, phases: new Set<string>(), violations: 0 };
      log.requests += 1;
      log.phases.add(this.phase);
      log.violations += verdict.violations.length;
      this.perOperation.set(verdict.operation.key, log);
    }
    for (const violation of verdict.violations) {
      const id = rowId({ ...violation, phase: this.phase });
      const row = this.rows.get(id) ?? { ...violation, phase: this.phase, agents: [], count: 0, agentSet: new Set<string>() };
      row.count += 1;
      row.agentSet.add(agentOf(request, this.generatedAgents));
      this.rows.set(id, row);
    }
  };

  violations(phase?: string): RecordedViolation[] {
    return [...this.rows.values()]
      .filter((row) => phase === undefined || row.phase === phase)
      .map(({ agentSet, ...row }) => ({ ...row, agents: [...agentSet].sort() }));
  }

  /**
   * Move a violation out of the count. Only for requests check built itself
   * without an input the kit does expose (a required query value its call
   * picker leaves out): the request is check's, not the kit's.
   */
  excuse(row: RecordedViolation, reason: string): void {
    const id = rowId(row);
    const found = this.rows.get(id);
    if (!found) return;
    this.rows.delete(id);
    const { agentSet, ...rest } = found;
    this.excusedRows.set(id, { ...rest, agents: [...agentSet].sort(), reason });
    const log = this.perOperation.get(found.operation);
    if (log) log.violations = Math.max(0, log.violations - found.count);
  }

  excused(): ExcusedViolation[] {
    return [...this.excusedRows.values()];
  }

  operationLog(): Map<string, OracleOperationLog> {
    return new Map([...this.perOperation].map(([key, log]) => [key, { requests: log.requests, phases: [...log.phases], violations: log.violations }]));
  }
}

export function violationLine(row: RecordedViolation): string {
  return `${row.operation}: ${row.message} (sent by ${row.agents.join(", ")})`;
}

/**
 * Read the document the way a reviewer would: parse it, apply the project
 * overlay, inline sibling files and the remote documents `--fetch-refs` read.
 * The loader does the reading (src/source/load.ts), so the oracle sees the
 * bytes every other reader sees; what the document means is still decided here,
 * from the document and never from the IR or the graph. A source that is not
 * OpenAPI or Swagger (GraphQL SDL) answers undefined and check says the oracle
 * is unavailable instead of pretending. A document the loader cannot bundle is
 * judged as written.
 */
export function loadRawSpec(
  path: string,
  overlay?: SpecOverlay,
  remote?: { remoteDocs: Record<string, unknown>; remoteRedirects: Record<string, string> },
  /** Body of a spec read from a URL; a local path is read here. */
  fetchedText?: string,
): unknown | undefined {
  if (!existsSync(path) && fetchedText === undefined) return undefined;
  const text = fetchedText ?? readFileSync(path, "utf8");
  let doc: unknown;
  try {
    // A URL has no sibling files: the loader bundles only what --fetch-refs read, as the parser does.
    doc = loadApi(path, {
      text,
      ...(overlay ? { overlay } : {}),
      ...(remote ? { remoteDocs: remote.remoteDocs, remoteRedirects: remote.remoteRedirects } : {}),
    }).root;
  } catch {
    // Text that does not parse has no oracle; a document the overlay or the bundler refused is judged as written.
    try {
      doc = parseSpecText(text);
    } catch {
      return undefined;
    }
  }
  if (!isRecord(doc)) return undefined;
  if (typeof doc.openapi !== "string" && typeof doc.swagger !== "string" && !isRecord(doc.paths)) return undefined;
  return doc;
}
