/**
 * runMcp (design-pr7 4.7, 5.7): the kit's MCP server. The kit's entry (agent/mcp-server.ts, about 25 generated lines)
 * loads the table, builds the client, and calls this with the process's argv and environment.
 *
 * Start: settings are resolved (an error is one JSON line on stderr and exit code 2), the target is resolved the way
 * the CLI resolves it (flags, the kit's environment variables, a stored profile), the start notices are printed, and
 * the server serves until its transport closes.
 *
 * Runs inside the customer's process: no import from the rest of src.
 */
import { configDirOf, resolveTarget, type ResolvedTarget } from "../core/credentials.js";
import { FailureError, makeFailure } from "../core/errors.js";
import type { Failure } from "../core/result.js";
import type { ContractEvidenceFile, IdentityRow, OperationRow, TableSource } from "../core/row.js";
import type { SdkBridge } from "../core/sdk-bridge.js";
import { createTsBridge, type TsClientLike } from "../core/ts-bridge.js";
import { createApprovalDesk } from "./approval.js";
import { unmatchedSelector } from "./gate.js";
import { createMcpApp, type McpApp } from "./app.js";
import { KEY_SCOPE, MCP_OPTIONS, resolveMcpConfig, type McpConfig, type McpKitDefaults } from "./config.js";
import { conformanceFixtures } from "./conformance.js";
import { metaToolNames } from "./search.js";
import { serve, type HttpAuth, type ServerHandle, type ServerInfo } from "./server.js";
import { traceHooks } from "./telemetry.js";
import { createTokenVerifier, protectedResourceMetadata, requiredScopes } from "./verify-token.js";

export interface McpDeps {
  table: TableSource;
  /** fetch for the token check's calls to the issuer (JWKS, introspection); default the global fetch. */
  fetch?: typeof fetch;
  /** The bridge to the kit's SDK; built from `client` when absent. */
  sdk?: SdkBridge;
  client?: TsClientLike;
  contracts?: ContractEvidenceFile;
  defaults?: McpKitDefaults;
  /** Where events go, one JSON line each; default stderr. */
  log?(line: string): void;
  /** Called once the server is up (tests read the HTTP URL from it). */
  started?(handle: ServerHandle, app: McpApp, config: McpConfig): void;
}

/** --help: one option per line with its environment twin, then the API's own variables. */
function usage(identity: IdentityRow): string {
  const twin = (env: string | undefined): string => (env === "BASE_URL" ? identity.baseUrlEnv : env === "PROFILE" ? identity.cliEnv.profile : env ? `${identity.envPrefix}_MCP_${env}` : "");
  const rows = MCP_OPTIONS.map((option) => [option.value ? `${option.flag} ${option.value}` : option.flag, twin(option.env), option.doc] as const);
  const flagWidth = Math.max(...rows.map((row) => row[0].length));
  const envWidth = Math.max(...rows.map((row) => row[1].length));
  return [
    `${identity.bins.mcp}: the ${identity.product} MCP server.`,
    "",
    `Usage: ${identity.bins.mcp} [options]`,
    "",
    "Options, each with the environment variable that sets it too. A flag beats its environment variable.",
    ...rows.map(([flag, env, doc]) => `  ${flag.padEnd(flagWidth)}  ${env.padEnd(envWidth)}  ${doc}`.trimEnd()),
    "",
    "Environment:",
    `  ${identity.credentialEnv}  the API credential, read from this name only`,
    "",
    KEY_SCOPE,
    "",
  ].join("\n");
}

export async function runMcp(io: { argv: string[]; env: Record<string, string | undefined> }, deps: McpDeps): Promise<number> {
  const write = deps.log ?? ((line: string) => process.stderr.write(`${line}\n`));
  const log = (event: Record<string, unknown>): void => write(JSON.stringify(event));
  const identity = deps.table.identity;
  const fail = (failure: Failure): number => {
    log({ event: "start-failed", reason: failure.reason, message: failure.message });
    return 2;
  };
  const resolved = resolveMcpConfig(io.argv, io.env, identity, deps.defaults ?? {});
  if ("error" in resolved) return fail(resolved.error);
  const config = resolved;
  if (config.help) {
    process.stderr.write(usage(identity));
    return 0;
  }
  const unmatched = await unmatchedSelector(deps.table, config.policy);
  if (unmatched !== undefined) return fail(makeFailure("usage", unmatched));
  let target: ResolvedTarget;
  try {
    target = resolveTarget(identity, { flags: { ...(config.baseUrl !== undefined ? { baseUrl: config.baseUrl } : {}), ...(config.profile !== undefined ? { profile: config.profile } : {}) }, env: io.env, configDir: configDirOf(identity, io.env) });
  } catch (error) {
    if (error instanceof FailureError) return fail(error.failure);
    throw error;
  }
  let auth: HttpAuth | undefined;
  if (config.transport === "http" && config.authorization) {
    try {
      auth = httpAuth(deps.table, config, io.env, deps.fetch ?? fetch);
    } catch (error) {
      // A token check that cannot be built safely refuses to start: the server never serves a network unchecked.
      return fail(makeFailure("config_invalid", error instanceof Error ? error.message : String(error)));
    }
  }
  const sdk = deps.sdk ?? (deps.client ? createTsBridge(deps.client, deps.table, { hooks: traceHooks() }) : undefined);
  if (!sdk) throw new Error("runMcp: give the kit's client or an SdkBridge");
  for (const notice of config.notices) log({ event: "notice", message: notice });
  const app = createMcpApp({
    table: deps.table,
    sdk,
    target,
    config,
    defaults: deps.defaults ?? {},
    ...(deps.contracts ? { contracts: deps.contracts } : {}),
    transport: config.transport,
    ...(config.approvalPage !== false && config.transport === "stdio" ? { desk: createApprovalDesk({ port: config.approvalPage }) } : {}),
    log,
  });
  const info: ServerInfo = {
    name: deps.defaults?.serverName ?? identity.slug,
    version: identity.version,
    title: deps.defaults?.title ?? identity.product,
    ...(deps.defaults?.instructions ? { instructions: deps.defaults.instructions } : {}),
  };
  const handle = await serve(app, info, {
    transport: config.transport,
    ...(config.port !== undefined ? { port: config.port } : {}),
    ...(config.host !== undefined ? { host: config.host } : {}),
    log,
    ...(config.conformance ? { fixtures: conformanceFixtures() } : {}),
    ...(auth ? { auth } : {}),
  });
  if (handle.url) log({ event: "listening", url: handle.url });
  deps.started?.(handle, app, config);
  const stop = (): void => {
    void handle.close();
  };
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  await handle.closed;
  process.off("SIGINT", stop);
  process.off("SIGTERM", stop);
  await app.close();
  return 0;
}

/**
 * The HTTP transport's token check (design-pr7 5.15) from the settings: the verifier, the RFC 9728 document, and the
 * scopes each tools/call needs (the operation's own alternatives on top of the required ones). A call that names no
 * operation (tools/list, whoami, search) needs the required scopes only. Throws when the settings cannot be checked
 * safely (createTokenVerifier).
 */
export function httpAuth(table: TableSource, config: McpConfig, env: Record<string, string | undefined>, fetchImpl: typeof fetch): HttpAuth {
  const authorization = config.authorization!;
  const publicUrl = config.publicUrl ?? authorization.audience!;
  const verifier = createTokenVerifier(authorization, { fetch: fetchImpl, now: () => Date.now(), env, publicUrl });
  const baseline = [...(authorization.scopes ?? [])];
  const meta = metaToolNames(table.identity);
  let aliases: Promise<Map<string, OperationRow>> | undefined;
  const aliasMap = async (): Promise<Map<string, OperationRow>> => {
    const map = new Map<string, OperationRow>();
    for await (const row of table.all()) for (const alias of row.mcp.aliases ?? []) if (!map.has(alias)) map.set(alias, row);
    return map;
  };
  const rowOf = async (name: string): Promise<OperationRow | undefined> => (await table.byTool(name)) ?? (await (aliases ??= aliasMap())).get(name);
  return {
    verifier,
    publicUrl,
    metadata: protectedResourceMetadata(authorization, publicUrl, { name: table.identity.product }),
    async scopesFor(tool, args) {
      let row = tool ? await rowOf(tool) : undefined;
      // The search surface runs an operation through its read and write tools, which name it in `tool`.
      const named = typeof args === "object" && args !== null ? (args as Record<string, unknown>).tool : undefined;
      if (!row && (tool === meta.read || tool === meta.write) && typeof named === "string") row = await rowOf(named);
      return requiredScopes(row ?? { auth: { required: false } }, baseline);
    },
  };
}
