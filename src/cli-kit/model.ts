/**
 * The command table of a generated customer CLI.
 *
 * One table drives parsing, validation, help, the schema dump, completion,
 * and the CLI reference page. It is plain JSON so the generated program embeds
 * it verbatim and every surface reads the same rows.
 */
import type { TsBinding } from "../emit/ts/calls.js";
import type { ApiIR, AuthKind, BodyEncoding, Operation, OperationKind, Param, Schema } from "../ir.js";
import { IDEMPOTENCY_HEADER } from "../ir.js";
import { asObject, resolveSchema, scalarKind } from "../schema.js";
import { CLI_BUILTINS, CLI_GLOBAL_FLAGS } from "../client/targets/registry.js";

/** How a flag value is read from argv. `json` takes one JSON document. */
export type CliValueType = "string" | "integer" | "number" | "boolean" | "json";

export type CliOptionIn = "path" | "query" | "header" | "cookie" | "body";

export interface CliOption {
  /** Flag name without dashes, kebab-case: `customer-id`. */
  flag: string;
  /** The wire name the value is sent under. */
  wire: string;
  in: CliOptionIn;
  type: CliValueType;
  /** Repeatable flag; every value is one array element of `type`. */
  array?: boolean;
  enum?: string[];
  required?: boolean;
  /** The literal `null` is accepted and sent as JSON null. Body fields only. */
  nullable?: boolean;
  default?: string | number | boolean;
  description?: string;
  /** Body fields only: where the value lands inside the request body. */
  bodyPath?: string[];
  /** Path params: also accepted as positional arguments, in the order the path template names them. */
  positional?: boolean;
}

export interface CliBody {
  required: boolean;
  encoding: BodyEncoding;
  /** True when per-field flags exist; `--data` is always available. */
  fields: boolean;
  /** A multipart body with a binary part. The CLI refuses it and points at the SDK. */
  binary?: boolean;
  /** Top-level required body fields, by wire name. */
  requiredFields: string[];
}

export interface CliCommand {
  /** `<resource> <name>`, the dispatch key. */
  key: string;
  resource: string;
  name: string;
  /** Earlier spellings that still dispatch (the SDK method name, for one). Hidden from help. */
  aliases: string[];
  summary: string;
  description?: string;
  method: string;
  path: string;
  kind: OperationKind;
  options: CliOption[];
  body?: CliBody;
  /** Present when the SDK has a pager for this list: `--limit` and `--all` walk it. */
  pager?: { limitWire?: string; cursorWire?: string; cursorPath?: string };
  /** Response shape the human view expects. */
  output: "list" | "object" | "stream" | "empty";
  /** Dot path to the rows inside a list response. Absent means the response is the array. */
  rowsPath?: string;
  /** Default table columns, picked from the response schema. */
  columns?: string[];
  destructive: boolean;
  deprecated: boolean;
  /** Writes that may be replayed by the server when the caller sends `--idempotency-key`. */
  idempotent: boolean;
  /** Example argument lists, without the binary name. Each one parses against this table. */
  examples: string[];
  auth: boolean;
  /** Set on a deprecated alias row: the key of the command it runs. */
  aliasOf?: string;
}

export interface CliEnvNames {
  apiKey: string;
  baseUrl: string;
  profile: string;
  configDir: string;
  /** `1` turns on --verbose for every command, for a support paste. */
  debug: string;
}

export interface CliModel {
  bin: string;
  title: string;
  version: string;
  apiVersion: string;
  description?: string;
  baseUrl: string;
  auth: AuthKind;
  /** Header and query names that carry a credential, lowercase. Redacted on every output path. */
  secretNames: string[];
  env: CliEnvNames;
  /** `aliases`: the SDK's camelCase namespace when it differs from the kebab name; both run. */
  resources: Array<{ name: string; summary: string; aliases?: string[] }>;
  commands: CliCommand[];
}

/** What the generator knows about one operation that the IR alone does not say. */
export interface CliOperationInput {
  op: Operation;
  /** The semantic TypeScript namespace (`orders`, `memoryStores`). */
  resource: string;
  /** The semantic TypeScript method (`list`, `listItems`, `delete_`). */
  method: string;
  /** The command group and command the client model names (`orders`, `list-items`). */
  cli: { group: string; command: string };
  /** Deprecated spellings that still dispatch to this command: the flat names of a nested one (design-pr3 decision 4). */
  cliAliases?: ReadonlyArray<{ group: string; command: string }>;
  /** Singular noun for prose (`order`). */
  singular: string;
  /** Seed value per path param that the reference server knows. */
  seeds: Record<string, string | number | boolean>;
  /** A request body the reference server accepts, when one could be built. */
  exampleBody?: Record<string, unknown>;
  /** True when the SDK emits a pager for this list. */
  pageable: boolean;
  /** A multipart body with a binary part, which JSON input cannot carry. */
  binaryBody: boolean;
  /** The SDK client method the command calls, and how its pager is reached. Read by the emitter. */
  sdkMethod: string;
  pager?: { namespace: string; member: string };
  /** The SDK's live event iterator for an SSE operation. */
  stream?: { namespace: string; member: string };
  /**
   * The native TypeScript method (design-pr6): its binding, which runtime entry it is, and the dual-mode stream
   * flag. When present the emitter calls it, and a list is its own pager.
   */
  ts?: { binding: TsBinding; entry: "call" | "list" | "stream" | "callOrStream"; streamFlag?: string };
}

export interface CliModelInput {
  api: ApiIR;
  bin: string;
  version: string;
  /** The env names the CLI reads: the kit identity's credential and base URL names, and its CLI-only ones. */
  env: CliEnvNames;
  operations: CliOperationInput[];
}

/** Built-in command groups and the flags every command accepts: defined in the target registry. */
export { CLI_BUILTINS, CLI_GLOBAL_FLAGS };


export function kebab(raw: string): string {
  const out = raw
    .replace(/_+$/g, "")
    .replace(/([a-z0-9])([A-Z])/g, "$1-$2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1-$2")
    .replace(/[^A-Za-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .toLowerCase();
  return out || "x";
}

/** The env names the generated CLI in `cli.ts` reads, from its command table: the kit identity's names. */
export function cliEnvOfFiles(files: Readonly<Record<string, string>>): CliEnvNames | undefined {
  const match = /\n {2}"env": (\{[^}]*\})/.exec(files["cli.ts"] ?? "");
  if (!match?.[1]) return undefined;
  try {
    return JSON.parse(match[1]) as CliEnvNames;
  } catch {
    return undefined;
  }
}

/** The `bin` a generated package.json declares, so callers can find the CLI's env names. */
export function cliBinFromPackageJson(text: string | undefined): string | undefined {
  if (!text) return undefined;
  try {
    const bin = (JSON.parse(text) as { bin?: Record<string, string> | string; name?: string }).bin;
    if (bin && typeof bin === "object") return Object.keys(bin)[0];
  } catch {
    return undefined;
  }
  return undefined;
}

/** Environment for a process that runs a generated CLI against `baseUrl`. */
export function cliProcessEnv(files: Record<string, string>, baseUrl: string, token?: string): Record<string, string> {
  const names = cliEnvOfFiles(files);
  if (!names) return {};
  return { [names.baseUrl]: baseUrl, ...(token ? { [names.apiKey]: token } : {}) };
}

function firstSentence(text: string | undefined): string {
  if (!text) return "";
  const flat = text.replace(/\s+/g, " ").trim();
  const match = /^(.{1,160}?[.!?])(\s|$)/.exec(flat);
  const sentence = match?.[1] ?? flat;
  return sentence.length > 160 ? `${sentence.slice(0, 157)}...` : sentence;
}

function scalarType(schema: Schema, schemas: Record<string, Schema>): { type: CliValueType; enum?: string[]; array?: boolean; nullable: boolean } {
  const resolved = resolveSchema(schema, schemas);
  const nullable = resolved.kind !== "any" && resolved.kind !== "ref" ? resolved.nullable : false;
  switch (resolved.kind) {
    case "string":
      return { type: "string", ...(resolved.enum?.some((value) => typeof value === "string") ? { enum: resolved.enum.filter((value): value is string => typeof value === "string") } : {}), nullable };
    case "integer":
      return { type: "integer", nullable };
    case "number":
      return { type: "number", nullable };
    case "boolean":
      return { type: "boolean", nullable };
    case "array": {
      const item = resolveSchema(resolved.items, schemas);
      if (item.kind === "string" || item.kind === "integer" || item.kind === "number" || item.kind === "boolean") {
        const inner = scalarType(item, schemas);
        return { ...inner, array: true, nullable };
      }
      return { type: "json", nullable };
    }
    case "union": {
      // A union of one scalar family (a nullable string, integer | number) keeps a scalar flag,
      // read the way scalarKind reads it, so the CLI and the reference server agree.
      const real = resolved.variants.map((v) => resolveSchema(v, schemas)).filter((v) => !(v.kind === "any"));
      if (real.length === 1 && real[0]) return { ...scalarType(real[0], schemas), nullable: true };
      if (real.length && real.every((v) => v.kind === "string" || v.kind === "integer" || v.kind === "number" || v.kind === "boolean")) {
        const kind = scalarKind(resolved, schemas);
        if (kind !== "string" || real.every((v) => v.kind === "string")) return { type: kind, nullable };
      }
      return { type: "json", nullable };
    }
    default:
      return { type: "json", nullable };
  }
}

function cleanText(text: string | undefined): string | undefined {
  if (!text) return undefined;
  const flat = text.replace(/\s+/g, " ").trim();
  if (!flat) return undefined;
  return flat.length > 200 ? `${flat.slice(0, 197)}...` : flat;
}

class FlagNames {
  private readonly used: Set<string>;
  /** `owned` are the flags the CLI adds to this command: paging, body input, idempotency. */
  constructor(owned: string[]) {
    this.used = new Set<string>([...CLI_GLOBAL_FLAGS, ...owned]);
  }
  /** Claim a name outright (the declared Idempotency-Key header keeps `--idempotency-key`). */
  claim(name: string): string {
    this.used.add(name);
    return name;
  }
  /** Reserve a flag. A collision gets the location as a prefix, then a counter. */
  take(base: string, location: CliOptionIn): string {
    let name = kebab(base);
    if (this.used.has(name)) name = `${location}-${name}`;
    let candidate = name;
    for (let i = 2; this.used.has(candidate); i += 1) candidate = `${name}-${i}`;
    this.used.add(candidate);
    return candidate;
  }
}

function paramOption(names: FlagNames, param: Param, location: CliOptionIn, schemas: Record<string, Schema>, flag?: string): CliOption {
  const typed = scalarType(param.schema, schemas);
  // A path segment is always a scalar; scalarKind is the reading the reference server seeds with.
  const scalar = location === "path" ? { ...typed, type: typed.enum ? "string" as const : scalarKind(param.schema, schemas), array: false } : typed;
  return {
    flag: flag ?? names.take(param.name, location),
    wire: param.name,
    in: location,
    type: scalar.type,
    ...(scalar.array ? { array: true } : {}),
    ...(scalar.enum ? { enum: scalar.enum } : {}),
    ...(param.required || location === "path" ? { required: true } : {}),
    ...(["string", "number", "boolean"].includes(typeof param.default) ? { default: param.default } : {}),
    ...(cleanText(param.description) ? { description: cleanText(param.description) } : {}),
    ...(location === "path" ? { positional: true } : {}),
  };
}

/** Body field flags: top-level fields, and one level of nested object scalars as `--parent-child`. */
function bodyOptions(names: FlagNames, body: Schema, schemas: Record<string, Schema>): { options: CliOption[]; required: string[] } {
  const object = asObject(body, schemas);
  if (!object) return { options: [], required: [] };
  const options: CliOption[] = [];
  for (const [name, schema] of Object.entries(object.properties)) {
    const resolved = resolveSchema(schema, schemas);
    const description = cleanText(object.descriptions?.[name]);
    const required = object.required.includes(name);
    const nested = resolved.kind === "object" ? asObject(resolved, schemas) : undefined;
    if (nested && Object.keys(nested.properties).length > 0 && Object.keys(nested.properties).length <= 12) {
      // The parent stays settable as JSON; its scalar children get dotted flags.
      options.push({ flag: names.take(name, "body"), wire: name, in: "body", type: "json", ...(required ? { required: true } : {}), ...(description ? { description } : {}), bodyPath: [name] });
      for (const [child, childSchema] of Object.entries(nested.properties)) {
        const scalar = scalarType(childSchema, schemas);
        if (scalar.type === "json") continue;
        options.push({
          flag: names.take(`${kebab(name)}.${kebab(child)}`, "body"),
          wire: `${name}.${child}`,
          in: "body",
          type: scalar.type,
          ...(scalar.array ? { array: true } : {}),
          ...(scalar.enum ? { enum: scalar.enum } : {}),
          ...(scalar.nullable ? { nullable: true } : {}),
          ...(cleanText(nested.descriptions?.[child]) ? { description: cleanText(nested.descriptions?.[child]) } : {}),
          bodyPath: [name, child],
        });
      }
      continue;
    }
    const scalar = scalarType(schema, schemas);
    options.push({
      flag: names.take(name, "body"),
      wire: name,
      in: "body",
      type: scalar.type,
      ...(scalar.array ? { array: true } : {}),
      ...(scalar.enum ? { enum: scalar.enum } : {}),
      ...(required ? { required: true } : {}),
      ...(scalar.nullable ? { nullable: true } : {}),
      ...(description ? { description } : {}),
      bodyPath: [name],
    });
  }
  return { options, required: object.required.filter((name) => name in object.properties) };
}

const COLUMN_PRIORITY = [
  "id", "name", "title", "display_name", "displayName", "email", "status", "state", "type", "kind",
  "amount", "total", "price", "currency", "quantity", "sku", "created_at", "createdAt", "created", "updated_at",
];

function rowSchema(op: Operation, schemas: Record<string, Schema>): { rows?: Schema; rowsPath?: string } {
  const success = resolveSchema(op.success, schemas);
  if (success.kind === "array") return { rows: success.items };
  const declared = op.pagination?.itemsPath;
  if (success.kind === "object") {
    const path = declared && declared !== "$" ? declared.replace(/^\$\.?/, "") : undefined;
    if (path && !path.includes(".")) {
      const field = success.properties[path];
      const resolved = field ? resolveSchema(field, schemas) : undefined;
      if (resolved?.kind === "array") return { rows: resolved.items, rowsPath: path };
    }
    const arrays = Object.entries(success.properties).filter(([, value]) => resolveSchema(value, schemas).kind === "array");
    if (arrays.length === 1 && arrays[0]) {
      const resolved = resolveSchema(arrays[0][1], schemas);
      if (resolved.kind === "array") return { rows: resolved.items, rowsPath: arrays[0][0] };
    }
  }
  return {};
}

function pickColumns(schema: Schema | undefined, schemas: Record<string, Schema>): string[] | undefined {
  if (!schema) return undefined;
  const object = asObject(schema, schemas);
  if (!object) return undefined;
  const scalars = Object.entries(object.properties)
    .filter(([, value]) => {
      const kind = resolveSchema(value, schemas).kind;
      return kind === "string" || kind === "integer" || kind === "number" || kind === "boolean";
    })
    .map(([name]) => name);
  if (!scalars.length) return undefined;
  const ranked = [
    ...COLUMN_PRIORITY.filter((name) => scalars.includes(name)),
    ...scalars.filter((name) => !COLUMN_PRIORITY.includes(name)),
  ];
  return ranked.slice(0, 6);
}

/** Single-quote a shell word unless it is plainly safe. */
export function shellWord(value: string): string {
  if (/^[A-Za-z0-9_@%+=:,./-]+$/.test(value)) return value;
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

/** The declared schema of a non-body option, for its format and example. */
function paramFor(op: Operation, option: CliOption): Param | undefined {
  const params = option.in === "path" ? op.pathParams : option.in === "query" ? op.queryParams : option.in === "header" ? op.headerParams : option.in === "cookie" ? op.cookieParams : [];
  return params.find((param) => param.name === option.wire);
}

/**
 * A value an example can carry that passes the CLI's own checks: the spec's enum, default, or
 * example first, then a typed sample. Never a `<PLACEHOLDER>`, which would be sent literally.
 */
function sampleValue(option: CliOption, param: Param | undefined, schemas: Record<string, Schema>): string {
  if (option.enum?.length) return option.enum[0]!;
  if (option.default !== undefined) return String(option.default);
  if (param?.example !== undefined && (option.type !== "integer" || Number.isInteger(param.example))) return String(param.example);
  if (option.type === "integer" || option.type === "number") return "1";
  if (option.type === "boolean") return "true";
  if (option.type === "json") return "{}";
  const resolved = param ? resolveSchema(param.schema, schemas) : undefined;
  const item = resolved?.kind === "array" ? resolveSchema(resolved.items, schemas) : resolved;
  const format = item?.kind === "string" ? item.format : undefined;
  if (format === "date") return "2026-01-01";
  if (format === "date-time") return "2026-01-01T00:00:00Z";
  if (format === "email") return "user@example.com";
  if (format === "uuid") return "00000000-0000-4000-8000-000000000001";
  if (format === "uri" || format === "url") return "https://example.com";
  return `${kebab(option.wire).replace(/-/g, "_")}_1`;
}

function buildExamples(command: CliCommand, input: CliOperationInput, schemas: Record<string, Schema>): string[] {
  const sample = (option: CliOption) => sampleValue(option, paramFor(input.op, option), schemas);
  const positionals = command.options
    .filter((option) => option.positional)
    .map((option) => shellWord(String(input.seeds[option.wire] ?? sample(option))));
  const head = [command.resource, command.name, ...positionals].join(" ");
  const out: string[] = [];
  const required = command.options.filter((option) => !option.positional && option.required && option.in !== "body");
  const requiredFlags = required.map((option) => `--${option.flag} ${shellWord(sample(option))}`);
  const base = [head, ...requiredFlags].join(" ");
  if (command.body && !command.body.binary) {
    const body = { ...(input.exampleBody ?? {}) };
    const fieldFlags: string[] = [];
    const rest: Record<string, unknown> = {};
    const required = new Set(command.body.requiredFields);
    // A required field the example builder left out still has to be sent, or the example fails its own check.
    for (const key of required) if (!(key in body)) body[key] = null;
    // Show what a caller must send: required fields, or the first two when none are required.
    // An optional null teaches nothing; a required one is sent as null when the field allows it.
    const shown = Object.entries(body).filter(([key, value]) => (required.size ? required.has(key) : value !== null)).slice(0, required.size ? undefined : 2);
    for (const [key, raw] of shown) {
      const option = command.options.find((candidate) => candidate.in === "body" && candidate.bodyPath?.length === 1 && candidate.wire === key && candidate.type !== "json");
      const value = raw === null && option && !option.nullable ? sample(option) : raw;
      if (option && (value === null || typeof value === "string" || typeof value === "number" || typeof value === "boolean")) {
        fieldFlags.push(`--${option.flag} ${shellWord(String(value))}`);
      } else {
        rest[key] = value === null && !option ? {} : value;
      }
    }
    const dataFlag = Object.keys(rest).length ? ` --data ${shellWord(JSON.stringify(rest))}` : "";
    if (fieldFlags.length || dataFlag) out.push(`${base}${fieldFlags.length ? ` ${fieldFlags.join(" ")}` : ""}${dataFlag}`);
    else out.push(base);
    out.push(`${base} --data @${bodyFileName(input)} --dry-run`);
  } else {
    out.push(base);
  }
  if (command.output === "list") {
    const filter = command.options.find((option) => option.in === "query" && option.enum?.length && !option.required);
    const paging = command.pager ? " --limit 5" : "";
    const filterFlag = filter ? ` --${filter.flag} ${shellWord(filter.enum?.[0] ?? "")}` : "";
    const columns = command.columns?.slice(0, 2).join(",");
    out.push(`${base}${filterFlag}${paging} --json${columns ? ` --fields ${columns}` : ""}`);
  } else if (command.output === "object" && command.method === "GET") {
    const columns = command.columns?.slice(0, 2).join(",");
    out.push(`${base} --json${columns ? ` --fields ${columns}` : ""}`);
  }
  if (command.destructive) out.push(`${base} --yes`);
  return [...new Set(out)].slice(0, 3);
}

/** `line-item.json` for a body typed `NewLineItem`: the file name says what goes in it. */
function bodyFileName(input: CliOperationInput): string {
  const body = input.op.body;
  const named = body?.kind === "ref" ? body.name : body?.kind === "object" ? body.name : undefined;
  const base = named ? kebab(named).replace(/^(new|create|update|patch)-|-(input|request|body|params|payload|create|update)$/g, "") : "";
  return `${base || kebab(input.singular || "body")}.json`;
}

function commandSummary(op: Operation, resource: string, name: string): string {
  const summary = firstSentence(op.summary) || firstSentence(op.description);
  if (summary) return summary.replace(/\.$/, "");
  return `${op.method.toUpperCase()} ${op.path} (${resource} ${name})`;
}

/**
 * Path params in the order they appear in the path template, which is the
 * order the CLI takes them as positional arguments. A spec may declare them in
 * any order; `/orgs/{org_id}/requests/{id}` always reads `<org-id> <id>`. A
 * param missing from the template keeps its declared place after the others.
 */
export function pathParamsInPathOrder(op: Pick<Operation, "path" | "pathParams">): Param[] {
  const at = (param: Param) => {
    const index = op.path.indexOf(`{${param.name}}`);
    return index < 0 ? Number.MAX_SAFE_INTEGER : index;
  };
  return op.pathParams
    .map((param, declared) => ({ param, declared, at: at(param) }))
    .sort((a, b) => a.at - b.at || a.declared - b.declared)
    .map((row) => row.param);
}

/** Build the command table. Deterministic: the same IR always gives the same table. */
export function buildCliModel(input: CliModelInput): CliModel {
  const { api, bin } = input;
  // Group and command names are the client model's (src/client/names/collisions.ts); this table only arranges them.
  const resourceNames = new Map(input.operations.map((row) => [row.resource, row.cli.group]));
  const commands: CliCommand[] = [];
  for (const row of input.operations) {
    const { op } = row;
    const resource = row.cli.group;
    const name = row.cli.command;
    const pageable = row.pageable;
    const write = !["GET", "QUERY"].includes(op.method.toUpperCase());
    const declaresKey = op.headerParams.some((param) => param.name.toLowerCase() === IDEMPOTENCY_HEADER);
    const names = new FlagNames([
      ...(pageable ? ["limit", "all"] : []),
      ...(op.body ? ["data", "body"] : []),
      ...(write && !declaresKey ? ["idempotency-key"] : []),
    ]);
    const options: CliOption[] = [];
    for (const param of pathParamsInPathOrder(op)) options.push(paramOption(names, param, "path", api.schemas));
    const limitWire = pageable ? op.pagination?.limitParam : undefined;
    for (const param of op.queryParams) {
      // The CLI owns --limit on a pageable list (a total across pages); the API's page size moves to --page-size.
      const flag = limitWire && param.name === limitWire ? names.take("page-size", "query") : undefined;
      options.push(paramOption(names, param, "query", api.schemas, flag));
    }
    for (const param of op.headerParams) {
      const flag = param.name.toLowerCase() === IDEMPOTENCY_HEADER ? names.claim("idempotency-key") : undefined;
      options.push(paramOption(names, param, "header", api.schemas, flag));
    }
    for (const param of op.cookieParams) options.push(paramOption(names, param, "cookie", api.schemas));
    let body: CliBody | undefined;
    if (op.body) {
      const binary = row.binaryBody;
      const fields = binary ? { options: [], required: [] } : bodyOptions(names, op.body, api.schemas);
      options.push(...fields.options);
      body = {
        required: op.bodyRequired,
        encoding: op.bodyEncoding ?? "json",
        fields: fields.options.length > 0,
        ...(binary ? { binary: true } : {}),
        requiredFields: fields.required,
      };
    }
    const shape = rowSchema(op, api.schemas);
    const output: CliCommand["output"] = op.stream
      ? "stream"
      : op.kind === "list" || resolveSchema(op.success, api.schemas).kind === "array" || shape.rowsPath
        ? (shape.rows || resolveSchema(op.success, api.schemas).kind === "array" ? "list" : "object")
        : op.successStatus === 204
          ? "empty"
          : "object";
    const columns = output === "list" ? pickColumns(shape.rows, api.schemas) : pickColumns(op.success, api.schemas);
    const aliases = [row.method, row.method.replace(/_+$/g, "")]
      .filter((alias) => alias !== name)
      .filter((alias, index, all) => all.indexOf(alias) === index);
    const command: CliCommand = {
      key: `${resource} ${name}`,
      resource,
      name,
      aliases,
      summary: commandSummary(op, resource, name),
      ...(cleanText(op.description) && cleanText(op.description) !== cleanText(op.summary) ? { description: cleanText(op.description) } : {}),
      method: op.method.toUpperCase(),
      path: op.path,
      kind: op.kind,
      options,
      ...(body ? { body } : {}),
      ...(pageable ? { pager: pagerInfo(op, limitWire) } : {}),
      output,
      ...(output === "list" && shape.rowsPath ? { rowsPath: shape.rowsPath } : {}),
      ...(columns ? { columns } : {}),
      destructive: op.method === "delete" || op.destructive,
      deprecated: Boolean(op.deprecated),
      idempotent: declaresKey,
      examples: [],
      auth: requiresAuth(api, op),
    };
    command.examples = buildExamples(command, row, api.schemas);
    commands.push(command);
  }
  // A deprecated flat alias is its own command row that runs the same call, marked deprecated, under its group.
  const keys = new Set(commands.map((command) => command.key));
  for (const [index, row] of input.operations.entries()) {
    const original = commands[index]!;
    for (const alias of row.cliAliases ?? []) {
      const key = `${alias.group} ${alias.command}`;
      if (keys.has(key)) continue;
      keys.add(key);
      commands.push({ ...original, key, resource: alias.group, name: alias.command, aliases: [], deprecated: true, aliasOf: original.key, summary: `${original.summary} (use ${original.key})` });
      if (![...resourceNames.values()].includes(alias.group)) resourceNames.set(`\0${alias.group}`, alias.group);
    }
  }
  const shownNames = new Set(resourceNames.values());
  const resources = [...resourceNames.entries()].map(([source, name]) => {
    const row = input.operations.find((candidate) => candidate.resource === source);
    // A script written against the SDK's namespace (`productCatalog`) keeps working. The
    // spelling is never a built-in command or another resource's shown name.
    const aliased = !source.startsWith("\0") && source !== name && !shownNames.has(source) && !(CLI_BUILTINS as readonly string[]).includes(source);
    return { name, summary: row ? `${row.singular || name} records` : name, ...(aliased ? { aliases: [source] } : {}) };
  });
  return {
    bin,
    title: api.name,
    version: input.version,
    apiVersion: api.version,
    ...(firstSentence(api.description) ? { description: firstSentence(api.description) } : {}),
    baseUrl: api.baseUrl,
    auth: api.authScheme?.kind ?? api.auth,
    secretNames: secretNames(api),
    env: input.env,
    resources,
    commands,
  };
}

function requiresAuth(api: ApiIR, op: Operation): boolean {
  if ((api.authScheme?.kind ?? api.auth) === "none") return false;
  const requirements = op.authRequirements ?? api.authRequirements;
  if (!requirements) return true;
  if (requirements.length === 0) return false;
  return !requirements.some((requirement) => requirement.schemes.length === 0);
}

function pagerInfo(op: Operation, limitWire: string | undefined): NonNullable<CliCommand["pager"]> {
  const pagination = op.pagination;
  const cursor = pagination?.style === "cursor" && (pagination.location ?? "query") === "query" ? pagination.param : undefined;
  const cursorPath = pagination?.cursorPath?.replace(/^\$\.?/, "");
  return {
    ...(limitWire ? { limitWire } : {}),
    ...(cursor ? { cursorWire: cursor } : {}),
    ...(cursor && cursorPath ? { cursorPath } : {}),
  };
}

function secretNames(api: ApiIR): string[] {
  const names = new Set<string>();
  for (const scheme of [...Object.values(api.authSchemes ?? {}), ...(api.authScheme ? [api.authScheme] : [])]) {
    if (scheme.kind === "apiKey" && scheme.name) names.add(scheme.name.toLowerCase());
  }
  return [...names].sort();
}
