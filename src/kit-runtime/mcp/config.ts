/**
 * The MCP server's settings (design-pr7 4.7): flags, then the kit's own environment variables (<PREFIX>_MCP_*), then
 * the kit's defaults (lockstep.yaml `mcp:`, embedded in the entry at generate time), then the built-in defaults.
 *
 * Safety settings are explicit and loud: --allow-unapproved selectors are empty by default and printed at start;
 * approval can be turned off only with `--approval off`, which prints a warning at start. An unknown flag or a bad value
 * is an error, never ignored: a typo must not silently change what the server allows.
 *
 * Runs inside the customer's process: no import from the rest of src.
 */
import { makeFailure } from "../core/errors.js";
import type { Failure } from "../core/result.js";
import type { IdentityRow } from "../core/row.js";
import type { McpPolicy } from "./gate.js";
import type { OutputSchemas } from "./results.js";
import { DEFAULT_MAX_LIST_TOKENS, type SurfaceMode } from "./search.js";
import { isAllowedUrl, type AuthorizationConfig } from "./verify-token.js";

export const DEFAULT_MAX_RESULT_TOKENS = 6000;
export const DEFAULT_TIMEOUT_MS = 60_000;

/** What the kit's generator embeds in its entry (agent/mcp-server.ts). */
export interface McpKitDefaults {
  mode?: SurfaceMode | "auto";
  maxListTokens?: number;
  maxResultTokens?: number;
  /** lockstep.yaml `mcp.allowDestructive`: selectors the kit owner allows without approval. */
  allowUnapproved?: string[];
  instructions?: string;
  /** The surface the default settings give (planToolList at generate time, on the same function). */
  listMode?: SurfaceMode;
  /** The advertised list's tokens under the default policy, measured at generate time. */
  listTokens?: number;
  /** The per-tool argument-schema budget that list was measured at. */
  toolChars?: number;
  /** The kit's server name, when lockstep.yaml names one. */
  serverName?: string;
  title?: string;
  /** lockstep.yaml `mcp.authorization`: the issuers whose bearer tokens the HTTP transport accepts (verify-token.ts). */
  authorization?: AuthorizationConfig;
}

export interface McpConfig {
  transport: "stdio" | "http";
  port?: number;
  host?: string;
  publicUrl?: string;
  policy: McpPolicy;
  mode: SurfaceMode | "auto";
  maxListTokens: number;
  maxResultTokens: number;
  timeoutMs: number;
  conformance: boolean;
  outputSchemas: OutputSchemas;
  /** The loopback approval page: a port (0 = random) or false when disabled. */
  approvalPage: number | false;
  baseUrl?: string;
  profile?: string;
  /**
   * The bearer token check of the HTTP transport (design-pr7 5.15): the kit's lockstep.yaml `mcp.authorization`, with
   * --auth-server, --audience and --auth-scopes on top. Absent: the HTTP transport checks no token and listens on a
   * loopback address only.
   */
  authorization?: AuthorizationConfig;
  /** Lines to print on stderr at start: the allowed selectors, a disabled approval, a deprecated flag. */
  notices: string[];
  help: boolean;
}

/** The hosts the HTTP transport may listen on when it checks no token. */
export const LOOPBACK_HOSTS: readonly string[] = Object.freeze(["127.0.0.1", "localhost", "::1"]);

export const MCP_FLAGS = Object.freeze([
  "--transport <stdio|http>", "--port <n>", "--host <host>", "--public-url <url>", "--read-only", "--toolsets <a,b>", "--tools <a,b>",
  "--allow-unapproved <selector>", "--approval <require|off>", "--approval-port <n>", "--no-approval-page", "--mode <auto|tools|search>",
  "--max-list-tokens <n>", "--max-result-tokens <n>", "--timeout-ms <n>", "--output-schemas <verified|always|never>", "--base-url <url>",
  "--profile <name>", "--auth-server <url>", "--audience <url>", "--auth-scopes <a,b>", "--conformance", "--help",
] as const);

function list(text: string): string[] {
  return text.split(",").map((item) => item.trim()).filter((item) => item !== "");
}

/** Settings from argv and env over the kit's defaults, or the first problem as a config_invalid Failure. */
export function resolveMcpConfig(argv: readonly string[], env: Record<string, string | undefined>, identity: Pick<IdentityRow, "envPrefix">, defaults: McpKitDefaults = {}): McpConfig | { error: Failure } {
  const flags = new Map<string, string[]>();
  const switches = new Set<string>();
  const takesValue = new Set(["--transport", "--port", "--host", "--public-url", "--toolsets", "--tools", "--allow-unapproved", "--allow-destructive", "--approval", "--approval-port", "--mode", "--max-list-tokens", "--max-result-tokens", "--timeout-ms", "--output-schemas", "--base-url", "--profile", "--auth-server", "--audience", "--auth-scopes"]);
  const isSwitch = new Set(["--read-only", "--conformance", "--no-approval-page", "--help", "-h"]);
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]!;
    const eq = arg.indexOf("=");
    const name = arg.startsWith("--") && eq > 0 ? arg.slice(0, eq) : arg;
    if (isSwitch.has(name)) {
      switches.add(name === "-h" ? "--help" : name);
      continue;
    }
    if (!takesValue.has(name)) return { error: makeFailure("usage", `unknown option ${arg.slice(0, 60)}; the options are ${MCP_FLAGS.join(", ")}`) };
    const value = eq > 0 && arg.startsWith("--") ? arg.slice(eq + 1) : argv[(index += 1)];
    if (value === undefined) return { error: makeFailure("usage", `${name} needs a value`) };
    flags.set(name, [...(flags.get(name) ?? []), value]);
  }
  const prefix = identity.envPrefix;
  const envOf = (name: string): string | undefined => {
    const value = env[`${prefix}_MCP_${name}`];
    return value === undefined || value.trim() === "" ? undefined : value.trim();
  };
  const one = (flag: string, envName: string | undefined): string | undefined => flags.get(flag)?.at(-1) ?? (envName ? envOf(envName) : undefined);
  const where = (flag: string, envName: string): string => (flags.has(flag) ? flag : `${prefix}_MCP_${envName}`);
  const bad = (message: string): { error: Failure } => ({ error: makeFailure("config_invalid", message) });
  const integer = (flag: string, envName: string, min: number, fallback: number): number | { error: Failure } => {
    const text = one(flag, envName);
    if (text === undefined) return fallback;
    const value = Number(text);
    if (!Number.isInteger(value) || value < min) return bad(`${where(flag, envName)} must be an integer of at least ${min}, got ${JSON.stringify(text.slice(0, 40))}`);
    return value;
  };
  const choice = <T extends string>(flag: string, envName: string, allowed: readonly T[], fallback: T): T | { error: Failure } => {
    const text = one(flag, envName);
    if (text === undefined) return fallback;
    if (!(allowed as readonly string[]).includes(text)) return bad(`${where(flag, envName)} must be one of ${allowed.join(", ")}, got ${JSON.stringify(text.slice(0, 40))}`);
    return text as T;
  };
  const truthy = (flag: string, envName: string): boolean | { error: Failure } => {
    if (switches.has(flag)) return true;
    const text = envOf(envName);
    if (text === undefined) return false;
    if (/^(1|true|yes|on)$/i.test(text)) return true;
    if (/^(0|false|no|off)$/i.test(text)) return false;
    return bad(`${prefix}_MCP_${envName} must be true or false, got ${JSON.stringify(text.slice(0, 40))}`);
  };
  const notices: string[] = [];

  const transport = choice("--transport", "TRANSPORT", ["stdio", "http"] as const, "stdio");
  if (typeof transport === "object") return transport;
  const port = integer("--port", "PORT", 0, 3000);
  if (typeof port === "object") return port;
  const mode = choice("--mode", "MODE", ["auto", "tools", "search"] as const, defaults.mode ?? "auto");
  if (typeof mode === "object") return mode;
  const maxListTokens = integer("--max-list-tokens", "MAX_LIST_TOKENS", 100, defaults.maxListTokens ?? DEFAULT_MAX_LIST_TOKENS);
  if (typeof maxListTokens === "object") return maxListTokens;
  const maxResultTokens = integer("--max-result-tokens", "MAX_RESULT_TOKENS", 100, defaults.maxResultTokens ?? DEFAULT_MAX_RESULT_TOKENS);
  if (typeof maxResultTokens === "object") return maxResultTokens;
  const timeoutMs = integer("--timeout-ms", "TIMEOUT_MS", 100, DEFAULT_TIMEOUT_MS);
  if (typeof timeoutMs === "object") return timeoutMs;
  const outputSchemas = choice("--output-schemas", "OUTPUT_SCHEMAS", ["verified", "always", "never"] as const, "verified");
  if (typeof outputSchemas === "object") return outputSchemas;
  const approval = choice("--approval", "APPROVAL", ["require", "off"] as const, "require");
  if (typeof approval === "object") return approval;
  const readOnly = truthy("--read-only", "READ_ONLY");
  if (typeof readOnly === "object") return readOnly;
  const noPage = truthy("--no-approval-page", "NO_APPROVAL_PAGE");
  if (typeof noPage === "object") return noPage;
  const approvalPort = integer("--approval-port", "APPROVAL_PORT", 0, 0);
  if (typeof approvalPort === "object") return approvalPort;

  const listOf = (flag: string, envName: string): string[] | undefined => {
    const values = flags.get(flag);
    if (values) return values.flatMap(list);
    const text = envOf(envName);
    return text === undefined ? undefined : list(text);
  };
  const deprecated = flags.get("--allow-destructive");
  if (deprecated) notices.push("--allow-destructive is an old name for --allow-unapproved; it still works, but use the new name");
  const allowUnapproved = [
    ...(listOf("--allow-unapproved", "ALLOW_UNAPPROVED") ?? defaults.allowUnapproved ?? []),
    ...(deprecated ?? []).flatMap(list),
  ];
  const unique = [...new Set(allowUnapproved)];
  if (unique.length) notices.push(`operations allowed without approval: ${unique.join(", ")}`);
  if (approval === "off") notices.push("WARNING: approval is off (--approval off): calls that move money or delete run without a human's approval");
  const toolsets = listOf("--toolsets", "TOOLSETS");
  const tools = listOf("--tools", "TOOLS");
  const host = one("--host", "HOST");
  const publicUrl = one("--public-url", "PUBLIC_URL");
  if (publicUrl !== undefined && !isAllowedUrl(publicUrl)) return bad(`${where("--public-url", "PUBLIC_URL")} must be an https URL (or http on a loopback host), got ${JSON.stringify(publicUrl.slice(0, 80))}`);
  const authorization = authorizationOf(listOf("--auth-server", "AUTH_SERVERS"), one("--audience", "AUDIENCE"), listOf("--auth-scopes", "AUTH_SCOPES"), defaults.authorization);
  if ("error" in authorization) return bad(authorization.error);
  const auth = authorization.config;
  // Design-pr7 5.15: with no token check the HTTP transport listens on a loopback address only, and says so; another
  // host is refused at start, so the server never answers a network unchecked.
  if (host !== undefined && !LOOPBACK_HOSTS.includes(host) && (transport !== "http" || !auth)) {
    return bad(`${where("--host", "HOST")} is ${JSON.stringify(host.slice(0, 60))}: with no bearer token check (lockstep.yaml mcp.authorization or --auth-server) the server listens only on ${LOOPBACK_HOSTS.join(", ")}`);
  }
  if (transport === "http" && auth) {
    if (auth.audience === undefined && publicUrl === undefined) return bad("the bearer token check needs the audience tokens are minted for: set --public-url (or --audience) to this server's public URL");
    notices.push(`the HTTP transport accepts bearer tokens from ${auth.servers.join(", ")} only, for the audience ${auth.audience ?? publicUrl}`);
  } else if (transport === "http") {
    notices.push("the HTTP transport is unauthenticated: it listens on loopback only, and any local process can call its tools");
  } else if (auth) {
    notices.push("over stdio no bearer token is checked: the authorization settings apply to the HTTP transport");
  }
  const baseUrl = flags.get("--base-url")?.at(-1);
  const profile = flags.get("--profile")?.at(-1);
  return {
    transport,
    ...(transport === "http" ? { port } : {}),
    ...(host !== undefined ? { host } : {}),
    ...(publicUrl !== undefined ? { publicUrl } : {}),
    policy: {
      readOnly,
      ...(toolsets?.length ? { toolsets } : {}),
      ...(tools?.length ? { tools } : {}),
      allowUnapproved: unique,
      approval,
    },
    mode,
    maxListTokens,
    maxResultTokens,
    timeoutMs,
    conformance: switches.has("--conformance"),
    outputSchemas,
    approvalPage: noPage ? false : approvalPort,
    ...(baseUrl !== undefined ? { baseUrl } : {}),
    ...(profile !== undefined ? { profile } : {}),
    ...(auth ? { authorization: auth } : {}),
    notices,
    help: switches.has("--help"),
  };
}

/**
 * The token check's settings: the kit's lockstep.yaml `mcp.authorization` with the flags on top (issuers, audience,
 * required scopes; introspection comes from the kit only, as it names env vars). Every issuer and the audience must be
 * an https URL (or http on a loopback host); anything else is refused, never ignored.
 */
function authorizationOf(servers: string[] | undefined, audience: string | undefined, scopes: string[] | undefined, kit: AuthorizationConfig | undefined): { config?: AuthorizationConfig } | { error: string } {
  const issuers = servers ?? (kit ? [...kit.servers] : undefined);
  if (issuers === undefined) {
    if (audience !== undefined || scopes !== undefined) return { error: "--audience and --auth-scopes need an issuer: set --auth-server or lockstep.yaml mcp.authorization.servers" };
    return {};
  }
  if (!issuers.length) return { error: "--auth-server needs at least one issuer URL" };
  for (const issuer of issuers) if (!isAllowedUrl(issuer)) return { error: `issuer ${JSON.stringify(issuer.slice(0, 80))} must be an https URL (or http on a loopback host)` };
  const aud = audience ?? kit?.audience;
  if (aud !== undefined && !isAllowedUrl(aud)) return { error: `the audience ${JSON.stringify(aud.slice(0, 80))} must be an https URL (or http on a loopback host)` };
  const required = scopes ?? (kit?.scopes ? [...kit.scopes] : []);
  return {
    config: {
      servers: issuers,
      ...(required.length ? { scopes: required } : {}),
      ...(aud !== undefined ? { audience: aud } : {}),
      ...(kit?.introspection ? { introspection: kit.introspection } : {}),
    },
  };
}
