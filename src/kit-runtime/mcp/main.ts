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
import { FailureError } from "../core/errors.js";
import type { Failure } from "../core/result.js";
import type { ContractEvidenceFile, IdentityRow, TableSource } from "../core/row.js";
import type { SdkBridge } from "../core/sdk-bridge.js";
import { createTsBridge, type TsClientLike } from "../core/ts-bridge.js";
import { createApprovalDesk } from "./approval.js";
import { createMcpApp, type McpApp } from "./app.js";
import { MCP_FLAGS, resolveMcpConfig, type McpConfig, type McpKitDefaults } from "./config.js";
import { conformanceFixtures } from "./conformance.js";
import { serve, type ServerHandle, type ServerInfo } from "./server.js";
import { traceHooks } from "./telemetry.js";

export interface McpDeps {
  table: TableSource;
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

function usage(identity: IdentityRow): string {
  return [
    `${identity.bins.mcp}: the ${identity.product} MCP server.`,
    "",
    `Options: ${MCP_FLAGS.join(" ")}`,
    `Environment: ${identity.credentialEnv} (credential), ${identity.baseUrlEnv} (base URL), ${identity.envPrefix}_MCP_* (the options above).`,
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
  let target: ResolvedTarget;
  try {
    target = resolveTarget(identity, { flags: { ...(config.baseUrl !== undefined ? { baseUrl: config.baseUrl } : {}), ...(config.profile !== undefined ? { profile: config.profile } : {}) }, env: io.env, configDir: configDirOf(identity, io.env) });
  } catch (error) {
    if (error instanceof FailureError) return fail(error.failure);
    throw error;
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
