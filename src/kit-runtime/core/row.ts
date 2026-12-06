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

export const KIT_TABLE_FORMAT = "lockstep.kit-table/2" as const;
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
  /** One entry per root group file. A file's rows are in the order of its entry's `operations`. */
  files: Array<{ file: string; operations: OpKey[]; cliPaths: string[][]; tools: string[] }>;
  /** The file of the types more than one root group reaches, when there are any. */
  shared?: string;
  /** The key list of every object in the packed files: a packed object names its list by position here. */
  keys: string[][];
}

/**
 * The values of a packed file. Every row and every type is one token (see PACK_DIGITS) that decodes to the value
 * JSON.parse would give for the row; `strings` and `values` are what a token's references point at.
 */
export interface TablePackedFile {
  /** Every string the file's tokens use, sorted, front coded (PACK_PREFIX_BASE). */
  strings: string[];
  /** The numbers the tokens use, and each object or array they use more than once, as its own token. */
  values: Array<string | number>;
}
/** One operation of a group file as plain JSON, for readers that do not decode rows: a copy of three row fields. */
export interface TableOperationView { key: OpKey; mcp: { tool: string }; inputs: Array<Pick<InputRow, "in" | "wire" | "arg">> }
/** agent/table/<root>.json: one root group's operations and the types only they reach. */
export interface TableGroupFile extends TablePackedFile {
  format: typeof KIT_TABLE_FORMAT;
  /** The plain copy. The loader reads `rows`. */
  operations: TableOperationView[];
  /** One token per operation, in the order of the file's index entry. */
  rows: string[];
  types: string[];
}
/** agent/table/shared.json. */
export interface TableSharedFile extends TablePackedFile {
  format: typeof KIT_TABLE_FORMAT;
  types: string[];
}

export const TABLE_INDEX_FILE = "index.json";

/**
 * A token is a run of PACK_DIGITS, which JSON writes without escapes. A number in a token is written high digits
 * first, five bits per digit; a digit of 32 or more says another digit follows. A token starts with a code:
 * PACK_NULL, PACK_FALSE or PACK_TRUE alone; PACK_OBJECT, the position of its key list in index.json `keys`, then one
 * token per key; PACK_ARRAY, the length, then one token per item; or PACK_REF plus a position in `strings` or, past
 * the strings, in `values` (a number, or a token read in place).
 */
export const PACK_DIGITS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
export const PACK_NULL = 0;
export const PACK_FALSE = 1;
export const PACK_TRUE = 2;
export const PACK_OBJECT = 3;
export const PACK_ARRAY = 4;
export const PACK_REF = 5;
/** Front coding: the first character's code minus this is how many characters a string keeps of the one before. */
export const PACK_PREFIX_BASE = 35;
/** The most characters a string keeps, so the first character stays printable ASCII ("~" at most). */
export const PACK_PREFIX_MAX = 126 - PACK_PREFIX_BASE;

const DIGIT_OF = new Int8Array(128).fill(-1);
for (let at = 0; at < PACK_DIGITS.length; at += 1) DIGIT_OF[PACK_DIGITS.charCodeAt(at)] = at;
/** Eight digits hold 40 bits: more than any position or length in a file, and exact in a double. */
const MAX_DIGITS = 8;

/** The strings of a packed file, back from front coding. */
export function unpackStrings(entries: readonly unknown[], file: string): string[] {
  const out: string[] = [];
  let previous = "";
  for (const entry of entries) {
    if (typeof entry !== "string" || !entry.length) throw new Error(`${file}: a packed string is empty or not a string`);
    const kept = entry.charCodeAt(0) - PACK_PREFIX_BASE;
    if (kept < 0 || kept > previous.length) throw new Error(`${file}: a packed string keeps ${kept} characters of one ${previous.length} long`);
    previous = previous.slice(0, kept) + entry.slice(1);
    out.push(previous);
  }
  return out;
}

/** Reads the tokens of one packed file. Every read builds new objects and arrays, as JSON.parse does. */
export class Unpacker {
  private readonly keys: readonly (readonly string[])[];
  private readonly strings: readonly string[];
  private readonly values: readonly unknown[];
  private readonly file: string;
  /** The values being read now: a value that contains itself is an error, not a stack overflow. */
  private readonly open: Uint8Array;
  /** Per key list, an object with those keys, parsed from JSON: see objectOf(). */
  private readonly templates: Array<Record<string, unknown> | undefined> = [];
  private text = "";
  private at = 0;

  constructor(keys: readonly (readonly string[])[], packed: { strings: readonly unknown[]; values: readonly unknown[] }, file: string) {
    this.keys = keys;
    this.strings = unpackStrings(packed.strings, file);
    this.values = packed.values;
    this.file = file;
    this.open = new Uint8Array(packed.values.length);
  }

  /** The value of a token. */
  read(token: string): unknown {
    const { text, at } = this;
    this.text = token;
    this.at = 0;
    try {
      const value = this.value();
      if (this.at !== token.length) throw this.error("a token goes on past its value");
      return value;
    } finally {
      this.text = text;
      this.at = at;
    }
  }

  /** The `id` of an object token whose first key is `id`, read without the rest of the object; else undefined. */
  idOf(token: string): string | undefined {
    const { text, at } = this;
    this.text = token;
    this.at = 0;
    try {
      if (this.number() !== PACK_OBJECT || this.keyList()[0] !== "id") return undefined;
      const id = this.value();
      return typeof id === "string" ? id : undefined;
    } finally {
      this.text = text;
      this.at = at;
    }
  }

  private number(): number {
    let n = 0;
    for (let digits = 1; ; digits += 1) {
      const code = this.text.charCodeAt(this.at);
      this.at += 1;
      const digit = code < 128 ? DIGIT_OF[code]! : -1;
      if (digit < 0) throw this.error(Number.isNaN(code) ? "a token ends inside a number" : "a token has a character that is not a digit");
      n = n * 32 + (digit & 31);
      if (digit < 32) return n;
      if (digits === MAX_DIGITS) throw this.error("a number in a token is too long");
    }
  }

  private keyList(): readonly string[] {
    return this.keyListAt(this.number());
  }

  private keyListAt(position: number): readonly string[] {
    const keys = this.keys[position];
    if (!keys) throw this.error("an object names a key list index.json does not have");
    return keys;
  }

  /**
   * A new object with the keys of a list, in order, each null: a copy of an object JSON.parse made once per list. A
   * copy keeps every property inside the object, as JSON.parse lays it out; an object grown one key at a time keeps
   * them in a second array, which costs memory on every row. JSON.parse also makes "__proto__" an own key.
   */
  private objectOf(position: number, keys: readonly string[]): Record<string, unknown> {
    let template = this.templates[position];
    if (!template) {
      template = JSON.parse(`{${keys.map((key) => `${JSON.stringify(key)}:null`).join(",")}}`) as Record<string, unknown>;
      this.templates[position] = template;
    }
    return { ...template };
  }

  private value(): unknown {
    const code = this.number();
    if (code >= PACK_REF) return this.ref(code - PACK_REF);
    if (code === PACK_NULL) return null;
    if (code === PACK_FALSE) return false;
    if (code === PACK_TRUE) return true;
    if (code === PACK_OBJECT) {
      const position = this.number();
      const keys = this.keyListAt(position);
      // Every key is already an own property, "__proto__" too, so each assignment sets a value and adds no key.
      const out = this.objectOf(position, keys);
      for (const key of keys) out[key] = this.value();
      return out;
    }
    const length = this.number();
    // Every item takes at least one character.
    if (length > this.text.length - this.at) throw this.error("an array is longer than its token");
    const out: unknown[] = [];
    for (let n = 0; n < length; n += 1) out.push(this.value());
    return out;
  }

  private ref(position: number): unknown {
    if (position < this.strings.length) return this.strings[position];
    const slot = position - this.strings.length;
    if (slot >= this.values.length) throw this.error("a reference points past the file's values");
    const value = this.values[slot];
    if (typeof value === "number") return value;
    if (typeof value !== "string") throw this.error("a packed value is neither a number nor a token");
    if (this.open[slot]) throw this.error("a packed value contains itself");
    this.open[slot] = 1;
    try {
      return this.read(value);
    } finally {
      this.open[slot] = 0;
    }
  }

  private error(message: string): Error {
    return new Error(`${this.file}: ${message}`);
  }
}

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

function parseTableFile<T extends { format?: unknown }>(text: string, file: string): T {
  const value = JSON.parse(text) as T;
  if (value?.format !== KIT_TABLE_FORMAT) throw new Error(`${file}: not a ${KIT_TABLE_FORMAT} file (format ${JSON.stringify(value?.format)})`);
  return value;
}

function parseIndex(text: string): TableIndexFile {
  const index = parseTableFile<TableIndexFile>(text, TABLE_INDEX_FILE);
  const strings = (list: unknown): boolean => Array.isArray(list) && list.every((item) => typeof item === "string");
  if (!Array.isArray(index.keys) || !index.keys.every(strings)) throw new Error(`${TABLE_INDEX_FILE}: keys is not a list of key lists`);
  return index;
}

const isTokenList = (value: unknown): value is string[] => Array.isArray(value) && value.every((item) => typeof item === "string");

/** One packed file, read: its rows and types decode the first time they are asked for, then stay. */
class PackedFile {
  private readonly file: string;
  private readonly unpack: Unpacker;
  private readonly rowTokens: string[];
  private readonly rowKeys: readonly OpKey[];
  private readonly rows: Array<OperationRow | undefined> = [];
  private readonly typeTokens: string[];
  private readonly types: Array<TypeRow | undefined> = [];
  private typeAt: Map<TypeKey, number> | undefined;

  /** `rowKeys`: the index's operation keys of the file, in row order (none for shared.json). */
  constructor(file: string, text: string, keys: readonly (readonly string[])[], rowKeys: readonly OpKey[]) {
    const data = parseTableFile<Partial<TableGroupFile>>(text, file);
    const rows = data.rows ?? [];
    if (!isTokenList(rows) || !isTokenList(data.types) || !Array.isArray(data.strings) || !Array.isArray(data.values)) {
      throw new Error(`${file}: not a packed table file (rows, types, strings and values)`);
    }
    if (rows.length !== rowKeys.length) throw new Error(`${file}: ${rows.length} rows, the index lists ${rowKeys.length} operations`);
    this.file = file;
    this.unpack = new Unpacker(keys, { strings: data.strings, values: data.values }, file);
    this.rowTokens = rows;
    this.rowKeys = rowKeys;
    this.typeTokens = data.types;
  }

  row(at: number): OperationRow {
    let row = this.rows[at];
    if (!row) {
      row = this.unpack.read(this.rowTokens[at]!) as OperationRow;
      if (row?.key !== this.rowKeys[at]) throw new Error(`${this.file}: row ${at} is ${JSON.stringify(row?.key)}, the index says ${this.rowKeys[at]}`);
      this.rows[at] = row;
      // The row stays decoded: its token is not needed again.
      this.rowTokens[at] = "";
    }
    return row;
  }

  type(id: TypeKey): TypeRow | undefined {
    if (!this.typeAt) {
      this.typeAt = new Map();
      for (let at = 0; at < this.typeTokens.length; at += 1) {
        const key = this.types[at]?.id ?? this.unpack.idOf(this.typeTokens[at]!) ?? this.typeRow(at).id;
        if (!this.typeAt.has(key)) this.typeAt.set(key, at);
      }
    }
    const at = this.typeAt.get(id);
    return at === undefined ? undefined : this.typeRow(at);
  }

  allTypes(): TypeRow[] {
    return this.typeTokens.map((_, at) => this.typeRow(at));
  }

  private typeRow(at: number): TypeRow {
    let row = this.types[at];
    if (!row) {
      row = this.unpack.read(this.typeTokens[at]!) as TypeRow;
      this.types[at] = row;
      this.typeTokens[at] = "";
    }
    return row;
  }
}

/**
 * The whole table back from its files, at once: for tools and tests that edit or compare a kit's table. `read`
 * returns the text of a file of agent/table by its name. A kit at run time uses tableFromFiles, which reads lazily.
 */
export function readKitTable(read: (file: string) => string): KitTable {
  const index = parseIndex(read(TABLE_INDEX_FILE));
  const byKey = new Map<OpKey, OperationRow>();
  const types: TypeRow[] = [];
  for (const entry of index.files) {
    const file = new PackedFile(entry.file, read(entry.file), index.keys, entry.operations);
    entry.operations.forEach((key, at) => {
      if (!byKey.has(key)) byKey.set(key, file.row(at));
    });
    types.push(...file.allTypes());
  }
  if (index.shared) types.push(...new PackedFile(index.shared, read(index.shared), index.keys, []).allTypes());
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
 * operations or types is asked for, shared.json the first time a type is not in a loaded group file. A row or a
 * type decodes the first time it is asked for.
 */
export function tableFromFiles(dir: string): TableSource {
  const read = (file: string): string => readFileSync(join(dir, file), "utf8");
  const index = parseIndex(read(TABLE_INDEX_FILE));
  /** Where an operation is: its file's position in index.files, and its row's position in that file. */
  type Place = readonly [file: number, at: number];
  const placeOfKey = new Map<OpKey, Place>();
  const placeOfCli = new Map<string, Place>();
  const placeOfTool = new Map<string, Place>();
  index.files.forEach((entry, file) => {
    entry.operations.forEach((key, at) => placeOfKey.set(key, [file, at]));
    entry.cliPaths.forEach((path, at) => {
      if (path.length && !placeOfCli.has(cliKey(path))) placeOfCli.set(cliKey(path), [file, at]);
    });
    entry.tools.forEach((tool, at) => {
      if (tool && !placeOfTool.has(tool)) placeOfTool.set(tool, [file, at]);
    });
  });
  /** Files read so far, in the order they were read. */
  const loaded = new Map<number, PackedFile>();
  const load = (file: number): PackedFile => {
    let packed = loaded.get(file);
    if (!packed) {
      const entry = index.files[file]!;
      packed = new PackedFile(entry.file, read(entry.file), index.keys, entry.operations);
      loaded.set(file, packed);
    }
    return packed;
  };
  let shared: PackedFile | undefined;
  const sharedTypes = (id: TypeKey): TypeRow | undefined => {
    if (!index.shared) return undefined;
    shared ??= new PackedFile(index.shared, read(index.shared), index.keys, []);
    return shared.type(id);
  };
  /** The row at a place, checked against what the index says sits there. */
  const rowAt = (place: Place | undefined, check?: (row: OperationRow) => boolean): Promise<OperationRow | undefined> => {
    try {
      if (!place) return Promise.resolve(undefined);
      const row = load(place[0]).row(place[1]);
      if (check && !check(row)) throw new Error(`${index.files[place[0]]!.file}: row ${place[1]} (${row.key}) does not match ${TABLE_INDEX_FILE}`);
      return Promise.resolve(row);
    } catch (error) {
      return Promise.reject(error);
    }
  };
  return {
    identity: index.identity,
    context: index.context,
    groups: index.groups,
    operation: (key) => rowAt(placeOfKey.get(key)),
    byCliPath: (path) => rowAt(placeOfCli.get(cliKey(path)), (row) => cliKey(row.cli.path) === cliKey(path)),
    byTool: (name) => rowAt(placeOfTool.get(name), (row) => row.mcp.tool === name),
    type: (id) => {
      try {
        for (const packed of loaded.values()) {
          const found = packed.type(id);
          if (found) return Promise.resolve(found);
        }
        const fromShared = sharedTypes(id);
        if (fromShared) return Promise.resolve(fromShared);
        // A type only one group reaches lives in that group's file: read the groups not read yet, in index order.
        for (let file = 0; file < index.files.length; file += 1) {
          if (loaded.has(file)) continue;
          const found = load(file).type(id);
          if (found) return Promise.resolve(found);
        }
        return Promise.reject(new Error(`kit table: no type ${id}`));
      } catch (error) {
        return Promise.reject(error);
      }
    },
    all: async function* () {
      for (const key of index.order) {
        const place = placeOfKey.get(key);
        if (place) yield load(place[0]).row(place[1]);
      }
    },
  };
}
