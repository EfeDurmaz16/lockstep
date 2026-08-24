export type HttpMethod = "get" | "post" | "put" | "patch" | "delete" | "query";

/** The methods the compiler models. Every scan of an OpenAPI path item reads this list, not its own copy. */
export const HTTP_METHODS: HttpMethod[] = ["get", "post", "put", "patch", "delete", "query"];

/** Methods that create nothing, so a generated client never sends an idempotency key on one. */
export const SAFE_METHODS = ["GET", "QUERY"] as const;

/** The one wire spelling a generated transport writes the key under, whatever casing the caller used. */
export const IDEMPOTENCY_HEADER = "idempotency-key";

export type OperationKind =
  | "list"
  | "get"
  | "create"
  | "update"
  | "delete"
  | "action";

export interface Discriminator {
  property: string;
  mapping: Record<string, string>;
}

export type Schema =
  | {
      kind: "string";
      enum?: string[];
      format?: string;
      nullable: boolean;
    }
  | { kind: "number"; format?: string; nullable: boolean }
  | { kind: "integer"; nullable: boolean }
  | { kind: "boolean"; nullable: boolean }
  | { kind: "array"; items: Schema; nullable: boolean }
  | {
      kind: "object";
      name?: string;
      properties: Record<string, Schema>;
      required: string[];
      additional: boolean;
      nullable: boolean;
      discriminator?: Discriminator;
    }
  | {
      kind: "union";
      variants: Schema[];
      nullable: boolean;
      discriminator?: Discriminator;
    }
  | { kind: "ref"; name: string }
  | { kind: "any" };

export interface Param {
  name: string;
  schema: Schema;
  required: boolean;
  description?: string;
  example?: string | number | boolean;
  default?: string | number | boolean;
}

export type PaginationStyle = "cursor" | "page" | "offset";

export interface Pagination {
  style: PaginationStyle;
  param: string;
  limitParam?: string;
  itemsPath?: string;
  cursorPath?: string;
}

export interface Operation {
  id: string;
  /** False when parse invented the id because the spec omitted operationId. */
  idAuthored?: boolean;
  name: string;
  kind: OperationKind;
  method: HttpMethod;
  path: string;
  pathParams: Param[];
  queryParams: Param[];
  headerParams: Param[];
  cookieParams: Param[];
  body?: Schema;
  success: Schema;
  successStatus: number;
  destructive: boolean;
  idempotent: boolean;
  summary?: string;
  description?: string;
  successDescription?: string;
  deprecated?: boolean;
  errorStatuses: number[];
  pagination?: Pagination;
  stream?: boolean;
}

export interface Resource {
  name: string;
  singular: string;
  operations: Operation[];
}

export type AuthKind = "none" | "bearer" | "basic" | "apiKey";

export type AuthIn = "header" | "query" | "cookie";

export interface AuthScheme {
  kind: AuthKind;
  in?: AuthIn;
  name?: string;
  scheme?: string;
}

/** A path item entry the compiler refused. Parse records it so no operation is dropped in silence. */
export interface Omission {
  path: string;
  method?: string;
  reason: string;
}

export interface ApiIR {
  name: string;
  version: string;
  baseUrl: string;
  description?: string;
  auth: AuthKind;
  authScheme?: AuthScheme;
  resources: Resource[];
  schemas: Record<string, Schema>;
  /** Present only when the spec declared something this compiler will not model. */
  omitted?: Omission[];
  source: {
    openapi: string;
    pathCount: number;
    operationCount: number;
  };
}

export function operationRouteRef(op: Operation): string {
  return `${op.method.toUpperCase()} ${op.path}`;
}

interface OperationIndex {
  operations: Operation[];
  canonical: Map<Operation, string>;
  byRef: Map<string, Operation[]>;
}

const OPERATION_INDEX = new WeakMap<ApiIR, OperationIndex>();

function addOperationRef(map: Map<string, Operation[]>, ref: string, op: Operation): void {
  const matches = map.get(ref) ?? [];
  if (!matches.includes(op)) matches.push(op);
  map.set(ref, matches);
}

function operationIndex(api: ApiIR): OperationIndex {
  const cached = OPERATION_INDEX.get(api);
  if (cached) return cached;
  const operations = api.resources.flatMap((resource) => resource.operations);
  const ids = new Map<string, Operation[]>();
  const routes = new Map<string, Operation[]>();
  for (const op of operations) {
    addOperationRef(ids, op.id, op);
    addOperationRef(routes, operationRouteRef(op), op);
  }
  const canonical = new Map<Operation, string>();
  const byRef = new Map<string, Operation[]>();
  const usedCanonical = new Set<string>();
  for (const op of operations) {
    const route = operationRouteRef(op);
    const idConflicts = (ids.get(op.id)?.length ?? 0) > 1 || (routes.get(op.id) ?? []).some((item) => item !== op);
    const routeConflicts =
      (routes.get(route)?.length ?? 0) > 1 || (ids.get(route) ?? []).some((item) => item !== op);
    let ref = !idConflicts ? op.id : !routeConflicts ? route : `route:${route}`;
    while (
      usedCanonical.has(ref) ||
      (ids.get(ref) ?? []).some((item) => item !== op) ||
      (routes.get(ref) ?? []).some((item) => item !== op)
    ) {
      ref = `route:${ref}`;
    }
    canonical.set(op, ref);
    usedCanonical.add(ref);
    addOperationRef(byRef, op.id, op);
    addOperationRef(byRef, route, op);
    addOperationRef(byRef, ref, op);
  }
  const index = { operations, canonical, byRef };
  OPERATION_INDEX.set(api, index);
  return index;
}

export function operationsOf(api: ApiIR): Operation[] {
  return operationIndex(api).operations;
}

export function operationRef(api: ApiIR, op: Operation): string {
  return operationIndex(api).canonical.get(op) ?? operationRouteRef(op);
}

export function operationForRef(api: ApiIR, ref: string): Operation {
  const matches = operationIndex(api).byRef.get(ref) ?? [];
  if (matches.length === 1) return matches[0]!;
  if (matches.length > 1) throw new Error(`ambiguous operation ${ref}; use the canonical operation reference`);
  throw new Error(`unknown operation ${ref}`);
}

export function operationMatchesRef(api: ApiIR, op: Operation, ref: string): boolean {
  try {
    return operationForRef(api, ref) === op;
  } catch {
    return false;
  }
}

export function pathParamNames(op: Operation): string[] {
  return [...op.path.matchAll(/\{([^}]+)\}/g)].map((match) => match[1]!).filter(Boolean);
}

export function identityPathParam(op: Operation): string | undefined {
  return pathParamNames(op).at(-1);
}

export function schemaNullable(schema: Schema): boolean {
  return schema.kind !== "any" && schema.kind !== "ref" && schema.nullable;
}
