/**
 * The static half of every generated `mcp-server.ts`. The emitter in
 * `mcp-server.ts` writes a header (imports, SERVER, OPERATIONS, GROUPS, INVOKE,
 * newClient) and appends this text unchanged, so the protocol, transport, safety
 * and result-shaping code is the same in every kit and is tested once.
 *
 * Rules for editing: this is TypeScript source held in a String.raw literal. It must
 * not contain a backtick or a dollar-brace, must compile under the kit's strict
 * tsconfig, and may import nothing: the header owns the import list.
 */
export const MCP_SERVER_RUNTIME = String.raw`
// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type Args = Record<string, unknown>;
export type JsonSchema = Record<string, unknown>;
export type Access = "read" | "write" | "destructive";
export type ServerMode = "tools" | "search";

export interface OperationRow {
  /** Stable key: resource.verb. The same names the SDK and CLI use. */
  id: string;
  operationId: string;
  method: string;
  path: string;
  resource: string;
  /** The flat namespace, when the resource is a nested chain (agents.automations is agentsAutomations). */
  namespace?: string;
  verb: string;
  kind: string;
  tool: string;
  title: string;
  summary: string;
  description: string;
  inputSchema: JsonSchema;
  outputSchema?: JsonSchema;
  access: Access;
  /** The MCP hint: true for a gated operation and for a write that may change or lose existing data. */
  destructiveHint: boolean;
  idempotent: boolean;
  deprecated: boolean;
  required: string[];
  example: Args;
  keywords: string;
  pagination?: { style: string; param: string; limitParam?: string; cursorPath?: string; itemsPath?: string };
  /** The list operation of the same resource, named in a 404 hint. */
  listOperation?: string;
  /** The argument that carries the API's idempotency key, when the spec declares one. */
  idempotencyArg?: string;
  /** True when the "fields" argument is this server's row selector, not an API parameter. */
  fieldsControl: boolean;
  /** Set when the JSON tool boundary cannot carry the request (binary upload). */
  unsupported?: string;
}

export interface GroupRow {
  name: string;
  tool: string;
  title: string;
  description: string;
  operations: string[];
}

export interface ServerIdentity {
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
  defaultMode: ServerMode;
  maxResultTokens: number;
  allowDestructive: string[];
  auth: {
    tokenEnv: string;
    schemes: Array<{ name: string; env: string; kind: string }>;
    /** True when the spec declares how to authenticate; the SDK then attaches the credential. */
    declared: boolean;
    /** For a spec that declares nothing: the header this server puts the credential in, if any. */
    fallback?: { header: string; prefix: string };
  };
  authorization?: { servers: string[]; scopes: string[] };
}

export interface ToolAnnotations {
  title: string;
  readOnlyHint: boolean;
  destructiveHint: boolean;
  idempotentHint: boolean;
  openWorldHint: boolean;
}

export interface ToolDefinition {
  name: string;
  title: string;
  description: string;
  inputSchema: JsonSchema;
  outputSchema?: JsonSchema;
  annotations: ToolAnnotations;
}

export interface ToolResult {
  content: Array<{ type: "text"; text: string }>;
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
}

export interface ServerConfig {
  mode: ServerMode;
  readOnly: boolean;
  toolsets?: string[];
  tools?: string[];
  allowDestructive: string[];
  baseUrl: string;
  maxResultTokens: number;
  timeoutMs: number;
  transport: "stdio" | "http";
  host: string;
  port: number;
  path: string;
  /**
   * HTTP only. env: every caller uses the server's own credential (local use).
   * bearer: each request carries a token that a verifier checks and maps to the API
   * credential. passthrough: the caller's bearer is sent to the API unchanged, which
   * the MCP authorization spec forbids; for API-key setups only.
   */
  auth: "env" | "bearer" | "passthrough";
  /** HTTP only. Accept off-loopback callers while every call runs with the server's own credential. */
  allowUnauthenticated: boolean;
  /** HTTP only. Module whose verifyToken export checks bearer tokens. */
  verifyModule?: string;
  publicUrl?: string;
  allowedOrigins: string[];
  env: Record<string, string | undefined>;
  log: (line: Record<string, unknown>) => void;
}

export interface CallContext {
  signal?: AbortSignal;
  /** Per-request upstream credential (HTTP bearer mode). Never logged. */
  token?: string;
}

interface ToolHandler {
  definition: ToolDefinition;
  run: (args: Args, ctx: CallContext) => Promise<ToolResult>;
}

export interface Surface {
  mode: ServerMode;
  tools: ToolDefinition[];
  handlers: Map<string, ToolHandler>;
  /** Operations reachable through this surface, after every filter. */
  operations: OperationRow[];
}

/** Tool arguments arrive as JSON, so the SDK's typed slots are cast at this boundary. */
function arg<T>(args: Args, name: string): T {
  return args[name] as T;
}

function pick<T>(args: Args, names: readonly string[]): T {
  return Object.fromEntries(names.map((name) => [name, args[name]] as const).filter(([, value]) => value !== undefined && value !== null)) as T;
}

/** pick for renamed arguments: [wire name, argument key] pairs. */
function pickAs<T>(args: Args, pairs: ReadonlyArray<readonly [string, string]>): T {
  return Object.fromEntries(pairs.map(([wire, key]) => [wire, args[key]] as const).filter(([, value]) => value !== undefined && value !== null)) as T;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The estimate every budget in this file uses: four characters per token. */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}

/**
 * True when the whole tool result for this payload fits maxResultTokens. A result
 * travels twice, as escaped text and as structuredContent, so the budget is checked
 * against the serialized tool result, not against one copy.
 */
export function fitsBudget(payload: Record<string, unknown>, config: ServerConfig): boolean {
  return JSON.stringify(ok(payload)).length <= config.maxResultTokens * 4;
}

// ---------------------------------------------------------------------------
// Configuration: flags beat environment, environment beats generated defaults
// ---------------------------------------------------------------------------

const FLAG_SPECS: Array<{ flag: string; env: string; value: string; help: string }> = [
  { flag: "--transport", env: "MCP_TRANSPORT", value: "stdio|http", help: "How clients connect. Default stdio." },
  { flag: "--mode", env: "MCP_MODE", value: "tools|search", help: "tools: one tool per operation. search: a fixed set that searches, describes and calls operations." },
  { flag: "--read-only", env: "MCP_READ_ONLY", value: "", help: "Expose and run read operations only. Wins over every allow list." },
  { flag: "--toolsets", env: "MCP_TOOLSETS", value: "a,b", help: "Limit the surface to these resources." },
  { flag: "--tools", env: "MCP_TOOLS", value: "a,b", help: "Limit the surface to these tools or operations." },
  { flag: "--allow-destructive", env: "MCP_ALLOW_DESTRUCTIVE", value: "a,b|*", help: "Destructive operations to enable. Denied unless listed." },
  { flag: "--base-url", env: "BASE_URL", value: "url", help: "API base URL." },
  { flag: "--max-result-tokens", env: "MCP_MAX_RESULT_TOKENS", value: "n", help: "Budget for one whole tool result (text and structured copies together). Larger results are cut and marked." },
  { flag: "--timeout-ms", env: "MCP_TIMEOUT_MS", value: "n", help: "Wall clock for one tool call, passed to the API request." },
  { flag: "--host", env: "MCP_HOST", value: "host", help: "HTTP bind address. Default 127.0.0.1." },
  { flag: "--port", env: "MCP_PORT", value: "n", help: "HTTP port. Default 3000." },
  { flag: "--path", env: "MCP_PATH", value: "/mcp", help: "HTTP endpoint path." },
  { flag: "--auth", env: "MCP_AUTH", value: "env|bearer|passthrough", help: "HTTP only. env: every caller uses the server's own credential; loopback only. bearer: each request carries a token that --verify-module checks. passthrough: send the caller's token to the API unchanged (not MCP-conforming)." },
  { flag: "--verify-module", env: "MCP_VERIFY_MODULE", value: "file", help: "HTTP bearer mode. A module exporting verifyToken(token, request) that returns the API credential for a valid token, or nothing." },
  { flag: "--public-url", env: "MCP_PUBLIC_URL", value: "url", help: "HTTP only. The URL clients reach this endpoint at, used in authorization metadata." },
  { flag: "--allowed-origins", env: "MCP_ALLOWED_ORIGINS", value: "a,b", help: "HTTP only. Browser origins allowed besides localhost." },
];

function splitList(value: string | undefined): string[] | undefined {
  if (value === undefined) return undefined;
  const items = value.split(",").map((item) => item.trim()).filter(Boolean);
  return items.length ? items : undefined;
}

function truthy(value: string | undefined): boolean {
  return value !== undefined && /^(1|true|yes|on)$/i.test(value.trim());
}

export function usage(): string {
  const prefix = SERVER.envPrefix;
  const lines = [
    SERVER.title + " MCP server " + SERVER.version,
    "",
    "Usage: " + SERVER.bin + " [options]",
    "",
    "Options (each has an environment twin; a flag beats the environment):",
  ];
  for (const spec of FLAG_SPECS) {
    const left = (spec.flag + (spec.value ? " <" + spec.value + ">" : "")).padEnd(34);
    lines.push("  " + left + prefix + "_" + spec.env);
    lines.push("      " + spec.help);
  }
  lines.push("  --allow-unauthenticated           " + prefix + "_MCP_ALLOW_UNAUTHENTICATED");
  lines.push("      HTTP with --auth env only. Serve callers beyond this machine with the server's own credential. Anyone who reaches the port can then call the API as you.");
  lines.push("  --list-tools                      Print the tool list this configuration exposes, then exit.");
  lines.push("  --version, --help");
  lines.push("");
  lines.push("Credentials (never passed as flags):");
  if (!SERVER.auth.declared) {
    lines.push(SERVER.auth.fallback
      ? "  " + SERVER.auth.tokenEnv + "    API credential, sent as " + credentialHeaderText() + " when set. The API's spec declares no authentication scheme."
      : "  none: the API's spec declares no authentication and this server sends no credential.");
  } else {
    lines.push("  " + SERVER.auth.tokenEnv + "    API credential.");
    if (SERVER.auth.schemes.length > 1) {
      lines.push("  One per security scheme, when the API needs several:");
      for (const scheme of SERVER.auth.schemes) lines.push("  " + scheme.env + "    credential for security scheme " + scheme.name + " (" + scheme.kind + ").");
    }
  }
  return lines.join("\n") + "\n";
}

/** How the fallback credential travels, for messages: "Authorization: Bearer <token>". */
function credentialHeaderText(): string {
  const fallback = SERVER.auth.fallback;
  if (!fallback) return "nothing";
  return (fallback.header === "authorization" ? "Authorization" : fallback.header) + ": " + fallback.prefix + "<token>";
}

export function resolveConfig(argv: readonly string[] = [], env: Record<string, string | undefined> = process.env): ServerConfig {
  const flags = new Map<string, string>();
  for (let index = 0; index < argv.length; index += 1) {
    const raw = argv[index] ?? "";
    if (!raw.startsWith("--")) throw new Error("unexpected argument " + raw + ". Run with --help.");
    const eq = raw.indexOf("=");
    const name = eq === -1 ? raw : raw.slice(0, eq);
    if (name === "--read-only" || name === "--allow-unauthenticated" || name === "--list-tools" || name === "--help" || name === "--version") {
      flags.set(name, eq === -1 ? "true" : raw.slice(eq + 1));
      continue;
    }
    if (!FLAG_SPECS.some((spec) => spec.flag === name)) throw new Error("unknown option " + name + ". Run with --help.");
    if (eq !== -1) flags.set(name, raw.slice(eq + 1));
    else {
      const value = argv[index + 1];
      if (value === undefined) throw new Error("option " + name + " needs a value");
      flags.set(name, value);
      index += 1;
    }
  }
  const read = (flag: string): string | undefined => {
    const spec = FLAG_SPECS.find((row) => row.flag === flag);
    const fromEnv = spec ? env[SERVER.envPrefix + "_" + spec.env] : undefined;
    return flags.get(flag) ?? (fromEnv === "" ? undefined : fromEnv);
  };
  const number = (flag: string, fallback: number, min: number): number => {
    const raw = read(flag);
    if (raw === undefined) return fallback;
    const value = Number(raw);
    if (!Number.isFinite(value) || value < min) throw new Error("option " + flag + " must be a number of at least " + min + ", got " + raw);
    return Math.floor(value);
  };
  const mode = read("--mode") ?? SERVER.defaultMode;
  if (mode !== "tools" && mode !== "search") throw new Error("option --mode must be tools or search, got " + mode);
  const transport = read("--transport") ?? "stdio";
  if (transport !== "stdio" && transport !== "http") throw new Error("option --transport must be stdio or http, got " + transport);
  const auth = read("--auth") ?? "env";
  if (auth !== "env" && auth !== "bearer" && auth !== "passthrough") throw new Error("option --auth must be env, bearer or passthrough, got " + auth);
  if (auth === "passthrough" && SERVER.authorization) {
    throw new Error("--auth passthrough sends the caller's token to the API, which the MCP authorization spec forbids for a server that names an authorization server. Use --auth bearer with --verify-module.");
  }
  const path = read("--path") ?? "/mcp";
  return {
    mode,
    readOnly: truthy(read("--read-only")),
    toolsets: splitList(read("--toolsets")),
    tools: splitList(read("--tools")),
    allowDestructive: [...SERVER.allowDestructive, ...(splitList(read("--allow-destructive")) ?? [])],
    baseUrl: read("--base-url") ?? SERVER.baseUrl,
    maxResultTokens: number("--max-result-tokens", SERVER.maxResultTokens, 200),
    timeoutMs: number("--timeout-ms", 60000, 100),
    transport,
    host: read("--host") ?? "127.0.0.1",
    port: number("--port", 3000, 0),
    path: path.startsWith("/") ? path : "/" + path,
    auth,
    allowUnauthenticated: truthy(flags.get("--allow-unauthenticated") ?? env[SERVER.envPrefix + "_MCP_ALLOW_UNAUTHENTICATED"]),
    verifyModule: read("--verify-module"),
    publicUrl: read("--public-url"),
    allowedOrigins: splitList(read("--allowed-origins")) ?? [],
    env,
    // stdout is the stdio transport. Every log line goes to stderr, as one JSON object.
    log: (line) => { process.stderr.write(JSON.stringify(line) + "\n"); },
  };
}

// ---------------------------------------------------------------------------
// Safety gates
// ---------------------------------------------------------------------------

/** A resource selector names the row's resource, or its flat namespace in a nested kit. */
function inResource(row: OperationRow, name: string): boolean {
  return row.resource === name || row.namespace === name;
}

function selectorMatches(row: OperationRow, selector: string): boolean {
  if (selector === "*") return true;
  if (selector === row.id || selector === row.tool || selector === row.operationId) return true;
  if (selector === row.method + " " + row.path) return true;
  if (selector.endsWith(".*") && inResource(row, selector.slice(0, -2))) return true;
  return false;
}

export function destructiveAllowed(row: OperationRow, config: ServerConfig): boolean {
  return config.allowDestructive.some((selector) => selectorMatches(row, selector));
}

/** Why an operation cannot run under this configuration, or undefined when it can. */
export function blockedReason(row: OperationRow, config: ServerConfig): string | undefined {
  if (row.unsupported) return row.unsupported;
  if (config.readOnly && row.access !== "read") {
    return row.id + " changes data and this server runs in read-only mode. Ask the operator to restart it without --read-only.";
  }
  if (row.access === "destructive" && !destructiveAllowed(row, config)) {
    return row.id + " is destructive and is not on this server's allow list. The operator enables it with --allow-destructive " + row.id + " (or " + SERVER.envPrefix + "_MCP_ALLOW_DESTRUCTIVE). Do not look for another way to do it; tell the user.";
  }
  return undefined;
}

function groupSelected(row: OperationRow, selector: string): boolean {
  return GROUPS.some((group) => (group.tool === selector || group.name === selector) && group.operations.includes(row.id));
}

function inScope(row: OperationRow, config: ServerConfig): boolean {
  if (config.toolsets && !config.toolsets.some((name) => inResource(row, name))) return false;
  if (config.tools && !config.tools.some((selector) => selectorMatches(row, selector) || groupSelected(row, selector))) return false;
  return true;
}

function closest(name: string, candidates: string[]): string[] {
  const shared = (left: string, right: string): number => { let index = 0; while (index < left.length && left[index] === right[index]) index += 1; return index; };
  const lower = name.toLowerCase();
  return [...new Set(candidates)]
    .map((candidate) => ({ candidate, score: shared(lower, candidate.toLowerCase()) + (candidate.toLowerCase().includes(lower) || lower.includes(candidate.toLowerCase()) ? 3 : 0) }))
    .filter((item) => item.score >= 3)
    .sort((left, right) => right.score - left.score || left.candidate.localeCompare(right.candidate))
    .slice(0, 3)
    .map((item) => item.candidate);
}

/** A runtime selector that matches nothing is a typo; an empty or unguarded server must not be the result. */
export function checkSelectors(config: ServerConfig): void {
  const check = (flag: string, selectors: string[] | undefined, matches: (selector: string) => boolean, names: string[]): void => {
    for (const selector of selectors ?? []) {
      if (selector === "*" || matches(selector)) continue;
      const near = closest(selector, names);
      throw new Error(flag + " " + selector + " matches no operation." + (near.length ? " Did you mean " + near.join(", ") + "?" : " Run with --list-tools --mode search, or see " + SERVER.slug + "_search_operations."));
    }
  };
  const ids = OPERATIONS.flatMap((row) => [row.id, row.tool]);
  check("--toolsets", config.toolsets, (selector) => OPERATIONS.some((row) => inResource(row, selector)), OPERATIONS.map((row) => row.resource));
  check("--tools", config.tools, (selector) => OPERATIONS.some((row) => selectorMatches(row, selector) || groupSelected(row, selector)), [...ids, ...GROUPS.map((group) => group.tool)]);
  check("--allow-destructive", config.allowDestructive, (selector) => OPERATIONS.some((row) => selectorMatches(row, selector)), OPERATIONS.filter((row) => row.access === "destructive").map((row) => row.id));
}

// ---------------------------------------------------------------------------
// Argument validation: a small JSON Schema 2020-12 subset, enough for the
// schemas this generator emits. Violations name the JSON path.
// ---------------------------------------------------------------------------

function typeOf(value: unknown): string {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  if (typeof value === "number") return Number.isInteger(value) ? "integer" : "number";
  return typeof value;
}

function typeMatches(expected: string, value: unknown): boolean {
  const actual = typeOf(value);
  return expected === actual || (expected === "number" && actual === "integer");
}

/** The schema components of the module, once per mode; a tool schema refers to them as #/$defs/<key>. */
export interface SchemaDefs {
  input: Record<string, JsonSchema>;
  output: Record<string, JsonSchema>;
}

/** Every "#/$defs/<key>" key a schema node refers to, without entering its $defs. */
function refKeys(node: unknown, out: Set<string>): Set<string> {
  if (Array.isArray(node)) {
    for (const item of node) refKeys(item, out);
  } else if (isRecord(node)) {
    for (const [key, item] of Object.entries(node)) {
      if (key === "$ref" && typeof item === "string" && item.startsWith("#/$defs/")) out.add(refToken(item));
      else if (key !== "$defs") refKeys(item, out);
    }
  }
  return out;
}

function refToken(ref: string): string {
  return decodeURIComponent(ref.slice("#/$defs/".length)).replace(/~1/g, "/").replace(/~0/g, "~");
}

/** The entry a local ref names in the root schema's $defs, or undefined. */
export function schemaAt(root: unknown, ref: string): JsonSchema | undefined {
  if (!isRecord(root) || !ref.startsWith("#/$defs/") || !isRecord(root.$defs)) return undefined;
  const entry = (root.$defs as Record<string, unknown>)[refToken(ref)];
  return isRecord(entry) ? entry : undefined;
}

/**
 * Gives each tool schema the $defs entries it reaches, shared from the module's one table, so every
 * schema a client receives is whole JSON Schema 2020-12 and the generated module holds each component
 * once. Keys are sorted, so a schema does not depend on load order.
 */
export function withSchemaDefs(rows: OperationRow[], defs: SchemaDefs): void {
  const direct = new Map<string, Set<string>>();
  const rooted = (schema: JsonSchema, table: Record<string, JsonSchema>): JsonSchema => {
    const reached = new Set<string>();
    const pending = [...refKeys(schema, new Set())];
    while (pending.length) {
      const key = pending.pop()!;
      if (reached.has(key) || !table[key]) continue;
      reached.add(key);
      const cacheKey = (table === defs.input ? "i:" : "o:") + key;
      let next = direct.get(cacheKey);
      if (!next) {
        next = refKeys(table[key], new Set());
        direct.set(cacheKey, next);
      }
      pending.push(...next);
    }
    if (!reached.size) return schema;
    return { ...schema, $defs: Object.fromEntries([...reached].sort().map((key) => [key, table[key]!])) };
  };
  for (const row of rows) {
    row.inputSchema = rooted(row.inputSchema, defs.input);
    if (row.outputSchema) row.outputSchema = rooted(row.outputSchema, defs.output);
  }
}

export function validateSchema(schema: JsonSchema, value: unknown, path: string, issues: string[], root: JsonSchema = schema, hops = 0): void {
  if (issues.length >= 8) return;
  const at = path || "arguments";
  if (typeof schema.$ref === "string") {
    const target = schemaAt(root, schema.$ref);
    if (!target || hops > 32) {
      issues.push(at + ": schema reference " + schema.$ref + " does not resolve");
      return;
    }
    validateSchema(target, value, path, issues, root, hops + 1);
    return;
  }
  if (Array.isArray(schema.anyOf)) {
    const variants = schema.anyOf as JsonSchema[];
    const ok = variants.some((variant) => { const local: string[] = []; validateSchema(variant, value, path, local, root); return local.length === 0; });
    if (!ok) issues.push(at + ": matches none of the " + variants.length + " allowed shapes");
    return;
  }
  const declared = schema.type;
  if (declared !== undefined) {
    const types = Array.isArray(declared) ? (declared as string[]) : [declared as string];
    if (!types.some((type) => typeMatches(type, value))) {
      issues.push(at + ": expected " + types.join(" or ") + ", got " + typeOf(value));
      return;
    }
  }
  if (Array.isArray(schema.enum) && !(schema.enum as unknown[]).some((item) => item === value)) {
    issues.push(at + ": must be one of " + (schema.enum as unknown[]).map((item) => JSON.stringify(item)).join(", "));
    return;
  }
  if (typeof value === "number") {
    if (typeof schema.minimum === "number" && value < schema.minimum) issues.push(at + ": must be at least " + schema.minimum);
    if (typeof schema.maximum === "number" && value > schema.maximum) issues.push(at + ": must be at most " + schema.maximum);
  }
  if (typeof value === "string") {
    if (typeof schema.minLength === "number" && value.length < schema.minLength) issues.push(at + ": must have at least " + schema.minLength + " characters");
    if (typeof schema.maxLength === "number" && value.length > schema.maxLength) issues.push(at + ": must have at most " + schema.maxLength + " characters");
  }
  if (Array.isArray(value) && isRecord(schema.items)) {
    value.forEach((item, index) => validateSchema(schema.items as JsonSchema, item, (path ? path : "") + "[" + index + "]", issues, root));
  }
  if (isRecord(value)) {
    const properties = isRecord(schema.properties) ? (schema.properties as Record<string, JsonSchema>) : {};
    for (const name of Array.isArray(schema.required) ? (schema.required as string[]) : []) {
      if (value[name] === undefined) issues.push((path ? path + "." : "") + name + ": is required");
    }
    for (const [name, item] of Object.entries(value)) {
      const child = properties[name];
      if (child) {
        if (item !== undefined) validateSchema(child, item, (path ? path + "." : "") + name, issues, root);
      } else if (schema.additionalProperties === false) {
        const known = Object.keys(properties);
        issues.push((path ? path + "." : "") + name + ": is not a known field" + (known.length ? ". Known fields: " + known.slice(0, 20).join(", ") : ""));
      }
    }
  }
}

// ---------------------------------------------------------------------------
// Result shaping: field selection, pagination hints, size budget
// ---------------------------------------------------------------------------

function readPath(value: unknown, path: string | undefined): unknown {
  if (!path) return value;
  let current: unknown = value;
  for (const key of path.split(".")) {
    if (!isRecord(current)) return undefined;
    current = current[key];
  }
  return current;
}

function projectOne(value: unknown, fields: string[]): unknown {
  if (!isRecord(value)) return value;
  const out: Record<string, unknown> = {};
  for (const field of fields) {
    const [head, ...rest] = field.split(".");
    if (head === undefined || !(head in value)) continue;
    if (rest.length === 0) out[head] = value[head];
    else {
      const nested = projectOne(value[head], [rest.join(".")]);
      out[head] = isRecord(out[head]) && isRecord(nested) ? { ...(out[head] as Record<string, unknown>), ...nested } : nested;
    }
  }
  return out;
}

/** A copy of value with the dotted path replaced (or removed, when next is undefined). The input is not changed. */
function withPath(value: unknown, path: string, next: unknown): unknown {
  const [head, ...rest] = path.split(".");
  if (head === undefined || !isRecord(value) || !(head in value)) return value;
  const copy: Record<string, unknown> = { ...value };
  if (rest.length) copy[head] = withPath(value[head], rest.join("."), next);
  else if (next === undefined) delete copy[head];
  else copy[head] = next;
  return copy;
}

/** The records a value holds: itself, or the objects of a list. */
function recordsOf(value: unknown): Array<Record<string, unknown>> {
  if (Array.isArray(value)) return value.filter(isRecord);
  return isRecord(value) ? [value] : [];
}

function keysOf(rows: Array<Record<string, unknown>>): Set<string> {
  const keys = new Set<string>();
  for (const row of rows.slice(0, 50)) for (const key of Object.keys(row)) keys.add(key);
  return keys;
}

function headOf(field: string): string {
  return field.split(".")[0] ?? field;
}

function projectRows(value: unknown, fields: string[]): unknown {
  return Array.isArray(value) ? value.map((item) => projectOne(item, fields)) : projectOne(value, fields);
}

/** Field names a caller can ask for: the keys of the rows, and of the rows one level down in an envelope. */
export function fieldNames(value: unknown): string[] {
  const rows = recordsOf(value);
  const names = new Set<string>(keysOf(rows));
  for (const row of rows.slice(0, 1)) {
    for (const item of Object.values(row)) for (const key of keysOf(recordsOf(item))) names.add(key);
  }
  return [...names].slice(0, 60);
}

export interface Projection {
  value: unknown;
  /** Requested fields that exist nowhere in the value. */
  unknown: string[];
  available: string[];
}

/**
 * Keep only the named fields of each row. Rows are found where they are: the value
 * itself, a list, the list at the pagination items path, or, when the named fields are
 * not top-level keys, the object or list properties of an envelope such as
 * {server: {...}} or {items: [...], total}. An envelope keeps its other keys. A field
 * that exists nowhere is reported; when none exists the value comes back whole, never
 * as an empty object that looks like an empty resource.
 */
export function selectFields(value: unknown, fields: string[], itemsPath?: string): Projection {
  const available = fieldNames(value);
  const rows = itemsPath ? readPath(value, itemsPath) : undefined;
  if (Array.isArray(value) || Array.isArray(rows)) {
    const list = (Array.isArray(value) ? value : rows) as unknown[];
    const keys = keysOf(recordsOf(list));
    if (keys.size === 0) return { value, unknown: [], available };
    const unknown = fields.filter((field) => !keys.has(headOf(field)));
    if (unknown.length === fields.length) return { value, unknown, available };
    const projected = list.map((item) => projectOne(item, fields));
    return { value: Array.isArray(value) ? projected : withPath(value, itemsPath as string, projected), unknown, available };
  }
  if (!isRecord(value)) return { value, unknown: [], available };
  const top = new Set(Object.keys(value));
  const atTop = fields.filter((field) => top.has(headOf(field)));
  const below = fields.filter((field) => !top.has(headOf(field)));
  if (!below.length) return { value: projectOne(value, fields), unknown: [], available };
  // An envelope: the rows sit one level down.
  const inner = new Set<string>();
  const holders: string[] = [];
  for (const [key, item] of Object.entries(value)) {
    const keys = keysOf(recordsOf(item));
    if (!below.some((field) => keys.has(headOf(field)))) continue;
    holders.push(key);
    for (const name of keys) inner.add(name);
  }
  const unknown = below.filter((field) => !inner.has(headOf(field)));
  if (!holders.length && !atTop.length) return { value, unknown: fields, available };
  const out: Record<string, unknown> = atTop.length ? (projectOne(value, atTop) as Record<string, unknown>) : { ...value };
  for (const key of holders) out[key] = projectRows(value[key], below);
  return { value: out, unknown, available };
}

function cutStrings(value: unknown, max: number): unknown {
  if (typeof value === "string") return value.length > max ? value.slice(0, max) + "...[cut " + (value.length - max) + " characters]" : value;
  if (Array.isArray(value)) return value.map((item) => cutStrings(item, max));
  if (isRecord(value)) return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, cutStrings(item, max)]));
  return value;
}

export interface Envelope {
  result?: unknown;
  page?: { next_cursor: string | null; has_more: boolean; hint: string };
  truncated?: { reason: string; hint: string; returned_items?: number; total_items?: number; available_fields?: string[] };
  /** Present when fields named keys the result does not have. */
  notice?: { reason: "unknown_fields"; unknown_fields: string[]; hint: string; available_fields: string[] };
}

/**
 * Wrap an API value for the model. The envelope is always an object, so it is a
 * valid structuredContent in every protocol version, and "result" is the SDK value
 * untouched unless the caller asked for fields or the size budget forced a cut.
 * Every cut is marked and says how to get the rest.
 */
export function shapeResult(row: OperationRow, value: unknown, args: Args, config: ServerConfig, select?: string[]): Envelope {
  const fields = select ?? (row.fieldsControl && Array.isArray(args.fields) ? (args.fields as string[]) : undefined);
  let result: unknown = value === undefined ? null : value;
  const itemsPath = row.pagination?.itemsPath;
  let notice: Envelope["notice"];
  if (fields && fields.length) {
    const projection = selectFields(result, fields, itemsPath);
    result = projection.value;
    if (projection.unknown.length) {
      notice = {
        reason: "unknown_fields",
        unknown_fields: projection.unknown,
        hint: projection.unknown.length === fields.length
          ? "None of the requested fields exist in this result, so it is returned whole. Use names from available_fields."
          : "These fields exist nowhere in the result and were skipped: " + projection.unknown.join(", ") + ". Use names from available_fields.",
        available_fields: projection.available,
      };
    }
  }
  const envelope: Envelope = { result, ...(notice ? { notice } : {}) };
  if (row.pagination && row.pagination.style === "cursor" && row.pagination.cursorPath) {
    const next = readPath(value, row.pagination.cursorPath);
    const cursor = typeof next === "string" && next ? next : typeof next === "number" ? String(next) : null;
    envelope.page = cursor
      ? { next_cursor: cursor, has_more: true, hint: "More rows exist. Call " + selfRef(row, config) + " again with " + row.pagination.param + " set to next_cursor and the same other arguments." }
      : { next_cursor: null, has_more: false, hint: "This is the last page." };
  }
  const fits = (value: Envelope): boolean => fitsBudget(value as Record<string, unknown>, config);
  if (fits(envelope)) return envelope;

  // Over budget. First drop trailing rows of the list, keeping valid JSON.
  const holder = Array.isArray(result) ? undefined : isRecord(result) && itemsPath && Array.isArray(result[itemsPath]) ? itemsPath
    : isRecord(result) ? Object.keys(result).filter((key) => Array.isArray((result as Record<string, unknown>)[key])).sort((a, b) => JSON.stringify((result as Record<string, unknown>)[b]).length - JSON.stringify((result as Record<string, unknown>)[a]).length)[0] : undefined;
  const rows = Array.isArray(result) ? result : holder && isRecord(result) ? (result[holder] as unknown[]) : undefined;
  const narrow = fields && fields.length ? "" : " Pass fields with only the keys you need to fit more rows.";
  if (rows && rows.length > 1) {
    let low = 0;
    let high = rows.length;
    // The API's own cursor points past the dropped rows: following it would skip them, so
    // it leaves the result along with the page block.
    const cursorPath = row.pagination?.cursorPath;
    const withRows = (count: number): Envelope => {
      const kept = Array.isArray(result) ? rows.slice(0, count) : { ...(result as Record<string, unknown>), [holder as string]: rows.slice(0, count) };
      return {
        result: cursorPath ? withPath(kept, cursorPath, undefined) : kept,
        ...(notice ? { notice } : {}),
        truncated: {
          reason: "result_too_large",
          returned_items: count,
          total_items: rows.length,
          hint: "Only the first " + count + " of " + rows.length + " rows fit the result budget; rows after that were dropped from this response."
            + (row.pagination?.limitParam
              ? " Call again with " + row.pagination.limitParam + "=" + Math.max(1, count) + " and the same other arguments; that response carries a page block to continue from."
              : row.pagination ? " This response has no cursor that would not skip rows." : "")
            + narrow,
        },
      };
    };
    while (low < high) {
      const mid = Math.ceil((low + high) / 2);
      if (fits(withRows(mid))) low = mid;
      else high = mid - 1;
    }
    if (low >= 1) return withRows(low);
  }
  // Then shorten long strings.
  const shortened: Envelope = {
    ...envelope,
    result: cutStrings(result, 400),
    truncated: { reason: "result_too_large", hint: "Long text values were cut to 400 characters and marked." + narrow },
  };
  if (fits(shortened)) return shortened;
  // Nothing fits: say so and name the fields the caller can ask for.
  return {
    truncated: {
      reason: "result_too_large",
      hint: "The result exceeds the " + config.maxResultTokens + " token budget and was withheld. Call again with fields set to the keys you need.",
      available_fields: fieldNames(result),
    },
  };
}

function ok(structured: Record<string, unknown>): ToolResult {
  return { content: [{ type: "text", text: JSON.stringify(structured) }], structuredContent: structured };
}

// ---------------------------------------------------------------------------
// Errors an agent can act on
// ---------------------------------------------------------------------------

// Control, soft-hyphen, zero-width, bidi and other invisible code points. Written as
// escapes so no invisible character ever sits in this file.
const UNTRUSTED_CHARACTERS = new RegExp("[\\u0000-\\u0008\\u000B-\\u001F\\u007F-\\u009F\\u00AD\\u200B-\\u200F\\u2028-\\u202F\\u2060-\\u206F\\uFEFF]", "g");

/** Upstream text is untrusted: drop control, zero-width and bidi characters, cap the length. */
export function trustedText(value: unknown, max = 300): string {
  const text = typeof value === "string" ? value : value === undefined || value === null ? "" : JSON.stringify(value);
  const clean = text.replace(UNTRUSTED_CHARACTERS, "").replace(/\s+/g, " ").trim();
  return clean.length > max ? clean.slice(0, max) + "..." : clean;
}

function failure(payload: Record<string, unknown>): ToolResult {
  return { content: [{ type: "text", text: JSON.stringify(payload) }], isError: true };
}

function upstreamMessage(body: unknown): { message?: string; field?: string } {
  if (typeof body === "string") return { message: trustedText(body) };
  if (!isRecord(body)) return {};
  const inner = isRecord(body.error) ? body.error : body;
  const text = [inner.detail, inner.message, inner.error_description, inner.title, typeof body.error === "string" ? body.error : undefined, inner.code]
    .find((item) => typeof item === "string" && item);
  const list = Array.isArray(inner.errors) ? inner.errors : Array.isArray(body.errors) ? body.errors : undefined;
  const first = list && isRecord(list[0]) ? list[0] : undefined;
  const field = [inner.param, inner.field, inner.pointer, first?.field, first?.param, first?.path, first?.pointer].find((item) => typeof item === "string" && item);
  const detail = first && typeof first.message === "string" ? first.message : undefined;
  return {
    message: text || detail ? trustedText([text, detail].filter(Boolean).join(": ")) : undefined,
    field: typeof field === "string" ? trustedText(field, 120) : undefined,
  };
}

export function toolError(row: OperationRow, error: unknown, args: Args, config: ServerConfig, ctx: CallContext): ToolResult {
  const info = isRecord(error) ? error : {};
  const status = typeof info.status === "number" ? info.status : 0;
  // A native SDK error carries its kind (runtime/contract.json); an earlier SDK's carried a type. The tool error's
  // type keeps the earlier SDK's snake_case words for every kind, so an agent reads one vocabulary.
  const NATIVE_TYPES: Record<string, string> = {
    "bad-request": "invalid_request", authentication: "authentication_error", "permission-denied": "permission_error",
    "not-found": "not_found", conflict: "conflict", unprocessable: "unprocessable_entity", "rate-limit": "rate_limit_error",
    server: "server_error", api: "api_error", connection: "connection_error", timeout: "timeout", aborted: "request_aborted",
    "redirect-refused": "redirect_refused", "missing-credential": "auth_provider_error", decode: "response_decode_error",
    validation: "validation_error", stream: "stream_error",
  };
  const type = typeof info.type === "string" ? info.type : typeof info.kind === "string" ? (NATIVE_TYPES[info.kind] ?? info.kind) : "";
  const upstream = upstreamMessage(info.body);
  const requestId = typeof info.requestId === "string" ? trustedText(info.requestId, 120) : undefined;
  const read = row.access === "read";
  const steps: string[] = [];
  let message = upstream.message ?? (error instanceof Error ? trustedText(error.message) : "request failed");
  let outcome: string | undefined;
  const credential = ctx.token !== undefined ? "the bearer token sent to this server" : SERVER.auth.tokenEnv;

  const rawMessage = typeof info.message === "string" ? info.message : "";
  if (type === "auth_provider_error" || (status === 0 && /authentication required|no credential|missing credential/i.test(rawMessage))) {
    message = "No credential is configured for " + SERVER.title + ".";
    steps.push("The operator sets " + credential + " in the server's environment. Do not ask the user to paste a secret into the chat.");
  } else if (info.name === "ValidationError") {
    message = "The arguments were rejected before sending: " + (typeof info.path === "string" ? trustedText(info.path, 120) + ": " : "") + trustedText(rawMessage);
    steps.push("Fix the arguments and call " + selfRef(row, config) + " again. No request was sent.");
  } else if (type === "timeout" || type === "request_aborted" || type === "connection_error") {
    message = type === "request_aborted" ? "The call was cancelled before a response arrived." : type === "timeout" ? "No response within " + config.timeoutMs + " ms." : "Could not reach " + config.baseUrl + ".";
    if (read && type === "connection_error") {
      steps.push("Reads are safe to repeat, so one more try is fine. If it fails again the server's base URL or network is wrong: tell the user instead of retrying.");
    } else if (read) {
      steps.push("Reads are safe to repeat: call " + selfRef(row, config) + " again.");
    } else {
      outcome = "unknown";
      steps.push("The request may have been applied. Read the resource before retrying" + (row.listOperation ? " (" + toolNameOf(row.listOperation, config) + ")" : "") + ".");
      if (row.idempotencyArg) {
        const key = args[row.idempotencyArg];
        steps.push(typeof key === "string" && key
          ? "If you retry, pass the same " + row.idempotencyArg + " (" + trustedText(key, 80) + ") so the write cannot apply twice."
          : "This call carried no " + row.idempotencyArg + ", so a blind retry can apply the write twice. Pass one on writes.");
      }
    }
  } else if (status === 401) {
    if (!SERVER.auth.declared && !SERVER.auth.fallback) {
      steps.push("This server sends no credential: the API's spec declares no authentication and the server was generated with mcp.auth none. Tell the user; the operator regenerates it with mcp.auth set to bearer or header:<Name>.");
    } else if (ctx.token === undefined && !config.env[SERVER.auth.tokenEnv] && !SERVER.auth.declared) {
      steps.push("The API wants a credential and none is set. The operator sets " + SERVER.auth.tokenEnv + " in the server's environment; it is sent as " + credentialHeaderText() + ". Do not ask the user to paste a secret into the chat.");
    } else {
      steps.push("The API rejected the credential. Check " + credential + " and the environment (" + config.baseUrl + ").");
    }
  } else if (status === 403) {
    steps.push("The credential is valid but lacks permission for " + row.id + ". Tell the user which permission is missing; do not retry.");
  } else if (status === 404) {
    const ids = row.required.filter((name) => name !== "body").map((name) => name + "=" + trustedText(args[name], 60));
    // A bare code such as "not_found" says less than the identifier the caller sent.
    if (!upstream.message || !/\s/.test(upstream.message)) message = "Nothing matched " + (ids.join(", ") || row.path) + (upstream.message ? " (" + upstream.message + ")." : ".");
    steps.push(row.listOperation && row.listOperation !== row.id
      ? "Check the identifier. Find valid ones with " + toolNameOf(row.listOperation, config) + "."
      : "Check the identifier and call again.");
  } else if (status === 409) {
    steps.push("The resource changed or already exists. Read its current state, then decide whether the write is still needed.");
  } else if (status === 400 || status === 422) {
    steps.push(upstream.field ? "Fix " + upstream.field + " and call again." : "Fix the arguments and call again. The input schema lists every field.");
  } else if (status === 429) {
    const wait = typeof info.retryAfter === "number" ? info.retryAfter : undefined;
    steps.push(wait !== undefined ? "Rate limited. Wait " + wait + " seconds, then call again." : "Rate limited. Wait before calling again and make fewer calls.");
  } else if (status >= 500) {
    if (read) steps.push("The API failed. Reads are safe to repeat once; if it fails again, tell the user.");
    else {
      outcome = "unknown";
      steps.push("The API failed after receiving the write. Read the resource before retrying.");
    }
  }
  return failure({
    error: {
      operation: row.id,
      status,
      ...(type ? { type } : {}),
      message,
      ...(upstream.field ? { field: upstream.field } : {}),
      ...(requestId ? { request_id: requestId } : {}),
      ...(outcome ? { outcome } : {}),
    },
    next_steps: steps,
  });
}

const BY_ID = new Map<string, OperationRow>(OPERATIONS.map((row) => [row.id, row]));

/** How a hint names the operation it is about: its own tool, or the search-mode tool that runs it. */
function selfRef(row: OperationRow, config: ServerConfig): string {
  if (config.mode === "search") return SERVER.slug + (row.access === "read" ? "_read" : "_write") + " with operation " + row.id;
  return row.tool;
}

/** How to name another operation in a hint: its tool in tools mode, its id in search mode, where it has no tool. */
function toolNameOf(operationId: string, config: ServerConfig): string {
  if (config.mode === "search") return "operation " + operationId + " (run it with " + SERVER.slug + "_read)";
  return BY_ID.get(operationId)?.tool ?? operationId;
}

// ---------------------------------------------------------------------------
// Running one operation
// ---------------------------------------------------------------------------

function credentialsFor(config: ServerConfig, ctx: CallContext): { token?: string; auth?: Record<string, unknown>; headers?: Record<string, string> } {
  // A spec that declares no scheme gives the SDK nowhere to put a token, so the server sends it itself.
  const fallback = SERVER.auth.fallback;
  if (!SERVER.auth.declared) {
    const token = ctx.token ?? config.env[SERVER.auth.tokenEnv];
    return fallback && token ? { headers: { [fallback.header]: fallback.prefix + token } } : {};
  }
  if (ctx.token !== undefined) return { token: ctx.token };
  const out: { token?: string; auth?: Record<string, unknown> } = {};
  const token = config.env[SERVER.auth.tokenEnv];
  if (token) out.token = token;
  const auth: Record<string, unknown> = {};
  for (const scheme of SERVER.auth.schemes) {
    const value = config.env[scheme.env];
    if (!value) continue;
    if (scheme.kind === "bearer") auth[scheme.name] = { kind: "bearer", token: value };
    else if (scheme.kind === "basic") {
      const split = value.indexOf(":");
      auth[scheme.name] = split === -1 ? { kind: "basic", username: value } : { kind: "basic", username: value.slice(0, split), password: value.slice(split + 1) };
    } else auth[scheme.name] = { kind: "apiKey", value };
  }
  if (Object.keys(auth).length) out.auth = auth;
  return out;
}

/** Why the configured base URL cannot be called, or undefined. A server URL template such as https://{region}.example.com is not a URL. */
export function baseUrlProblem(config: ServerConfig): string | undefined {
  if (!config.baseUrl.includes("{")) return undefined;
  return "The base URL " + trustedText(config.baseUrl, 200) + " has an unfilled template variable. Set --base-url or " + SERVER.envPrefix + "_BASE_URL to the real API address.";
}

export async function runOperation(row: OperationRow, input: unknown, config: ServerConfig, ctx: CallContext = {}, select?: string[]): Promise<ToolResult> {
  const blocked = blockedReason(row, config);
  if (blocked) return failure({ error: { operation: row.id, status: 0, type: "blocked", message: blocked }, next_steps: [] });
  const misconfigured = baseUrlProblem(config);
  if (misconfigured) return failure({ error: { operation: row.id, status: 0, type: "configuration", message: misconfigured }, next_steps: ["Tell the user: the server operator must set the API address. Retrying will not help."] });
  const args: Args = input === undefined || input === null ? {} : (input as Args);
  const issues: string[] = [];
  validateSchema(row.inputSchema, args, "", issues);
  if (issues.length) {
    return failure({
      error: { operation: row.id, status: 0, type: "invalid_arguments", message: "The arguments do not match the input schema. No request was sent.", issues },
      next_steps: ["Fix the listed fields and call " + selfRef(row, config) + " again.", "Example: " + JSON.stringify(row.example)],
    });
  }
  const invoke = INVOKE[row.id];
  if (!invoke) return failure({ error: { operation: row.id, status: 0, type: "blocked", message: "operation is not callable" }, next_steps: [] });
  const started = Date.now();
  const options: Record<string, unknown> = { timeout: config.timeoutMs };
  if (ctx.signal) options.signal = ctx.signal;
  // Retry policy is the SDK's: a write is replayed only when the spec calls it idempotent
  // or the call carries the API's idempotency key. This server adds no retries of its own.
  try {
    const credentials = credentialsFor(config, ctx);
    const client = newClient({
      baseUrl: config.baseUrl,
      ...credentials,
      headers: { "user-agent": SERVER.slug.replace(/_/g, "-") + "-mcp/" + SERVER.version, ...(credentials.headers ?? {}) },
    });
    const value = await invoke(client, args, options);
    const envelope = shapeResult(row, value, args, config, select);
    config.log({ event: "tool_call", operation: row.id, ok: true, ms: Date.now() - started, truncated: Boolean(envelope.truncated) });
    return ok(envelope as Record<string, unknown>);
  } catch (error) {
    const status = isRecord(error) && typeof error.status === "number" ? error.status : 0;
    config.log({ event: "tool_call", operation: row.id, ok: false, ms: Date.now() - started, status });
    return toolError(row, error, args, config, ctx);
  }
}

// ---------------------------------------------------------------------------
// Surfaces
// ---------------------------------------------------------------------------

function annotationsOf(title: string, access: Access, idempotent: boolean, destructive = access === "destructive"): ToolAnnotations {
  return {
    title,
    readOnlyHint: access === "read",
    destructiveHint: access !== "read" && destructive,
    idempotentHint: access === "read" ? true : idempotent,
    openWorldHint: true,
  };
}

function operationTool(row: OperationRow): ToolDefinition {
  return {
    name: row.tool,
    title: row.title,
    description: row.description,
    inputSchema: row.inputSchema,
    ...(row.outputSchema ? { outputSchema: row.outputSchema } : {}),
    annotations: annotationsOf(row.title, row.access, row.idempotent, row.destructiveHint),
  };
}

function words(text: string): string[] {
  return text.replace(/([a-z0-9])([A-Z])/g, "$1 $2").toLowerCase().split(/[^a-z0-9]+/).filter(Boolean).map((word) => (word.length > 3 && word.endsWith("s") ? word.slice(0, -1) : word));
}

const SEARCH_INDEX = new Map<string, { id: Set<string>; summary: Set<string>; rest: Set<string> }>();

function indexOf(row: OperationRow): { id: Set<string>; summary: Set<string>; rest: Set<string> } {
  let entry = SEARCH_INDEX.get(row.id);
  if (!entry) {
    entry = {
      id: new Set(words(row.id + " " + row.operationId)),
      summary: new Set(words(row.summary + " " + row.title)),
      rest: new Set(words(row.path + " " + row.keywords + " " + row.method)),
    };
    SEARCH_INDEX.set(row.id, entry);
  }
  return entry;
}

let DOCUMENT_FREQUENCY: Map<string, number> | undefined;

/** How rare a word is across the whole catalog. A word in every operation (the API's own name, "id") says nothing. */
function rarity(term: string): number {
  if (!DOCUMENT_FREQUENCY) {
    DOCUMENT_FREQUENCY = new Map();
    for (const row of OPERATIONS) {
      const index = indexOf(row);
      for (const word of new Set([...index.id, ...index.summary, ...index.rest])) DOCUMENT_FREQUENCY.set(word, (DOCUMENT_FREQUENCY.get(word) ?? 0) + 1);
    }
  }
  const seen = DOCUMENT_FREQUENCY.get(term) ?? 0;
  return Math.log(1 + OPERATIONS.length / (1 + seen));
}

/**
 * Lexical search over the operation catalog. A match in the id or summary counts
 * more than one in the path or parameter names, and a rare word counts more than a
 * common one. Deterministic: score, then id.
 */
export function searchOperations(rows: OperationRow[], query: string): Array<{ row: OperationRow; score: number }> {
  const terms = [...new Set(words(query))];
  if (!terms.length) return rows.map((row) => ({ row, score: 0 }));
  const scored: Array<{ row: OperationRow; score: number }> = [];
  for (const row of rows) {
    const index = indexOf(row);
    let score = 0;
    for (const term of terms) {
      const field = (index.id.has(term) ? 5 : 0) + (index.summary.has(term) ? 3 : 0) + (index.rest.has(term) ? 1 : 0);
      if (field) score += field * rarity(term);
    }
    if (score > 0) scored.push({ row, score: Math.round(score * 1000) / 1000 });
  }
  return scored.sort((left, right) => right.score - left.score || left.row.id.localeCompare(right.row.id));
}

const SCHEMA_CUT = "Cut to fit the result budget. The server still checks the full schema; a wrong field comes back as an error that names it.";

/** A copy of a JSON schema with everything below depth levels replaced by its type and a note. */
function nestedSchema(schema: unknown): boolean {
  return isRecord(schema) && (isRecord(schema.properties) || Array.isArray(schema.anyOf) || (isRecord(schema.items) && nestedSchema(schema.items)));
}

/** A cut copy is written out in full: a local ref is replaced by its entry (siblings kept), and $defs is left out. */
export function capSchema(schema: unknown, depth: number, root: unknown = schema, hops = 0): unknown {
  if (!isRecord(schema)) return schema;
  if (typeof schema.$ref === "string") {
    const target = schemaAt(root, schema.$ref);
    if (!target || hops > 32) return { description: SCHEMA_CUT };
    const merged: Record<string, unknown> = { ...target };
    for (const [key, item] of Object.entries(schema)) if (key !== "$ref") merged[key] = item;
    return capSchema(merged, depth, root, hops + 1);
  }
  const nested = nestedSchema(schema);
  if (depth <= 0 && nested) {
    return { ...(schema.type !== undefined ? { type: schema.type } : {}), description: SCHEMA_CUT };
  }
  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(schema)) if (key !== "$defs") out[key] = item;
  if (isRecord(schema.properties)) {
    out.properties = Object.fromEntries(Object.entries(schema.properties).map(([name, child]) => [name, capSchema(child, depth - 1, root)]));
  }
  if (isRecord(schema.items)) out.items = capSchema(schema.items, depth - 1, root);
  if (Array.isArray(schema.anyOf)) out.anyOf = (schema.anyOf as unknown[]).map((variant) => capSchema(variant, depth - 1, root));
  return out;
}

/**
 * Fit a describe result to the budget. The input schema is what the agent needs to
 * call the operation, so the output schema goes first (top-level keys, then nothing),
 * then the input schema is cut by depth, then the example. Every cut is marked.
 */
export function shapeDescription(full: Record<string, unknown>, config: ServerConfig): Record<string, unknown> {
  const fits = (value: Record<string, unknown>): boolean => fitsBudget(value, config);
  if (fits(full)) return full;
  const cut = (value: Record<string, unknown>, what: string): Record<string, unknown> => ({
    ...value,
    truncated: { reason: "result_too_large", hint: what + " The full schema is " + estimateTokens(JSON.stringify(full)) + " tokens against a " + config.maxResultTokens + " token budget." },
  });
  const steps: Array<Record<string, unknown>> = [];
  if (full.outputSchema !== undefined) {
    steps.push(cut({ ...full, outputSchema: capSchema(full.outputSchema, 2) }, "outputSchema keeps its top-level keys only."));
    steps.push(cut(Object.fromEntries(Object.entries(full).filter(([key]) => key !== "outputSchema")), "outputSchema was left out; the result arrives under result as the API returns it."));
  }
  // A deeper input schema beats the example: the example is one call, the schema is every call.
  const noOutput = Object.fromEntries(Object.entries(full).filter(([key]) => key !== "outputSchema"));
  const bare = Object.fromEntries(Object.entries(noOutput).filter(([key]) => key !== "example"));
  const dropped = full.outputSchema !== undefined ? "outputSchema was left out" : "Nothing was cut from the output";
  steps.push(cut(bare, dropped + " and the example was left out."));
  for (const depth of [6, 4, 3, 2, 1]) {
    const input = capSchema(full.inputSchema, depth);
    const what = depth === 1 ? "inputSchema keeps its top-level fields only" : "inputSchema is cut below depth " + depth + "; cut parts are marked";
    steps.push(cut({ ...noOutput, inputSchema: input }, dropped + " and " + what + "."));
    steps.push(cut({ ...bare, inputSchema: input }, dropped + ", the example was left out and " + what + "."));
  }
  for (const step of steps) if (fits(step)) return step;
  return steps[steps.length - 1]!;
}

function searchSurface(operations: OperationRow[], config: ServerConfig): ToolHandler[] {
  const slug = SERVER.slug;
  const names = { search: slug + "_search_operations", describe: slug + "_describe_operation", read: slug + "_read", write: slug + "_write" };
  const find = (name: unknown): OperationRow | string => {
    if (typeof name !== "string" || !name) return "operation is required: pass an id returned by " + names.search + ", for example " + (operations[0]?.id ?? "resource.verb") + ".";
    const row = operations.find((item) => item.id === name || item.tool === name || item.operationId === name);
    if (row) return row;
    const near = searchOperations(operations, name).slice(0, 3).map((hit) => hit.row.id);
    return "No operation is named " + trustedText(name, 80) + "." + (near.length ? " Closest: " + near.join(", ") + "." : " Find one with " + names.search + ".");
  };
  const unknown = (message: string): ToolResult => failure({ error: { status: 0, type: "unknown_operation", message }, next_steps: ["Call " + names.search + " first."] });
  const example = operations.find((row) => row.access === "read") ?? operations[0];
  const callSchema = (access: string): JsonSchema => ({
    type: "object",
    properties: {
      operation: { type: "string", description: "Operation id from " + names.search + ", in resource.verb form." },
      arguments: { type: "object", description: "Arguments for the operation, matching the inputSchema that " + names.describe + " returns." },
      fields: { type: "array", items: { type: "string" }, description: "Keep only these keys of each returned row, also inside a wrapper such as {\"item\": {...}}. Use it to shrink large " + access + " results. Names the result lacks are reported in notice." },
    },
    required: ["operation"],
    additionalProperties: false,
  });
  const callOutput: JsonSchema = {
    type: "object",
    properties: {
      result: { description: "The API response, as the SDK returns it." },
      page: { type: "object", description: "Present on paged lists: next_cursor, has_more and how to continue." },
      truncated: { type: "object", description: "Present when the result was cut to fit the budget: what was cut and how to get the rest." },
      notice: { type: "object", description: "Present when fields named keys the result does not have: which ones, and the names it does have." },
    },
  };
  const call = (access: "read" | "write") => async (args: Args, ctx: CallContext): Promise<ToolResult> => {
    const row = find(args.operation);
    if (typeof row === "string") return unknown(row);
    if (access === "read" && row.access !== "read") {
      return failure({ error: { operation: row.id, status: 0, type: "wrong_tool", message: row.id + " changes data. " + names.read + " runs read operations only." }, next_steps: ["Call " + names.write + " with the same operation and arguments."] });
    }
    if (access === "write" && row.access === "read") {
      return failure({ error: { operation: row.id, status: 0, type: "wrong_tool", message: row.id + " is a read operation." }, next_steps: ["Call " + names.read + " with the same operation and arguments."] });
    }
    const inner: Args = isRecord(args.arguments) ? { ...args.arguments } : {};
    // The top-level fields is always this server's row selector, even when the API has its own fields parameter.
    return runOperation(row, inner, config, ctx, Array.isArray(args.fields) ? (args.fields as string[]) : undefined);
  };
  const handlers: ToolHandler[] = [
    {
      definition: {
        name: names.search,
        title: "Search " + SERVER.title + " operations",
        description: "Find " + SERVER.title + " API operations by what they do. Start here: this server exposes " + operations.length + " operations through a few tools, so search first, then describe, then call. Returns operation ids with a one-line summary, whether each reads or writes, and its required arguments. An empty query lists the resources. Example: {\"query\":\"" + (example ? example.verb + " " + example.resource : "list") + "\"}",
        inputSchema: {
          type: "object",
          properties: {
            query: { type: "string", description: "Words for the task, such as a resource and an action." },
            resource: { type: "string", description: "Limit results to one resource name." },
            access: { type: "string", enum: ["read", "write"], description: "Limit results to operations that read, or that change data." },
            limit: { type: "integer", minimum: 1, maximum: 25, description: "Rows to return. Default 8." },
            offset: { type: "integer", minimum: 0, description: "Rows to skip, to continue a search." },
          },
          additionalProperties: false,
        },
        outputSchema: {
          type: "object",
          properties: {
            operations: { type: "array", items: { type: "object", properties: { operation: { type: "string" }, summary: { type: "string" }, access: { type: "string" }, required: { type: "array", items: { type: "string" } }, blocked: { type: "string" } } } },
            resources: { type: "array", items: { type: "object", properties: { resource: { type: "string" }, operations: { type: "integer" } } } },
            total: { type: "integer" },
            next_offset: { type: ["integer", "null"] },
            hint: { type: "string" },
          },
        },
        annotations: annotationsOf("Search " + SERVER.title + " operations", "read", true),
      },
      run: async (args) => {
        const issues: string[] = [];
        validateSchema(handlers[0]!.definition.inputSchema, args, "", issues);
        if (issues.length) return failure({ error: { status: 0, type: "invalid_arguments", message: "The arguments do not match the input schema.", issues }, next_steps: [] });
        const query = typeof args.query === "string" ? args.query : "";
        let pool = operations;
        if (typeof args.resource === "string") pool = pool.filter((row) => row.resource === args.resource);
        if (args.access === "read") pool = pool.filter((row) => row.access === "read");
        if (args.access === "write") pool = pool.filter((row) => row.access !== "read");
        if (!query.trim() && typeof args.resource !== "string") {
          const counts = new Map<string, number>();
          for (const row of pool) counts.set(row.resource, (counts.get(row.resource) ?? 0) + 1);
          const resources = [...counts.entries()].map(([resource, count]) => ({ resource, operations: count }));
          const budgeted = resources.slice(0, 200);
          return ok({ resources: budgeted, total: pool.length, hint: "Search with a query, or pass resource to list one resource's operations." + (budgeted.length < resources.length ? " Showing " + budgeted.length + " of " + resources.length + " resources." : "") });
        }
        const hits = searchOperations(pool, query);
        const limit = typeof args.limit === "number" ? args.limit : 8;
        const offset = typeof args.offset === "number" ? args.offset : 0;
        const page = hits.slice(offset, offset + limit);
        const next = offset + limit < hits.length ? offset + limit : null;
        return ok({
          operations: page.map(({ row }) => {
            const blocked = blockedReason(row, config);
            return { operation: row.id, summary: row.summary, access: row.access, required: row.required, ...(blocked ? { blocked: "disabled on this server" } : {}) };
          }),
          total: hits.length,
          next_offset: next,
          hint: hits.length === 0
            ? "No operation matched. Try other words, or call with an empty query to list resources."
            : next !== null
              ? "Showing " + page.length + " of " + hits.length + ". Pass offset=" + next + " for more, or narrow the query. Call " + names.describe + " before calling an operation."
              : "Call " + names.describe + " with an operation id to get its input schema.",
        });
      },
    },
    {
      definition: {
        name: names.describe,
        title: "Describe a " + SERVER.title + " operation",
        description: "Get everything needed to call one " + SERVER.title + " operation: what it does, its input schema with required fields, its output schema, whether it reads, writes or destroys, how it pages, and an example call. Use it after " + names.search + " and before " + names.read + " or " + names.write + ". Example: {\"operation\":\"" + (example?.id ?? "resource.verb") + "\"}",
        inputSchema: {
          type: "object",
          properties: { operation: { type: "string", description: "Operation id from " + names.search + ", in resource.verb form." } },
          required: ["operation"],
          additionalProperties: false,
        },
        outputSchema: {
          type: "object",
          properties: {
            operation: { type: "string" }, description: { type: "string" }, access: { type: "string" }, call_with: { type: "string" },
            inputSchema: { type: "object" }, outputSchema: { type: "object" }, example: { type: "object" }, pagination: { type: "object" }, blocked: { type: "string" },
            truncated: { type: "object", description: "Present when the schemas were cut to fit the result budget: what was cut." },
          },
        },
        annotations: annotationsOf("Describe a " + SERVER.title + " operation", "read", true),
      },
      run: async (args) => {
        const row = find(args.operation);
        if (typeof row === "string") return unknown(row);
        const blocked = blockedReason(row, config);
        const callWith = row.access === "read" ? names.read : names.write;
        return ok(shapeDescription({
          operation: row.id,
          description: row.description,
          access: row.access,
          call_with: callWith,
          inputSchema: row.inputSchema,
          ...(row.outputSchema ? { outputSchema: row.outputSchema } : {}),
          example: { operation: row.id, arguments: row.example },
          ...(row.pagination ? { pagination: row.pagination } : {}),
          ...(blocked ? { blocked } : {}),
        }, config));
      },
    },
    {
      definition: {
        name: names.read,
        title: "Read from " + SERVER.title,
        description: "Run one read-only " + SERVER.title + " operation (it never changes data). Use it after " + names.describe + " told you the arguments. Results are capped at about " + config.maxResultTokens + " tokens; a cut result says so and how to get the rest. Example: " + JSON.stringify({ operation: example?.id ?? "resource.verb", arguments: example?.example ?? {} }),
        inputSchema: callSchema("read"),
        outputSchema: callOutput,
        annotations: annotationsOf("Read from " + SERVER.title, "read", true),
      },
      run: call("read"),
    },
  ];
  const writes = operations.filter((row) => row.access !== "read" && !blockedReason(row, config));
  if (!config.readOnly && writes.length) {
    const sample = writes[0]!;
    handlers.push({
      definition: {
        name: names.write,
        title: "Write to " + SERVER.title,
        description: "Run one " + SERVER.title + " operation that creates, changes or removes data. Use it only when the user asked for the change, after " + names.describe + " told you the arguments. Destructive operations run only if the server operator allowed them. Example: " + JSON.stringify({ operation: sample.id, arguments: sample.example }),
        inputSchema: callSchema("write"),
        outputSchema: callOutput,
        // One tool runs every write, so a client that confirms destructive tools must confirm it.
        annotations: annotationsOf("Write to " + SERVER.title, "write", false, true),
      },
      run: call("write"),
    });
  }
  return handlers;
}

function groupTool(group: GroupRow, members: OperationRow[], config: ServerConfig): ToolHandler {
  const access: Access = members.every((row) => row.access === "read") ? "read" : members.some((row) => row.access === "destructive") ? "destructive" : "write";
  const actions = members.map((row) => row.verb);
  const lines = members.map((row) => row.verb + ": " + row.summary + (row.required.length ? " (needs " + row.required.join(", ") + ")" : ""));
  const first = members[0]!;
  const description = (group.description + " Actions: " + lines.join("; ") + ". Example: " + JSON.stringify({ action: first.verb, arguments: first.example })).slice(0, 1024);
  return {
    definition: {
      name: group.tool,
      title: group.title,
      description,
      inputSchema: {
        type: "object",
        properties: {
          action: { type: "string", enum: actions, description: "Which operation of this group to run." },
          arguments: { type: "object", description: "Arguments for the chosen action. A wrong shape comes back as an error that names the field." },
        },
        required: ["action"],
        additionalProperties: false,
      },
      outputSchema: { type: "object", properties: { result: {}, page: { type: "object" }, truncated: { type: "object" }, notice: { type: "object" } } },
      annotations: annotationsOf(group.title, access, members.every((row) => row.idempotent), members.some((row) => row.destructiveHint)),
    },
    run: async (args, ctx) => {
      const row = members.find((item) => item.verb === args.action);
      if (!row) return failure({ error: { status: 0, type: "invalid_arguments", message: "action must be one of " + actions.join(", ") + "." }, next_steps: [] });
      return runOperation(row, isRecord(args.arguments) ? args.arguments : {}, config, ctx);
    },
  };
}

/**
 * The tool list for one configuration. It depends only on the generated tables and
 * the configuration, never on the connection or on earlier requests, and its order
 * is the generated order, so clients and prompt caches can rely on it.
 */
export function buildSurface(config: ServerConfig): Surface {
  const scoped = OPERATIONS.filter((row) => inScope(row, config));
  const handlers: ToolHandler[] = [];
  let operations: OperationRow[];
  if (config.mode === "search") {
    // Search mode keeps blocked operations visible in search (marked), so an agent can
    // tell the user why something is unavailable; calling them is refused.
    operations = scoped.filter((row) => !(config.readOnly && row.access !== "read"));
    handlers.push(...searchSurface(operations, config));
  } else {
    operations = scoped.filter((row) => !blockedReason(row, config));
    const grouped = new Set<string>();
    for (const group of GROUPS) {
      const members = group.operations.map((id) => operations.find((row) => row.id === id)).filter((row): row is OperationRow => Boolean(row));
      if (!members.length) continue;
      for (const row of members) grouped.add(row.id);
      handlers.push(groupTool(group, members, config));
    }
    for (const row of operations) {
      if (grouped.has(row.id)) continue;
      handlers.push({ definition: operationTool(row), run: (args, ctx) => runOperation(row, args, config, ctx) });
    }
  }
  return {
    mode: config.mode,
    tools: handlers.map((handler) => handler.definition),
    handlers: new Map(handlers.map((handler) => [handler.definition.name, handler])),
    operations,
  };
}

export function instructionsFor(surface: Surface): string {
  const base = SERVER.instructions ?? (SERVER.title + ": " + SERVER.description);
  const how = surface.mode === "search"
    ? " This server exposes " + surface.operations.length + " API operations through a small fixed tool set. Workflow: " + SERVER.slug + "_search_operations to find an operation, " + SERVER.slug + "_describe_operation to get its arguments, then " + SERVER.slug + "_read or " + SERVER.slug + "_write to run it."
    : " Each tool is one API operation, named " + SERVER.slug + "_<resource>_<action>. Read tools never change data.";
  const rules = " List results come in pages: follow page.next_cursor. A result marked truncated is incomplete and says how to get the rest. Errors carry next_steps; follow them instead of guessing. Destructive operations are disabled unless the operator allowed them.";
  return (base + how + rules).slice(0, 1500);
}

// ---------------------------------------------------------------------------
// Protocol: MCP 2026-07-28 (stateless, per-request metadata) with the
// initialize-based revisions served to older clients from the same process.
// ---------------------------------------------------------------------------

export const MODERN_VERSIONS = ["2026-07-28"];
export const LEGACY_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26"];
export const SUPPORTED_VERSIONS = [...MODERN_VERSIONS, ...LEGACY_VERSIONS];
const META_VERSION = "io.modelcontextprotocol/protocolVersion";
const META_CAPABILITIES = "io.modelcontextprotocol/clientCapabilities";
const META_SERVER_INFO = "io.modelcontextprotocol/serverInfo";
const TOOLS_PAGE = 250;
const LIST_TTL_MS = 300000;

export interface RpcError { code: number; message: string; data?: unknown }
export type RpcReply = { jsonrpc: "2.0"; id: string | number | null; result: Record<string, unknown> } | { jsonrpc: "2.0"; id: string | number | null; error: RpcError };

export interface ServerState {
  config: ServerConfig;
  surface: Surface;
}

export function createState(config: ServerConfig): ServerState {
  checkSelectors(config);
  return { config, surface: buildSurface(config) };
}

function serverInfo(): Record<string, unknown> {
  return {
    name: SERVER.name,
    title: SERVER.title,
    version: SERVER.version,
    ...(SERVER.websiteUrl ? { websiteUrl: SERVER.websiteUrl } : {}),
  };
}

function rpcError(id: string | number | null, code: number, message: string, data?: unknown): RpcReply {
  return { jsonrpc: "2.0", id, error: { code, message, ...(data === undefined ? {} : { data }) } };
}

/** The protocol version a request declares in its body, or undefined for a pre-2026 request. */
export function declaredVersion(message: unknown): string | undefined {
  if (!isRecord(message) || !isRecord(message.params) || !isRecord(message.params._meta)) return undefined;
  const value = message.params._meta[META_VERSION];
  return typeof value === "string" ? value : undefined;
}

/**
 * Answer one JSON-RPC message. Returns undefined for a notification. Nothing here
 * reads connection state: a request is served from its own metadata, so the same
 * function backs stdio and HTTP.
 */
export async function handleMessage(state: ServerState, message: unknown, ctx: CallContext = {}): Promise<RpcReply | undefined> {
  if (!isRecord(message) || message.jsonrpc !== "2.0" || typeof message.method !== "string") {
    return rpcError(isRecord(message) && (typeof message.id === "string" || typeof message.id === "number") ? message.id : null, -32600, "Invalid Request: expected a JSON-RPC 2.0 request object");
  }
  const method = message.method;
  if (message.id === undefined || message.id === null) return undefined;
  if (typeof message.id !== "string" && typeof message.id !== "number") return rpcError(null, -32600, "Invalid Request: id must be a string or a number");
  const id = message.id;
  const params = isRecord(message.params) ? message.params : {};
  const version = declaredVersion(message);
  const modern = version !== undefined;
  if (modern) {
    if (!MODERN_VERSIONS.includes(version)) {
      return rpcError(id, -32022, "Unsupported protocol version", { supported: SUPPORTED_VERSIONS, requested: version });
    }
    if (!isRecord((params._meta as Record<string, unknown>)[META_CAPABILITIES])) {
      return rpcError(id, -32602, "Invalid params: _meta." + META_CAPABILITIES + " is required on every request");
    }
  }
  const done = (result: Record<string, unknown>): RpcReply => ({
    jsonrpc: "2.0",
    id,
    result: modern ? { resultType: "complete", ...result, _meta: { [META_SERVER_INFO]: serverInfo() } } : result,
  });
  const capabilities = { tools: { listChanged: false } };

  if (method === "server/discover") {
    return done({ supportedVersions: SUPPORTED_VERSIONS, capabilities, instructions: instructionsFor(state.surface), ttlMs: LIST_TTL_MS, cacheScope: "public" });
  }
  if (method === "initialize") {
    if (modern) return rpcError(id, -32601, "Method not found: initialize is not part of protocol " + version + ". Send requests directly, or use " + LEGACY_VERSIONS[0] + ".");
    const requested = typeof params.protocolVersion === "string" ? params.protocolVersion : "";
    return done({
      protocolVersion: LEGACY_VERSIONS.includes(requested) ? requested : LEGACY_VERSIONS[0],
      capabilities,
      serverInfo: serverInfo(),
      instructions: instructionsFor(state.surface),
    });
  }
  if (method === "ping" && !modern) return done({});
  if (method === "tools/list") {
    const cursor = params.cursor;
    let offset = 0;
    if (cursor !== undefined) {
      offset = typeof cursor === "string" && /^\d+$/.test(cursor) ? Number(cursor) : -1;
      if (offset < 0 || offset >= state.surface.tools.length) return rpcError(id, -32602, "Invalid params: unknown cursor");
    }
    const page = state.surface.tools.slice(offset, offset + TOOLS_PAGE);
    const next = offset + TOOLS_PAGE < state.surface.tools.length ? String(offset + TOOLS_PAGE) : undefined;
    return done({ tools: page, ...(next ? { nextCursor: next } : {}), ...(modern ? { ttlMs: LIST_TTL_MS, cacheScope: "public" } : {}) });
  }
  if (method === "tools/call") {
    const name = params.name;
    const handler = typeof name === "string" ? state.surface.handlers.get(name) : undefined;
    if (!handler) return rpcError(id, -32602, "Unknown tool: " + trustedText(name, 120));
    if (params.arguments !== undefined && !isRecord(params.arguments)) return rpcError(id, -32602, "Invalid params: arguments must be an object");
    const result = await handler.run((params.arguments as Args | undefined) ?? {}, ctx);
    return done(result as unknown as Record<string, unknown>);
  }
  return rpcError(id, -32601, "Method not found: " + trustedText(method, 120));
}

// ---------------------------------------------------------------------------
// stdio transport: one JSON-RPC message per line, logs on stderr only
// ---------------------------------------------------------------------------

export function serveStdio(state: ServerState, input: NodeJS.ReadableStream = process.stdin, output: NodeJS.WritableStream = process.stdout): Promise<void> {
  const inflight = new Map<string | number, AbortController>();
  const pending = new Set<Promise<void>>();
  const write = (reply: RpcReply): void => { output.write(JSON.stringify(reply) + "\n"); };
  const lines = createInterface({ input, crlfDelay: Infinity });
  lines.on("line", (line) => {
    if (!line.trim()) return;
    let message: unknown;
    try { message = JSON.parse(line); } catch { write(rpcError(null, -32700, "Parse error: each line must be one JSON-RPC message")); return; }
    if (isRecord(message) && message.method === "notifications/cancelled" && isRecord(message.params)) {
      const target = message.params.requestId;
      if (typeof target === "string" || typeof target === "number") inflight.get(target)?.abort();
      return;
    }
    const id = isRecord(message) && (typeof message.id === "string" || typeof message.id === "number") ? message.id : undefined;
    const controller = new AbortController();
    if (id !== undefined) inflight.set(id, controller);
    const task = handleMessage(state, message, { signal: controller.signal })
      .then((reply) => { if (reply && !controller.signal.aborted) write(reply); })
      .catch((error: unknown) => { if (id !== undefined) write(rpcError(id, -32603, "Internal error: " + trustedText(error instanceof Error ? error.message : String(error)))); })
      .finally(() => { if (id !== undefined) inflight.delete(id); pending.delete(task); });
    pending.add(task);
  });
  return new Promise((resolve) => {
    lines.on("close", () => { void Promise.allSettled([...pending]).then(() => resolve()); });
  });
}

// ---------------------------------------------------------------------------
// Streamable HTTP transport: one POST per message, a single JSON reply
// ---------------------------------------------------------------------------

export interface HttpOptions {
  /**
   * Validate an inbound bearer token (bearer auth mode). Return the credential to
   * use against the API, or undefined to reject. Bearer mode refuses to start
   * without one: forwarding an unchecked token is passthrough mode, chosen by name.
   */
  verifyToken?: (token: string, request: IncomingMessage) => Promise<string | undefined> | string | undefined;
}

function decodeHeaderValue(value: string): string {
  const match = /^=\?base64\?(.*)\?=$/.exec(value);
  return match ? Buffer.from(match[1] ?? "", "base64").toString("utf8") : value;
}

function originAllowed(origin: string, config: ServerConfig): boolean {
  if (config.allowedOrigins.includes(origin) || config.allowedOrigins.includes("*")) return true;
  try {
    const host = new URL(origin).hostname;
    return host === "localhost" || host === "127.0.0.1" || host === "[::1]" || host.endsWith(".localhost");
  } catch { return false; }
}

function publicBase(request: IncomingMessage, config: ServerConfig): string {
  if (config.publicUrl) return config.publicUrl.replace(/\/+$/, "");
  return "http://" + (request.headers.host ?? config.host + ":" + config.port) + config.path;
}

/** RFC 9728 protected resource metadata, served when authorization servers are configured. */
export function protectedResourceMetadata(resource: string): Record<string, unknown> | undefined {
  if (!SERVER.authorization || SERVER.authorization.servers.length === 0) return undefined;
  return {
    resource,
    resource_name: SERVER.title,
    authorization_servers: SERVER.authorization.servers,
    ...(SERVER.authorization.scopes.length ? { scopes_supported: SERVER.authorization.scopes } : {}),
    bearer_methods_supported: ["header"],
  };
}

function readBody(request: IncomingMessage, limit: number): Promise<string | undefined> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let size = 0;
    request.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > limit) { resolve(undefined); request.destroy(); return; }
      chunks.push(chunk);
    });
    request.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    request.on("error", () => resolve(undefined));
  });
}

/** True for an address only this machine can reach. */
export function loopbackHost(host: string): boolean {
  const bare = host.replace(/^\[|\]$/g, "").toLowerCase();
  return bare === "localhost" || bare === "::1" || /^127\.\d+\.\d+\.\d+$/.test(bare) || bare.endsWith(".localhost");
}

export function createHttpHandler(state: ServerState, options: HttpOptions = {}): (request: IncomingMessage, response: ServerResponse) => void {
  const { config } = state;
  if (config.auth === "bearer" && !options.verifyToken) {
    throw new Error("--auth bearer needs a token verifier: pass --verify-module ./verify.mjs (exporting verifyToken), or createHttpHandler(state, { verifyToken }). To send callers' tokens to the API unchecked, choose --auth passthrough by name.");
  }
  const json = (response: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void => {
    const text = JSON.stringify(body);
    response.writeHead(status, { "content-type": "application/json", "content-length": String(Buffer.byteLength(text)), ...headers });
    response.end(text);
  };
  const handle = async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    const url = new URL(request.url ?? "/", "http://local");
    const origin = request.headers.origin;
    if (typeof origin === "string" && !originAllowed(origin, config)) {
      json(response, 403, rpcError(null, -32600, "Forbidden: origin is not allowed"));
      return;
    }
    const wellKnown = "/.well-known/oauth-protected-resource";
    if (request.method === "GET" && (url.pathname === wellKnown || url.pathname === wellKnown + config.path)) {
      const metadata = protectedResourceMetadata(publicBase(request, config));
      if (!metadata) { json(response, 404, { error: "no authorization server is configured for this resource" }); return; }
      json(response, 200, metadata, { "cache-control": "max-age=3600" });
      return;
    }
    if (url.pathname !== config.path) { json(response, 404, { error: "not found; the MCP endpoint is " + config.path }); return; }
    if (request.method !== "POST") {
      // 2026-07-28 has no GET stream and no session to DELETE.
      json(response, 405, rpcError(null, -32600, "Method Not Allowed: send JSON-RPC with POST"), { allow: "POST" });
      return;
    }
    let token: string | undefined;
    if (config.auth === "bearer" || config.auth === "passthrough") {
      const header = request.headers.authorization ?? "";
      const bearer = /^Bearer\s+(.+)$/i.exec(header)?.[1];
      const verified = bearer ? (config.auth === "passthrough" ? bearer : await options.verifyToken!(bearer, request)) : undefined;
      if (!verified) {
        const metadata = protectedResourceMetadata(publicBase(request, config));
        const base = new URL(publicBase(request, config));
        const challenge = metadata
          ? "Bearer resource_metadata=\"" + base.origin + wellKnown + (base.pathname === "/" ? "" : base.pathname) + "\"" + (SERVER.authorization?.scopes.length ? ", scope=\"" + SERVER.authorization.scopes.join(" ") + "\"" : "")
          : "Bearer realm=\"" + SERVER.name + "\"";
        json(response, 401, rpcError(null, -32600, "Unauthorized: send Authorization: Bearer <token>"), { "www-authenticate": bearer ? challenge + ", error=\"invalid_token\"" : challenge });
        return;
      }
      token = verified;
    }
    const raw = await readBody(request, 4 * 1024 * 1024);
    if (raw === undefined) { json(response, 413, rpcError(null, -32600, "Request body too large")); return; }
    let message: unknown;
    try { message = JSON.parse(raw); } catch { json(response, 400, rpcError(null, -32700, "Parse error: the body must be one JSON-RPC message")); return; }
    if (Array.isArray(message)) { json(response, 400, rpcError(null, -32600, "Invalid Request: send one JSON-RPC message per POST")); return; }
    const id = isRecord(message) && (typeof message.id === "string" || typeof message.id === "number") ? message.id : null;
    const bodyVersion = declaredVersion(message);
    const headerVersion = typeof request.headers["mcp-protocol-version"] === "string" ? (request.headers["mcp-protocol-version"] as string) : undefined;
    if (bodyVersion !== undefined || (headerVersion !== undefined && MODERN_VERSIONS.includes(headerVersion))) {
      // Modern request: the mirrored headers must be present and must match the body.
      const mismatch = (text: string): void => json(response, 400, rpcError(id, -32020, "Header mismatch: " + text));
      if (headerVersion === undefined) { mismatch("MCP-Protocol-Version header is required"); return; }
      if (bodyVersion === undefined) { json(response, 400, rpcError(id, -32602, "Invalid params: _meta." + META_VERSION + " is required on every request")); return; }
      if (headerVersion !== bodyVersion) { mismatch("MCP-Protocol-Version header value '" + trustedText(headerVersion, 40) + "' does not match body value '" + trustedText(bodyVersion, 40) + "'"); return; }
      const body = message as Record<string, unknown>;
      const headerMethod = request.headers["mcp-method"];
      if (typeof headerMethod !== "string") { mismatch("Mcp-Method header is required"); return; }
      if (headerMethod !== body.method) { mismatch("Mcp-Method header value '" + trustedText(headerMethod, 80) + "' does not match body value '" + trustedText(body.method, 80) + "'"); return; }
      if (body.method === "tools/call") {
        const headerName = request.headers["mcp-name"];
        const bodyName = isRecord(body.params) ? body.params.name : undefined;
        if (typeof headerName !== "string") { mismatch("Mcp-Name header is required for tools/call"); return; }
        if (decodeHeaderValue(headerName) !== bodyName) { mismatch("Mcp-Name header value '" + trustedText(decodeHeaderValue(headerName), 80) + "' does not match body value '" + trustedText(bodyName, 80) + "'"); return; }
      }
    } else if (headerVersion !== undefined && !SUPPORTED_VERSIONS.includes(headerVersion)) {
      json(response, 400, rpcError(id, -32022, "Unsupported protocol version", { supported: SUPPORTED_VERSIONS, requested: headerVersion }));
      return;
    }
    // Closing the connection before the reply cancels the request and its API call.
    const controller = new AbortController();
    response.on("close", () => { if (!response.writableEnded) controller.abort(); });
    const reply = await handleMessage(state, message, { signal: controller.signal, ...(token !== undefined ? { token } : {}) });
    if (controller.signal.aborted) return;
    if (!reply) { response.writeHead(202).end(); return; }
    let status = 200;
    if ("error" in reply) {
      const code = reply.error.code;
      // 404 on an unknown method is a 2026-07-28 rule. Before it, a 404 told the client its session was gone.
      status = code === -32601 ? (bodyVersion !== undefined ? 404 : 200) : code === -32022 || code === -32020 || code === -32021 || code === -32600 || code === -32700 || (code === -32602 && bodyVersion !== undefined && /_meta/.test(reply.error.message)) ? 400 : 200;
    }
    json(response, status, reply);
  };
  return (request, response) => {
    handle(request, response).catch((error: unknown) => {
      config.log({ event: "http_error", message: trustedText(error instanceof Error ? error.message : String(error)) });
      if (!response.headersSent) json(response, 500, rpcError(null, -32603, "Internal error"));
      else response.end();
    });
  };
}

export function serveHttp(state: ServerState, options: HttpOptions = {}): Promise<{ url: string; close: () => Promise<void> }> {
  const { config } = state;
  if (!loopbackHost(config.host) && config.auth === "env") {
    if (!config.allowUnauthenticated) {
      return Promise.reject(new Error("--host " + config.host + " reaches beyond this machine, and --auth env runs every caller's request with the server's own credential. Use --auth bearer with --verify-module, or pass --allow-unauthenticated if every network that can reach this port is trusted."));
    }
    config.log({ event: "warning", message: "Serving " + config.host + " with --auth env and --allow-unauthenticated: anyone who reaches this port calls the API with the server's credential." });
  }
  const server = createServer(createHttpHandler(state, options));
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(state.config.port, state.config.host, () => {
      const address = server.address();
      const port = isRecord(address) && typeof address.port === "number" ? address.port : state.config.port;
      resolve({
        url: "http://" + (state.config.host.includes(":") ? "[" + state.config.host + "]" : state.config.host) + ":" + port + state.config.path,
        close: () => new Promise<void>((done) => { server.close(() => done()); server.closeAllConnections(); }),
      });
    });
  });
}

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------

export async function main(argv: readonly string[] = process.argv.slice(2)): Promise<void> {
  // A reader that closes early (a pipe to head, a client that quit) is not a crash.
  process.stdout.on("error", (error: NodeJS.ErrnoException) => { if (error.code === "EPIPE") process.exit(0); });
  if (argv.includes("--help") || argv.includes("-h")) { process.stdout.write(usage()); return; }
  if (argv.includes("--version")) { process.stdout.write(SERVER.version + "\n"); return; }
  const config = resolveConfig(argv.filter((item) => item !== "-h"));
  const state = createState(config);
  const listOnly = argv.some((item) => item === "--list-tools" || item.startsWith("--list-tools="));
  const misconfigured = baseUrlProblem(config);
  if (misconfigured && !listOnly) throw new Error(misconfigured);
  if (listOnly) {
    const text = JSON.stringify(state.surface.tools);
    process.stdout.write(JSON.stringify({ mode: state.surface.mode, operations: state.surface.operations.length, tools: state.surface.tools.length, chars: text.length, tokens: estimateTokens(text), names: state.surface.tools.map((tool) => tool.name) }, null, 2) + "\n");
    return;
  }
  if (config.transport === "http") {
    const options: HttpOptions = {};
    if (config.verifyModule) {
      const loaded = (await import(pathToFileURL(resolvePath(config.verifyModule)).href)) as { verifyToken?: unknown; default?: unknown };
      const verify = typeof loaded.verifyToken === "function" ? loaded.verifyToken : typeof loaded.default === "function" ? loaded.default : undefined;
      if (!verify) throw new Error("--verify-module " + config.verifyModule + " exports no verifyToken function");
      options.verifyToken = verify as NonNullable<HttpOptions["verifyToken"]>;
    }
    const running = await serveHttp(state, options);
    config.log({ event: "listening", transport: "http", url: running.url, mode: state.surface.mode, tools: state.surface.tools.length, auth: config.auth });
    return;
  }
  config.log({ event: "listening", transport: "stdio", mode: state.surface.mode, tools: state.surface.tools.length });
  await serveStdio(state);
}
`;
