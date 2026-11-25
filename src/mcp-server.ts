/**
 * Emitter for the kit's runnable MCP server (`mcp-server.ts`, `bin/<name>-mcp.mjs`,
 * `MCP.md`). The older `mcp.ts` dispatch module is left as it is; this file adds the
 * server a client can install.
 *
 * Shape. One generated table of operations feeds two tool surfaces, chosen when the
 * server starts:
 *   tools   one tool per operation (or per configured group), for small APIs and for
 *           clients that defer tool schemas themselves;
 *   search  four fixed tools (search, describe, read, write) for large APIs, so the
 *           tool list does not grow with the operation count.
 * The static protocol, transport and safety code lives in `mcp-server-runtime.ts`.
 */
import type { KitIdentity } from "./client/model.js";
import type { ApiIR, Operation, Param, Schema } from "./ir.js";
import { SAFE_METHODS } from "./ir.js";
import { nativeCall, type McpOperationSeed } from "./legacy-emit/mcp-code.js";
import { nativeNewClient } from "./emit/ts/calls.js";
import { exampleBody, exampleValue } from "./serve.js";
import { MCP_SERVER_RUNTIME } from "./mcp-server-runtime.js";
import { legacyOrigin } from "./graph/legacy.js";

export type McpServerMode = "auto" | "tools" | "search";

/** The `mcp:` block of lockstep.yaml. Every field is optional. */
export interface McpServerConfig {
  /** `auto` picks `search` above `searchThreshold` operations, `tools` otherwise. */
  mode?: McpServerMode;
  searchThreshold?: number;
  /** Service slug: prefixes every tool name and names the server. Default: the API name. */
  serverName?: string;
  title?: string;
  /** Prefix of every runtime environment variable. Default: the upper-cased slug. */
  envPrefix?: string;
  /** Environment variable that holds the API credential. Default: `<PREFIX>_API_KEY`. */
  tokenEnv?: string;
  websiteUrl?: string;
  instructions?: string;
  /** Destructive operations enabled by default. Selectors: `orders.delete`, `orders.*`, `DELETE /v1/orders/{id}`, `*`. */
  allowDestructive?: string[];
  /** Extra operations to treat as destructive, by the same selectors. */
  destructive?: string[];
  /** Curated tools that cover several operations each, chosen by an `action` argument. */
  groups?: Record<string, { title?: string; description?: string; operations: string[] }>;
  /** OAuth authorization servers for the HTTP transport (RFC 9728 metadata). */
  authorization?: { servers: string[]; scopes?: string[] };
  /** Token budget for one tool result. */
  maxResultTokens?: number;
  /**
   * How to send the credential when the spec declares no security scheme:
   * `bearer` (default, `Authorization: Bearer <token>`), `header:<Name>` (the raw
   * token in that header) or `none` (send nothing).
   */
  auth?: string;
}

export const MCP_SEARCH_THRESHOLD = 30;
export const MCP_MAX_RESULT_TOKENS = 6000;
const TOOL_NAME_MAX = 64;
const DESCRIPTION_MAX = 512;
const PARAM_DESCRIPTION_MAX = 256;

type Json = Record<string, unknown>;

export interface McpOperationRow {
  id: string;
  operationId: string;
  method: string;
  path: string;
  resource: string;
  /** The flat namespace (`agentsAutomations`), when the resource is a nested chain that spells it differently. */
  namespace?: string;
  verb: string;
  kind: string;
  tool: string;
  title: string;
  summary: string;
  description: string;
  inputSchema: Json;
  outputSchema?: Json;
  access: "read" | "write" | "destructive";
  /** The MCP hint: true for a gated operation and for a write that may change or lose existing data. */
  destructiveHint: boolean;
  idempotent: boolean;
  deprecated: boolean;
  required: string[];
  example: Json;
  keywords: string;
  pagination?: { style: string; param: string; limitParam?: string; cursorPath?: string; itemsPath?: string };
  listOperation?: string;
  idempotencyArg?: string;
  fieldsControl: boolean;
  unsupported?: string;
}

export interface McpGroupRow {
  name: string;
  tool: string;
  title: string;
  description: string;
  operations: string[];
}

export interface McpServerIdentity {
  name: string;
  title: string;
  version: string;
  slug: string;
  envPrefix: string;
  /** The installed command, for help text. */
  bin: string;
  description: string;
  websiteUrl?: string;
  instructions?: string;
  baseUrl: string;
  defaultMode: "tools" | "search";
  maxResultTokens: number;
  allowDestructive: string[];
  auth: {
    tokenEnv: string;
    schemes: Array<{ name: string; env: string; kind: string }>;
    /** True when the spec declares how to authenticate; the SDK then attaches the credential. */
    declared: boolean;
    /** For a spec that declares nothing: the header the server puts the credential in, if any. */
    fallback?: { header: string; prefix: string };
  };
  authorization?: { servers: string[]; scopes: string[] };
}

export interface McpServerPlan {
  identity: McpServerIdentity;
  operations: McpOperationRow[];
  groups: McpGroupRow[];
  /** `id -> SDK call expression`, in operation order. */
  calls: Array<{ id: string; call: string }>;
  /** What the operator should know at generate time: writes that run without an allow list, gaps in auth. */
  notices: string[];
  /**
   * Every component the tool schemas use, written once per mode (G4.9): `input` in the strict form, `output`
   * in the relaxed one, keys sorted. The rows refer to them with `#/$defs/<key>` and carry no `$defs`; the
   * server gives each tool schema the entries it reaches when it loads.
   */
  defs: { input: Record<string, Json>; output: Record<string, Json> };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function stringList(value: unknown, where: string): string[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string" || !item.trim())) {
    throw new Error(`${where} must be a list of non-empty strings`);
  }
  return (value as string[]).map((item) => item.trim());
}

/** Parse and validate the `mcp:` block. Unknown keys are errors: a typo must not silently disable a safety setting. */
export function parseMcpServerConfig(raw: unknown): McpServerConfig | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (!isRecord(raw)) throw new Error("mcp must be a mapping");
  const known = new Set(["mode", "searchThreshold", "serverName", "title", "envPrefix", "tokenEnv", "websiteUrl", "instructions", "allowDestructive", "destructive", "groups", "authorization", "maxResultTokens", "auth"]);
  for (const key of Object.keys(raw)) {
    if (!known.has(key)) throw new Error(`mcp.${key} is not a known setting. Known: ${[...known].join(", ")}`);
  }
  const text = (key: string): string | undefined => {
    const value = raw[key];
    if (value === undefined) return undefined;
    if (typeof value !== "string" || !value.trim()) throw new Error(`mcp.${key} must be a non-empty string`);
    return value.trim();
  };
  const count = (key: string, min: number): number | undefined => {
    const value = raw[key];
    if (value === undefined) return undefined;
    if (typeof value !== "number" || !Number.isInteger(value) || value < min) throw new Error(`mcp.${key} must be an integer of at least ${min}`);
    return value;
  };
  const mode = text("mode");
  if (mode !== undefined && mode !== "auto" && mode !== "tools" && mode !== "search") {
    throw new Error(`mcp.mode must be auto, tools or search, got ${JSON.stringify(mode)}`);
  }
  const serverName = text("serverName");
  if (serverName !== undefined && !/^[A-Za-z][A-Za-z0-9 _-]*$/.test(serverName)) throw new Error("mcp.serverName must start with a letter and hold letters, digits, spaces, _ or -");
  const envPrefix = text("envPrefix");
  if (envPrefix !== undefined && !/^[A-Z][A-Z0-9_]*$/.test(envPrefix)) throw new Error("mcp.envPrefix must be upper case letters, digits and _");
  const auth = text("auth");
  if (auth !== undefined && auth !== "bearer" && auth !== "none" && !/^header:[A-Za-z0-9-]+$/.test(auth)) {
    throw new Error(`mcp.auth must be bearer, none or header:<Name>, got ${JSON.stringify(auth)}`);
  }
  const tokenEnv = text("tokenEnv");
  if (tokenEnv !== undefined && !/^[A-Z][A-Z0-9_]*$/.test(tokenEnv)) throw new Error("mcp.tokenEnv must be upper case letters, digits and _");
  let groups: McpServerConfig["groups"];
  if (raw.groups !== undefined) {
    if (!isRecord(raw.groups)) throw new Error("mcp.groups must be a mapping of group name to settings");
    groups = {};
    for (const [name, value] of Object.entries(raw.groups)) {
      if (!/^[A-Za-z][A-Za-z0-9_-]*$/.test(name)) throw new Error(`mcp.groups.${name}: a group name holds letters, digits, _ or -`);
      const body = Array.isArray(value) ? { operations: value } : value;
      if (!isRecord(body)) throw new Error(`mcp.groups.${name} must be a list of operations or a mapping`);
      const operations = stringList(body.operations, `mcp.groups.${name}.operations`);
      if (!operations?.length) throw new Error(`mcp.groups.${name}.operations must name at least one operation`);
      groups[name] = {
        operations,
        ...(typeof body.title === "string" ? { title: body.title } : {}),
        ...(typeof body.description === "string" ? { description: body.description } : {}),
      };
    }
  }
  let authorization: McpServerConfig["authorization"];
  if (raw.authorization !== undefined) {
    if (!isRecord(raw.authorization)) throw new Error("mcp.authorization must be a mapping");
    const servers = stringList(raw.authorization.servers, "mcp.authorization.servers");
    if (!servers?.length) throw new Error("mcp.authorization.servers must list at least one issuer URL");
    for (const server of servers) {
      if (!/^https:\/\//.test(server) && !/^http:\/\/(localhost|127\.0\.0\.1)(:|\/|$)/.test(server)) throw new Error(`mcp.authorization.servers: ${server} must be an https URL`);
    }
    authorization = { servers, scopes: stringList(raw.authorization.scopes, "mcp.authorization.scopes") ?? [] };
  }
  const config: McpServerConfig = {
    mode: mode as McpServerMode | undefined,
    searchThreshold: count("searchThreshold", 1),
    serverName,
    title: text("title"),
    envPrefix,
    tokenEnv,
    websiteUrl: text("websiteUrl"),
    instructions: text("instructions"),
    allowDestructive: stringList(raw.allowDestructive, "mcp.allowDestructive"),
    destructive: stringList(raw.destructive, "mcp.destructive"),
    groups,
    authorization,
    maxResultTokens: count("maxResultTokens", 200),
    auth,
  };
  return Object.fromEntries(Object.entries(config).filter(([, value]) => value !== undefined)) as McpServerConfig;
}

/** `listItems` -> `list_items`, `Harbor API` -> `harbor_api`. Word boundaries survive. */
export function snakeName(raw: string): string {
  return raw
    // Letters with marks keep their base letter: "Ödeme" is "odeme", not "deme".
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/\u0131/g, "i")
    .replace(/\u00df/g, "ss")
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1_$2")
    .replace(/[^A-Za-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .toLowerCase() || "api";
}

function humanize(raw: string): string {
  return snakeName(raw).split("_").join(" ");
}

function oneLine(text: string | undefined, max: number): string {
  const clean = (text ?? "").replace(/\s+/g, " ").trim();
  return clean.length > max ? `${clean.slice(0, max - 3).trimEnd()}...` : clean;
}

function firstSentence(text: string | undefined): string {
  const clean = oneLine(text, 400);
  const end = clean.search(/[.!?](\s|$)/);
  return end === -1 ? clean : clean.slice(0, end + 1);
}

function sentence(text: string): string {
  const clean = text.trim().replace(/[.\s]+$/, "");
  return clean ? `${clean}.` : "";
}

/** The service slug and the names derived from it. Nothing here mentions the generator. */
export function mcpServerIdentity(
  api: ApiIR,
  config: McpServerConfig | undefined,
  version: string,
  schemes: Array<{ name: string; kind: string }>,
  bin?: string,
  kit?: Pick<KitIdentity, "envPrefix" | "credentialEnv" | "extraCredentialEnv">,
): McpServerIdentity {
  const slug = snakeName(config?.serverName ?? api.name.replace(/\s+api$/i, ""));
  // The kit's env names when the kit identity is given: one credential name and one prefix for every surface
  // (design-pr3 decision 3), so mcp.envPrefix and mcp.tokenEnv no longer give the server a name of its own.
  // A shell variable cannot start with a digit: "3Commas" gets API_3_COMMAS.
  const envPrefix = kit?.envPrefix ?? config?.envPrefix ?? (/^[0-9]/.test(slug) ? `API_${slug.toUpperCase()}` : slug.toUpperCase());
  // A project left on the generator's default token name gets a product name instead.
  const tokenEnv = kit?.credentialEnv ?? (config?.tokenEnv && !/^LOCKSTEP_/.test(config.tokenEnv) ? config.tokenEnv : `${envPrefix}_API_KEY`);
  const threshold = config?.searchThreshold ?? MCP_SEARCH_THRESHOLD;
  const declared = schemes.some((scheme) => scheme.kind !== "none");
  if (declared && config?.auth) throw new Error("mcp.auth applies only to a spec that declares no security scheme; this one declares " + schemes.map((scheme) => scheme.name).join(", "));
  const fallback = declared || config?.auth === "none"
    ? undefined
    : config?.auth?.startsWith("header:")
      ? { header: config.auth.slice("header:".length).toLowerCase(), prefix: "" }
      : { header: "authorization", prefix: "Bearer " };
  const mode = config?.mode ?? "auto";
  const used = new Set<string>();
  return {
    name: slug.replace(/_/g, "-"),
    title: config?.title ?? api.name,
    version,
    slug,
    envPrefix,
    bin: bin ?? `${slug.replace(/_/g, "-")}-mcp`,
    description: oneLine(firstSentence(api.description) || `Tools for the ${api.name} API.`, 300),
    ...(config?.websiteUrl ? { websiteUrl: config.websiteUrl } : {}),
    ...(config?.instructions ? { instructions: config.instructions } : {}),
    baseUrl: api.baseUrl,
    defaultMode: mode === "auto" ? (api.source.operationCount > threshold ? "search" : "tools") : mode,
    maxResultTokens: config?.maxResultTokens ?? MCP_MAX_RESULT_TOKENS,
    allowDestructive: config?.allowDestructive ?? [],
    auth: {
      tokenEnv,
      declared,
      ...(fallback ? { fallback } : {}),
      schemes: schemes
        .filter((scheme) => scheme.name !== "$default" && scheme.kind !== "none")
        // With the kit identity, only a scheme sent beside the primary one (an AND requirement) reads a name of its own.
        .filter((scheme) => !kit || kit.extraCredentialEnv[scheme.name] !== undefined)
        .map((scheme) => {
          const own = kit?.extraCredentialEnv[scheme.name];
          if (own) return { name: scheme.name, env: own, kind: scheme.kind };
          const base = `${envPrefix}_AUTH_${snakeName(scheme.name).toUpperCase()}`;
          let env = base;
          for (let index = 2; used.has(env); index += 1) env = `${base}_${index}`;
          used.add(env);
          return { name: scheme.name, env, kind: scheme.kind };
        }),
    },
    ...(config?.authorization ? { authorization: { servers: config.authorization.servers, scopes: config.authorization.scopes ?? [] } } : {}),
  };
}

const SCHEMA_DEPTH_MAX = 8;

/**
 * JSON Schema 2020-12 for one IR schema. `strict` keeps `required` and
 * `additionalProperties: false` (inputs); the relaxed form drops both, because an
 * output may have been narrowed by `fields` or cut to fit the result budget and
 * must still conform. A very deep inline tree stops at `{}`.
 *
 * Without `defs` a named ref is inlined and a cycle stops at `{}`. With `defs`
 * (design-pr3 G4.9, decision 5) each object or union component the schema reaches
 * is written once into `defs`, the plan's one table for this mode, and every use
 * of it is `{ "$ref": "#/$defs/<key>" }`: the generated module is the size of the
 * components, not of every path through them (Stripe's schemas were 189 MB
 * expanded, DocuSign's inputs 70 MB). MCP 2026-07-28 reads tool schemas as JSON
 * Schema 2020-12, where `$defs` and local `$ref` are core keywords; the server
 * gives each tool schema the entries it reaches. A use of a component the legacy
 * view expanded (a named object) is the ref when it says what the component
 * says; an object that only shares the name (an inline schema's title) stays
 * inline. A scalar component (an enum, a formatted string) is written where it is
 * used. `inline` writes this node itself, never as a ref: a tool's body and its
 * parameters keep their own fields at the top, where a reader looks for them.
 */
export function mcpJsonSchema(schema: Schema, schemas: Record<string, Schema>, strict: boolean, seen: ReadonlySet<string> = new Set(), depth = 0, defs?: McpSchemaDefs, inline = false): Json {
  if (depth > SCHEMA_DEPTH_MAX) return {};
  if (defs && !inline) {
    const ref = definedRef(schema, schemas, defs, (part) => mcpJsonSchema(part, schemas, strict, new Set(), 0, defs));
    if (ref) return ref;
  }
  const nullable = "nullable" in schema && Boolean(schema.nullable);
  const typed = (kind: string, rest: Json = {}): Json => ({ type: nullable ? [kind, "null"] : kind, ...rest });
  switch (schema.kind) {
    case "ref": {
      if (seen.has(schema.name)) return {};
      const target = schemas[schema.name];
      if (!target) return {};
      // Reached for a scalar component, or for an inline node: its children may still be refs.
      const inner = mcpJsonSchema(target, schemas, strict, new Set([...seen, schema.name]), depth, defs, inline);
      if (schema.nullable && typeof inner.type === "string") return { ...inner, type: [inner.type, "null"] };
      return inner;
    }
    case "any":
      return {};
    case "string":
      return typed("string", {
        ...(schema.enum ? { enum: nullable ? [...schema.enum, null] : schema.enum } : {}),
        ...(schema.format ? { format: schema.format } : {}),
      });
    case "number":
    case "integer":
    case "boolean":
      return typed(schema.kind);
    case "array":
      return typed("array", { items: mcpJsonSchema(schema.items, schemas, strict, seen, depth + 1, defs) });
    case "object":
      return typed("object", {
        properties: Object.fromEntries(
          Object.entries(schema.properties).map(([name, property]) => [name, mcpJsonSchema(property, schemas, strict, seen, depth + 1, defs)]),
        ),
        ...(strict && schema.required.length ? { required: schema.required } : {}),
        ...(strict && !schema.additional ? { additionalProperties: false } : {}),
      });
    case "union":
      return {
        anyOf: [
          ...schema.variants.map((variant) => mcpJsonSchema(variant, schemas, strict, seen, depth + 1, defs)),
          ...(nullable ? [{ type: "null" }] : []),
        ],
      };
  }
}

/**
 * The `$defs` table of one plan in one mode while it is written: the entries by key, the key of each
 * component (its name, with anything outside `[A-Za-z0-9._-]` made `_`, so the ref needs no escaping),
 * and the components whose entry is being written (a use inside one is its ref). `components` are the
 * component names no inline schema's title shares: a named object with one of them is that component.
 */
export interface McpSchemaDefs {
  readonly table: Record<string, Json>;
  readonly keys: Map<string, string>;
  readonly defining: Set<string>;
  readonly components?: ReadonlySet<string>;
}

/** An empty table for one plan and one mode. */
export function mcpSchemaDefs(components?: ReadonlySet<string>): McpSchemaDefs {
  return { table: {}, keys: new Map(), defining: new Set(), ...(components ? { components } : {}) };
}

/** The table with its keys sorted, so the module does not depend on which tool wrote an entry first. */
export function sortedDefs(defs: McpSchemaDefs): Record<string, Json> {
  return Object.fromEntries(Object.keys(defs.table).sort().map((key) => [key, defs.table[key]!]));
}

function defKey(defs: McpSchemaDefs, name: string): string {
  const known = defs.keys.get(name);
  if (known !== undefined) return known;
  const base = name.replace(/[^A-Za-z0-9._-]/g, "_") || "_";
  const used = new Set(defs.keys.values());
  let key = base;
  for (let index = 2; used.has(key); index += 1) key = `${base}_${index}`;
  defs.keys.set(name, key);
  return key;
}

/** A component that is a string, number, boolean or anything: cheap to write where it is used, and its enum stays visible there. */
function scalarComponent(target: Schema, schemas: Record<string, Schema>): boolean {
  const kind = resolve(target, schemas).kind;
  return kind === "string" || kind === "number" || kind === "integer" || kind === "boolean" || kind === "any";
}

/** The component names of the graph behind a legacy view that no inline decl's title shares, for McpDefsShare. */
export function unsharedComponentNames(api: ApiIR): ReadonlySet<string> | undefined {
  const graph = legacyOrigin(api)?.graph;
  if (!graph) return undefined;
  const titles = new Set<string>();
  const names = new Set<string>();
  for (const decl of graph.types.values()) {
    if (decl.origin === "component" && decl.hint.authored !== undefined) names.add(decl.hint.authored);
    else if (decl.doc?.title) titles.add(decl.doc.title);
  }
  for (const title of titles) names.delete(title);
  return names;
}

/**
 * `{ "$ref": "#/$defs/<key>" }` (with `null` beside it for a nullable use) when `schema` is a use of an
 * object or union component: a legacy ref, or a named object that says what the component's table entry
 * says. Writes the entry into `defs` first, with `build` (the caller's schema writer, in its $defs mode).
 * Undefined when the schema is not such a use, so the caller writes it inline.
 */
export function definedRef(schema: Schema, schemas: Record<string, Schema>, defs: McpSchemaDefs, build: (part: Schema) => Json): Json | undefined {
  const name = schema.kind === "ref" || (schema.kind === "object" && schema.name) ? (schema as { name: string }).name : undefined;
  const target = name !== undefined ? schemas[name] : undefined;
  if (name === undefined || !target || scalarComponent(target, schemas)) return undefined;
  const { table, defining } = defs;
  const key = defKey(defs, name);
  if (!(key in table) && !defining.has(name)) {
    defining.add(name);
    const body = build({ ...target, ...(target.kind === "object" ? { name: undefined } : {}) } as Schema);
    defining.delete(name);
    table[key] = body;
  }
  if (schema.kind === "object" && !defining.has(name) && !defs.components?.has(name)) {
    // The legacy view expands a component at its first use; it is the component when it says the same.
    const own = build({ ...schema, name: undefined, nullable: "nullable" in target ? Boolean(target.nullable) : false } as Schema);
    if (JSON.stringify(own) !== JSON.stringify(table[key])) return undefined;
  }
  const ref: Json = { $ref: `#/$defs/${key}` };
  const nullable = "nullable" in schema && Boolean(schema.nullable) && !("nullable" in target && target.nullable);
  return nullable ? { anyOf: [ref, { type: "null" }] } : ref;
}

function resolve(schema: Schema, schemas: Record<string, Schema>, hops = 0): Schema {
  if (schema.kind !== "ref" || hops > 20) return schema;
  const target = schemas[schema.name];
  return target ? resolve(target, schemas, hops + 1) : schema;
}

/** True when the success value is an object, or a list or page of objects: something `fields` can narrow. */
function hasRows(op: Operation, schemas: Record<string, Schema>): boolean {
  const success = resolve(op.success, schemas);
  if (success.kind === "object") return Object.keys(success.properties).length > 0;
  if (success.kind === "array") return resolve(success.items, schemas).kind === "object";
  return false;
}

/** The IR writes response paths as `$.data.items`; the runtime reads dotted keys. A path it cannot read is dropped. */
function plainPath(path: string | undefined): string | undefined {
  if (!path) return undefined;
  const plain = path.replace(/^\$\.?/, "");
  return plain && /^[A-Za-z0-9_.-]+$/.test(plain) ? plain : undefined;
}

/**
 * Words that mark a write as one that loses data, money or service: matched as a whole
 * word anywhere in the verb or the last path segment (`resetPassword`,
 * `/servers/{id}/actions/poweroff`, `/payments/{id}/refund`), not only as a prefix.
 * A false positive costs the operator one allow-list entry; a false negative lets an
 * agent wipe a disk with the operator's token.
 */
const DESTRUCTIVE_WORDS = new Set([
  "delete", "destroy", "purge", "remove", "wipe", "erase", "revoke", "terminate",
  "rebuild", "reset", "poweroff", "shutdown", "reboot", "restart", "stop", "kill",
  "detach", "unassign", "unlink", "disconnect", "uninstall", "unpublish", "unsubscribe",
  "disable", "deactivate", "suspend", "expire", "cancel", "close", "void", "refund",
  "rotate", "archive", "transfer", "merge", "clear", "drop", "truncate", "overwrite",
  "restore", "rollback", "revert", "discard", "flush",
]);
/** Two-word forms of the same: `power_off`, `shut-down`. */
const DESTRUCTIVE_PAIRS = new Set(["power off", "shut down", "tear down"]);
/** Summary phrases that say the change is permanent, whatever the verb. */
const PERMANENT_TEXT = /\b(permanent(ly)?|irreversibl[ey]|cannot be undone|can ?not be reversed)\b/i;
/** Verbs that only add: a write whose verb or summary starts with one is not flagged as destructive. */
const ADDITIVE_WORDS = new Set(["create", "add", "insert", "append", "post", "upload", "import", "invite", "register", "submit", "attach", "assign", "enable", "request", "start", "generate", "issue", "open", "new"]);

/** Lower-case words of an identifier or sentence: `resetPassword`, `reset_password` and `Reset password` all give `reset password`. */
function wordsOf(text: string): string[] {
  return text.replace(/([a-z0-9])([A-Z])/g, "$1 $2").toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
}

function hasDestructiveWord(text: string): boolean {
  const list = wordsOf(text);
  return list.some((word, index) => DESTRUCTIVE_WORDS.has(word) || DESTRUCTIVE_PAIRS.has(`${word} ${list[index + 1] ?? ""}`));
}

function selectorMatches(row: { id: string; tool: string; operationId: string; method: string; path: string; resource: string }, selector: string): boolean {
  if (selector === "*") return true;
  if (selector === row.id || selector === row.tool || selector === row.operationId) return true;
  if (selector === `${row.method} ${row.path}`) return true;
  return selector.endsWith(".*") && row.resource === selector.slice(0, -2);
}

function lastSegmentOf(path: string): string {
  return path.split("/").filter((part) => part && !part.startsWith("{")).at(-1) ?? "";
}

export function accessOf(op: Operation, verb: string): "read" | "write" | "destructive" {
  const method = op.method.toUpperCase();
  const safe = (SAFE_METHODS as readonly string[]).includes(method) || method === "HEAD" || (Boolean(op.graphql) && (op.kind === "get" || op.kind === "list"));
  if (safe) return "read";
  if (op.destructive || method === "DELETE" || hasDestructiveWord(verb) || hasDestructiveWord(lastSegmentOf(op.path))) return "destructive";
  if (PERMANENT_TEXT.test(`${op.summary ?? ""} ${firstSentence(op.description)}`)) return "destructive";
  return "write";
}

/**
 * The MCP destructiveHint of a write that is not gated: false only when the write
 * clearly adds (its verb and its summary both start with an additive word).
 * An update, a state change or an unknown action may destroy something, and the
 * protocol's own default for an unknown tool is true.
 */
function additiveWrite(verb: string, summary: string): boolean {
  const additive = (text: string): boolean => {
    const first = wordsOf(text)[0] ?? "";
    return ADDITIVE_WORDS.has(first) || (first.length > 4 && first.endsWith("s") && ADDITIVE_WORDS.has(first.slice(0, -1)));
  };
  // Both must agree: an SDK names an action endpoint createSetRule, its summary says "Set Rules".
  return additive(verb) && (!wordsOf(summary).length || additive(summary));
}

function paramSchema(param: Param, schemas: Record<string, Schema>, defs: McpSchemaDefs): Json {
  const description = oneLine(param.description, PARAM_DESCRIPTION_MAX);
  return {
    ...mcpJsonSchema(param.schema, schemas, true, undefined, 0, defs, true),
    ...(description ? { description } : {}),
    ...(param.default !== undefined ? { default: param.default } : {}),
    ...(param.example !== undefined ? { examples: [param.example] } : {}),
  };
}

/** First words of a verb that agree with each operation kind. A POST action is kind create but is not "create a new X". */
const KIND_VERBS: Record<string, string[]> = {
  list: ["list", "search", "find", "query", "all", "get"],
  get: ["get", "retrieve", "read", "fetch", "show", "describe", "find"],
  create: ["create", "add", "new", "post", "insert", "register"],
  update: ["update", "set", "edit", "change", "modify", "patch", "put", "replace"],
  delete: ["delete", "remove", "destroy"],
};

function useFor(kind: string, verb: string, resourceWords: string, singular: string): string {
  const first = verb.replace(/([a-z0-9])([A-Z])/g, "$1 $2").toLowerCase().split(/[^a-z0-9]+/).filter(Boolean)[0] ?? "";
  if (!(KIND_VERBS[kind] ?? []).includes(first)) return "";
  switch (kind) {
    case "list": return `Use it to find or enumerate ${resourceWords}.`;
    case "get": return `Use it to read one ${singular} when you know its identifier.`;
    case "create": return `Use it to create a new ${singular}.`;
    case "update": return `Use it to change an existing ${singular}.`;
    case "delete": return `Use it to remove a ${singular}.`;
    default: return "";
  }
}

/** The SDK call with each parameter read from its renamed argument. Same argument order as the seed's call. */
function renamedCall(seed: McpOperationSeed, keys: Record<"path" | "query" | "header" | "cookie", Map<string, string>>): string {
  const { op } = seed;
  const pairs = (params: Param[], map: Map<string, string>) => JSON.stringify(params.map((param) => [param.name, map.get(param.name) ?? param.name]));
  const args = [
    ...op.pathParams.map((param) => `arg(a, ${JSON.stringify(keys.path.get(param.name) ?? param.name)})`),
    ...(op.body ? [`arg(a, "body")`] : []),
    ...(op.queryParams.length ? [`pickAs(a, ${pairs(op.queryParams, keys.query)})`] : []),
    ...(op.headerParams.length ? [`pickAs(a, ${pairs(op.headerParams, keys.header)})`] : []),
    ...(op.cookieParams.length ? [`pickAs(a, ${pairs(op.cookieParams, keys.cookie)})`] : []),
    "o",
  ].join(", ");
  if (seed.ts) {
    const read = (params: Param[], map: Map<string, string>) => `pickAs(a, ${pairs(params, map)})`;
    return nativeCall(seed, {
      path: (wire) => `arg(a, ${JSON.stringify(keys.path.get(wire) ?? wire)})`,
      ...(op.body ? { body: `arg(a, "body")` } : {}),
      ...(op.queryParams.length ? { query: read(op.queryParams, keys.query) } : {}),
      ...(op.headerParams.length ? { headers: read(op.headerParams, keys.header) } : {}),
      ...(op.cookieParams.length ? { cookies: read(op.cookieParams, keys.cookie) } : {}),
      options: "o",
    });
  }
  return `${seed.target}(${args})`;
}

/**
 * The operation's MCP id: the TypeScript chain from the client joined with dots (`orders.items.list`), so an
 * agent that knows the SDK knows the id. A seed without a chain spells it from its namespace and verb.
 */
function mcpIdOf(seed: McpOperationSeed): string {
  const parts = seed.path?.length ? [...seed.path] : [seed.ns, seed.verb];
  parts[parts.length - 1] = parts[parts.length - 1]!.replace(/_+$/, "") || parts[parts.length - 1]!;
  return parts.join(".");
}

function unique(base: string, taken: Set<string>, max: number): string {
  const cut = base.slice(0, max);
  let name = cut;
  for (let index = 2; taken.has(name); index += 1) {
    const suffix = `_${index}`;
    name = `${cut.slice(0, max - suffix.length)}${suffix}`;
  }
  taken.add(name);
  return name;
}

/**
 * Compile the IR into the tables the server ships. Pure and deterministic: the same
 * IR, seeds and config give byte-identical rows in resource order.
 */
export function buildMcpServerPlan(
  api: ApiIR,
  seeds: readonly McpOperationSeed[],
  options: { config?: McpServerConfig; version: string; authSchemes: Array<{ name: string; kind: string }>; bin?: string; kit?: Pick<KitIdentity, "envPrefix" | "credentialEnv" | "extraCredentialEnv"> },
): McpServerPlan {
  const config = options.config;
  const identity = mcpServerIdentity(api, config, options.version, options.authSchemes, options.bin, options.kit);
  const takenTools = new Set<string>();
  const takenIds = new Set<string>();
  const takenTitles = new Set<string>();
  const operations: McpOperationRow[] = [];
  // Schema components are written once for the whole plan, one table per mode, and shipped once (G4.9).
  const components = unsharedComponentNames(api);
  const inputDefs = mcpSchemaDefs(components);
  const outputDefs = mcpSchemaDefs(components);
  const calls: Array<{ id: string; call: string }> = [];

  for (const seed of seeds) {
    const { op, resource } = seed;
    // The SDK escapes reserved words (`delete_`); an agent-facing name does not need the escape.
    const verb = seed.verb.replace(/_+$/, "") || seed.verb;
    const id = unique(mcpIdOf(seed), takenIds, 200);
    // The namespace the id names, `orders.items` for `orders.items.list`: what `orders.items.*` and --toolsets select.
    const resourceName = id.includes(".") ? id.slice(0, id.lastIndexOf(".")) : seed.ns;
    // The client model's name when the seed carries it (a lock pins it); otherwise spelled from the namespace and verb.
    const tool = unique(seed.tool ?? `${identity.slug}_${snakeName(seed.ns)}_${snakeName(verb)}`, takenTools, TOOL_NAME_MAX);
    const resourceWords = humanize(seed.ns);
    const singular = humanize(resource.singular || seed.ns);
    const fallbackTitle = `${humanize(verb).replace(/^./, (char) => char.toUpperCase())} ${resourceWords}`;
    const summary = oneLine((op.summary ?? "").replace(/[.\s]+$/, "") || firstSentence(op.description).replace(/[.\s]+$/, "") || fallbackTitle, 140);
    let title = summary.length <= 80 ? summary : fallbackTitle;
    if (takenTitles.has(title)) title = `${title} (${id})`;
    takenTitles.add(title);

    const properties: Json = {};
    const required: string[] = [];
    // Every parameter gets its own argument. A name used twice (a path id and a query
    // id, a query parameter called body) is renamed with its location, so no value is
    // dropped or sent twice; "body" always means the request body.
    const keys = { path: new Map<string, string>(), query: new Map<string, string>(), header: new Map<string, string>(), cookie: new Map<string, string>() };
    const renamed: string[] = [];
    const add = (param: Param, location: keyof typeof keys, always: boolean): void => {
      let key = param.name;
      if (key in properties || (op.body && key === "body") || keys[location].has(param.name)) {
        key = `${location}_${snakeName(param.name)}`;
        for (let index = 2; key in properties; index += 1) key = `${location}_${snakeName(param.name)}_${index}`;
        renamed.push(`${param.name} (${location}) as ${key}`);
      }
      keys[location].set(param.name, key);
      properties[key] = paramSchema(param, api.schemas, inputDefs);
      if (always || param.required) required.push(key);
    };
    for (const param of op.pathParams) add(param, "path", true);
    for (const param of op.queryParams) add(param, "query", false);
    for (const param of op.headerParams) add(param, "header", false);
    for (const param of op.cookieParams) add(param, "cookie", false);
    if (op.body) {
      properties.body = { ...mcpJsonSchema(op.body, api.schemas, true, undefined, 0, inputDefs, true), description: `The ${singular} fields to send.` };
      if (op.bodyRequired) required.push("body");
    }
    const fieldsControl = hasRows(op, api.schemas) && !("fields" in properties);
    if (fieldsControl) {
      properties.fields = {
        type: "array",
        items: { type: "string" },
        description: "Keep only these keys of each returned row, also inside a wrapper object; dot paths reach nested keys. Use it to shrink large results.",
      };
    }
    const idempotencyHeader = [...op.headerParams].find((param) => /^idempotency-key$/i.test(param.name))?.name;
    const idempotencyArg = idempotencyHeader ? keys.header.get(idempotencyHeader) : undefined;

    const example: Json = {};
    for (const param of op.pathParams) example[keys.path.get(param.name) ?? param.name] = param.example ?? exampleValue(param.schema, param.name, 1, api.schemas);
    // A required header or cookie is as required as a query parameter: leave it out and
    // the agent's first copy of the example fails validation.
    const otherLocations = [["query", op.queryParams], ["header", op.headerParams], ["cookie", op.cookieParams]] as const;
    for (const [location, params] of otherLocations) {
      for (const param of params) {
        if (param.required) example[keys[location].get(param.name) ?? param.name] = param.example ?? exampleValue(param.schema, param.name, 1, api.schemas);
      }
    }
    if (op.body && op.bodyRequired) example.body = exampleBody(op, api.schemas);
    // Generator invariant: the example an agent copies names only arguments the schema has, and every required one.
    const unknownKeys = Object.keys(example).filter((key) => !(key in properties));
    const missingKeys = required.filter((key) => !(key in example));
    if (unknownKeys.length || missingKeys.length) {
      throw new Error(`mcp: the example for ${op.method.toUpperCase()} ${op.path} does not match its input schema (unknown ${unknownKeys.join(", ") || "none"}, missing ${missingKeys.join(", ") || "none"})`);
    }

    const preliminary = { id, tool, operationId: op.id, method: op.method.toUpperCase(), path: op.path, resource: resourceName };
    let access = accessOf(op, verb);
    if (access === "write" && (config?.destructive ?? []).some((selector) => selectorMatches(preliminary, selector))) access = "destructive";

    const cursorPaging = Boolean(op.pagination?.style === "cursor" && plainPath(op.pagination.cursorPath) && (op.pagination.location ?? "query") === "query");
    const detail = firstSentence(op.description);
    const exampleText = JSON.stringify(example);
    const parts = [
      sentence(summary),
      detail && sentence(detail) !== sentence(summary) && detail.length <= 200 ? sentence(detail) : "",
      useFor(op.kind, verb, resourceWords, singular),
      required.length ? `Requires ${required.join(", ")}.` : "",
      cursorPaging ? `Returns one page: pass page.next_cursor as ${keys.query.get(op.pagination?.param ?? "") ?? op.pagination?.param} to get the next one.` : "",
      access === "destructive" ? "Destructive: the change cannot be undone." : "",
      idempotencyArg ? `Pass ${idempotencyArg} on every call so a retry cannot apply the write twice.` : "",
      op.deprecated ? "Deprecated: prefer a current operation." : "",
      seed.binaryUpload ? "Binary uploads are not available through this tool; use the SDK." : "",
      exampleText.length <= 220 ? `Example: ${exampleText}` : "",
    ].filter(Boolean);
    let description = parts.join(" ");
    // Over the cap: drop the long detail sentence first, then the example.
    if (description.length > DESCRIPTION_MAX) description = parts.filter((part) => part !== sentence(detail)).join(" ");
    if (description.length > DESCRIPTION_MAX) description = parts.filter((part) => part !== sentence(detail) && !part.startsWith("Example: ")).join(" ");
    description = oneLine(description, DESCRIPTION_MAX);

    const listSibling = seeds.find((other) => other.resource === resource && other.op.kind === "list" && other.op.pathParams.length === 0)
      ?? seeds.find((other) => other.resource === resource && other.op.kind === "list");

    operations.push({
      id,
      operationId: op.id,
      method: op.method.toUpperCase(),
      path: op.path,
      resource: resourceName,
      // A nested kit's docs and its flat deprecated aliases still name the flat namespace; --toolsets accepts both.
      ...(resourceName !== seed.ns ? { namespace: seed.ns } : {}),
      verb,
      kind: op.kind,
      tool,
      title,
      summary,
      description,
      inputSchema: { type: "object", properties, ...(required.length ? { required } : {}), additionalProperties: false },
      outputSchema: {
        type: "object",
        properties: {
          result: mcpJsonSchema(op.success, api.schemas, false, undefined, 0, outputDefs),
          ...(cursorPaging ? {
            page: {
              type: "object",
              description: "Where this page sits in the list.",
              properties: { next_cursor: { type: ["string", "null"] }, has_more: { type: "boolean" }, hint: { type: "string" } },
            },
          } : {}),
          truncated: {
            type: "object",
            description: "Present only when the result was cut to fit the size budget.",
            properties: { reason: { type: "string" }, hint: { type: "string" }, returned_items: { type: "integer" }, total_items: { type: "integer" }, available_fields: { type: "array", items: { type: "string" } } },
          },
          // A notice (fields named keys the result lacks) may also appear. It is left out of
          // the schema, which allows extra keys, to keep the per-tool list small.
        },
      },
      access,
      destructiveHint: access === "destructive" || (access === "write" && !additiveWrite(verb, summary)),
      idempotent: op.idempotent,
      deprecated: Boolean(op.deprecated),
      required,
      example,
      keywords: oneLine([resource.singular, ...Object.keys(properties), op.description ?? ""].join(" "), 300),
      ...(op.pagination ? {
        pagination: {
          style: op.pagination.style,
          param: keys.query.get(op.pagination.param) ?? op.pagination.param,
          ...(op.pagination.limitParam ? { limitParam: keys.query.get(op.pagination.limitParam) ?? op.pagination.limitParam } : {}),
          ...(cursorPaging && plainPath(op.pagination.cursorPath) ? { cursorPath: plainPath(op.pagination.cursorPath) } : {}),
          ...(plainPath(op.pagination.itemsPath) ? { itemsPath: plainPath(op.pagination.itemsPath) } : {}),
        },
      } : {}),
      ...(listSibling ? { listOperation: mcpIdOf(listSibling) } : {}),
      ...(idempotencyArg ? { idempotencyArg } : {}),
      fieldsControl,
      ...(seed.binaryUpload ? { unsupported: `${id} uploads binary data, which JSON tool arguments cannot carry. Use the TypeScript or Python SDK for this call.` } : {}),
    });
    calls.push({ id, call: renamed.length ? renamedCall(seed, keys) : seed.call });
  }

  for (const selector of [...(config?.allowDestructive ?? []), ...(config?.destructive ?? [])]) {
    if (selector !== "*" && !operations.some((row) => selectorMatches(row, selector))) {
      throw new Error(`mcp: ${JSON.stringify(selector)} matches no operation. Use resource.verb (for example ${operations[0]?.id ?? "orders.list"}), resource.*, or "METHOD /path".`);
    }
  }

  const groups: McpGroupRow[] = [];
  const grouped = new Map<string, string>();
  for (const [name, group] of Object.entries(config?.groups ?? {})) {
    const members = operations.filter((row) => group.operations.some((selector) => selectorMatches(row, selector)));
    for (const selector of group.operations) {
      if (!operations.some((row) => selectorMatches(row, selector))) throw new Error(`mcp.groups.${name}: ${JSON.stringify(selector)} matches no operation`);
    }
    for (const row of members) {
      const other = grouped.get(row.id);
      if (other) throw new Error(`mcp.groups: ${row.id} is in both ${other} and ${name}; an operation belongs to one group`);
      grouped.set(row.id, name);
    }
    const verbs = new Set<string>();
    for (const row of members) {
      if (verbs.has(row.verb)) throw new Error(`mcp.groups.${name}: two operations share the action name ${row.verb}; split the group`);
      verbs.add(row.verb);
    }
    groups.push({
      name,
      tool: unique(`${identity.slug}_${snakeName(name)}`, takenTools, TOOL_NAME_MAX),
      title: group.title ?? `${humanize(name).replace(/^./, (char) => char.toUpperCase())} (${identity.title})`,
      description: sentence(oneLine(group.description ?? `Work with ${humanize(name)} in ${identity.title}`, 300)),
      operations: members.map((row) => row.id),
    });
  }
  return { identity, operations, groups, calls, notices: mcpServerNotices(identity, operations), defs: { input: sortedDefs(inputDefs), output: sortedDefs(outputDefs) } };
}

/** Writes that run without an allow list but may change or lose existing data. The operator gates one with mcp.destructive. */
export function ungatedWrites(operations: readonly McpOperationRow[]): McpOperationRow[] {
  return operations.filter((row) => row.access === "write" && row.destructiveHint);
}

function mcpServerNotices(identity: McpServerIdentity, operations: readonly McpOperationRow[]): string[] {
  const notices: string[] = [];
  if (!identity.auth.declared && identity.auth.fallback) {
    notices.push(`mcp: the spec declares no security scheme, so the MCP server sends ${identity.auth.tokenEnv} as ${identity.auth.fallback.header === "authorization" ? "Authorization" : identity.auth.fallback.header}: ${identity.auth.fallback.prefix}<token> when it is set. Set mcp.auth to header:<Name> or none if the API expects something else.`);
  }
  if (identity.baseUrl.includes("{")) {
    notices.push(`mcp: the base URL ${identity.baseUrl} has an unfilled template variable. The server refuses to start until --base-url or ${identity.envPrefix}_BASE_URL sets a real one.`);
  }
  const ungated = ungatedWrites(operations);
  if (ungated.length) {
    const shown = ungated.slice(0, 15).map((row) => row.id).join(", ");
    notices.push(`mcp: ${ungated.length} write${ungated.length === 1 ? "" : "s"} run without an allow list and may change existing data: ${shown}${ungated.length > 15 ? `, and ${ungated.length - 15} more (MCP.md lists them)` : ""}. Add any that can lose data, money or service to mcp.destructive.`);
  }
  return notices;
}

/** The source of the kit's `mcp-server.ts`. */
export function generateMcpServer(plan: McpServerPlan, className: string): string {
  const invoke = plan.calls.map(({ id, call }) => `  ${JSON.stringify(id)}: (client, a, o) => ${call},`).join("\n");
  return `// ${plan.identity.title} MCP server. Generated: regenerate instead of editing.
// Speaks MCP 2026-07-28 and the initialize-based revisions, over stdio and Streamable HTTP.
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { resolve as resolvePath } from "node:path";
import { createInterface } from "node:readline";
import { pathToFileURL } from "node:url";
import { ${className}, type RequestOptions } from "./sdk.ts";

type ApiClient = ${className};
type ClientSettings = { baseUrl: string; headers: Record<string, string>; token?: string; auth?: Record<string, unknown> };

${nativeNewClient(className, "ClientSettings")}

export const SERVER: ServerIdentity = ${JSON.stringify(plan.identity, null, 2)};

// Parsed from text, not written as a literal: on a large API the compiler cannot
// represent the type of a literal this size, and JSON.parse is faster to load.
export const OPERATIONS = JSON.parse(${JSON.stringify(JSON.stringify(plan.operations))}) as OperationRow[];

// Every schema component once, per mode. Each tool schema gets the entries it reaches as its $defs on load.
const SCHEMA_DEFS = JSON.parse(${JSON.stringify(JSON.stringify(plan.defs))}) as SchemaDefs;
withSchemaDefs(OPERATIONS, SCHEMA_DEFS);

export const GROUPS = JSON.parse(${JSON.stringify(JSON.stringify(plan.groups))}) as GroupRow[];

const INVOKE: Record<string, (client: ApiClient, a: Args, o: RequestOptions) => Promise<unknown>> = {
${invoke}
};
${MCP_SERVER_RUNTIME}`;
}

export function mcpServerBinName(npmBin: string): string {
  return `${npmBin}-mcp`;
}

export function generateMcpServerBin(): string {
  return `#!/usr/bin/env node
import { main } from "../dist/mcp-server.mjs";

main().catch((error) => {
  process.stderr.write(JSON.stringify({ event: "fatal", message: error && error.message ? error.message : String(error) }) + "\\n");
  process.exit(1);
});
`;
}

/** `MCP.md`: how to install, configure and restrict the server. Written for the kit's users. */
export function generateMcpDoc(plan: McpServerPlan, names: { npm: string; bin: string }): string {
  const { identity, operations, groups } = plan;
  const prefix = identity.envPrefix;
  const hasAuth = identity.auth.schemes.length > 0 || operations.length > 0;
  const env = `${identity.auth.tokenEnv}=...`;
  const destructive = operations.filter((row) => row.access === "destructive");
  const ungated = ungatedWrites(operations);
  const reads = operations.filter((row) => row.access === "read").length;
  const stdioConfig = {
    mcpServers: {
      [identity.name]: { command: "npx", args: ["-y", "-p", names.npm, names.bin], env: { [identity.auth.tokenEnv]: `<your ${identity.title} credential>` } },
    },
  };
  const lines = [
    `# ${identity.title} MCP server`,
    "",
    `Lets an AI agent call the ${identity.title} API. It ships in this package as \`${names.bin}\` and speaks MCP 2026-07-28 (stateless) and the older initialize-based revisions (${["2025-11-25", "2025-06-18", "2025-03-26"].join(", ")}), over stdio and Streamable HTTP.`,
    "",
    "## Install",
    "",
    "Claude Code:",
    "",
    "```bash",
    `claude mcp add ${identity.name} -e ${env} -- npx -y -p ${names.npm} ${names.bin}`,
    "```",
    "",
    "Cursor, VS Code, Claude Desktop and any client that reads an `mcpServers` block:",
    "",
    "```json",
    JSON.stringify(stdioConfig, null, 2),
    "```",
    "",
    "Over HTTP on your own machine (`--auth env`: every call uses the credential in the server's environment, so it only listens on loopback):",
    "",
    "```bash",
    `${env} npx -y -p ${names.npm} ${names.bin} --transport http --port 3000`,
    `claude mcp add --transport http ${identity.name} http://127.0.0.1:3000/mcp`,
    `codex mcp add ${identity.name} --url http://127.0.0.1:3000/mcp`,
    "```",
    "",
    "Over HTTP for a shared or remote server, each caller sends a token that your verifier checks and maps to an API credential:",
    "",
    "```bash",
    `npx -y -p ${names.npm} ${names.bin} --transport http --host 0.0.0.0 --port 3000 --auth bearer --verify-module ./verify.mjs`,
    "```",
    "",
    "## What the agent sees",
    "",
    `This API has ${operations.length} operations (${reads} read, ${operations.length - reads} write). The server exposes them in one of two ways. The default here is \`${identity.defaultMode}\`.`,
    "",
    "| Mode | Tools | Use it when |",
    "| --- | --- | --- |",
    `| \`tools\` | One per operation${groups.length ? " or configured group" : ""}, named \`${identity.slug}_<resource>_<action>\` | The API is small, or the client loads tool schemas on demand |`,
    `| \`search\` | \`${identity.slug}_search_operations\`, \`${identity.slug}_describe_operation\`, \`${identity.slug}_read\`, \`${identity.slug}_write\` | The API is large: the tool list stays the same size however many operations exist |`,
    "",
    "Run with `--list-tools` to print the exact tool list and its size for a configuration.",
    "",
    "Every tool carries a title, a description written for a model, a strict input schema, an output schema, and the four safety hints (read-only, destructive, idempotent, open-world). Arguments are checked before any request is sent; a wrong argument comes back as an error that names the field.",
    "",
    "## Safety",
    "",
    "- Destructive operations are off. They are not listed and cannot be called until you allow them by name.",
    destructive.length
      ? `- This API has ${destructive.length}: ${destructive.slice(0, 12).map((row) => `\`${row.id}\``).join(", ")}${destructive.length > 12 ? ", ..." : ""}. Enable one with \`--allow-destructive ${destructive[0]?.id}\`, or all with \`--allow-destructive '*'\`.`
      : "- This API has none.",
    "- An operation counts as destructive when it uses DELETE, or its name or path says it deletes, wipes, resets, powers off, detaches, cancels, refunds, transfers or similar, or its summary says the change is permanent.",
    ...(ungated.length
      ? [`- ${ungated.length} other write${ungated.length === 1 ? "" : "s"} run${ungated.length === 1 ? "s" : ""} without an allow list and may change existing data (their tools carry \`destructiveHint: true\`, so a client that confirms destructive tools asks first): ${ungated.slice(0, 40).map((row) => `\`${row.id}\``).join(", ")}${ungated.length > 40 ? ", ..." : ""}. To gate one, list it under \`mcp.destructive\` in the generator config and regenerate.`]
      : []),
    "- `--read-only` exposes read operations only and wins over every allow list.",
    "- `--toolsets` and `--tools` limit the surface to named resources or operations.",
    "- The credential is read from the environment by the server. It is never an argument, never in a tool result, and never in a log line. Logs go to stderr as JSON.",
    "- A write that times out is reported as outcome unknown, with the instruction to read before retrying. The server adds no retries of its own.",
    "",
    "## Results",
    "",
    `- A result is \`{ "result": ... }\`: the API response as the SDK returns it, as text and as structured content.`,
    "- Lists return one page. `page.next_cursor` and `page.hint` say how to get the next one.",
    `- A result over the budget (${identity.maxResultTokens} tokens by default, counted on the whole tool result, which carries the JSON twice: as text and as structured content) is cut and marked with \`truncated\`, which says what was dropped and how to get it. The same budget holds \`${identity.slug}_describe_operation\`: a large operation loses its output schema first, then the depth of its input schema, and says so.`,
    "- Pass `fields` to keep only the keys you need.",
    "- An error is `{ \"error\": {...}, \"next_steps\": [...] }` with the status, the field at fault when the API names one, and what to do next.",
    "",
    "## Options",
    "",
    "A flag beats its environment variable; the environment beats the generated default.",
    "",
    "| Flag | Environment | Meaning |",
    "| --- | --- | --- |",
    `| \`--transport stdio\\|http\` | \`${prefix}_MCP_TRANSPORT\` | How clients connect. Default \`stdio\`. |`,
    `| \`--mode tools\\|search\` | \`${prefix}_MCP_MODE\` | Tool surface. Default \`${identity.defaultMode}\`. |`,
    `| \`--read-only\` | \`${prefix}_MCP_READ_ONLY\` | Read operations only. |`,
    `| \`--toolsets a,b\` | \`${prefix}_MCP_TOOLSETS\` | Limit to these resources. |`,
    `| \`--tools a,b\` | \`${prefix}_MCP_TOOLS\` | Limit to these tools or operations. |`,
    `| \`--allow-destructive a,b\` | \`${prefix}_MCP_ALLOW_DESTRUCTIVE\` | Destructive operations to enable. |`,
    `| \`--base-url url\` | \`${prefix}_BASE_URL\` | API base URL. Default \`${identity.baseUrl}\`. |`,
    `| \`--max-result-tokens n\` | \`${prefix}_MCP_MAX_RESULT_TOKENS\` | Budget for one whole tool result, both copies. |`,
    `| \`--timeout-ms n\` | \`${prefix}_MCP_TIMEOUT_MS\` | Wall clock for one call. |`,
    `| \`--host\`, \`--port\`, \`--path\` | \`${prefix}_MCP_HOST\`, \`${prefix}_MCP_PORT\`, \`${prefix}_MCP_PATH\` | HTTP bind address. Default \`127.0.0.1:3000/mcp\`. |`,
    `| \`--auth env\\|bearer\\|passthrough\` | \`${prefix}_MCP_AUTH\` | HTTP only. See below. |`,
    `| \`--verify-module file\` | \`${prefix}_MCP_VERIFY_MODULE\` | HTTP bearer mode. Module exporting \`verifyToken\`. |`,
    `| \`--allow-unauthenticated\` | \`${prefix}_MCP_ALLOW_UNAUTHENTICATED\` | HTTP with \`--auth env\` off loopback. Anyone who reaches the port calls the API as you. |`,
    `| \`--public-url url\` | \`${prefix}_MCP_PUBLIC_URL\` | HTTP only. The URL clients use. |`,
    `| \`--allowed-origins a,b\` | \`${prefix}_MCP_ALLOWED_ORIGINS\` | HTTP only. Browser origins besides localhost. |`,
    "",
    "## Credentials",
    "",
    ...(hasAuth && identity.auth.schemes.length
      ? [
          `Set \`${identity.auth.tokenEnv}\` in the server's environment.`,
          ...(identity.auth.schemes.length > 1
            ? ["", "This API declares several security schemes. Set the ones your calls need:", "", ...identity.auth.schemes.map((scheme) => `- \`${scheme.env}\`: ${scheme.name} (${scheme.kind})`)]
            : []),
        ]
      : identity.auth.declared
        ? [`Set \`${identity.auth.tokenEnv}\` in the server's environment.`]
        : identity.auth.fallback
          ? [`The API's spec declares no authentication scheme. When \`${identity.auth.tokenEnv}\` is set, the server sends it on every request as \`${identity.auth.fallback.header === "authorization" ? "Authorization" : identity.auth.fallback.header}: ${identity.auth.fallback.prefix}<token>\`. If the API expects it elsewhere, set \`mcp.auth\` to \`header:<Name>\` in the generator config and regenerate.`]
          : ["The API's spec declares no authentication and this server was generated with `mcp.auth: none`, so it sends no credential."]),
    "",
    "## HTTP and authorization",
    "",
    "The HTTP transport binds to 127.0.0.1, checks the `Origin` header, answers each POST with one JSON reply, and checks the `MCP-Protocol-Version`, `Mcp-Method` and `Mcp-Name` headers against the body. Closing the connection cancels the call.",
    "",
    "- `--auth env` (default): every caller uses the server's own credential. Local only: with a `--host` other than loopback the server refuses to start unless `--allow-unauthenticated` is passed, and then logs a warning.",
    "- `--auth bearer`: every request must carry `Authorization: Bearer <token>`. A request without one, or with one the verifier rejects, gets `401` with a `WWW-Authenticate` challenge. The verifier (`--verify-module ./verify.mjs`, exporting `verifyToken(token, request)`) returns the API credential for that request; the inbound token itself never reaches the API. Bearer mode refuses to start without a verifier.",
    "- `--auth passthrough`: the caller's bearer token is sent to the API unchanged and the API decides. The MCP authorization spec forbids a server from passing a client's token on, so this is only for API-key setups, and it is refused when an authorization server is configured.",
    identity.authorization
      ? `- OAuth: the server publishes RFC 9728 metadata at \`/.well-known/oauth-protected-resource\` naming ${identity.authorization.servers.map((server) => `\`${server}\``).join(", ")}, and the 401 challenge points clients at it.`
      : "- OAuth: name your authorization servers in the generator config (`mcp.authorization.servers`) and the server publishes RFC 9728 metadata at `/.well-known/oauth-protected-resource`, with the 401 challenge pointing clients at it.",
    "- Token validation is yours to supply, as `--verify-module` or `createHttpHandler(state, { verifyToken })`: it must check that the token was issued for this server (audience) and return the API credential to use, or nothing to reject.",
    "",
    "## Embed it",
    "",
    "```js",
    `import { createState, resolveConfig, createHttpHandler, serveStdio } from "${names.npm}/mcp-server";`,
    "",
    "const state = createState(resolveConfig([\"--read-only\"]));",
    "const handler = createHttpHandler(state, { verifyToken: async (token) => lookUpApiKey(token) });",
    "```",
    "",
  ];
  return `${lines.join("\n")}`;
}
