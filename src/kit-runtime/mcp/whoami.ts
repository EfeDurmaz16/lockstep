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
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  };
}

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
