import { createServer, type IncomingMessage } from "node:http";
import type { ApiIR, AuthScheme, Operation, Resource, Schema } from "./ir.js";
import { asObject, resolveSchema } from "./schema.js";
import { encodeSse, REFERENCE_STREAM_EVENTS } from "./sse.js";

export const REFERENCE_TOKEN = "LOCKSTEP_TOKEN";
const CLOCK = "2026-08-20T12:00:00Z";

function cookieValue(header: string | undefined, name: string): string | undefined {
  if (!header) return undefined;
  for (const part of header.split(";")) {
    const trimmed = part.trim();
    const eq = trimmed.indexOf("=");
    if (eq === -1) continue;
    if (trimmed.slice(0, eq) === name) return trimmed.slice(eq + 1);
  }
  return undefined;
}

function authorized(req: IncomingMessage, url: URL, ir: ApiIR, token: string): boolean {
  const auth: AuthScheme = ir.authScheme ?? { kind: ir.auth };
  if (auth.kind === "none") return true;
  if (auth.kind === "apiKey" && auth.in === "query" && auth.name) {
    return url.searchParams.get(auth.name) === token;
  }
  if (auth.kind === "apiKey" && auth.in === "cookie" && auth.name) {
    return cookieValue(req.headers.cookie, auth.name) === token;
  }
  if (auth.kind === "apiKey" && auth.name) {
    const value = req.headers[auth.name.toLowerCase()];
    return value === token;
  }
  if (auth.kind === "basic") {
    const raw = token.includes(":") ? token : `${token}:`;
    return (req.headers.authorization ?? "") === `Basic ${Buffer.from(raw).toString("base64")}`;
  }
  return (req.headers.authorization ?? "") === `Bearer ${token}`;
}

export interface ServeHandle {
  url: string;
  token: string;
  close: () => Promise<void>;
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk) => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)));
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

function compilePath(path: string): { regex: RegExp; names: string[] } {
  const names: string[] = [];
  const source = path.replace(/\{([^}]+)\}/g, (_, name: string) => {
    names.push(name);
    return "([^/]+)";
  });
  return { regex: new RegExp(`^${source}/?$`), names };
}

function bodyError(
  body: Record<string, unknown>,
  schema: Schema | undefined,
  schemas: Record<string, Schema>,
  checkRequired: boolean,
): string | undefined {
  const object = schema ? asObject(schema, schemas, body) : undefined;
  if (!object) return undefined;
  if (checkRequired) {
    for (const key of object.required) {
      if (body[key] === undefined) return key;
    }
  }
  for (const [key, field] of Object.entries(object.properties)) {
    const value = body[key];
    if (value === undefined) continue;
    const resolved = resolveSchema(field, schemas);
    if (resolved.kind === "string" && resolved.enum && typeof value === "string" && !resolved.enum.includes(value)) {
      return key;
    }
  }
  return undefined;
}

function firstError(op: Operation, fallback: number): number {
  return op.errorStatuses.find((status) => status >= 400 && status < 500) ?? fallback;
}

function exampleValue(schema: Schema, key: string, index: number, schemas: Record<string, Schema> = {}, depth = 0): unknown {
  if (depth > 6) return null;
  const resolved = resolveSchema(schema, schemas);
  if (resolved.kind === "string") {
    if (resolved.enum?.length) return resolved.enum[index % resolved.enum.length];
    if (resolved.format === "email" || key === "email") return `user${index}@example.com`;
    if (key === "id") return `${key}_${index}`;
    return `${key}_${index}`;
  }
  if (resolved.kind === "integer" || resolved.kind === "number") return index;
  if (resolved.kind === "boolean") return true;
  if (resolved.kind === "array") {
    return resolved.items ? [exampleValue(resolved.items, key, index, schemas, depth + 1)] : [];
  }
  if (resolved.kind === "union") {
    const disc = resolved.discriminator;
    const tags = disc ? Object.keys(disc.mapping) : [];
    const tag = tags[index % Math.max(tags.length, 1)];
    const mapped = tag && disc ? disc.mapping[tag] : undefined;
    const variant =
      (mapped
        ? resolved.variants.find((item) => (item.kind === "object" || item.kind === "ref") && item.name === mapped)
        : undefined) ??
      (mapped ? schemas[mapped] : undefined) ??
      resolved.variants[index % Math.max(resolved.variants.length, 1)];
    if (!variant) return null;
    const inner = exampleValue(variant, key, index, schemas, depth + 1);
    if (disc && tag && typeof inner === "object" && inner !== null && !Array.isArray(inner)) {
      return { ...inner, [disc.property]: tag };
    }
    return inner;
  }
  if (resolved.kind === "object") {
    const record: Record<string, unknown> = {};
    for (const [field, fieldSchema] of Object.entries(resolved.properties)) {
      record[field] = exampleValue(fieldSchema, field, index, schemas, depth + 1);
    }
    return record;
  }
  return null;
}

function stableDefaults(schema: Schema, schemas: Record<string, Schema>): Record<string, unknown> {
  const object = asObject(schema, schemas);
  const record: Record<string, unknown> = {};
  if (!object) return record;
  for (const [key, field] of Object.entries(object.properties)) {
    if (key === "id" || key === "created_at") continue;
    record[key] = exampleValue(field, key, 0, schemas);
  }
  return record;
}

function itemSchema(schema: Schema | undefined, schemas: Record<string, Schema>): Schema | undefined {
  if (!schema) return undefined;
  const resolved = resolveSchema(schema, schemas);
  if (resolved.kind === "array") return resolveSchema(resolved.items, schemas);
  const object = asObject(resolved, schemas);
  if (object) {
    for (const key of ["items", "data", "results", "objects"]) {
      const field = object.properties[key];
      if (!field) continue;
      const inner = resolveSchema(field, schemas);
      if (inner.kind === "array") return resolveSchema(inner.items, schemas);
    }
  }
  return resolved;
}

function typedSeedId(item: Schema | undefined, resource: Resource, index: number, schemas: Record<string, Schema>): string | number {
  const idField = item ? asObject(item, schemas)?.properties.id : undefined;
  if (idField) {
    const resolved = resolveSchema(idField, schemas);
    if (resolved.kind === "integer" || resolved.kind === "number") return index;
  }
  return `${resource.singular}_${index}`;
}

export function seedRecord(resource: Resource, index: number, schemas: Record<string, Schema>): Record<string, unknown> {
  const getItem = itemSchema(resource.operations.find((op) => op.kind === "get")?.success, schemas);
  const listItem = itemSchema(
    resource.operations.find((op) => op.kind === "list" || op.kind === "create")?.success,
    schemas,
  );
  const item = getItem ?? listItem;
  const id = typedSeedId(getItem ?? listItem, resource, index, schemas);
  const record: Record<string, unknown> = {};
  for (const schema of [listItem, getItem]) {
    if (!schema) continue;
    const value = exampleValue(schema, resource.singular, index, schemas);
    if (typeof value === "object" && value !== null && !Array.isArray(value)) Object.assign(record, value);
  }
  record.id = id;
  const object = item ? asObject(item, schemas, record) : undefined;
  if (object?.properties.created_at && record.created_at === undefined) {
    record.created_at = CLOCK;
  }
  if (item && !object?.properties.created_at) delete record.created_at;
  if (Object.keys(record).length === 1) return { id };
  return record;
}

function hasProp(schema: Schema | undefined, key: string, schemas: Record<string, Schema>): boolean {
  return Boolean(schema && asObject(schema, schemas)?.properties[key]);
}

function pickKnown(
  record: Record<string, unknown>,
  schema: Schema | undefined,
  schemas: Record<string, Schema>,
): Record<string, unknown> {
  const object = schema ? asObject(schema, schemas) : undefined;
  if (!object) return record;
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(object.properties)) {
    if (key in record) out[key] = record[key];
  }
  return out;
}

export function referenceExample(ir: ApiIR, resource: Resource, op: Operation): unknown | undefined {
  if (op.stream) return undefined;
  if (op.kind === "get") return seedRecord(resource, 1, ir.schemas);
  if (op.kind === "list") {
    const rows = [1, 2, 3, 4, 5]
      .map((index) => seedRecord(resource, index, ir.schemas))
      .sort((a, b) => String(a.id).localeCompare(String(b.id)));
    return wrapList(op, rows, null, ir.schemas);
  }
  return undefined;
}

function wrapList(
  op: Operation,
  rows: Record<string, unknown>[],
  next: string | null,
  schemas: Record<string, Schema>,
): unknown {
  const itemsPath = op.pagination?.itemsPath ?? "$";
  if (itemsPath === "$") return rows;
  if (itemsPath === "$.data") {
    const page: Record<string, unknown> = { data: rows };
    if (hasProp(op.success, "next_cursor", schemas)) page.next_cursor = next;
    return page;
  }
  if (itemsPath === "$.items") {
    const page: Record<string, unknown> = { items: rows };
    if (hasProp(op.success, "pagination", schemas)) {
      const paginationSchema = asObject(op.success, schemas)?.properties.pagination;
      const paginationShape = paginationSchema ? asObject(paginationSchema, schemas) : undefined;
      const pagination: Record<string, unknown> = {};
      if (paginationShape?.properties.total_count) pagination.total_count = rows.length;
      if (paginationShape?.properties.max_page) pagination.max_page = next ? 2 : 1;
      page.pagination = pagination;
    }
    return page;
  }
  const key = itemsPath.replace(/^\$\./, "").split(".")[0] || "data";
  const page: Record<string, unknown> = { [key]: rows };
  if (hasProp(op.success, "next_cursor", schemas)) page.next_cursor = next;
  if (hasProp(op.success, "count", schemas)) page.count = rows.length;
  if (hasProp(op.success, "next", schemas)) page.next = next;
  if (hasProp(op.success, "previous", schemas)) page.previous = null;
  return page;
}

function matchOp(
  ir: ApiIR,
  method: string,
  pathname: string,
): { resource: Resource; op: Operation; args: Record<string, string> } | undefined {
  const verb = method.toLowerCase();
  for (const resource of ir.resources) {
    for (const op of resource.operations) {
      if (op.method !== verb) continue;
      const compiled = compilePath(op.path);
      const match = compiled.regex.exec(pathname);
      if (!match) continue;
      const args: Record<string, string> = {};
      compiled.names.forEach((name, index) => {
        args[name] = decodeURIComponent(match[index + 1] ?? "");
      });
      return { resource, op, args };
    }
  }
  return undefined;
}

export async function startReferenceServer(
  ir: ApiIR,
  port = 0,
  options?: { seed?: boolean; token?: string },
): Promise<ServeHandle> {
  const token = options?.token ?? REFERENCE_TOKEN;
  const stores = new Map<string, Map<string, Record<string, unknown>>>();
  const counters = new Map<string, number>();

  for (const resource of ir.resources) {
    const store = new Map<string, Record<string, unknown>>();
    stores.set(resource.name, store);
    counters.set(resource.name, 0);
    if (options?.seed !== false) {
      for (let i = 1; i <= 5; i += 1) {
        const record = seedRecord(resource, i, ir.schemas);
        store.set(String(record.id), record);
        counters.set(resource.name, i);
      }
    }
  }

  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const send = (status: number, body?: unknown) => {
      res.statusCode = status;
      if (body === undefined) {
        res.end();
        return;
      }
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify(body));
    };

    try {
      const hit = matchOp(ir, req.method ?? "GET", url.pathname);
      if (!hit) return send(404, { error: "not_found" });
      const { resource, op, args } = hit;
      const probe = /health|ready|livez|readyz/i.test(`${op.id} ${op.path}`);
      if (ir.auth !== "none" && !probe && !authorized(req, url, ir, token)) {
        return send(401, { error: "unauthorized" });
      }

      const store = stores.get(resource.name) ?? new Map<string, Record<string, unknown>>();
      const id = args.id ?? args[op.pathParams[0]?.name ?? "id"];

      if (op.stream) {
        res.writeHead(200, {
          "content-type": "text/event-stream",
          "cache-control": "no-cache",
          connection: "keep-alive",
        });
        res.end(encodeSse(REFERENCE_STREAM_EVENTS));
        return;
      }

      if (op.kind === "list") {
        let rows = [...store.values()].sort((a, b) => String(a.id).localeCompare(String(b.id)));
        for (const [key, value] of url.searchParams.entries()) {
          if (key === op.pagination?.param || key === op.pagination?.limitParam) continue;
          rows = rows.filter((row) => String(row[key] ?? "") === value);
        }
        const limit = Number(url.searchParams.get(op.pagination?.limitParam ?? "limit") ?? 10);
        const pageSize = Number.isFinite(limit) && limit > 0 ? limit : 10;
        const style = op.pagination?.style ?? "cursor";
        const rawPage = Number(url.searchParams.get(op.pagination?.param ?? "page") ?? (style === "page" ? 1 : 0));
        const start = style === "page" ? Math.max(0, (rawPage - 1) * pageSize) : Math.max(0, rawPage);
        const slice = rows.slice(start, start + pageSize);
        const hasMore = start + pageSize < rows.length;
        const next = hasMore ? String(style === "page" ? rawPage + 1 : start + pageSize) : null;
        return send(op.successStatus || 200, wrapList(op, slice, next, ir.schemas));
      }

      if (op.kind === "create") {
        const raw = (await readBody(req)) || "{}";
        const body = JSON.parse(raw) as Record<string, unknown>;
        const invalid = bodyError(body, op.body, ir.schemas, true);
        if (invalid) return send(firstError(op, 422), { error: "invalid", field: invalid });
        const n = (counters.get(resource.name) ?? 0) + 1;
        counters.set(resource.name, n);
        const record: Record<string, unknown> = {
          ...stableDefaults(op.success, ir.schemas),
          ...stableDefaults(op.body ?? { kind: "any" }, ir.schemas),
          ...body,
          id: `${resource.singular}_${n}`,
        };
        if (hasProp(op.success, "created_at", ir.schemas)) record.created_at = CLOCK;
        const stored = pickKnown(record, op.success, ir.schemas);
        if (record.id !== undefined) stored.id = record.id;
        store.set(String(stored.id), stored);
        return send(op.successStatus || 201, stored);
      }

      if (op.kind === "get") {
        const record = id ? store.get(id) : undefined;
        return record ? send(op.successStatus || 200, record) : send(firstError(op, 404), { error: "not_found" });
      }

      if (op.kind === "update") {
        const record = id ? store.get(id) : undefined;
        if (!record) return send(firstError(op, 404), { error: "not_found" });
        const raw = (await readBody(req)) || "{}";
        const body = JSON.parse(raw) as Record<string, unknown>;
        const invalid = bodyError(body, op.body, ir.schemas, false);
        if (invalid) return send(firstError(op, 422), { error: "invalid", field: invalid });
        const next = pickKnown({ ...record, ...body, id: record.id }, op.success, ir.schemas);
        if (record.id !== undefined) next.id = record.id;
        store.set(String(next.id), next);
        return send(op.successStatus || 200, next);
      }

      if (op.kind === "delete") {
        if (!id || !store.delete(id)) return send(firstError(op, 404), { error: "not_found" });
        return op.successStatus === 204 ? send(204) : send(op.successStatus || 200, {});
      }

      const record = id ? store.get(id) : undefined;
      if (id && !record) return send(firstError(op, 404), { error: "not_found" });
      const raw = req.method === "GET" ? "{}" : (await readBody(req)) || "{}";
      const body = JSON.parse(raw) as Record<string, unknown>;
      return send(op.successStatus || 200, { ...(record ?? {}), ...body, ok: true });
    } catch {
      send(500, { error: "server" });
    }
  });

  await new Promise<void>((resolve) => {
    server.listen(port, "127.0.0.1", () => resolve());
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("reference server failed to bind");
  return {
    url: `http://127.0.0.1:${address.port}`,
    token,
    close: () =>
      new Promise((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
      }),
  };
}
