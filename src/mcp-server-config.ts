/**
 * The `mcp:` block of lockstep.yaml: its type and its parser. Kept apart from the server emitter
 * (src/mcp-server.ts) so reading a project file does not load the emitter, the reference server and the
 * runtime text, which every command that names a spec would otherwise pay for at start.
 */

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
  /** OAuth authorization servers for the HTTP transport (RFC 9728 metadata) and how the server checks their tokens. */
  authorization?: McpAuthorizationConfig;
  /** Token budget for one tool result. */
  maxResultTokens?: number;
  /**
   * How to send the credential when the spec declares no security scheme:
   * `bearer` (default, `Authorization: Bearer <token>`), `header:<Name>` (the raw
   * token in that header) or `none` (send nothing).
   */
  auth?: string;
}

/** `mcp.authorization`: the issuers this server trusts and how it checks their tokens (design-pr7 5.15). */
export interface McpAuthorizationConfig {
  /** Issuer URLs; a token's `iss` must be one of them. */
  servers: string[];
  /** Scopes every call needs. */
  scopes?: string[];
  /** The `aud` a token must carry. Default: the server's public URL. */
  audience?: string;
  /** RFC 7662 introspection instead of JWT checks. The client credentials are read from the two env vars at start. */
  introspection?: { url: string; clientIdEnv: string; clientSecretEnv: string };
}

const ENV_NAME = /^[A-Z][A-Z0-9_]*$/;

/** https, or http on a loopback host for local development. */
function isIssuerUrl(text: string): boolean {
  return /^https:\/\//.test(text) || /^http:\/\/(localhost|127\.0\.0\.1)(:|\/|$)/.test(text);
}

function knownKeys(raw: Record<string, unknown>, known: readonly string[], where: string): void {
  for (const key of Object.keys(raw)) {
    if (!known.includes(key)) throw new Error(`${where}.${key} is not a known setting. Known: ${known.join(", ")}`);
  }
}

function parseAuthorization(raw: unknown): McpAuthorizationConfig {
  if (!isRecord(raw)) throw new Error("mcp.authorization must be a mapping");
  knownKeys(raw, ["servers", "scopes", "audience", "introspection"], "mcp.authorization");
  const servers = stringList(raw.servers, "mcp.authorization.servers");
  if (!servers?.length) throw new Error("mcp.authorization.servers must list at least one issuer URL");
  for (const server of servers) {
    if (!isIssuerUrl(server)) throw new Error(`mcp.authorization.servers: ${server} must be an https URL`);
  }
  const authorization: McpAuthorizationConfig = { servers, scopes: stringList(raw.scopes, "mcp.authorization.scopes") ?? [] };
  if (raw.audience !== undefined) {
    if (typeof raw.audience !== "string" || !raw.audience.trim()) throw new Error("mcp.authorization.audience must be a non-empty string");
    const audience = raw.audience.trim();
    if (!isIssuerUrl(audience)) throw new Error(`mcp.authorization.audience: ${audience} must be an https URL`);
    authorization.audience = audience;
  }
  if (raw.introspection !== undefined) {
    const block = raw.introspection;
    if (!isRecord(block)) throw new Error("mcp.authorization.introspection must be a mapping");
    knownKeys(block, ["url", "clientIdEnv", "clientSecretEnv"], "mcp.authorization.introspection");
    const field = (key: "url" | "clientIdEnv" | "clientSecretEnv"): string => {
      const value = block[key];
      if (typeof value !== "string" || !value.trim()) throw new Error(`mcp.authorization.introspection.${key} must be a non-empty string`);
      return value.trim();
    };
    const url = field("url");
    if (!isIssuerUrl(url)) throw new Error(`mcp.authorization.introspection.url: ${url} must be an https URL`);
    const clientIdEnv = field("clientIdEnv");
    const clientSecretEnv = field("clientSecretEnv");
    for (const [key, name] of [["clientIdEnv", clientIdEnv], ["clientSecretEnv", clientSecretEnv]] as const) {
      if (!ENV_NAME.test(name)) throw new Error(`mcp.authorization.introspection.${key} must be upper case letters, digits and _`);
    }
    if (clientIdEnv === clientSecretEnv) throw new Error("mcp.authorization.introspection: clientIdEnv and clientSecretEnv must differ");
    authorization.introspection = { url, clientIdEnv, clientSecretEnv };
  }
  return authorization;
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
  if (tokenEnv !== undefined && !ENV_NAME.test(tokenEnv)) throw new Error("mcp.tokenEnv must be upper case letters, digits and _");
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
  const authorization = raw.authorization === undefined ? undefined : parseAuthorization(raw.authorization);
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
