export type HttpMethod = "get" | "post" | "put" | "patch" | "delete";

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

export interface ApiIR {
  name: string;
  version: string;
  baseUrl: string;
  description?: string;
  auth: AuthKind;
  authScheme?: AuthScheme;
  resources: Resource[];
  schemas: Record<string, Schema>;
  source: {
    openapi: string;
    pathCount: number;
    operationCount: number;
  };
}

export function schemaNullable(schema: Schema): boolean {
  return schema.kind !== "any" && schema.kind !== "ref" && schema.nullable;
}
