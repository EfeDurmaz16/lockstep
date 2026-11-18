// The operation list of one API as the readers use it: the seam shared with PR 3, whose ApiGraph
// will replace the body of loadSpecView. One API may be several spec files; `x-path` and
// `deprecated` are honored; an operation the loader refuses is listed in `omitted`, never dropped.
// In this landing the body sits on today's parseOpenApi plus the raw document for tags and x-path.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Operation, Schema } from "../ir.js";
import { operationKey, type OperationKey } from "../match/key.js";
import { asVerb, compileRoutes, matchRoute, type HttpVerb, type RouteMatch, type RouteTable } from "../match/route.js";
import { parseOpenApi } from "../parse.js";
import { loadRawSpec } from "../raw-oracle.js";

export interface SpecOperation {
  /** "GET /v1/orders/{id}" */
  key: OperationKey;
  operationId: string;
  method: HttpVerb;
  /** The template as the spec writes it. */
  path: string;
  /** The path used for matching: `x-path` when the spec carries it (Xero), else `path`. */
  matchPath: string;
  deprecated: boolean;
  pathParams: string[];
  queryParams: string[];
  hasBody: boolean;
  /** Top-level property names of a JSON object body; [] when unknown. */
  bodyFields: string[];
  /** OperationKind from src/ir.ts, as a string. */
  kind: string;
  /** Which spec file declared it. */
  file: string;
  /** The operation's tags as the spec writes them (PR 3's SpecOperation carries them too). */
  tags: string[];
  /** `x-path` when the spec gives the real path apart from the key. */
  xPath?: string;
}

export interface SpecView {
  title: string;
  files: string[];
  baseUrl?: string;
  /** Path prefixes of the declared servers ("/v1"), for matchTemplate. */
  basePaths: string[];
  operations: SpecOperation[];
  /** compileRoutes over (method, matchPath), basePaths passed in. */
  table: RouteTable<SpecOperation>;
  /** Operations the loader refused, with the reason (never dropped in silence). */
  omitted: Array<{ method: string; path: string; reason: string }>;
  /** Which operation a concrete request hits (matchRoute over `table`). */
  match(method: string, rawPath: string): RouteMatch<SpecOperation>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Server path prefixes ("/v1", "/api/v2") a document declares, variables filled from their defaults. */
function serverBasePaths(doc: unknown): string[] {
  if (!isRecord(doc)) return [];
  const out: string[] = [];
  const add = (path: string): void => {
    const trimmed = path.replace(/\/+$/, "");
    if (trimmed && trimmed !== "/" && !trimmed.includes("{")) out.push(trimmed.startsWith("/") ? trimmed : `/${trimmed}`);
  };
  for (const server of Array.isArray(doc.servers) ? doc.servers : []) {
    if (!isRecord(server) || typeof server.url !== "string") continue;
    const variables = isRecord(server.variables) ? server.variables : {};
    const url = server.url.replace(/\{([^}]+)\}/g, (whole, name: string) => {
      const variable = variables[name];
      return isRecord(variable) && typeof variable.default === "string" ? variable.default : whole;
    });
    const path = /^[a-z][a-z0-9+.-]*:\/\/[^/]*(\/.*)?$/i.exec(url)?.[1] ?? (url.startsWith("/") ? url : "");
    add(path);
  }
  if (typeof doc.basePath === "string") add(doc.basePath);
  return out;
}

function bodyFieldsOf(body: Schema | undefined, schemas: Record<string, Schema>): string[] {
  let schema = body;
  for (let depth = 0; schema && schema.kind === "ref" && depth < 8; depth += 1) schema = schemas[schema.name];
  return schema && schema.kind === "object" ? Object.keys(schema.properties) : [];
}

/** tags and x-path of one operation in the raw document. */
function rawOperation(doc: unknown, path: string, method: string): { tags: string[]; xPath?: string } {
  const paths = isRecord(doc) && isRecord(doc.paths) ? doc.paths : {};
  const item = paths[path];
  const op = isRecord(item) ? item[method.toLowerCase()] : undefined;
  if (!isRecord(op)) return { tags: [] };
  const tags = Array.isArray(op.tags) ? op.tags.filter((tag): tag is string => typeof tag === "string") : [];
  const xPath = typeof op["x-path"] === "string" && op["x-path"].trim() ? op["x-path"].trim() : undefined;
  return { tags, ...(xPath ? { xPath } : {}) };
}

/** One API may be several files (Xero ships 15). Operation keys that collide across files keep the first and add a note. */
export function loadSpecView(paths: readonly string[]): SpecView {
  const files = paths.map((path) => resolve(path));
  const operations: SpecOperation[] = [];
  const omitted: SpecView["omitted"] = [];
  const byKey = new Map<OperationKey, SpecOperation>();
  const basePaths = new Set<string>();
  let title = "";
  let baseUrl: string | undefined;
  for (const [index, file] of files.entries()) {
    const label = paths[index]!;
    const ir = parseOpenApi(file, readFileSync(file, "utf8"));
    const raw = loadRawSpec(file);
    if (!title) title = ir.name;
    // parseOpenApi answers http://127.0.0.1 for a document with no server; that is not the API's URL.
    const declaresServer = isRecord(raw) && ((Array.isArray(raw.servers) && raw.servers.length > 0) || typeof raw.host === "string");
    if (baseUrl === undefined && ir.baseUrl && declaresServer) baseUrl = ir.baseUrl;
    for (const base of serverBasePaths(raw)) basePaths.add(base);
    for (const row of ir.omitted ?? []) {
      if ((row.severity ?? "operation") !== "operation") continue;
      omitted.push({ method: (row.method ?? "").toUpperCase(), path: row.path, reason: `${label}: ${row.reason}` });
    }
    const declared: Operation[] = ir.resources.flatMap((resource) => resource.operations);
    for (const op of declared) {
      const method = asVerb(op.method);
      if (!method) {
        omitted.push({ method: op.method.toUpperCase(), path: op.path, reason: `${label}: ${op.method.toUpperCase()} is not a verb the readers compare` });
        continue;
      }
      const key = operationKey(method, op.path);
      const extra = rawOperation(raw, op.path, op.method);
      const first = byKey.get(key);
      if (first) {
        omitted.push({ method, path: op.path, reason: `${label}: ${key} is also declared in ${first.file}; the first file's operation is kept` });
        continue;
      }
      const operation: SpecOperation = {
        key,
        operationId: op.id,
        method,
        path: op.path,
        matchPath: extra.xPath ?? op.path,
        deprecated: op.deprecated === true,
        pathParams: op.pathParams.map((param) => param.name),
        queryParams: op.queryParams.map((param) => param.name),
        hasBody: op.body !== undefined,
        bodyFields: bodyFieldsOf(op.body, ir.schemas),
        kind: op.kind,
        file: label,
        tags: extra.tags,
        ...(extra.xPath ? { xPath: extra.xPath } : {}),
      };
      byKey.set(key, operation);
      operations.push(operation);
    }
  }
  const bases = [...basePaths];
  const table = compileRoutes(
    operations.map((operation) => ({ method: operation.method, path: operation.matchPath, value: operation })),
    { basePaths: bases },
  );
  return {
    title,
    files: [...paths],
    ...(baseUrl !== undefined ? { baseUrl } : {}),
    basePaths: bases,
    operations,
    table,
    omitted,
    match: (method: string, rawPath: string) => matchRoute(table, method, rawPath),
  };
}
