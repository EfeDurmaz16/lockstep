// Spec truth: what the API says, read from the spec file itself. Bench must not take the operation
// set, a method, a path or a parameter location from the subject's own model (ir.json, the surface
// manifest): a generator that misreads the spec would then be graded against its own misreading.
// This reader shares no code with src/parse. It reads OpenAPI 3.x and Swagger 2.0 (JSON or YAML),
// resolves local $refs, and returns undefined for anything else (a GraphQL SDL, a broken file).
import { readFileSync, statSync } from "node:fs";
import { parse as parseYaml } from "yaml";
import { operationKey, type OperationKey } from "../../src/match/key.js";
import { compileRoutes, matchRoute, templatePattern, type RouteTable } from "../../src/match/route.js";

/** The methods an API operation can have that bench counts. HEAD, OPTIONS and TRACE are listed apart. */
export const SPEC_METHODS = ["get", "put", "post", "delete", "patch", "query"] as const;
const OTHER_METHODS = ["head", "options", "trace"] as const;

export interface SpecParam {
  name: string;
  in: "path" | "query" | "header" | "cookie";
  required: boolean;
  /** The JSON Schema type when the schema names one ("integer", "boolean", ...). */
  type?: string;
  style?: string;
  explode?: boolean;
  schema?: unknown;
}
export interface SpecBody {
  required: boolean;
  /** Media types, lower case, without parameters. */
  contentTypes: string[];
  /** The schema of the first JSON media type, refs resolved one level at a time by the caller. */
  schema?: unknown;
}
export interface SpecOperation {
  key: OperationKey;
  /** Upper case. */
  method: string;
  path: string;
  operationId?: string;
  params: SpecParam[];
  body?: SpecBody;
  /** The first 2xx response, with the schema of its JSON media type. */
  success?: { status: number; schema?: unknown };
  deprecated: boolean;
}
export interface SpecModel {
  file: string;
  operations: SpecOperation[];
  /** "METHOD path" of head, options and trace operations, which bench does not count. */
  uncounted: string[];
  /** Server path prefixes ("/v1"), from servers[].url or basePath. */
  basePaths: string[];
  /** The document root, for $ref resolution by callers that synthesize values. */
  root: unknown;
}

type Json = Record<string, unknown>;
const isObject = (value: unknown): value is Json => Boolean(value) && typeof value === "object" && !Array.isArray(value);

/** A local JSON pointer ("#/components/schemas/X"); undefined for anything else. */
export function resolvePointer(root: unknown, ref: string): unknown {
  if (!ref.startsWith("#/")) return undefined;
  let node: unknown = root;
  for (const raw of ref.slice(2).split("/")) {
    const key = raw.replace(/~1/g, "/").replace(/~0/g, "~");
    if (!isObject(node) && !Array.isArray(node)) return undefined;
    node = (node as Record<string, unknown>)[key];
  }
  return node;
}

/** Follow $ref until a non-ref node (at most 16 hops, so a cycle cannot hang). */
export function deref(root: unknown, node: unknown): unknown {
  let current = node;
  for (let hop = 0; hop < 16 && isObject(current) && typeof current.$ref === "string"; hop += 1) current = resolvePointer(root, current.$ref);
  return current;
}

function mediaType(value: string): string {
  return value.split(";")[0]!.trim().toLowerCase();
}

function schemaType(root: unknown, schema: unknown): string | undefined {
  const node = deref(root, schema);
  if (!isObject(node)) return undefined;
  if (typeof node.type === "string") return node.type;
  if (Array.isArray(node.type)) return node.type.find((entry) => entry !== "null") as string | undefined;
  return undefined;
}

function readParam(root: unknown, raw: unknown, swagger: boolean): SpecParam | { body: SpecBody } | undefined {
  const node = deref(root, raw);
  if (!isObject(node) || typeof node.name !== "string" || typeof node.in !== "string") return undefined;
  if (swagger && node.in === "body") return { body: { required: node.required === true, contentTypes: [], schema: node.schema } };
  if (swagger && node.in === "formData") return { body: { required: node.required === true, contentTypes: [], schema: undefined } };
  if (node.in !== "path" && node.in !== "query" && node.in !== "header" && node.in !== "cookie") return undefined;
  const schema = swagger ? { type: node.type, items: node.items, enum: node.enum, format: node.format } : node.schema;
  return {
    name: node.name,
    in: node.in,
    required: node.in === "path" ? true : node.required === true,
    ...(schemaType(root, schema) ? { type: schemaType(root, schema)! } : {}),
    ...(typeof node.style === "string" ? { style: node.style } : {}),
    ...(typeof node.explode === "boolean" ? { explode: node.explode } : {}),
    ...(schema !== undefined ? { schema } : {}),
  };
}

function readBody3(root: unknown, raw: unknown): SpecBody | undefined {
  const node = deref(root, raw);
  if (!isObject(node) || !isObject(node.content)) return undefined;
  const contentTypes = Object.keys(node.content).map(mediaType);
  const jsonType = Object.keys(node.content).find((type) => /json/i.test(type));
  const media = jsonType ? node.content[jsonType] : undefined;
  return { required: node.required === true, contentTypes, ...(isObject(media) && media.schema !== undefined ? { schema: media.schema } : {}) };
}

function successOf(root: unknown, responses: unknown, swagger: boolean): { status: number; schema?: unknown } | undefined {
  if (!isObject(responses)) return undefined;
  const code = Object.keys(responses).filter((key) => /^2\d\d$/.test(key)).sort()[0];
  if (!code) return undefined;
  const response = deref(root, responses[code]);
  if (!isObject(response)) return { status: Number(code) };
  if (swagger) return { status: Number(code), ...(response.schema !== undefined ? { schema: response.schema } : {}) };
  const content = isObject(response.content) ? response.content : {};
  const jsonType = Object.keys(content).find((type) => /json/i.test(type));
  const media = jsonType ? content[jsonType] : undefined;
  return { status: Number(code), ...(isObject(media) && media.schema !== undefined ? { schema: media.schema } : {}) };
}

function basePathsOf(doc: Json): string[] {
  const out = new Set<string>();
  if (typeof doc.basePath === "string" && doc.basePath !== "/") out.add(doc.basePath.replace(/\/+$/, ""));
  for (const server of Array.isArray(doc.servers) ? doc.servers : []) {
    if (!isObject(server) || typeof server.url !== "string") continue;
    let url = server.url;
    // Fill server variables with their defaults.
    if (isObject(server.variables)) {
      for (const [name, variable] of Object.entries(server.variables)) if (isObject(variable) && variable.default !== undefined) url = url.replaceAll(`{${name}}`, String(variable.default));
    }
    let path: string;
    try {
      path = url.startsWith("/") ? url : new URL(url).pathname;
    } catch {
      continue;
    }
    path = path.replace(/\/+$/, "");
    if (path && path !== "/" && !path.includes("{")) out.add(path);
  }
  return [...out];
}

/** Parse a spec text. Undefined when it is not OpenAPI 3.x or Swagger 2.0. */
export function parseSpecModel(text: string, file = "<spec>"): SpecModel | undefined {
  let doc: unknown;
  try {
    doc = text.trimStart().startsWith("{") ? JSON.parse(text) : parseYaml(text, { maxAliasCount: -1 });
  } catch {
    return undefined;
  }
  if (!isObject(doc) || !isObject(doc.paths)) return undefined;
  const swagger = typeof doc.swagger === "string";
  if (!swagger && typeof doc.openapi !== "string") return undefined;
  const globalConsumes = Array.isArray(doc.consumes) ? (doc.consumes as unknown[]).filter((value): value is string => typeof value === "string").map(mediaType) : [];
  const operations: SpecOperation[] = [];
  const uncounted: string[] = [];
  for (const [path, rawItem] of Object.entries(doc.paths)) {
    const item = deref(doc, rawItem);
    if (!isObject(item)) continue;
    const shared = Array.isArray(item.parameters) ? item.parameters : [];
    for (const method of OTHER_METHODS) if (isObject(item[method])) uncounted.push(`${method.toUpperCase()} ${path}`);
    for (const method of SPEC_METHODS) {
      const op = item[method];
      if (!isObject(op)) continue;
      const byKey = new Map<string, SpecParam>();
      let body: SpecBody | undefined;
      for (const raw of [...shared, ...(Array.isArray(op.parameters) ? op.parameters : [])]) {
        const param = readParam(doc, raw, swagger);
        if (!param) continue;
        if ("body" in param) body = param.body;
        else byKey.set(`${param.in}\0${param.name}`, param);
      }
      if (swagger && body) {
        const consumes = Array.isArray(op.consumes) ? (op.consumes as unknown[]).filter((value): value is string => typeof value === "string").map(mediaType) : globalConsumes;
        body.contentTypes = consumes.length ? consumes : ["application/json"];
      }
      if (!swagger && op.requestBody !== undefined) body = readBody3(doc, op.requestBody);
      const success = successOf(doc, op.responses, swagger);
      operations.push({
        key: operationKey(method, path),
        method: method.toUpperCase(),
        path,
        ...(typeof op.operationId === "string" ? { operationId: op.operationId } : {}),
        params: [...byKey.values()],
        ...(body ? { body } : {}),
        ...(success ? { success } : {}),
        deprecated: op.deprecated === true,
      });
    }
  }
  return { file, operations, uncounted, basePaths: basePathsOf(doc), root: doc };
}

const cache = new Map<string, { mtimeMs: number; model: SpecModel | undefined }>();

/** The spec model of a file, cached by path and mtime. */
export function readSpecModel(file: string): SpecModel | undefined {
  let mtimeMs: number;
  try {
    mtimeMs = statSync(file).mtimeMs;
  } catch {
    return undefined;
  }
  const hit = cache.get(file);
  if (hit && hit.mtimeMs === mtimeMs) return hit.model;
  const model = parseSpecModel(readFileSync(file, "utf8"), file);
  cache.set(file, { mtimeMs, model });
  return model;
}

const tables = new WeakMap<SpecModel, RouteTable<SpecOperation>>();
function tableOf(model: SpecModel): RouteTable<SpecOperation> {
  let table = tables.get(model);
  if (!table) {
    table = compileRoutes(model.operations.map((op) => ({ method: op.method, path: op.path, value: op })), { basePaths: model.basePaths });
    tables.set(model, table);
  }
  return table;
}

export function specOperation(model: SpecModel, key: string): SpecOperation | undefined {
  const base = key.split("#")[0]!;
  return model.operations.find((op) => op.key === base);
}

/**
 * The spec operation a subject's operation key stands for: the same key, or, when the subject's key
 * is not in the spec (it misread a method), the spec operation on the same path whose method the
 * subject lacks. Undefined when the path is not in the spec at all.
 */
export function specOperationFor(model: SpecModel, key: string, subjectKeys: ReadonlySet<string>): SpecOperation | undefined {
  const same = specOperation(model, key);
  if (same) return same;
  const method = key.slice(0, key.indexOf(" "));
  const path = key.slice(key.indexOf(" ") + 1).split("#")[0]!;
  const onPath = model.operations.filter((op) => op.path === path);
  const unserved = onPath.filter((op) => !subjectKeys.has(op.key));
  // A misread method stays in its family: a PUT the spec does not have stands for its PATCH.
  return unserved.find((op) => methodFamily(op.method) === methodFamily(method)) ?? unserved[0] ?? onPath[0];
}

function methodFamily(method: string): string {
  const upper = method.toUpperCase();
  if (upper === "PUT" || upper === "PATCH") return "update";
  if (upper === "GET" || upper === "QUERY" || upper === "HEAD") return "read";
  return upper;
}

export interface WireProblem {
  /** One line naming what the spec says and what was sent. */
  problem: string;
}

/** Does a recorded path hit this template (a server prefix in front allowed)? */
export function pathFits(template: string, path: string, basePaths: readonly string[]): boolean {
  const pattern = new RegExp(templatePattern(template).source);
  if (pattern.test(path)) return true;
  return basePaths.some((base) => path.startsWith(`${base}/`) && pattern.test(path.slice(base.length)));
}

function queryNames(query: string): Set<string> {
  const names = new Set<string>();
  for (const pair of query.split("&").filter(Boolean)) {
    const raw = pair.split("=")[0]!;
    let name: string;
    try {
      name = decodeURIComponent(raw.replace(/\+/g, " "));
    } catch {
      name = raw;
    }
    names.add(name.replace(/\[.*$/, ""));
  }
  return names;
}

/**
 * Check one recorded request against the spec operation the caller meant. A request to another
 * spec operation (a token endpoint, a pager following a next link elsewhere) is not this call's
 * business and passes. Returns the problems, empty when the request is what the spec describes.
 */
export function checkRequest(
  model: SpecModel,
  expected: SpecOperation,
  request: { method: string; path: string; query: string; headers: Array<[string, string]>; bodyBytes: number },
  args: { query?: Record<string, unknown> } = {},
): string[] {
  const method = request.method.toUpperCase();
  const onTemplate = pathFits(expected.path, request.path, model.basePaths);
  if (!onTemplate) {
    const hit = matchRoute(tableOf(model), method, request.path);
    if (hit.kind === "none") return [`sent ${method} ${request.path}, a path the spec does not have (expected ${expected.key})`];
    return [];
  }
  const problems: string[] = [];
  if (method !== expected.method && !(method === "HEAD" && expected.method === "GET")) problems.push(`sent ${method} ${request.path}; the spec says ${expected.method} ${expected.path}`);
  if (request.bodyBytes > 0 && expected.body?.contentTypes.length) {
    const sent = request.headers.find(([name]) => name.toLowerCase() === "content-type")?.[1];
    const type = sent ? mediaType(sent) : undefined;
    const fits = type !== undefined && expected.body.contentTypes.some((declared) => declared === type || (declared.endsWith("/*") && type.startsWith(declared.slice(0, -1))) || declared === "*/*");
    if (!fits) problems.push(`sent a body as ${type ?? "(no content-type)"} on ${expected.key}; the spec takes ${expected.body.contentTypes.join(", ")}`);
  }
  const names = queryNames(request.query);
  for (const [name, value] of Object.entries(args.query ?? {})) {
    if (value === undefined || value === null || typeof value === "object") continue;
    if (!expected.params.some((param) => param.in === "query" && param.name === name)) continue;
    if (!names.has(name)) problems.push(`the caller passed query ${name}=${JSON.stringify(value)} and ${expected.key} did not send it`);
  }
  return problems;
}

/** The webhook events the spec declares (OpenAPI 3.1 webhooks, or x-webhooks), by name. */
export function specWebhookEvents(model: SpecModel): string[] {
  const root = model.root as Record<string, unknown>;
  const out: string[] = [];
  for (const key of ["webhooks", "x-webhooks"]) {
    const value = root?.[key];
    if (value && typeof value === "object" && !Array.isArray(value)) out.push(...Object.keys(value));
  }
  return out;
}

/** A JSON Schema of the spec in the shape roles.ts synthesizes from (bench's own mirror of a model schema). */
export type SynthSchema =
  | { kind: "string"; enum?: string[]; format?: string }
  | { kind: "number" }
  | { kind: "integer" }
  | { kind: "boolean" }
  | { kind: "array"; items: SynthSchema }
  | { kind: "object"; properties: Record<string, SynthSchema>; required: string[] }
  | { kind: "union"; variants: SynthSchema[] }
  | { kind: "any" };

/** Convert a spec schema (refs resolved inline, depth-limited) for value synthesis. */
export function synthSchema(root: unknown, schema: unknown, depth = 0): SynthSchema {
  const node = deref(root, schema);
  if (!isObject(node) || depth > 8) return { kind: "any" };
  if (Array.isArray(node.allOf)) {
    const properties: Record<string, SynthSchema> = {};
    const required: string[] = [];
    for (const part of node.allOf) {
      const merged = synthSchema(root, part, depth + 1);
      if (merged.kind === "object") {
        Object.assign(properties, merged.properties);
        required.push(...merged.required);
      }
    }
    return { kind: "object", properties, required };
  }
  for (const key of ["oneOf", "anyOf"] as const) if (Array.isArray(node[key])) return { kind: "union", variants: (node[key] as unknown[]).map((variant) => synthSchema(root, variant, depth + 1)) };
  const type = schemaType(root, node) ?? (isObject(node.properties) ? "object" : undefined);
  switch (type) {
    case "string":
      return { kind: "string", ...(Array.isArray(node.enum) ? { enum: node.enum.map(String) } : {}), ...(typeof node.format === "string" ? { format: node.format } : {}) };
    case "integer":
      return { kind: "integer" };
    case "number":
      return { kind: "number" };
    case "boolean":
      return { kind: "boolean" };
    case "array":
      return { kind: "array", items: synthSchema(root, node.items, depth + 1) };
    case "object": {
      const properties: Record<string, SynthSchema> = {};
      for (const [name, value] of Object.entries(isObject(node.properties) ? node.properties : {})) properties[name] = synthSchema(root, value, depth + 1);
      return { kind: "object", properties, required: Array.isArray(node.required) ? node.required.map(String) : [] };
    }
    default:
      return { kind: "any" };
  }
}
