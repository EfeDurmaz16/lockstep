// The API model the go-sdk rows read parameters, body fields, enums, dates and security schemes from.
// A Lockstep kit carries one (ir.json). An exemplar does not: its API is the spec its lock entry pins
// (exemplars.lock.json `spec`), which bench reads itself (ctx.spec(), bench/core/spec.ts). This file
// turns that reading into the same shape, for the operations the exemplar's bindings name, so a row
// asks one question of every subject. It shares no code with src/parse.
//
// Rows that read the model said "the subject pins no API spec or model" on every exemplar before this
// file, although the lock pinned the spec: they looked only for ir.json, a file only Lockstep writes.
import type { ApplyContext } from "../../core/criterion.js";
import { readIr, type IrFile, type IrOperation, type IrParam, type Schema } from "../../core/roles.js";
import { deref, type SpecModel, type SpecOperation } from "../../core/spec.js";
import { parseOperationKey } from "../../../src/match/key.js";

export interface ApiAuthScheme {
  kind: string;
  in: string;
  name: string;
}
export interface ApiAuthOperation {
  id: string;
  method: string;
  path: string;
  authRequirements?: Array<{ schemes: Array<{ name: string }> }>;
}
export interface ApiModel extends IrFile {
  /** Where the model came from: the kit's ir.json, or bench's reading of the pinned spec. */
  source: "model" | "spec";
  authSchemes?: Record<string, ApiAuthScheme>;
}

type Json = Record<string, unknown>;
const isObject = (value: unknown): value is Json => Boolean(value) && typeof value === "object" && !Array.isArray(value);

const COMPONENT = /^#\/(?:components\/schemas|definitions)\/(.+)$/;

function typesOf(node: Json): string[] {
  return Array.isArray(node.type) ? node.type.map(String) : typeof node.type === "string" ? [node.type] : [];
}

const isNullType = (node: unknown): boolean => isObject(node) && typesOf(node).length === 1 && typesOf(node)[0] === "null";

/** A spec schema in the model's schema shape. A $ref to a named schema stays a ref (the model's schemas hold it). */
export function modelSchema(root: unknown, schema: unknown, depth = 0): Schema {
  if (!isObject(schema) || depth > 6) return { kind: "any" };
  if (typeof schema.$ref === "string") {
    const named = COMPONENT.exec(schema.$ref);
    if (named) return { kind: "ref", name: decodeURIComponent(named[1]!.replace(/~1/g, "/").replace(/~0/g, "~")) };
    return modelSchema(root, deref(root, schema), depth + 1);
  }
  const types = typesOf(schema);
  const nullable = schema.nullable === true || (types.length > 1 && types.includes("null")) ? { nullable: true } : {};
  if (Array.isArray(schema.allOf)) {
    const properties: Record<string, Schema> = {};
    const required: string[] = [];
    for (const part of schema.allOf) {
      const merged = modelSchema(root, deref(root, part), depth + 1);
      if (merged.kind === "object") {
        Object.assign(properties, merged.properties);
        required.push(...merged.required);
      }
    }
    if (isObject(schema.properties)) for (const [name, value] of Object.entries(schema.properties)) properties[name] = modelSchema(root, value, depth + 1);
    return { kind: "object", properties, required, ...nullable };
  }
  for (const key of ["oneOf", "anyOf"] as const) {
    if (!Array.isArray(schema[key])) continue;
    const members = schema[key] as unknown[];
    const real = members.filter((member) => !isNullType(member));
    const orNull = real.length < members.length ? { nullable: true } : nullable;
    if (real.length === 1) return { ...modelSchema(root, real[0], depth + 1), ...orNull } as Schema;
    return { kind: "union", variants: real.map((member) => modelSchema(root, member, depth + 1)), ...orNull };
  }
  const type = types.find((entry) => entry !== "null") ?? (isObject(schema.properties) ? "object" : undefined);
  switch (type) {
    case "string":
      return { kind: "string", ...(Array.isArray(schema.enum) ? { enum: schema.enum.filter((value) => value !== null).map(String) } : {}), ...(typeof schema.format === "string" ? { format: schema.format } : {}), ...nullable };
    case "integer":
      return { kind: "integer", ...nullable };
    case "number":
      return { kind: "number", ...(typeof schema.format === "string" ? { format: schema.format } : {}), ...nullable };
    case "boolean":
      return { kind: "boolean", ...nullable };
    case "array":
      return { kind: "array", items: modelSchema(root, schema.items, depth + 1), ...nullable };
    case "object": {
      const properties: Record<string, Schema> = {};
      for (const [name, value] of Object.entries(isObject(schema.properties) ? schema.properties : {})) properties[name] = modelSchema(root, value, depth + 1);
      return { kind: "object", properties, required: Array.isArray(schema.required) ? schema.required.map(String) : [], ...nullable };
    }
    default:
      return { kind: "any" };
  }
}

function modelOperation(model: SpecModel, op: SpecOperation): IrOperation & ApiAuthOperation {
  const param = (where: SpecOperation["params"][number]["in"]): IrParam[] => op.params.filter((entry) => entry.in === where).map((entry) => ({ name: entry.name, schema: modelSchema(model.root, entry.schema), required: entry.required, ...(entry.style ? { style: entry.style } : {}) }));
  const root = model.root as Json;
  const paths = isObject(root.paths) ? root.paths : {};
  const item = isObject(paths[op.path]) ? (paths[op.path] as Json) : {};
  const raw = isObject(item[op.method.toLowerCase()]) ? (item[op.method.toLowerCase()] as Json) : {};
  const security = Array.isArray(raw.security) ? raw.security : Array.isArray(root.security) ? root.security : [];
  // The spec reader keeps the JSON body schema; a body declared only as a form (Stripe) is read here.
  const content = isObject(raw.requestBody) ? (deref(model.root, raw.requestBody) as Json).content : undefined;
  const form = isObject(content) ? Object.entries(content).find(([type]) => /x-www-form-urlencoded|multipart\/form-data/.test(type))?.[1] : undefined;
  const bodySchema = op.body?.schema ?? (isObject(form) ? form.schema : undefined);
  return {
    id: op.operationId ?? op.key,
    kind: "",
    method: op.method.toLowerCase(),
    path: op.path,
    pathParams: param("path"),
    queryParams: param("query"),
    headerParams: param("header"),
    cookieParams: param("cookie"),
    ...(bodySchema !== undefined ? { body: modelSchema(model.root, bodySchema) } : {}),
    ...(op.success?.schema !== undefined ? { success: modelSchema(model.root, op.success.schema) } : {}),
    ...(op.success ? { successStatus: op.success.status } : {}),
    authRequirements: (security as unknown[]).filter(isObject).map((alternative) => ({ schemes: Object.keys(alternative).map((name) => ({ name })) })),
  };
}

function authSchemes(root: unknown): Record<string, ApiAuthScheme> | undefined {
  if (!isObject(root)) return undefined;
  const declared = isObject(root.components) && isObject(root.components.securitySchemes) ? root.components.securitySchemes : isObject(root.securityDefinitions) ? root.securityDefinitions : undefined;
  if (!declared) return undefined;
  const out: Record<string, ApiAuthScheme> = {};
  for (const [name, value] of Object.entries(declared)) {
    const scheme = deref(root, value);
    if (!isObject(scheme)) continue;
    const type = String(scheme.type ?? "");
    if (type === "http" || type === "basic") {
      const http = type === "basic" ? "basic" : String(scheme.scheme ?? "").toLowerCase();
      out[name] = { kind: http === "basic" ? "basic" : "bearer", in: "header", name: "Authorization" };
    } else if (type === "apiKey") out[name] = { kind: "apiKey", in: String(scheme.in ?? "header"), name: String(scheme.name ?? "") };
    else out[name] = { kind: type === "oauth2" || type === "openIdConnect" ? "bearer" : type, in: "header", name: "Authorization" };
  }
  return out;
}

const built = new Map<string, ApiModel>();

/**
 * The subject's API model: the kit's ir.json, else the pinned spec read by bench, cut to the operations
 * the manifest binds (an exemplar binds a handful of a large API) plus every named schema. undefined
 * when the subject carries neither.
 */
export function apiModel(ctx: ApplyContext): ApiModel | undefined {
  const ir = readIr(ctx.subject.root);
  if (ir) return { ...ir, source: "model" } as ApiModel;
  const model = ctx.spec();
  if (!model) return undefined;
  const keys = (ctx.subject.manifest?.operations ?? []).map((row) => row.key.split("#")[0]!);
  const cacheKey = `${model.file}\0${keys.join("\0")}`;
  const hit = built.get(cacheKey);
  if (hit) return hit;
  const operations: IrOperation[] = [];
  for (const key of keys) {
    const parsed = parseOperationKey(key);
    const op = parsed ? model.operations.find((candidate) => candidate.method === parsed.method && candidate.path === parsed.path) : undefined;
    if (op) operations.push(modelOperation(model, op));
  }
  const root = model.root as Json;
  const named = isObject(root.components) && isObject(root.components.schemas) ? root.components.schemas : isObject(root.definitions) ? root.definitions : {};
  const schemas: Record<string, Schema> = {};
  for (const [name, value] of Object.entries(named)) schemas[name] = modelSchema(model.root, value, 1);
  const schemes = authSchemes(model.root);
  const out: ApiModel = { schemas, resources: [{ operations }], source: "spec", ...(schemes ? { authSchemes: schemes } : {}) };
  built.set(cacheKey, out);
  return out;
}

/** The Go type names a schema name can have: as written with separators dropped, and in PascalCase. */
export function goTypeNames(name: string): string[] {
  const squashed = name.replace(/[^A-Za-z0-9]/g, "").replace(/^./, (char) => char.toUpperCase());
  const pascal = name
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean)
    .map((part) => part.replace(/^./, (char) => char.toUpperCase()))
    .join("");
  return squashed === pascal ? [squashed] : [squashed, pascal];
}
