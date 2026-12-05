/**
 * The MCP section of surface-contract.json (design-pr7 4.8, 5.14): every tool as data, for diff and bump (PR 8) and
 * the black-box audit (PR 9). The argument schema is recorded as the digest of its runtime form, the one the server
 * enforces; the property and required lists name the arguments a call may carry.
 *
 * Reads the kit table and the plan only.
 */
import { createHash } from "node:crypto";
import type { McpContractSection, McpToolContract } from "../../client/manifest.js";
import type { JsonSchema } from "../../kit-runtime/core/json-schema.js";
import type { KitTable, OpKey } from "../../kit-runtime/core/row.js";
import { canonicalJson } from "../../kit-runtime/core/shapes.js";
import { PROTOCOL_VERSIONS } from "../../kit-runtime/mcp/era.js";
import { metaToolNames, type SurfaceMode } from "../../kit-runtime/mcp/search.js";
import { annotationsOf, toolSchemas } from "../../kit-runtime/mcp/tools.js";
import type { McpPlan } from "./plan.js";

type Digest = McpToolContract["inputSchema"];

export function schemaDigest(schema: JsonSchema): Digest {
  return `sha256:${createHash("sha256").update(canonicalJson(schema)).digest("hex")}` as Digest;
}

/** The runtime argument schema of every tool of the plan: the form the server enforces in full. */
export function runtimeSchemas(plan: McpPlan): Map<OpKey, JsonSchema> {
  return new Map(plan.rows.map((row) => [row.key, toolSchemas(row, plan.types, { maxAdvertisedChars: plan.list.toolChars }).runtime] as const));
}

/** The environment the server reads: the kit's credential and base URL, the CLI's profile files, and its own settings. */
function mcpEnv(table: KitTable): McpContractSection["env"] {
  const identity = table.identity;
  const prefix = identity.envPrefix;
  const settings = ["TRANSPORT", "PORT", "HOST", "PUBLIC_URL", "READ_ONLY", "TOOLSETS", "TOOLS", "ALLOW_UNAPPROVED", "APPROVAL", "APPROVAL_PORT", "NO_APPROVAL_PAGE", "MODE", "MAX_LIST_TOKENS", "MAX_RESULT_TOKENS", "TIMEOUT_MS", "OUTPUT_SCHEMAS"];
  return [
    { name: identity.credentialEnv, purpose: "credential" },
    ...Object.values(identity.extraCredentialEnv).map((name) => ({ name, purpose: "credential" })),
    ...(identity.auth.fallback && identity.auth.fallback.env !== identity.credentialEnv ? [{ name: identity.auth.fallback.env, purpose: "credential" }] : []),
    { name: identity.baseUrlEnv, purpose: "base-url" },
    { name: identity.cliEnv.profile, purpose: "profile" },
    { name: identity.cliEnv.configDir, purpose: "config-dir" },
    ...settings.map((name) => ({ name: `${prefix}_MCP_${name}`, purpose: "setting" })),
  ];
}

/** The MCP half of the surface contract. `schemas` are the runtime argument schemas (runtimeSchemas). */
export function mcpContract(table: KitTable, plan: McpPlan, schemas: ReadonlyMap<OpKey, JsonSchema> = runtimeSchemas(plan), mode: SurfaceMode = plan.list.mode): McpContractSection {
  const names = metaToolNames(table.identity);
  const tools: McpToolContract[] = plan.rows.map((row) => {
    const schema = schemas.get(row.key);
    if (!schema) throw new Error(`mcpContract: no runtime schema for ${row.key}`);
    const properties = Object.keys((schema.properties as Record<string, unknown> | undefined) ?? {});
    const required = Array.isArray(schema.required) ? (schema.required as string[]).slice() : [];
    return {
      key: row.key as McpToolContract["key"],
      tool: row.mcp.tool,
      title: row.mcp.title,
      aliases: [...(row.mcp.aliases ?? [])],
      toolset: row.mcp.toolset,
      access: row.safety.class,
      annotations: annotationsOf(row),
      required,
      properties,
      inputSchema: schemaDigest(schema),
      outputContract: plan.contractOf(row).status,
      deprecated: row.deprecated !== undefined,
    };
  });
  return {
    tools,
    metaTools: [names.search, names.describe, names.read, names.write, names.whoami],
    mode,
    protocols: [...PROTOCOL_VERSIONS],
    env: mcpEnv(table),
  };
}
