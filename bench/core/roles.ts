// Roles: a criterion never names an operation. It asks the subject for a role (list, get, create,
// update, delete, stream) and gets the operation key, valid arguments and response scripts in this
// API's own shapes. Lockstep kits: picked from the manifest and synthesized from the kit's ir.json.
// Exemplars: read from bench/data/exemplars/<id>/roles.json.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseOperationKey } from "../../src/match/key.js";
import { templatePattern } from "../../src/match/route.js";
import type { CallArgs, Respond, Step, StepMatch } from "../../src/wirekit/index.js";
import { dataPath } from "./paths.js";
import { readSpecModel, specOperationFor, synthSchema, type SpecModel, type SpecOperation, type SynthSchema } from "./spec.js";
import type { Subject } from "./types.js";

export type RoleName = "list" | "get" | "create" | "update" | "delete" | "stream" | "binary";
export const ROLE_NAMES: readonly RoleName[] = ["list", "get", "create", "update", "delete", "stream", "binary"];

export interface PaginationInfo {
  style: "cursor" | "page" | "offset";
  /** The continuation parameter (cursor, page or offset). */
  param: string;
  location?: "query" | "body";
  limitParam?: string;
  /** "$.data", or "$" when the page is the array. */
  itemsPath?: string;
  cursorPath?: string;
  /** The next page is named by a Link response header (rel="next"), not by the body. */
  linkHeader?: boolean;
}

export interface RoleBinding {
  role: RoleName;
  opKey: string;
  /** Valid arguments for this operation. */
  args: CallArgs;
  /** One 2xx response for this operation, in this API's own shape. */
  ok(): Respond;
  /**
   * `pages` full pages of `perPage` items in this API's own pagination shape, as script steps for this
   * operation. Every page is full; offset and page styles get one more empty page so the pager stops.
   * Item ids are "item-<page>-<index>" when the item has an id field.
   */
  pagesScript?(pages: number, perPage: number): Step[];
  /** An error response in this API's own error shape. */
  error(status: number, extra?: { requestId?: string; retryAfterS?: number }): Respond;
  /** Matches this operation's requests. */
  match: StepMatch;
  /** Present for a pageable list. */
  pagination?: PaginationInfo;
  /** Idempotency header the operation declares, when it declares one. */
  idempotencyHeader?: string;
  /** One sample item of a list, when the role is a list. */
  item?(): unknown;
  /** One event of a streaming operation, in this API's own event shape. */
  event?(): unknown;
  /** The streaming operation also answers JSON unless the caller asks for the stream. */
  streamJson?: boolean;
  /**
   * What the spec itself says about this operation (bench's own reading of the spec file, not the
   * subject's model). The run context checks every request a call through this binding sends against it.
   */
  spec?: SpecOperation;
}

// A local mirror of the kit's ir.json shapes (bench reads the file, it does not import src/ir.ts).
export type Schema =
  | { kind: "string"; enum?: string[]; format?: string; nullable?: boolean }
  | { kind: "number"; format?: string; nullable?: boolean }
  | { kind: "integer"; nullable?: boolean }
  | { kind: "boolean"; nullable?: boolean }
  | { kind: "array"; items: Schema; nullable?: boolean }
  | { kind: "object"; name?: string; properties: Record<string, Schema>; required: string[]; additional?: boolean; nullable?: boolean; discriminator?: { propertyName: string; mapping?: Record<string, string> } }
  | { kind: "union"; variants: Schema[]; nullable?: boolean; discriminator?: { propertyName: string; mapping?: Record<string, string> } }
  | { kind: "ref"; name: string; nullable?: boolean }
  | { kind: "any" };
export interface IrParam {
  name: string;
  schema: Schema;
  required: boolean;
  description?: string;
  example?: string | number | boolean;
}
export interface IrOperation {
  id: string;
  kind: string;
  method: string;
  path: string;
  pathParams: IrParam[];
  queryParams: IrParam[];
  headerParams: IrParam[];
  cookieParams: IrParam[];
  body?: Schema;
  bodyRequired?: boolean;
  success?: Schema;
  successStatus?: number;
  pagination?: PaginationInfo & { currentPagePath?: string; totalPagesPath?: string };
  stream?: boolean;
  streamEvent?: Schema;
  streamJson?: boolean;
}
export interface IrFile {
  schemas: Record<string, Schema>;
  resources: Array<{ operations: IrOperation[] }>;
}

const MAX_DEPTH = 6;

/** A plausible value for a schema. Deterministic. */
export function synth(schema: Schema | undefined, schemas: Record<string, Schema>, depth = 0, name = ""): unknown {
  if (!schema) return {};
  if (depth > MAX_DEPTH) return schema.kind === "array" ? [] : schema.kind === "object" ? {} : null;
  switch (schema.kind) {
    case "string":
      if (schema.enum?.length) return schema.enum[0];
      return sampleString(schema.format, name);
    case "integer":
      return 1;
    case "number":
      return 1.5;
    case "boolean":
      return true;
    case "array":
      return [synth(schema.items, schemas, depth + 1, name)];
    case "object": {
      const out: Record<string, unknown> = {};
      for (const [key, value] of Object.entries(schema.properties ?? {})) out[key] = synth(value, schemas, depth + 1, key);
      return out;
    }
    case "union": {
      const variant = schema.variants.find((candidate) => candidate.kind !== "any") ?? schema.variants[0];
      const value = synth(variant, schemas, depth + 1, name);
      const tag = schema.discriminator?.propertyName;
      if (tag && value && typeof value === "object" && schema.discriminator?.mapping) {
        const first = Object.keys(schema.discriminator.mapping)[0];
        if (first) (value as Record<string, unknown>)[tag] = first;
      }
      return value;
    }
    case "ref":
      return synth(schemas[schema.name], schemas, depth + 1, name);
    case "any":
      return {};
  }
}

function sampleString(format: string | undefined, name: string): string {
  switch (format) {
    case "date-time":
      return "2026-11-18T00:00:00Z";
    case "date":
      return "2026-11-18";
    case "email":
      return "ada@example.com";
    case "uri":
    case "url":
      return "https://example.com/a";
    case "uuid":
      return "6f1c2a3e-0000-4000-8000-000000000001";
    case "byte":
      return "YQ==";
    default:
      return name ? `${name.replace(/[^a-z0-9]/gi, "").toLowerCase() || "value"}_1` : "value_1";
  }
}

function paramValue(param: IrParam, schemas: Record<string, Schema>): unknown {
  if (param.example !== undefined) return param.example;
  return synth(param.schema, schemas, 0, param.name);
}

/** Set a value at a simple JSONPath ("$.a.b"); "$" replaces the root. */
export function setPath(target: unknown, path: string, value: unknown): unknown {
  if (path === "$" || path === "") return value;
  const keys = path.replace(/^\$\.?/, "").split(".").filter(Boolean);
  const root = target && typeof target === "object" ? target : {};
  let cursor = root as Record<string, unknown>;
  keys.forEach((key, index) => {
    if (index === keys.length - 1) {
      cursor[key] = value;
      return;
    }
    if (!cursor[key] || typeof cursor[key] !== "object") cursor[key] = {};
    cursor = cursor[key] as Record<string, unknown>;
  });
  return root;
}

function stepMatch(method: string, path: string): StepMatch {
  const pattern = templatePattern(path).source;
  // A kit may carry a server path prefix in front of the template; let one through.
  return { method: method.toUpperCase(), pathPattern: pattern.replace(/^\^/, "^(?:/[^?]*?)?") };
}

function jsonRespond(status: number, body: unknown, headers: Record<string, string> = {}): Respond {
  return body === undefined ? { status, headers } : { status, headers: { "content-type": "application/json", ...headers }, body: { json: body } };
}

/** The request-id header names a role's own ok() answer carries (x-github-request-id for GitHub). */
function requestIdHeaders(ok: unknown): string[] {
  const headers = ok && typeof ok === "object" ? (ok as { headers?: Record<string, unknown> }).headers : undefined;
  return Object.keys(headers ?? {}).filter((name) => /request-?id$/i.test(name) && !/^(x-)?request-id$/i.test(name));
}

function errorRespond(status: number, template: unknown, extra: { requestId?: string; retryAfterS?: number } = {}, ownHeaders: readonly string[] = []): Respond {
  const headers: Record<string, string> = {};
  if (extra.requestId) {
    headers["x-request-id"] = extra.requestId;
    headers["request-id"] = extra.requestId;
    // The API's own request-id header too, so a row asks for the id where this API really sends it.
    for (const name of ownHeaders) headers[name.toLowerCase()] = extra.requestId;
  }
  if (extra.retryAfterS !== undefined) headers["retry-after"] = String(extra.retryAfterS);
  return jsonRespond(status, template, headers);
}

function errorTemplate(schemas: Record<string, Schema>, status: number): unknown {
  const named = schemas.Error ?? schemas.ErrorResponse ?? schemas.ApiError ?? schemas.Problem;
  if (!named) return { error: { message: `bench error ${status}`, type: "error", code: `e${status}` } };
  const body = synth(named, schemas);
  // Put a message on every string field called message, detail or title, so an SDK has text to show.
  const visit = (node: unknown): void => {
    if (!node || typeof node !== "object") return;
    for (const [key, value] of Object.entries(node as Record<string, unknown>)) {
      if (typeof value === "string" && /^(message|detail|title|error_description)$/i.test(key)) (node as Record<string, unknown>)[key] = `bench error ${status}`;
      else visit(value);
    }
  };
  visit(body);
  return body;
}

/** Page steps for one operation. Later pages first (they match on the continuation value), page 0 last as the catch-all. */
export function buildPages(options: {
  pagination: PaginationInfo;
  match: StepMatch;
  envelope: unknown;
  item: unknown;
  pages: number;
  perPage: number;
}): Step[] {
  const { pagination, match, pages, perPage } = options;
  const itemsPath = pagination.itemsPath ?? "$.data";
  const page = (index: number, count: number): unknown => {
    const items = Array.from({ length: count }, (_, position) => {
      const item = structuredClone(options.item);
      if (item && typeof item === "object" && "id" in (item as Record<string, unknown>)) (item as Record<string, unknown>).id = `item-${index}-${position}`;
      return item;
    });
    let body = structuredClone(options.envelope);
    body = setPath(itemsPath === "$" ? undefined : body, itemsPath, items);
    if (pagination.style === "cursor" && pagination.cursorPath) body = setPath(body, pagination.cursorPath, index < pages - 1 ? `c${index + 1}` : null);
    // A has-more flag the envelope carries says whether another page follows.
    if (body && typeof body === "object" && !Array.isArray(body)) {
      for (const flag of ["has_more", "hasMore", "has_next", "hasNext"]) if (flag in (body as Record<string, unknown>)) (body as Record<string, unknown>)[flag] = index < pages - 1 && count > 0;
    }
    return body;
  };
  // No cursor field: the SDK continues after the last row's id (Stripe and Resend style).
  const byLastId = pagination.style === "cursor" && !pagination.cursorPath;
  const onValue = (value: string): StepMatch =>
    pagination.location === "body" ? { ...match, bodyContains: value } : { ...match, query: { ...(match.query ?? {}), [pagination.param]: `^${value}$` } };
  const steps: Step[] = [];
  const valueOf = (index: number): string => {
    if (byLastId) return `item-${index - 1}-${perPage - 1}`;
    if (pagination.style === "cursor") return `c${index}`;
    if (pagination.style === "page") return String(index + 1);
    return String(index * perPage);
  };
  if (pagination.style !== "cursor") {
    steps.push({ id: `page-${pages}-empty`, match: onValue(valueOf(pages)), respond: [jsonRespond(200, page(pages, 0))] });
  }
  for (let index = pages - 1; index >= 1; index -= 1) {
    steps.push({ id: `page-${index}`, match: onValue(valueOf(index)), respond: [jsonRespond(200, page(index, perPage))] });
  }
  steps.push({ id: "page-0", match, respond: [jsonRespond(200, page(0, perPage))] });
  return steps;
}

function itemSchema(op: IrOperation, schemas: Record<string, Schema>): Schema | undefined {
  const path = op.pagination?.itemsPath ?? "$.data";
  let node: Schema | undefined = op.success;
  if (node?.kind === "ref") node = schemas[node.name];
  if (path !== "$") {
    for (const key of path.replace(/^\$\.?/, "").split(".").filter(Boolean)) {
      if (node?.kind === "ref") node = schemas[node.name];
      node = node?.kind === "object" ? node.properties[key] : undefined;
    }
  }
  if (node?.kind === "ref") node = schemas[node.name];
  return node?.kind === "array" ? node.items : undefined;
}

function kitBinding(role: RoleName, key: string, op: IrOperation, schemas: Record<string, Schema>): RoleBinding {
  const args: CallArgs = { path: {}, query: {}, headers: {}, cookies: {} };
  for (const param of op.pathParams) args.path[param.name] = param.schema.kind === "integer" ? 1 : `${param.name.replace(/[^a-z0-9]/gi, "").toLowerCase() || "id"}_1`;
  for (const param of op.queryParams) if (param.required) args.query[param.name] = paramValue(param, schemas);
  for (const param of op.headerParams) if (param.required && !/^idempotency-key$/i.test(param.name)) args.headers[param.name] = String(paramValue(param, schemas));
  for (const param of op.cookieParams) if (param.required) args.cookies[param.name] = paramValue(param, schemas);
  if (op.body) args.body = synth(op.body, schemas);
  const { method, path } = parseOperationKey(key.split("#")[0]!) ?? { method: op.method.toUpperCase(), path: op.path };
  const match = stepMatch(method, path);
  const status = op.successStatus ?? 200;
  const success = op.success ? synth(op.success, schemas) : undefined;
  const idempotency = op.headerParams.find((param) => /idempotency/i.test(param.name));
  const binding: RoleBinding = {
    role,
    opKey: key,
    args,
    ok: () => jsonRespond(status, structuredClone(success)),
    error: (code, extra) => errorRespond(code, errorTemplate(schemas, code), extra),
    match,
    ...(idempotency ? { idempotencyHeader: idempotency.name } : {}),
    ...(op.stream ? { event: () => synth(op.streamEvent, schemas), streamJson: Boolean(op.streamJson) } : {}),
  };
  if (op.pagination) {
    const pagination: PaginationInfo = {
      style: op.pagination.style,
      param: op.pagination.param,
      ...(op.pagination.location ? { location: op.pagination.location } : {}),
      ...(op.pagination.limitParam ? { limitParam: op.pagination.limitParam } : {}),
      ...(op.pagination.itemsPath ? { itemsPath: op.pagination.itemsPath } : {}),
      ...(op.pagination.cursorPath ? { cursorPath: op.pagination.cursorPath } : {}),
    };
    const item = synth(itemSchema(op, schemas), schemas);
    binding.pagination = pagination;
    binding.item = () => structuredClone(item);
    binding.pagesScript = (pages, perPage) => buildPages({ pagination, match, envelope: success ?? {}, item, pages, perPage });
  }
  return binding;
}

/** The kit's ir.json, or the model bench wrote beside a kit that omits it (kits.ts BENCH_IR). */
export function readIr(root: string): IrFile | undefined {
  for (const name of ["ir.json", ".bench-ir.json"]) {
    const path = join(root, name);
    if (existsSync(path)) return JSON.parse(readFileSync(path, "utf8")) as IrFile;
  }
  return undefined;
}

/** The spec model of a kit subject (bench's own reading of the spec file it was generated from). */
export function specModelOf(subject: Subject): SpecModel | undefined {
  return subject.specFile ? readSpecModel(subject.specFile) : undefined;
}

const toIr = (schema: SynthSchema): Schema => schema as Schema;

/** A model operation built from the spec alone, for a role whose operation the subject's model lost. */
function specIrOperation(model: SpecModel, op: SpecOperation, kind: string): IrOperation {
  const param = (where: SpecOperation["params"][number]["in"]): IrParam[] =>
    op.params.filter((entry) => entry.in === where).map((entry) => ({ name: entry.name, schema: toIr(synthSchema(model.root, entry.schema)), required: entry.required }));
  return {
    id: op.operationId ?? op.key,
    kind,
    method: op.method.toLowerCase(),
    path: op.path,
    pathParams: param("path"),
    queryParams: param("query"),
    headerParams: param("header"),
    cookieParams: param("cookie"),
    ...(op.body?.schema !== undefined ? { body: toIr(synthSchema(model.root, op.body.schema)) } : {}),
    ...(op.success?.schema !== undefined ? { success: toIr(synthSchema(model.root, op.success.schema)) } : {}),
    ...(op.success ? { successStatus: op.success.status } : {}),
  };
}

/**
 * A list binding for one spec operation built from the spec alone and paged the way `pagination` says:
 * arguments, match, ok() and pagesScript(), as a kit role has them. For a row that must drive lists the
 * role did not pick (docs/P2). `key` is the subject's own key for the operation (its binding's key).
 */
export function specListBinding(model: SpecModel, op: SpecOperation, pagination: PaginationInfo | undefined, key: string = op.key): RoleBinding {
  const binding = kitBinding("list", key, { ...specIrOperation(model, op, "list"), ...(pagination ? { pagination } : {}) }, {});
  binding.spec = op;
  return binding;
}

const lastIsParam = (path: string): boolean => /\{[^}]+\}$/.test(path);
const pathParamCount = (path: string): number => (path.match(/\{[^}]+\}/g) ?? []).length;

/** The spec operation for a role, read off the spec's own methods and paths (no model kinds). */
function specRoleCandidates(model: SpecModel, role: RoleName): SpecOperation[] {
  const ops = model.operations;
  const byParams = (list: SpecOperation[]) => [...list].sort((a, b) => pathParamCount(a.path) - pathParamCount(b.path));
  switch (role) {
    case "get":
      return byParams(ops.filter((op) => op.method === "GET" && lastIsParam(op.path) && pathParamCount(op.path) === 1));
    case "create":
      return byParams(ops.filter((op) => op.method === "POST" && op.body !== undefined && pathParamCount(op.path) === 0));
    case "update":
      return byParams(ops.filter((op) => (op.method === "PATCH" || op.method === "PUT") && lastIsParam(op.path)));
    case "delete":
      return byParams(ops.filter((op) => op.method === "DELETE"));
    default:
      return [];
  }
}

/**
 * Attach the spec's own reading to each binding, and give a role the spec has but the subject's
 * model lost (a parser that drops DELETE, or reads PATCH as PUT) a binding built from the spec. Its
 * opKey is the spec's key, which the subject does not serve, so a criterion that calls it fails
 * (the run context reports the missing operation) instead of finding no role and saying not-applicable.
 */
function withSpecTruth(subject: Subject, roles: Partial<Record<RoleName, RoleBinding>>, irSchemas: Record<string, Schema>): Partial<Record<RoleName, RoleBinding>> {
  const model = specModelOf(subject);
  const manifest = subject.manifest;
  if (!model || !manifest) return roles;
  const keys = new Set(manifest.operations.map((row) => row.key.split("#")[0]!));
  for (const binding of Object.values(roles)) {
    const op = specOperationFor(model, binding.opKey, keys);
    if (op) binding.spec = op;
  }
  for (const role of ["get", "create", "update", "delete"] as const) {
    if (roles[role]) continue;
    const lost = specRoleCandidates(model, role).find((op) => !keys.has(op.key));
    if (!lost) continue;
    const binding = kitBinding(role, lost.key, specIrOperation(model, lost, role), irSchemas);
    binding.spec = lost;
    roles[role] = binding;
  }
  return roles;
}

function kitRoles(subject: Subject): Partial<Record<RoleName, RoleBinding>> {
  const manifest = subject.manifest;
  const ir = readIr(subject.root);
  if (!manifest || !ir) return {};
  return withSpecTruth(subject, modelRoles(subject, manifest, ir), ir.schemas);
}

function modelRoles(subject: Subject, manifest: NonNullable<Subject["manifest"]>, ir: IrFile): Partial<Record<RoleName, RoleBinding>> {
  void subject;
  const ops = ir.resources.flatMap((resource) => resource.operations);
  const opFor = (key: string): IrOperation | undefined => {
    const [base, id] = key.split("#");
    const parsed = parseOperationKey(base!);
    if (!parsed) return undefined;
    return ops.find((op) => op.method.toUpperCase() === parsed.method && op.path === parsed.path && (!id || op.id === id));
  };
  const rows = manifest.operations.map((row) => ({ row, op: opFor(row.key) })).filter((entry): entry is { row: (typeof manifest.operations)[number]; op: IrOperation } => Boolean(entry.op));
  const out: Partial<Record<RoleName, RoleBinding>> = {};
  const fewestPathParams = <T extends { op: IrOperation }>(list: T[]): T | undefined => [...list].sort((a, b) => a.op.pathParams.length - b.op.pathParams.length)[0];
  const list = fewestPathParams(rows.filter(({ row, op }) => row.pageable && op.kind === "list" && !row.streaming));
  if (list) out.list = kitBinding("list", list.row.key, list.op, ir.schemas);
  const collection = list?.op.path;
  const gets = rows.filter(({ op }) => op.kind === "get" && op.method === "get" && op.pathParams.length === 1);
  const get = gets.find(({ op }) => collection && op.path.startsWith(`${collection}/`)) ?? gets[0];
  if (get) out.get = kitBinding("get", get.row.key, get.op, ir.schemas);
  const creates = rows.filter(({ op }) => op.method === "post" && op.kind === "create" && op.body?.kind !== undefined && op.pathParams.length === 0);
  const create = creates.find(({ op }) => op.path === collection) ?? creates[0];
  if (create) out.create = kitBinding("create", create.row.key, create.op, ir.schemas);
  const update = rows.find(({ op }) => (op.method === "patch" || op.method === "put") && op.kind === "update");
  if (update) out.update = kitBinding("update", update.row.key, update.op, ir.schemas);
  const del = rows.find(({ op }) => op.method === "delete");
  if (del) out.delete = kitBinding("delete", del.row.key, del.op, ir.schemas);
  const stream = rows.find(({ row }) => row.streaming);
  if (stream) out.stream = kitBinding("stream", stream.row.key, stream.op, ir.schemas);
  return out;
}

interface RolesFile {
  schema: "bench.roles/v1";
  roles: Partial<
    Record<
      RoleName,
      {
        opKey: string;
        args?: Partial<CallArgs>;
        ok: Respond;
        match: StepMatch;
        /** The error body for any status; "$status" and "$message" in string values are filled. */
        error?: unknown;
        pagination?: PaginationInfo;
        /** One page envelope and one item, for pagesScript. */
        envelope?: unknown;
        item?: unknown;
        idempotencyHeader?: string;
      }
    >
  >;
}

function fill(template: unknown, status: number): unknown {
  return JSON.parse(JSON.stringify(template ?? { error: { message: "$message" } }).replace(/\$status/g, String(status)).replace(/\$message/g, `bench error ${status}`));
}

function exemplarRoles(subject: Subject, rolesPath: string): Partial<Record<RoleName, RoleBinding>> {
  const file = JSON.parse(readFileSync(rolesPath, "utf8")) as RolesFile;
  if (file.schema !== "bench.roles/v1") throw new Error(`${rolesPath}: schema is not bench.roles/v1`);
  const out: Partial<Record<RoleName, RoleBinding>> = {};
  for (const [name, spec] of Object.entries(file.roles) as Array<[RoleName, NonNullable<RolesFile["roles"][RoleName]>]>) {
    const binding: RoleBinding = {
      role: name,
      opKey: spec.opKey,
      args: { path: {}, query: {}, headers: {}, cookies: {}, ...(spec.args ?? {}) },
      ok: () => structuredClone(spec.ok),
      error: (status, extra) => errorRespond(status, fill(spec.error, status), extra, requestIdHeaders(spec.ok)),
      match: spec.match,
      ...(spec.idempotencyHeader ? { idempotencyHeader: spec.idempotencyHeader } : {}),
    };
    if (spec.pagination) {
      const pagination = spec.pagination;
      binding.pagination = pagination;
      binding.item = () => structuredClone(spec.item);
      binding.pagesScript = (pages, perPage) => buildPages({ pagination, match: spec.match, envelope: spec.envelope ?? {}, item: spec.item ?? {}, pages, perPage });
    }
    out[name] = binding;
  }
  // An exemplar whose lock names its API's spec: each role carries the spec's own reading of its
  // operation, as on a kit (the spec check on calls stays a kit rule: the exemplar is not the
  // spec's producer, and its pinned release may trail the spec).
  const model = specModelOf(subject);
  if (model && subject.manifest) {
    const keys = new Set(subject.manifest.operations.map((row) => row.key.split("#")[0]!));
    for (const binding of Object.values(out)) {
      const op = specOperationFor(model, binding.opKey, keys);
      if (op) binding.spec = op;
    }
  }
  return out;
}

/**
 * The write an idempotency row measures. When the create role declares an idempotency header it is
 * that role. Otherwise, on a kit whose model declares an idempotency header on a POST, the binding of
 * that POST (fewest path params first), so a row about keys reaches the path the API keys (on Resend
 * the create role is POST /api-keys while POST /emails declares Idempotency-Key). Else the create role.
 */
export function idempotentCreate(ctx: { subject: Subject; role(name: RoleName): RoleBinding | undefined }): RoleBinding | undefined {
  const create = ctx.role("create");
  if (create?.idempotencyHeader) return create;
  const { subject } = ctx;
  if (existsSync(join(subject.root, "roles.json"))) return create;
  const ir = readIr(subject.root);
  const manifest = subject.manifest;
  if (!ir || !manifest) return create;
  const keyed = manifest.operations
    .map((row) => {
      const [base, id] = row.key.split("#");
      const parsed = parseOperationKey(base!);
      const op = parsed ? ir.resources.flatMap((resource) => resource.operations).find((candidate) => candidate.method.toUpperCase() === parsed.method && candidate.path === parsed.path && (!id || candidate.id === id)) : undefined;
      return { row, op };
    })
    .filter((entry): entry is { row: (typeof manifest.operations)[number]; op: IrOperation } => Boolean(entry.op && entry.op.method === "post" && entry.op.headerParams.some((param) => /idempotency/i.test(param.name))))
    .sort((a, b) => a.op.pathParams.length - b.op.pathParams.length)[0];
  if (!keyed) return create;
  const binding = kitBinding("create", keyed.row.key, keyed.op, ir.schemas);
  const model = specModelOf(subject);
  const op = model ? specOperationFor(model, binding.opKey, new Set(manifest.operations.map((row) => row.key.split("#")[0]!))) : undefined;
  if (op) binding.spec = op;
  return binding;
}

/**
 * A binding for a role whose operation has a property a row needs: the role itself when its operation
 * passes test, else the first operation of the kit's manifest that does (fewest path params first),
 * bound the way the role would be. Policy rule 6 allows not-applicable only when the API has no
 * operation with the property, so a row must not stop at the one operation the role happened to pick
 * (T2, T4, T5: the get role's response has no enum or date field while another get's does). An
 * exemplar's roles.json is taken as written. Undefined test result keeps the role.
 */
export function roleWhere(
  ctx: { subject: Subject; role(name: RoleName): RoleBinding | undefined },
  name: RoleName,
  test: (opKey: string, op: IrOperation, schemas: Record<string, Schema>) => boolean,
): RoleBinding | undefined {
  const current = ctx.role(name);
  const { subject } = ctx;
  if (subject.kind === "exemplar" || existsSync(join(subject.root, "roles.json"))) return current;
  const ir = readIr(subject.root);
  const manifest = subject.manifest;
  if (!ir || !manifest) return current;
  const ops = ir.resources.flatMap((resource) => resource.operations);
  const opOf = (key: string): IrOperation | undefined => {
    const [base, id] = key.split("#");
    const parsed = parseOperationKey(base!);
    return parsed ? ops.find((op) => op.method.toUpperCase() === parsed.method && op.path === parsed.path && (!id || op.id === id)) : undefined;
  };
  if (current) {
    const op = opOf(current.opKey);
    if (op && test(current.opKey, op, ir.schemas)) return current;
  }
  const found = manifest.operations
    .map((row) => ({ row, op: opOf(row.key) }))
    .filter((entry): entry is { row: (typeof manifest.operations)[number]; op: IrOperation } => Boolean(entry.op && test(entry.row.key, entry.op, ir.schemas)))
    .sort((a, b) => a.op.pathParams.length - b.op.pathParams.length)[0];
  if (!found) return current;
  const binding = kitBinding(name, found.row.key, found.op, ir.schemas);
  const model = specModelOf(subject);
  const spec = model ? specOperationFor(model, binding.opKey, new Set(manifest.operations.map((row) => row.key.split("#")[0]!))) : undefined;
  if (spec) binding.spec = spec;
  return binding;
}

const roleCache = new Map<string, Partial<Record<RoleName, RoleBinding>>>();

/**
 * Lockstep kits: picked from the manifest (the pageable list with the fewest path params, its get-by-id,
 * the first create with a JSON body, ...) with bodies synthesized from the kit's ir.json. A subject
 * root that holds roles.json, and exemplars (bench/data/exemplars/<id>/roles.json), use that file.
 */
export function rolesFor(subject: Subject, exemplarId?: string): Partial<Record<RoleName, RoleBinding>> {
  const hit = roleCache.get(subject.id);
  if (hit) return hit;
  const own = join(subject.root, "roles.json");
  const exemplar = exemplarId ? dataPath(`exemplars/${exemplarId}/roles.json`) : undefined;
  const roles = existsSync(own) ? exemplarRoles(subject, own) : exemplar && existsSync(exemplar) ? exemplarRoles(subject, exemplar) : kitRoles(subject);
  roleCache.set(subject.id, roles);
  return roles;
}
