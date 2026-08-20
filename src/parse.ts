import { parse as parseYaml } from "yaml";
import type {
  ApiIR,
  AuthKind,
  HttpMethod,
  Operation,
  OperationKind,
  Pagination,
  Resource,
  Schema,
} from "./ir.js";
import { listCursorPath, listItemsPath } from "./schema.js";

const METHODS: HttpMethod[] = ["get", "post", "put", "patch", "delete"];

type Json = Record<string, unknown>;

function isRecord(value: unknown): value is Json {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asString(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : fallback;
}

function resolveRef(doc: Json, ref: string): unknown {
  if (!ref.startsWith("#/")) return undefined;
  const parts = ref.slice(2).split("/");
  let cur: unknown = doc;
  for (const part of parts) {
    if (!isRecord(cur) || !(part in cur)) return undefined;
    cur = cur[part];
  }
  return cur;
}

export function schemaFromOpenApi(doc: Json, raw: unknown, seen = new Set<string>()): Schema {
  if (!isRecord(raw)) return { kind: "any" };
  if (typeof raw.$ref === "string") {
    const name = raw.$ref.split("/").at(-1) ?? raw.$ref;
    if (seen.has(raw.$ref)) return { kind: "ref", name };
    seen.add(raw.$ref);
    const resolved = resolveRef(doc, raw.$ref);
    if (resolved) {
      const inner = schemaFromOpenApi(doc, resolved, seen);
      if (inner.kind === "object") return { ...inner, name };
      return inner;
    }
    return { kind: "ref", name };
  }

  const nullable = raw.nullable === true || raw.type === "null";
  if (Array.isArray(raw.oneOf) || Array.isArray(raw.anyOf)) {
    const variants = ((raw.oneOf ?? raw.anyOf) as unknown[]).map((v) =>
      schemaFromOpenApi(doc, v, seen),
    );
    return { kind: "union", variants, nullable };
  }
  if (Array.isArray(raw.allOf) && raw.allOf.length === 1) {
    return schemaFromOpenApi(doc, raw.allOf[0], seen);
  }
  if (Array.isArray(raw.allOf) && raw.allOf.length > 1) {
    const parts = raw.allOf.map((item) => schemaFromOpenApi(doc, item, seen));
    const objects = parts.filter((part): part is Extract<Schema, { kind: "object" }> => part.kind === "object");
    if (objects.length === parts.length && objects.length > 0) {
      const properties: Record<string, Schema> = {};
      const required: string[] = [];
      for (const object of objects) {
        Object.assign(properties, object.properties);
        required.push(...object.required);
      }
      return {
        kind: "object",
        properties,
        required: [...new Set(required)],
        additional: objects.some((object) => object.additional),
        nullable,
      };
    }
    return { kind: "union", variants: parts, nullable };
  }

  const type = Array.isArray(raw.type) ? raw.type.find((t) => t !== "null") : raw.type;

  if (type === "array") {
    return {
      kind: "array",
      items: schemaFromOpenApi(doc, raw.items ?? {}, seen),
      nullable,
    };
  }
  if (type === "object" || raw.properties) {
    const properties: Record<string, Schema> = {};
    const props = isRecord(raw.properties) ? raw.properties : {};
    for (const [key, value] of Object.entries(props)) {
      properties[key] = schemaFromOpenApi(doc, value, seen);
    }
    return {
      kind: "object",
      name: asString(raw.title) || undefined,
      properties,
      required: Array.isArray(raw.required) ? raw.required.filter((x): x is string => typeof x === "string") : [],
      additional: raw.additionalProperties !== false,
      nullable,
    };
  }
  if (type === "integer") return { kind: "integer", nullable };
  if (type === "number") return { kind: "number", format: asString(raw.format) || undefined, nullable };
  if (type === "boolean") return { kind: "boolean", nullable };
  if (type === "string" || raw.enum) {
    return {
      kind: "string",
      enum: Array.isArray(raw.enum) ? raw.enum.filter((x): x is string => typeof x === "string") : undefined,
      format: asString(raw.format) || undefined,
      nullable,
    };
  }
  return { kind: "any" };
}

function inferKind(method: HttpMethod, path: string): OperationKind {
  if (/health|ready|livez|readyz/i.test(path)) return "action";
  const parts = path.split("/").filter(Boolean);
  const last = parts.at(-1) ?? "";
  const lastIsParam = last.startsWith("{");
  const hasId = /\{[^}]+\}/.test(path);
  if (method === "get" && (!hasId || !lastIsParam)) return "list";
  if (method === "get") return "get";
  if (method === "post" && (!hasId || !lastIsParam)) return "create";
  if (method === "patch" || method === "put") return "update";
  if (method === "delete") return "delete";
  return "action";
}

function resourceName(path: string, tags: unknown): string {
  if (Array.isArray(tags) && typeof tags[0] === "string") {
    return tags[0].toLowerCase().replace(/\s+/g, "-");
  }
  const parts = path.split("/").filter((p) => p && !p.startsWith("{"));
  return (parts[0] ?? "root").toLowerCase();
}

function singularize(name: string): string {
  if (name.endsWith("ies")) return `${name.slice(0, -3)}y`;
  if (name.endsWith("ses")) return name.slice(0, -2);
  if (name.endsWith("s") && !name.endsWith("ss")) return name.slice(0, -1);
  return name;
}

function opName(kind: OperationKind, resource: string): string {
  if (kind === "action") return `${resource}.action`;
  return `${resource}.${kind}`;
}

function successFromResponses(doc: Json, responses: unknown): { schema: Schema; status: number } {
  if (!isRecord(responses)) return { schema: { kind: "any" }, status: 200 };
  const preferred = ["200", "201", "204", "default"];
  for (const code of preferred) {
    const entry = responses[code];
    if (!isRecord(entry)) continue;
    const status = code === "default" ? 200 : Number(code);
    if (status === 204) return { schema: { kind: "object", properties: {}, required: [], additional: false, nullable: false }, status };
    const content = isRecord(entry.content) ? entry.content : {};
    const json = content["application/json"] ?? content["application/json; charset=utf-8"];
    if (isRecord(json) && json.schema) {
      return { schema: schemaFromOpenApi(doc, json.schema), status };
    }
    if (entry.schema) {
      return { schema: schemaFromOpenApi(doc, entry.schema), status };
    }
  }
  return { schema: { kind: "any" }, status: 200 };
}

function errorStatusesFrom(responses: unknown): number[] {
  if (!isRecord(responses)) return [];
  return Object.keys(responses)
    .map((code) => Number(code))
    .filter((code) => Number.isInteger(code) && code >= 400 && code <= 599)
    .sort((a, b) => a - b);
}

function detectAuth(doc: Json): AuthKind {
  const fromComponents = isRecord(doc.components) && isRecord(doc.components.securitySchemes)
    ? doc.components.securitySchemes
    : {};
  const fromSwagger = isRecord(doc.securityDefinitions) ? doc.securityDefinitions : {};
  const schemes = { ...fromSwagger, ...fromComponents };
  const values = Object.values(schemes);
  for (const scheme of values) {
    if (!isRecord(scheme)) continue;
    if (scheme.type === "http" && scheme.scheme === "bearer") return "bearer";
    if (scheme.type === "http" && scheme.scheme === "basic") return "basic";
    if (scheme.type === "apiKey") return "apiKey";
    if (scheme.type === "oauth2") return "bearer";
  }
  return "none";
}

function baseUrlFromDoc(doc: Json): string {
  const servers = Array.isArray(doc.servers) ? doc.servers : [];
  const firstServer = isRecord(servers[0]) ? asString(servers[0].url) : "";
  if (firstServer) return firstServer;
  if (typeof doc.host === "string" && doc.host) {
    const scheme = Array.isArray(doc.schemes) && typeof doc.schemes[0] === "string" ? doc.schemes[0] : "https";
    const basePath = typeof doc.basePath === "string" ? doc.basePath : "";
    return `${scheme}://${doc.host}${basePath}`;
  }
  return "http://127.0.0.1";
}

function deref(doc: Json, raw: unknown): unknown {
  if (isRecord(raw) && typeof raw.$ref === "string") {
    return resolveRef(doc, raw.$ref) ?? raw;
  }
  return raw;
}

function collectParams(doc: Json, pathItem: Json, op: Json): Json[] {
  const fromPath = Array.isArray(pathItem.parameters) ? pathItem.parameters : [];
  const fromOp = Array.isArray(op.parameters) ? op.parameters : [];
  const out: Json[] = [];
  for (const raw of [...fromPath, ...fromOp]) {
    const resolved = deref(doc, raw);
    if (isRecord(resolved)) out.push(resolved);
  }
  return out;
}

export function parseOpenApi(_source: string, text: string): ApiIR {
  const doc = (text.trimStart().startsWith("{") ? JSON.parse(text) : parseYaml(text)) as Json;
  const info = isRecord(doc.info) ? doc.info : {};
  const paths = isRecord(doc.paths) ? doc.paths : {};
  const firstServer = baseUrlFromDoc(doc);

  const schemas: Record<string, Schema> = {};
  const components = isRecord(doc.components) ? doc.components : {};
  const rawSchemas = isRecord(components.schemas)
    ? components.schemas
    : isRecord(doc.definitions)
      ? doc.definitions
      : {};
  for (const [name, raw] of Object.entries(rawSchemas)) {
    schemas[name] = schemaFromOpenApi(doc, raw);
  }

  const grouped = new Map<string, Resource>();
  let operationCount = 0;

  for (const [path, rawItem] of Object.entries(paths)) {
    const item = deref(doc, rawItem);
    if (!isRecord(item)) continue;
    for (const method of METHODS) {
      const op = item[method];
      if (!isRecord(op)) continue;
      operationCount += 1;
      const resName = resourceName(path, op.tags);
      const kind = inferKind(method, path);
      const resource = grouped.get(resName) ?? {
        name: resName,
        singular: singularize(resName),
        operations: [],
      };
      const pathParams = [];
      const queryParams = [];
      let body: Schema | undefined;
      for (const param of collectParams(doc, item, op)) {
        const loc = asString(param.in);
        const name = asString(param.name);
        if (!name && loc !== "body") continue;
        const schema = schemaFromOpenApi(
          doc,
          param.schema ?? (param.type ? { type: param.type, enum: param.enum, format: param.format } : { type: "string" }),
        );
        const parsed = { name, schema, required: param.required === true || loc === "path" };
        if (loc === "path") pathParams.push(parsed);
        if (loc === "query") queryParams.push(parsed);
        if (loc === "body") body = schema;
      }
      const requestBody = deref(doc, op.requestBody);
      const bodyContent = isRecord(requestBody) && isRecord(requestBody.content)
        ? requestBody.content["application/json"] ?? Object.values(requestBody.content)[0]
        : undefined;
      if (!body && isRecord(bodyContent)) body = schemaFromOpenApi(doc, bodyContent.schema);
      const success = successFromResponses(doc, op.responses);
      resource.operations.push({
        id: asString(op.operationId, `${resName}_${kind}_${operationCount}`),
        name: opName(kind, resName),
        kind,
        method,
        path,
        pathParams,
        queryParams,
        body,
        success: success.schema,
        successStatus: success.status,
        destructive: method === "delete",
        idempotent: method === "get" || method === "put" || method === "delete",
        summary: asString(op.summary) || undefined,
        deprecated: op.deprecated === true,
        errorStatuses: errorStatusesFrom(op.responses),
      });
      grouped.set(resName, resource);
    }
  }

  const ir: ApiIR = {
    name: asString(info.title, "API"),
    version: asString(info.version, "0.0.0"),
    baseUrl: firstServer,
    description: asString(info.description) || undefined,
    auth: detectAuth(doc),
    resources: [...grouped.values()],
    schemas,
    source: {
      openapi: asString(doc.openapi, asString(doc.swagger, "unknown")),
      pathCount: Object.keys(paths).length,
      operationCount,
    },
  };
  attachPagination(ir);
  return ir;
}

const CURSOR_QUERY = new Set(["cursor", "starting_after", "after"]);
const PAGE_QUERY = new Set(["page"]);
const OFFSET_QUERY = new Set(["offset"]);
const LIMIT_QUERY = new Set(["limit", "per_page", "page_size", "pageSize"]);

function attachPagination(ir: ApiIR): void {
  for (const resource of ir.resources) {
    for (const op of resource.operations) {
      if (op.kind !== "list") continue;
      const pagination = paginationFrom(op, ir.schemas);
      if (pagination) op.pagination = pagination;
    }
  }
}

function paginationFrom(op: Operation, schemas: Record<string, Schema>): Pagination | undefined {
  const cursor = op.queryParams.find((param) => CURSOR_QUERY.has(param.name));
  const page = op.queryParams.find((param) => PAGE_QUERY.has(param.name));
  const offset = op.queryParams.find((param) => OFFSET_QUERY.has(param.name));
  const limit = op.queryParams.find((param) => LIMIT_QUERY.has(param.name));
  if (!cursor && !page && !offset && !limit) return undefined;
  const style = cursor ? "cursor" : page ? "page" : offset ? "offset" : "cursor";
  return {
    style,
    param: (cursor ?? page ?? offset)?.name ?? "cursor",
    limitParam: limit?.name,
    itemsPath: listItemsPath(op.success, schemas),
    cursorPath: listCursorPath(op.success, schemas),
  };
}
