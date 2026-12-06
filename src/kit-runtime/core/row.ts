/**
 * The kit table (design-pr7 4.1): the JSON a kit ships so its CLI and MCP server can run every operation
 * without the graph. It is the serialized form of the ClientModel for one kit, not a second model: every
 * field is copied from a ClientModel field or is a projection of a graph type (src/kit-table/build.ts is the
 * only builder, and test/kit-table.test.ts checks it field by field).
 *
 * This file runs inside the customer's process. It imports Node built-ins only, never the rest of src
 * (tsconfig.kit-runtime.json fails the build on such an import).
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

export const KIT_TABLE_FORMAT = "lockstep.kit-table/1" as const;
/** An OperationKey as text. The kit runtime cannot import src/match. */
export type OpKey = string;
/** A TypeId as text. */
export type TypeKey = string;
/** A WireField.id: "path:id", "query:per_page", "body:amount", "body". */
export type FieldId = string;
/** An ExampleId (src/examples/types.ts). */
export type ExampleRef = string;
/** A ValuePath. */
export type PathRow = ReadonlyArray<string | number>;

export type ScalarRow =
  | { k: "string"; format?: string; minLength?: number; maxLength?: number; pattern?: string }
  | { k: "integer"; format?: "int32" | "int64" | "unix-time"; min?: number; max?: number; xmin?: number; xmax?: number; multipleOf?: number }
  /** `format` as the spec wrote it: float, double, decimal, and others some specs write on a number. */
  | { k: "number"; format?: string; min?: number; max?: number; xmin?: number; xmax?: number; multipleOf?: number }
  | { k: "boolean" }
  | { k: "literal"; value: string | number | boolean }
  | { k: "binary"; media?: string }
  | { k: "null" }
  | { k: "unknown" };
export type UseRow =
  | { ref: TypeKey; nullable?: true }
  | { scalar: ScalarRow; nullable?: true; default?: unknown };
export interface FieldShapeRow {
  wire: string;
  type: UseRow;
  required?: true;
  access?: "readOnly" | "writeOnly";
  doc?: string;
  deprecated?: true;
  default?: unknown;
}
/** A discriminator: the tag property and the type each tag value names. */
export interface TagRow { property: string; mapping: Record<string, TypeKey> }
export type ShapeRow =
  | {
    k: "object";
    fields: FieldShapeRow[];
    extra: "closed" | "open" | { values: UseRow };
    requiredOneOf?: string[][];
    /** Required names with no property beside them: keys that must be present with any value. */
    requiredUndeclared?: string[];
    discriminator?: TagRow;
  }
  | { k: "map"; values: UseRow; keyPattern?: string; keyEnum?: string[] }
  | { k: "array"; items: UseRow; minItems?: number; maxItems?: number; uniqueItems?: true }
  | { k: "tuple"; prefix: UseRow[]; rest?: UseRow }
  | { k: "enum"; base: "string" | "integer" | "number"; values: Array<string | number>; open?: true; deprecated?: Array<string | number>; format?: string }
  | { k: "union"; variants: UseRow[]; mode: "oneOf" | "anyOf" | "typeArray"; discriminator?: TagRow }
  | { k: "scalar"; scalar: ScalarRow }
  | { k: "alias"; target: UseRow };
export interface TypeRow { id: TypeKey; name: string; shape: ShapeRow; nullable?: true; doc?: string; recursive?: true }

export interface InputRow {
  id: FieldId;
  in: "path" | "query" | "header" | "cookie" | "body";
  wire: string;
  type: UseRow;
  required: boolean;
  style?: { style: string; explode: boolean };
  role?: "identity" | "page-size" | "cursor" | "page" | "offset" | "idempotency-key";
  default?: unknown;
  doc?: string;
  deprecated?: string;
  /** Body fields only: where the value sits inside the body. */
  bodyPath?: string[];
  /** CLI: "--per-page". Absent when the field is a positional or the CLI takes it inside the body. */
  flag?: string;
  /** CLI: index among the positionals of the command. */
  position?: number;
  /** MCP: the property name in the tool's arguments. */
  arg: string;
  /** Name of the ContextParam that can fill this field, when there is one. */
  context?: string;
}

export type SafetyClass = "read" | "write" | "destructive" | "money";
export type ConfirmLevel = "none" | "yes" | "typed";
export type ResponseKind = "json" | "empty" | "bytes" | "text" | "sse" | "jsonOrSse";
export type PageKind = "cursor" | "afterId" | "page" | "offset" | "linkHeader" | "nextUrl";

/**
 * The operation descriptor of the PR 6 runtime (src/emit/descriptor.ts OperationDescriptorData) as plain JSON.
 * Declared here structurally because this file cannot import src/emit; test/kit-table.test.ts asserts the two
 * types agree. The generic bridge (core/ts-bridge.ts) hands it to the kit client's call(), list() and stream().
 */
export interface SdkDescriptorRow {
  id: string;
  key: string;
  method: "get" | "post" | "put" | "patch" | "delete" | "query";
  path: string;
  fields: ReadonlyArray<{ wire: string; in: "path" | "query" | "header" | "cookie"; style?: string; explode?: boolean }>;
  body?: { encoding: "json" | "form" | "multipart" | "bytes" | "text"; contentType: string; files?: readonly string[] };
  response: { kind: "json" | "empty" | "bytes" | "text" | "sse" } | { kind: "jsonOrSse"; flag: { in: "body" | "query"; name: string } };
  accept?: string;
  page?: { step: Readonly<Record<string, unknown>> & { kind: PageKind }; items: PathRow; limit?: { in: "query" | "body" | "header"; name: string } };
  retry: "safe" | "idempotent" | "with-key" | "never";
  idempotency?: { header: string; mint: boolean };
  auth?: ReadonlyArray<readonly string[]> | "none";
  dispatch?: { query?: Readonly<Record<string, string>>; headers?: Readonly<Record<string, string>> };
  errorStatuses?: ReadonlyArray<number | string>;
  deprecated?: string | true;
  renamedFrom?: readonly string[];
  graphql?: { document: string; field: string };
  logicalError?: string;
}

export interface OperationRow {
  key: OpKey;
  operationId?: string;
  method: string;
  path: string;
  kind: "list" | "get" | "create" | "update" | "delete" | "action";
  /**
   * How the kit's TypeScript client reaches it. `descriptor` is what the generic bridge passes to the client's
   * call(); `path` and `pager` are the method chain, absent when the TypeScript SDK emits no method for it.
   */
  sdk: { path?: string[]; pager?: string[]; descriptor: SdkDescriptorRow };
  inputs: InputRow[];
  dispatch?: { query?: Record<string, string>; headers?: Record<string, string> };
  body?: { encoding: "json" | "form" | "multipart" | "bytes" | "text"; required: boolean; type: UseRow; mode: "fields" | "value" };
  response: {
    kind: ResponseKind;
    type?: UseRow;
    /** sse and jsonOrSse: the event type, when declared. */
    event?: UseRow;
    /** bytes: the media type. */
    media?: string;
    /** jsonOrSse: the field that asks for the stream. */
    flag?: { in: "body" | "query"; name: string };
    itemsPath?: PathRow;
    item?: UseRow;
    status?: number;
  };
  page?: { kind: PageKind; limit?: FieldId; maxPageSize?: number };
  safety: { class: SafetyClass; reason: string; confirm: ConfirmLevel };
  retry: { class: "safe" | "idempotent" | "with-key" | "never"; statuses: number[]; respectRetryAfter: boolean };
  idempotency: { header?: string; field?: FieldId; mint: "never" | "when-declared" };
  /** OR of AND, from the graph's requirements. */
  auth: { required: boolean; scopes?: string[][] };
  errors: Array<{ status: number | string; code?: PathRow; message?: PathRow; param?: PathRow }>;
  cli: { path: string[]; aliases?: string[][]; hidden?: true; columns?: string[] };
  /**
   * `toolset` is the top resource (contract.resource[0]). `resource` is the operation's own resource as the docs and
   * the surface manifest name it (manifest docs.resource), present only when it is not the toolset: a nested
   * resource such as certificatesActions under the toolset certificates.
   */
  mcp: { tool: string; title: string; toolset: string; resource?: string; aliases?: string[] };
  docs: { anchor: string; page: string[] };
  prose: { summary?: string; description?: string; returns?: string };
  deprecated?: { message?: string };
  links?: { list?: OpKey; get?: OpKey; parent?: OpKey; feeds?: Array<{ input: FieldId; from: OpKey; itemPath: PathRow }> };
  examples: ExampleRef[];
}

export interface ContextRow { name: string; flag: string; env: string; type: ScalarRow; doc?: string }
export interface IdentityRow {
  product: string;
  slug: string;
  version: string;
  apiVersion: string;
  baseUrl: string;
  envPrefix: string;
  credentialEnv: string;
  extraCredentialEnv: Record<string, string>;
  baseUrlEnv: string;
  cliEnv: { profile: string; configDir: string; debug: string };
  bins: { cli: string; mcp: string };
  userAgent: { cli: string; mcp: string };
  auth: { fallback?: { placement: "bearer" | { header: string }; env: string } };
  servers: Array<{ url: string; name?: string; production?: true }>;
}
export interface GroupRow { path: string[]; summary?: string; children: string[]; operations: OpKey[]; hidden?: true }

export interface KitTable {
  format: typeof KIT_TABLE_FORMAT;
  /** The graph digest. */
  graph: string;
  identity: IdentityRow;
  context: ContextRow[];
  /** [0] is the root. */
  groups: GroupRow[];
  /** Graph order. */
  operations: OperationRow[];
  /** Only types some operation reaches, each once. */
  types: TypeRow[];
  goldenPath: OpKey[];
}

/* ------------------------------------------------------------------------
 * Output-contract evidence (design-pr7 4.7): whether an operation's answers were seen to match the documented
 * type, from spec examples, a replay or a live target. Read from a kit's .lockstep/contracts.json at generation;
 * the MCP front advertises the typed part of a result only when an operation's contract is verified. Declared
 * here, beside the table, so the generator and the kit runtime share one definition.
 * --------------------------------------------------------------------- */

export type ContractStatus = "verified" | "unverified" | "contradicted";
export interface ContractEvidence { source: "spec-example" | "replay" | "live"; cases: number; violations: number; /** A digest. */ spec: string }
export interface OutputContract { status: ContractStatus; evidence: ContractEvidence[] }
export interface ContractEvidenceFile { schema: "lockstep.contracts/1"; graph: string; operations: Record<OpKey, OutputContract> }

/* ------------------------------------------------------------------------
 * The table as files (agent/table/**), written by src/kit-table/write.ts.
 * --------------------------------------------------------------------- */

/** agent/table/index.json: everything but the operations and the types, and where each root group's file is. */
export interface TableIndexFile {
  format: typeof KIT_TABLE_FORMAT;
  graph: string;
  identity: IdentityRow;
  context: ContextRow[];
  groups: GroupRow[];
  goldenPath: OpKey[];
  /** Every operation key in graph order, so all() keeps the table's order across files. */
  order: OpKey[];
  /** One entry per root group file. */
  files: Array<{ file: string; operations: OpKey[]; cliPaths: string[][]; tools: string[] }>;
  /** The file of the types more than one root group reaches, when there are any. */
  shared?: string;
}
/** agent/table/<root>.json: one root group's operations and the types only they reach. */
export interface TableGroupFile { format: typeof KIT_TABLE_FORMAT; operations: OperationRow[]; types: TypeRow[] }
/** agent/table/shared.json. */
export interface TableSharedFile { format: typeof KIT_TABLE_FORMAT; types: TypeRow[] }

export const TABLE_INDEX_FILE = "index.json";

/** Lazy access for large kits: the root holds identity, context and groups; operations and types load per root group. */
export interface TableSource {
  readonly identity: IdentityRow;
  readonly context: ContextRow[];
  readonly groups: GroupRow[];
  operation(key: OpKey): Promise<OperationRow | undefined>;
  byCliPath(path: readonly string[]): Promise<OperationRow | undefined>;
  byTool(name: string): Promise<OperationRow | undefined>;
  type(id: TypeKey): Promise<TypeRow>;
  all(): AsyncIterable<OperationRow>;
}

function cliKey(path: readonly string[]): string {
  return path.join("\u0000");
}

function checkFormat(value: { format?: unknown }, file: string): void {
  if (value.format !== KIT_TABLE_FORMAT) throw new Error(`${file}: not a ${KIT_TABLE_FORMAT} file (format ${JSON.stringify(value.format)})`);
}

/**
 * The whole table back from its files, at once: for tools and tests that edit or compare a kit's table. `read`
 * returns the text of a file of agent/table by its name. A kit at run time uses tableFromFiles, which reads lazily.
 */
export function readKitTable(read: (file: string) => string): KitTable {
  const parse = <T extends { format?: unknown }>(file: string): T => {
    const value = JSON.parse(read(file)) as T;
    checkFormat(value, file);
    return value;
  };
  const index = parse<TableIndexFile>(TABLE_INDEX_FILE);
  const byKey = new Map<OpKey, OperationRow>();
  const types: TypeRow[] = [];
  for (const entry of index.files) {
    const group = parse<TableGroupFile>(entry.file);
    for (const row of group.operations) if (!byKey.has(row.key)) byKey.set(row.key, row);
    types.push(...group.types);
  }
  if (index.shared) types.push(...parse<TableSharedFile>(index.shared).types);
  return {
    format: index.format,
    graph: index.graph,
    identity: index.identity,
    context: index.context,
    groups: index.groups,
    operations: index.order.flatMap((key) => byKey.get(key) ?? []),
    types,
    goldenPath: index.goldenPath,
  };
}

/** The table in memory: every lookup is a map read. */
export function tableFromMemory(table: KitTable): TableSource {
  const byKey = new Map(table.operations.map((row) => [row.key, row] as const));
  const byCli = new Map<string, OperationRow>();
  const byToolName = new Map<string, OperationRow>();
  for (const row of table.operations) {
    if (row.cli.path.length && !byCli.has(cliKey(row.cli.path))) byCli.set(cliKey(row.cli.path), row);
    if (row.mcp.tool && !byToolName.has(row.mcp.tool)) byToolName.set(row.mcp.tool, row);
  }
  const types = new Map(table.types.map((row) => [row.id, row] as const));
  return {
    identity: table.identity,
    context: table.context,
    groups: table.groups,
    operation: (key) => Promise.resolve(byKey.get(key)),
    byCliPath: (path) => Promise.resolve(byCli.get(cliKey(path))),
    byTool: (name) => Promise.resolve(byToolName.get(name)),
    type: (id) => {
      const found = types.get(id);
      return found ? Promise.resolve(found) : Promise.reject(new Error(`kit table: no type ${id}`));
    },
    all: async function* () {
      yield* table.operations;
    },
  };
}

/**
 * The table from agent/table/ in a kit: index.json is read now, a root group's file the first time one of its
 * operations or types is asked for, shared.json the first time a type is not in a loaded group file.
 */
export function tableFromFiles(dir: string): TableSource {
  const read = <T extends { format?: unknown }>(file: string): T => {
    const value = JSON.parse(readFileSync(join(dir, file), "utf8")) as T;
    checkFormat(value, file);
    return value;
  };
  const index = read<TableIndexFile>(TABLE_INDEX_FILE);
  const fileOfKey = new Map<OpKey, string>();
  const fileOfCli = new Map<string, string>();
  const fileOfTool = new Map<string, string>();
  for (const entry of index.files) {
    for (const key of entry.operations) fileOfKey.set(key, entry.file);
    for (const path of entry.cliPaths) if (path.length && !fileOfCli.has(cliKey(path))) fileOfCli.set(cliKey(path), entry.file);
    for (const tool of entry.tools) if (tool && !fileOfTool.has(tool)) fileOfTool.set(tool, entry.file);
  }
  interface LoadedGroup { operations: Map<OpKey, OperationRow>; byCli: Map<string, OperationRow>; byTool: Map<string, OperationRow>; types: Map<TypeKey, TypeRow> }
  const loaded = new Map<string, LoadedGroup>();
  const load = (file: string): LoadedGroup => {
    let group = loaded.get(file);
    if (!group) {
      const data = read<TableGroupFile>(file);
      group = { operations: new Map(), byCli: new Map(), byTool: new Map(), types: new Map(data.types.map((row) => [row.id, row] as const)) };
      for (const row of data.operations) {
        group.operations.set(row.key, row);
        if (row.cli.path.length && !group.byCli.has(cliKey(row.cli.path))) group.byCli.set(cliKey(row.cli.path), row);
        if (row.mcp.tool && !group.byTool.has(row.mcp.tool)) group.byTool.set(row.mcp.tool, row);
      }
      loaded.set(file, group);
    }
    return group;
  };
  let shared: Map<TypeKey, TypeRow> | undefined;
  const sharedTypes = (): Map<TypeKey, TypeRow> => {
    if (!shared) shared = index.shared ? new Map(read<TableSharedFile>(index.shared).types.map((row) => [row.id, row] as const)) : new Map();
    return shared;
  };
  const byFile = (file: string | undefined, pick: (group: LoadedGroup) => OperationRow | undefined): Promise<OperationRow | undefined> => {
    try {
      return Promise.resolve(file ? pick(load(file)) : undefined);
    } catch (error) {
      return Promise.reject(error);
    }
  };
  return {
    identity: index.identity,
    context: index.context,
    groups: index.groups,
    operation: (key) => byFile(fileOfKey.get(key), (group) => group.operations.get(key)),
    byCliPath: (path) => byFile(fileOfCli.get(cliKey(path)), (group) => group.byCli.get(cliKey(path))),
    byTool: (name) => byFile(fileOfTool.get(name), (group) => group.byTool.get(name)),
    type: (id) => {
      try {
        for (const group of loaded.values()) {
          const found = group.types.get(id);
          if (found) return Promise.resolve(found);
        }
        const fromShared = sharedTypes().get(id);
        if (fromShared) return Promise.resolve(fromShared);
        // A type only one group reaches lives in that group's file: load the groups not read yet, in index order.
        for (const entry of index.files) {
          if (loaded.has(entry.file)) continue;
          const found = load(entry.file).types.get(id);
          if (found) return Promise.resolve(found);
        }
        return Promise.reject(new Error(`kit table: no type ${id}`));
      } catch (error) {
        return Promise.reject(error);
      }
    },
    all: async function* () {
      for (const key of index.order) {
        const file = fileOfKey.get(key);
        const row = file ? load(file).operations.get(key) : undefined;
        if (row) yield row;
      }
    },
  };
}
