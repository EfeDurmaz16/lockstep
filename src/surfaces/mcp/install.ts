/**
 * How a kit's MCP server is installed and started (design-pr7 5.13, founder default D9). A kit prints a registry
 * command only when the project declared its own npm name (publish.npm.name); until then every install line is a
 * from-source line run in the kit folder, so no document names a package the owner may not control. The README's
 * static install fence and the fence lint read this one plan. Stage m2 adds the registry manifest and the client
 * configuration blocks beside it.
 */
import type { KitIdentity } from "../../client/model.js";
import type { GenerationInputs } from "../../kit/inputs.js";
import { mcpBinPath } from "../layout.js";

export interface InstallPlan {
  /** The project declared its npm name: the kit may print registry commands under it. */
  readonly publishable: boolean;
  readonly npmName?: string;
  /** The command that starts the MCP server from the registry, as argv; empty when the kit is not publishable. */
  readonly command: readonly string[];
  /** The lines that build and start the server from the kit folder, in order. */
  readonly fromSource: readonly string[];
  /** The registry lines that install the SDK packages: only names the project declared. */
  readonly packages: readonly string[];
  /** The environment names the server reads. */
  readonly env: readonly string[];
}

export function installPlan(identity: Pick<KitIdentity, "bins" | "packages" | "credentialEnv" | "baseUrlEnv" | "extraCredentialEnv">, registries: GenerationInputs["options"]["registries"]): InstallPlan {
  const publishable = registries.npm;
  return {
    publishable,
    ...(publishable ? { npmName: identity.packages.npm } : {}),
    command: publishable ? ["npx", "-y", identity.packages.npm, identity.bins.mcp] : [],
    fromSource: ["npm install", "npm run build", `node ${mcpBinPath(identity)}`],
    packages: [
      ...(registries.npm ? [`npm install ${identity.packages.npm}`] : []),
      ...(registries.pypi ? [`pip install ${identity.packages.pypi}`] : []),
    ],
    env: [identity.credentialEnv, ...Object.values(identity.extraCredentialEnv), identity.baseUrlEnv],
  };
}

/** Every line the plan allows in a static install fence. */
export function installLines(plan: InstallPlan): ReadonlySet<string> {
  return new Set([...(plan.command.length ? [plan.command.join(" ")] : []), ...plan.fromSource, ...plan.packages]);
}
