import { createServer, type IncomingMessage } from "node:http";
import type { Socket } from "node:net";
import {
  identityPathParam,
  type ApiIR,
  type AuthScheme,
  type Operation,
  type Resource,
  type Schema,
} from "./ir.js";
import { asObject, ENVELOPE_SKIP, resolveSchema, dispatchParams } from "./schema.js";
import { compileRoutes, matchAll, type RouteTable } from "./match/route.js";
import { encodeSse, REFERENCE_STREAM_EVENTS } from "./sse.js";
import type { ObservedRequest } from "./raw-oracle.js";
import { isRecord } from "./source/json.js";
import {
  applyListFilter,
  CLOCK,
  deepMerge,
  firstError,
  hasProp,
  itemSchema,
  notFoundStatus,
  referencePage,
  rootFieldOf,
  SEED_COUNT,
  seedRecord,
  shapeSuccess,
  typedSeedId,
  usableSuccess,
  wrapConnection,
  wrapList,
} from "./legacy-emit/reference-values.js";

// The pure example and seed functions live in src/legacy-emit/reference-values.ts.
// They are re-exported here so every existing importer of this file keeps working.
export {
  applyListFilter,
  bodySurvivesEncoding,
  deepMerge,
  encodedBodySurvives,
  exampleBody,
  exampleValue,
  itemSchema,
  notFoundStatus,
  referenceExample,
  referencePage,
  requiredExampleValue,
  rootFieldOf,
  seedId,
  seedRecord,
  shapeSuccess,
} from "./legacy-emit/reference-values.js";

export const REFERENCE_TOKEN = "LOCKSTEP_TOKEN";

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

function authSchemesForOperation(ir: ApiIR, op: Operation): AuthScheme[][] {
  const requirements = op.authRequirements ?? ir.authRequirements;
  if (requirements !== undefined) {
    if (!requirements.length) return [];
    return requirements.map((alternative) => alternative.schemes.flatMap((required) => {
      const scheme = ir.authSchemes?.[required.name];
      return scheme ? [scheme] : [];
    }));
  }
  const legacy: AuthScheme = ir.authScheme ?? { kind: ir.auth };
  return legacy.kind === "none" ? [] : [[legacy]];
}

function authorized(req: IncomingMessage, url: URL, ir: ApiIR, op: Operation, token: string): boolean {
  const alternatives = authSchemesForOperation(ir, op);
  if (!alternatives.length || alternatives.some((alternative) => !alternative.length)) return true;
  return alternatives.some((alternative) => alternative.every((auth) => {
    if (auth.kind === "apiKey" && auth.in === "query" && auth.name) return url.searchParams.get(auth.name) === token;
    if (auth.kind === "apiKey" && auth.in === "cookie" && auth.name) return cookieValue(req.headers.cookie, auth.name) === token;
    if (auth.kind === "apiKey" && auth.name) return req.headers[auth.name.toLowerCase()] === token;
    if (auth.kind === "basic") {
      const raw = token.includes(":") ? token : `${token}:`;
      return (req.headers.authorization ?? "") === `Basic ${Buffer.from(raw).toString("base64")}`;
    }
    return auth.kind === "bearer" && (req.headers.authorization ?? "") === (token.includes(" ") ? token : `Bearer ${token}`);
  }));
}

export interface ServeHandle {
  url: string;
  token: string;
  close: () => Promise<void>;
  armRateLimit: (method: string, path: string) => void;
  armConflict: (method: string, path: string) => void;
  armHang: (method: string, path: string) => void;
  armFieldError: (field: string, key: string) => void;
  reset: () => void;
}

/** Bodies the observe hook already drained, so the handlers can still read them. */
const observedBodies = new WeakMap<IncomingMessage, Buffer>();

function readBody(req: IncomingMessage): Promise<string> {
  const observed = observedBodies.get(req);
  if (observed) return Promise.resolve(observed.toString("utf8"));
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk) => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)));
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

/**
 * Parse a request body by its Content-Type so the reference server round-trips
 * whatever a generated client actually sent. A form-encoded write is read as
 * form fields, not JSON.parsed into a single garbage key.
 */
function parseBody(req: IncomingMessage, raw: string): Record<string, unknown> {
  const ct = String(req.headers["content-type"] ?? "");
  if (ct.includes("application/x-www-form-urlencoded")) {
    return Object.fromEntries(new URLSearchParams(raw));
  }
  if (ct.includes("multipart/form-data")) {
    // Text parts only, mirroring what the generated clients marshal. Without
    // this the server 500s on every multipart op and a client that sends the
    // same wrong bytes still reads as agreeing with HTTP.
    const boundary = /boundary="?([^";]+)"?/.exec(ct)?.[1];
    if (!boundary) return {};
    const out: Record<string, unknown> = {};
    for (const part of raw.split(`--${boundary}`)) {
      const name = /Content-Disposition:[^\n]*name="([^"]+)"/i.exec(part)?.[1];
      const split = part.indexOf("\r\n\r\n");
      if (!name || split < 0) continue;
      out[name] = part.slice(split + 4).replace(/\r\n$/, "");
    }
    return out;
  }
  return JSON.parse(raw) as Record<string, unknown>;
}

/** One route table per IR, built on first use: the kernel matcher (src/match/route.ts) routes every request. */
const ROUTES = new WeakMap<ApiIR, RouteTable<{ resource: Resource; op: Operation }>>();

function routesOf(ir: ApiIR): RouteTable<{ resource: Resource; op: Operation }> {
  let table = ROUTES.get(ir);
  if (!table) {
    table = compileRoutes(ir.resources.flatMap((resource) => resource.operations.map((op) => ({ method: op.method.toUpperCase(), path: op.path, value: { resource, op } }))));
    ROUTES.set(ir, table);
  }
  return table;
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


/* --------------------------------------------------------------- graphql */

function graphqlIndexOf(ir: ApiIR): Map<string, { resource: Resource; op: Operation }> {
  const index = new Map<string, { resource: Resource; op: Operation }>();
  for (const resource of ir.resources) {
    for (const op of resource.operations) {
      if (op.graphql) index.set(op.graphql.field, { resource, op });
    }
  }
  return index;
}

function scalarVariables(variables: Record<string, unknown>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(variables)) {
    if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") out[key] = String(value);
  }
  return out;
}

/** A connection page. The cursor lives under `pageInfo`, and `hasNextPage` is the
 *  signal that a page is not the last one; a Relay `endCursor` stays non-null on
 *  the final page, so cursor emptiness cannot be the stop condition. */
/** The object-typed property a mutation payload carries its subject in. */
function payloadSubjectKey(schema: Schema, schemas: Record<string, Schema>): string | undefined {
  const object = asObject(schema, schemas);
  if (!object) return undefined;
  for (const [key, field] of Object.entries(object.properties)) {
    if (ENVELOPE_SKIP.has(key)) continue;
    if (asObject(field, schemas)) return key;
  }
  return undefined;
}

function matchOp(
  ir: ApiIR,
  method: string,
  pathname: string,
  query?: URLSearchParams,
  headers?: Record<string, string | string[] | undefined>,
): { resource: Resource; op: Operation; args: Record<string, string> } | undefined {
  const verb = method.toLowerCase();
  // Every operation with this method whose template matches, most specific template first (a
  // literal segment beats a hole). Only the exact method: HEAD does not borrow a GET route here.
  const candidates = matchAll(routesOf(ir), method, pathname)
    .filter((hit) => hit.value.op.method === verb)
    .map((hit) => ({ resource: hit.value.resource, op: hit.value.op, args: hit.params }));
  if (candidates.length <= 1) return candidates[0];
  const sentQuery = (name: string): string | undefined => query?.get(name) ?? undefined;
  const sentHeader = (name: string): string | undefined => {
    const raw = headers?.[name.toLowerCase()];
    return Array.isArray(raw) ? raw[0] : raw;
  };
  let fallback: { resource: Resource; op: Operation; args: Record<string, string> } | undefined;
  for (const candidate of candidates) {
    const keys = dispatchParams(candidate.op);
    const entries = [...Object.entries(keys.query).map(([name, value]) => [sentQuery(name), value] as const),
      ...Object.entries(keys.headers).map(([name, value]) => [sentHeader(name), value] as const)];
    if (!entries.length) {
      fallback ??= candidate;
      continue;
    }
    if (entries.every(([sent, declared]) => sent === declared)) return candidate;
  }
  // Every candidate declared a dispatch key and none matched: the request names
  // no operation, and serving an arbitrary sibling would hide a client that
  // stopped sending its key. No route is the honest answer.
  return fallback;
}

export async function startReferenceServer(
  ir: ApiIR,
  port = 0,
  options?: {
    seed?: boolean;
    token?: string;
    /** Sees every request before routing. Check hands the raw-spec oracle in here. */
    observe?: (request: ObservedRequest) => void;
  },
): Promise<ServeHandle> {
  const token = options?.token ?? REFERENCE_TOKEN;
  const stores = new Map<string, Map<string, Record<string, unknown>>>();
  const counters = new Map<string, number>();
  let pending429: { method: string; path: string } | undefined;
  let pending409: { method: string; path: string } | undefined;
  let pendingHang: { method: string; path: string } | undefined;
  let pendingFieldError: { field: string; key: string } | undefined;

  const reset = () => {
    stores.clear();
    counters.clear();
    pending429 = undefined;
    pending409 = undefined;
    pendingHang = undefined;
    pendingFieldError = undefined;
    for (const resource of ir.resources) {
      const store = new Map<string, Record<string, unknown>>();
      stores.set(resource.name, store);
      counters.set(resource.name, 0);
      if (options?.seed !== false) {
        for (let i = 1; i <= SEED_COUNT; i += 1) {
          const record = seedRecord(resource, i, ir.schemas);
          store.set(String(record.id), record);
          counters.set(resource.name, i);
        }
      }
    }
  };
  reset();

  const graphql = graphqlIndexOf(ir);
  const graphqlPath = [...graphql.values()][0]?.op.path ?? "/graphql";

  /**
   * One endpoint, one verb. Everything that distinguishes two operations is in the
   * body, so dispatch reads the document rather than the route, and a resolver
   * failure answers 200 with `errors` the way a GraphQL server does.
   */
  const serveGraphqlRequest = async (
    req: IncomingMessage,
    url: URL,
    send: (status: number, body?: unknown) => void,
  ): Promise<void> => {
    if ((req.method ?? "GET").toUpperCase() !== "POST" || url.pathname !== graphqlPath) {
      return send(404, { errors: [{ message: `no GraphQL endpoint at ${url.pathname}` }] });
    }
    const raw = (await readBody(req)) || "{}";
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return send(400, { errors: [{ message: "malformed request body" }] });
    }
    if (!isRecord(parsed) || typeof parsed.query !== "string") {
      return send(400, { errors: [{ message: "must provide a query string" }] });
    }
    const field = rootFieldOf(parsed.query);
    const found = field ? graphql.get(field) : undefined;
    if (!found) {
      return send(200, { errors: [{ message: `Cannot query field "${field ?? ""}" on type "Query".` }] });
    }
    if (!authorized(req, url, ir, found.op, token)) {
      return send(401, { errors: [{ message: "unauthorized" }] });
    }
    const { resource, op } = found;
    const variables = isRecord(parsed.variables) ? parsed.variables : {};
    const store = stores.get(resource.name) ?? new Map<string, Record<string, unknown>>();
    const notFound = (message: string) => send(200, { data: { [field!]: null }, errors: [{ message }] });
    const lookup = (value: unknown) => (value === undefined || value === null ? undefined : store.get(String(value)));

    /** An armed resolver failure on a nullable field: the entity still resolves, the
     *  field is null, and `errors` names its path. It is the only shape that carries
     *  usable data next to a complaint, so it is the shape the response rule turns on. */
    const ok = (payload: unknown) => {
      const body: Record<string, unknown> = { data: { [field!]: payload } };
      if (pendingFieldError && pendingFieldError.field === field) {
        const { key } = pendingFieldError;
        pendingFieldError = undefined;
        if (isRecord(payload)) payload[key] = null;
        body.errors = [{ message: `resolver failed for ${key}`, path: [field, key] }];
      }
      return send(200, body);
    };

    if (op.kind === "list") {
      let rows = [...store.values()].sort((a, b) => String(a.id).localeCompare(String(b.id)));
      const skip = new Set([op.pagination?.param, op.pagination?.limitParam, "before", "last", "orderBy", "includeArchived"]);
      rows = applyListFilter(rows, Object.entries(scalarVariables(variables)), (key) => skip.has(key));
      const page = referencePage(op, rows, variables);
      return ok(wrapConnection(op, page.rows, page.next, ir.schemas));
    }

    if (op.kind === "get") {
      if (!op.body) {
        return ok(shapeSuccess(op.success, ir.schemas, { index: 1, overlay: seedRecord(resource, 1, ir.schemas) }));
      }
      const record = lookup(variables.id);
      if (!record) return notFound(`Entity not found: ${resource.singular}`);
      return ok(shapeSuccess(op.success, ir.schemas, { index: 1, overlay: record }));
    }

    if (op.kind === "create") {
      const input = isRecord(variables.input) ? variables.input : variables;
      const n = (counters.get(resource.name) ?? 0) + 1;
      counters.set(resource.name, n);
      const entity = { ...seedRecord(resource, n, ir.schemas), ...input };
      store.set(String(entity.id), entity);
      return ok(mutationPayload(op, entity));
    }

    if (op.kind === "update") {
      const record = lookup(variables.id);
      if (!record) return notFound(`Entity not found: ${resource.singular}`);
      const input = isRecord(variables.input) ? variables.input : variables;
      const next = { ...record, ...input, id: record.id };
      store.set(String(next.id), next);
      return ok(mutationPayload(op, next));
    }

    if (op.kind === "delete") {
      const record = lookup(variables.id);
      if (!record) return notFound(`Entity not found: ${resource.singular}`);
      store.delete(String(record.id));
      return ok(mutationPayload(op, record));
    }

    const record = lookup(variables.id);
    return ok(mutationPayload(op, record ?? {}));
  };

  /** A mutation answers with a payload wrapper, not with the entity. */
  const mutationPayload = (op: Operation, entity: Record<string, unknown>): unknown => {
    const shaped = shapeSuccess(op.success, ir.schemas, { index: 1 });
    if (!isRecord(shaped)) return shaped;
    if ("success" in shaped) shaped.success = true;
    // exampleValue nulls a nullable object, and a payload subject is usually nullable.
    // The subject is the one field a caller needs after a mutation, so fill it.
    const key = payloadSubjectKey(op.success, ir.schemas);
    const subject = key ? asObject(op.success, ir.schemas)?.properties[key] : undefined;
    if (key && subject && entity.id !== undefined) {
      // The caller reads the mutation's result off this field. Stamping only the id
      // over a seeded stub loses the input the mutation just wrote, the same way the
      // REST update path did.
      shaped[key] = shapeSuccess(subject, ir.schemas, { index: 1, overlay: entity });
    }
    return shaped;
  };

  const sockets = new Set<Socket>();
  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const send = (status: number, body?: unknown) => {
      res.statusCode = status;
      // 204 and 205 are null-body statuses: fetch hands the caller a null body,
      // so a JSON payload sent with one would only make the client throw. Guard
      // it here, where every success path already routes through.
      if (body === undefined || status === 204 || status === 205) {
        res.end();
        return;
      }
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify(body));
    };

    try {
      if (options?.observe) {
        const chunks: Buffer[] = [];
        for await (const chunk of req) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
        const body = Buffer.concat(chunks);
        observedBodies.set(req, body);
        options.observe({ method: req.method ?? "GET", path: url.pathname, query: url.searchParams, headers: req.headers, body });
      }
      if (graphql.size) return await serveGraphqlRequest(req, url, send);
      const hit = matchOp(ir, req.method ?? "GET", url.pathname, url.searchParams, req.headers);
      if (!hit) return send(404, { error: "no_route" });
      const { resource, op, args } = hit;
      const probe = /health|ready|livez|readyz/i.test(`${op.id} ${op.path}`);
      if (!probe && !authorized(req, url, ir, op, token)) {
        return send(401, { error: "unauthorized" });
      }
      if (
        pendingHang &&
        op.method === pendingHang.method &&
        op.path === pendingHang.path
      ) {
        pendingHang = undefined;
        return;
      }
      if (
        pending409 &&
        op.method === pending409.method &&
        op.path === pending409.path
      ) {
        pending409 = undefined;
        res.setHeader("x-request-id", "ref-409");
        return send(409, { error: "conflict" });
      }
      if (
        pending429 &&
        op.method === pending429.method &&
        op.path === pending429.path
      ) {
        pending429 = undefined;
        res.setHeader("retry-after", "0");
        res.setHeader("x-request-id", "ref-429");
        return send(429, { error: "rate_limited" });
      }

      const store = stores.get(resource.name) ?? new Map<string, Record<string, unknown>>();
      const idField = identityPathParam(op) ?? "id";
      const id = args[idField];
      const lookup = (value: unknown) => {
        if (value === undefined || value === null) return undefined;
        const key = String(value);
        return store.get(key) ?? [...store.values()].find((row) => String(row.id) === key || String(row[idField]) === key);
      };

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
        const authQueryNames = new Set(authSchemesForOperation(ir, op)
          .flat()
          .filter((scheme) => scheme.kind === "apiKey" && scheme.in === "query" && scheme.name)
          .map((scheme) => scheme.name!));
        let rows = [...store.values()].sort((a, b) => String(a.id).localeCompare(String(b.id)));
        const body = op.pagination?.location === "body"
          ? parseBody(req, (await readBody(req)) || "{}")
          : undefined;
        const invalid = body === undefined ? undefined : bodyError(body, op.body, ir.schemas, true);
        if (invalid) return send(firstError(op, 422), { error: "invalid", field: invalid });
        const bodyRecord = isRecord(body) ? body : {};
        const entries: Iterable<[string, string]> = op.pagination?.location === "body"
          ? Object.entries(bodyRecord).filter(([, value]) => value !== undefined).map(([key, value]) => [key, String(value)])
          : url.searchParams.entries();
        rows = applyListFilter(rows, entries, (key) =>
          key === op.pagination?.param || key === op.pagination?.limitParam ||
          authQueryNames.has(key));
        // searchParams.get takes the first of a repeated key; fromEntries takes the last.
        const query = op.pagination?.location === "body"
          ? bodyRecord
          : Object.fromEntries([...url.searchParams.keys()].map((key) => [key, url.searchParams.get(key)]));
        const page = referencePage(op, rows, query);
        return send(op.successStatus || 200, wrapList(op, page.rows, page.next, ir.schemas, { currentPage: page.currentPage, limit: page.limit, totalItems: rows.length }));
      }

      if (op.kind === "create") {
        const raw = (await readBody(req)) || "{}";
        const body = parseBody(req, raw);
        const invalid = bodyError(body, op.body, ir.schemas, true);
        if (invalid) return send(firstError(op, 422), { error: "invalid", field: invalid });
        const n = (counters.get(resource.name) ?? 0) + 1;
        counters.set(resource.name, n);
        const itemType = itemSchema(op.success, ir.schemas) ?? op.success;
        const idValue = typedSeedId(itemType, resource, n, ir.schemas);
        const item = shapeSuccess(itemType, ir.schemas, { index: 1, overlay: { ...body, id: idValue } });
        const stored = isRecord(item) ? item : { id: idValue };
        if (asObject(itemType, ir.schemas)?.properties.id) stored.id = idValue;
        if (hasProp(itemType, "created_at", ir.schemas)) stored.created_at = CLOCK;
        store.set(String(stored.id ?? idValue), stored);
        return send(op.successStatus || 201, shapeSuccess(op.success, ir.schemas, { index: 1, overlay: stored }));
      }

      if (op.kind === "get") {
        // A singleton read (`GET /me`, `GET /policy`, `GET /accounts/{id}/balance`)
        // names no record of its own: it answers with the resource's first stored
        // record, the same row the list path used to serve for it.
        if (!op.pathParams.length) {
          const first = [...store.values()].sort((a, b) => String(a.id).localeCompare(String(b.id)))[0];
          return send(op.successStatus || 200, shapeSuccess(op.success, ir.schemas, { index: 1, overlay: first ?? seedRecord(resource, 1, ir.schemas) }));
        }
        const record = lookup(id);
        return record
          ? send(op.successStatus || 200, shapeSuccess(op.success, ir.schemas, { index: 1, overlay: record }))
          : send(notFoundStatus(op), { error: "not_found" });
      }

      if (op.kind === "update") {
        const record = lookup(id);
        if (!record) return send(notFoundStatus(op), { error: "not_found" });
        const raw = (await readBody(req)) || "{}";
        const body = parseBody(req, raw);
        const invalid = bodyError(body, op.body, ir.schemas, false);
        if (invalid) return send(firstError(op, 422), { error: "invalid", field: invalid });
        const itemType = itemSchema(op.success, ir.schemas) ?? op.success;
        const mergedRaw = deepMerge(record, body);
        const merged = isRecord(mergedRaw) ? mergedRaw : { ...record, ...body };
        const nextRaw = shapeSuccess(itemType, ir.schemas, { index: 1, overlay: { ...merged, id: record.id } });
        const next = isRecord(nextRaw) ? nextRaw : merged;
        if (record.id !== undefined) next.id = record.id;
        store.set(String(next.id ?? id), next);
        return send(op.successStatus || 200, shapeSuccess(op.success, ir.schemas, { index: 1, overlay: next }));
      }

      if (op.kind === "delete") {
        const record = lookup(id);
        if (!record || !store.delete(String(record.id ?? id))) return send(notFoundStatus(op), { error: "not_found" });
        return op.successStatus === 204 ? send(204) : send(op.successStatus || 200, {});
      }

      const record = lookup(id);
      if (id && !record) return send(notFoundStatus(op), { error: "not_found" });
      if (op.successStatus === 204) return send(204);
      const raw = req.method === "GET" ? "{}" : (await readBody(req)) || "{}";
      const body = parseBody(req, raw);
      if (!usableSuccess(op.success, ir.schemas)) {
        return send(op.successStatus || 200, { ok: true });
      }
      return send(
        op.successStatus || 200,
        shapeSuccess(op.success, ir.schemas, { index: 1, overlay: { ...(record ?? {}), ...body } }),
      );
    } catch (error) {
      if (process.env.LOCKSTEP_SERVE_DEBUG) process.stderr.write(`serve 500: ${error instanceof Error ? error.stack : error}\n`);
      send(500, { error: "server" });
    }
  });

  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
  });

  await new Promise<void>((resolve) => {
    server.listen(port, "127.0.0.1", () => resolve());
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("reference server failed to bind");
  return {
    url: `http://127.0.0.1:${address.port}`,
    token,
    armRateLimit: (method, path) => {
      pending429 = { method, path };
    },
    armConflict: (method, path) => {
      pending409 = { method, path };
    },
    armHang: (method, path) => {
      pendingHang = { method, path };
    },
    armFieldError: (field, key) => {
      pendingFieldError = { field, key };
    },
    reset,
    close: () =>
      new Promise((resolve, reject) => {
        for (const socket of sockets) socket.destroy();
        server.close((error) => (error ? reject(error) : resolve()));
      }),
  };
}
