import { createHash } from "node:crypto";
import type { GeneratedLanguageWord, TargetId } from "../client/targets/registry.js";
import { generateSurfaces, type GenerateOptions, type SurfaceOperationPlan } from "../generate.js";
import { legacyNames } from "../legacy-emit/adapter.js";
import { isGraphqlSource } from "../graphql.js";
import type { ApiIR } from "../ir.js";
import type { Lockfile } from "../lockfile.js";
import { legacyApi } from "../graph/legacy.js";
import type { ProjectConfig } from "../project.js";

/** The parts of a kit a reader thinks of as separate deliverables. */
export type KitSurface = GeneratedLanguageWord | Exclude<TargetId, "ts" | "python" | "go"> | "release";

export const SURFACE_LABEL: Record<KitSurface, string> = {
  typescript: "TypeScript SDK",
  python: "Python SDK",
  go: "Go SDK",
  cli: "CLI",
  mcp: "MCP server",
  docs: "Docs and examples",
  release: "Release files",
};

/** Which deliverable a generated file belongs to. */
export function surfaceOfFile(file: string): KitSurface {
  // The kit layout after #91 (go/), #85 (sdk/ and dist/sdk/), #93 (CLI.md), #78 (mcp-server.ts,
  // MCP.md, the -mcp bin) and #95 (reference/, api.md, llms.txt, MAINTAINING.md, MIGRATION.md).
  if (file === "sdk.go" || file.startsWith("go/")) return "go";
  if (file === "mcp.ts" || file.startsWith("dist/mcp.") || file === "mcp-server.ts" || file.startsWith("dist/mcp-server.") || file === "MCP.md" || /^bin\/.*-mcp\.mjs$/.test(file)) return "mcp";
  if (file === "cli.ts" || file.startsWith("dist/cli.") || file.startsWith("bin/") || file === "CLI.md") return "cli";
  if (file === "README.md" || file === "AGENTS.md" || file === "MAINTAINING.md" || file === "MIGRATION.md" || file === "api.md" || file.startsWith("llms") || file.startsWith("reference/") || file.startsWith("skills/") || file.startsWith("quickstart")) return "docs";
  if (file === "sdk.py" || file === "adapter.py" || file === "webhooks.py" || file === "pyproject.toml" || file.startsWith("src/") || /^tests\/.*\.py$/.test(file)) return "python";
  if (file === "sdk.ts" || file === "adapter.ts" || file === "webhooks.ts" || file === "tsconfig.json" || file === "package.json" || file.startsWith("sdk/") || file.startsWith("dist/sdk") || /^tests\/.*\.mjs$/.test(file)) return "typescript";
  return "release";
}

export function parseSpec(path: string, text: string, project?: ProjectConfig): ApiIR {
  return isGraphqlSource(path)
    ? legacyApi(path, { text, ...(project?.name ? { graphqlName: project.name } : {}) })
    : legacyApi(path, { text, overlay: project?.overlay, webhookSignature: project?.webhookSignature });
}

export interface KitInputs {
  project?: ProjectConfig;
  specText?: string;
  /** Overrides publish.version from the project. */
  version?: string;
  /** Full CHANGELOG.md text to ship instead of the one-entry default. */
  changelog?: string;
  lockfile?: Lockfile;
}

/** Generate a kit with the same options `lockstep generate` uses for this project. */
export function generateKit(api: ApiIR, inputs: KitInputs = {}): Record<string, string> {
  const project = inputs.project;
  const publish = inputs.version
    ? { ...(project?.publish ?? {}), version: inputs.version }
    : project?.publish;
  const options: GenerateOptions = {
    sanitizeIds: true,
    ...(publish ? { publish } : {}),
    ...(project?.pythonFloor ? { pythonFloor: project.pythonFloor } : {}),
    ...(inputs.specText !== undefined ? { specText: inputs.specText } : {}),
    ...(project?.naming ? { naming: project.naming } : {}),
    ...(project?.style ? { style: project.style } : {}),
    ...(inputs.lockfile ? { lockfile: inputs.lockfile } : {}),
    ...(project?.mcpMode ? { mcpMode: project.mcpMode } : {}),
    ...(inputs.changelog !== undefined ? { changelog: inputs.changelog } : {}),
  };
  // generateSurfaces records aliases on the IR it is given. Work on a copy so
  // generating twice from one parsed spec cannot leak state between runs.
  return generateSurfaces(structuredClone(api), options).files;
}

export function surfacePlanOf(api: ApiIR, project?: ProjectConfig): readonly SurfaceOperationPlan[] {
  return legacyNames(api, project?.naming ? { naming: project.naming } : {}).surface.operations;
}

/** The SHA-1 git gives a blob with this content. Lets us compare to a tree without downloading files. */
export function gitBlobSha(content: string | Buffer): string {
  const bytes = typeof content === "string" ? Buffer.from(content, "utf8") : content;
  return createHash("sha1").update(`blob ${bytes.length}\0`).update(bytes).digest("hex");
}

export function sha256Hex(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}
