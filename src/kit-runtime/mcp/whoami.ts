/**
 * `<slug>_whoami` (design-pr7 4.7): what this server is pointed at and what it allows, for an agent to check before it
 * acts and for a human to read. Never the credential itself: only which variable it came from and whether one is set.
 *
 * Runs inside the customer's process: no import from the rest of src.
 */
import type { ResolvedTarget } from "../core/credentials.js";
import type { IdentityRow } from "../core/row.js";
import { shownUrl } from "../core/sanitize.js";
import type { McpConfig } from "./config.js";
import type { SurfaceMode } from "./search.js";
import type { MetaToolDefinition } from "./search.js";

export function whoamiTool(name: string, identity: Pick<IdentityRow, "product">): MetaToolDefinition {
  return {
    name,
    title: `Show the ${identity.product} target and permissions`.slice(0, 80),
    description: `Shows which ${identity.product} server and credential this tool server uses, whether the target is production, and which calls need human approval. Sends nothing to the API.`,
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    outputSchema: WHOAMI_OUTPUT,
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  };
}

const STRINGS = { type: "array", items: { type: "string" } };

/** The shape of whoamiResult. */
const WHOAMI_OUTPUT = {
  type: "object",
  properties: {
    product: { type: "string" },
    kitVersion: { type: "string" },
    apiVersion: { type: "string" },
    baseUrl: { type: "string" },
    baseUrlSource: { type: "string", enum: ["flag", "env", "profile", "spec"] },
    production: { type: "boolean" },
    credential: {
      type: "object",
      properties: { env: { type: "string" }, source: { type: "string" }, set: { type: "boolean" } },
      required: ["env", "set"],
      additionalProperties: false,
    },
    profile: { type: "string" },
    readOnly: { type: "boolean" },
    approval: { type: "string", enum: ["require", "off"] },
    allowedWithoutApproval: STRINGS,
    toolsets: STRINGS,
    mode: { type: "string", enum: ["tools", "search"] },
    protocol: { type: "string" },
  },
  required: ["product", "baseUrl", "baseUrlSource", "production", "credential", "readOnly", "approval", "allowedWithoutApproval", "mode", "protocol"],
  additionalProperties: false,
};

export function whoamiResult(identity: IdentityRow, target: ResolvedTarget, config: McpConfig, mode: SurfaceMode, protocol: string): Record<string, unknown> {
  return {
    product: identity.product,
    kitVersion: identity.version,
    apiVersion: identity.apiVersion,
    baseUrl: shownUrl(target.baseUrl),
    baseUrlSource: target.baseUrlSource,
    production: target.production,
    credential: target.credential ? { env: target.credential.env, source: target.credential.source, set: true } : { env: identity.credentialEnv, set: false },
    ...(target.profile !== undefined ? { profile: target.profile } : {}),
    readOnly: config.policy.readOnly,
    approval: config.policy.approval,
    allowedWithoutApproval: config.policy.allowUnapproved,
    ...(config.policy.toolsets ? { toolsets: config.policy.toolsets } : {}),
    mode,
    protocol,
  };
}
