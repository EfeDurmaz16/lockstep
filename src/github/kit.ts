import { createHash } from "node:crypto";
import type { GeneratedLanguageWord, TargetId } from "../client/targets/registry.js";
import type { SurfaceOperationPlan } from "../legacy-emit/plan.js";
import { planClient } from "../client/plan.js";
import { generateKit, kitFiles } from "../kit/generate.js";
import { inputsOf, projectLoadOptions, type GenerationInputs } from "../kit/inputs.js";
import { legacyNamesOf, type LegacyNames } from "../legacy-emit/adapter.js";
import { isGraphqlSource } from "../graphql.js";
import type { ApiIR } from "../ir.js";
import { graphOfView, legacyApi } from "../graph/legacy.js";
import type { ProjectConfig } from "../project.js";
import { LAYOUT } from "../surfaces/layout.js";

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
  // PR 7 moved the CLI and the MCP server under agent/ (src/surfaces/layout.ts); the older rows stay so a sync that
  // deletes an old kit's cli.ts or mcp-server.ts still files it under its surface. The kit runtime and table under
  // agent/ serve both; they are filed under the CLI, all but the MCP package the runtime vendors.
  if (file === "sdk.go" || file.startsWith("go/")) return "go";
  if (file === LAYOUT.mcp.entry || file.startsWith(`${LAYOUT.mcp.dir}/`) || file.startsWith(`${LAYOUT.mcp.vendor}/`)) return "mcp";
  if (file === "mcp.ts" || file.startsWith("dist/mcp.") || file === "mcp-server.ts" || file.startsWith("dist/mcp-server.") || file === "MCP.md" || /^bin\/.*-mcp\.mjs$/.test(file)) return "mcp";
  if (file === LAYOUT.cli.surface || file.startsWith(`${LAYOUT.agent.dir}/`)) return "cli";
  if (file === "cli.ts" || file.startsWith("dist/cli.") || file.startsWith("bin/") || file === "CLI.md") return "cli";
  if (file === "README.md" || file === "AGENTS.md" || file === "MAINTAINING.md" || file === "MIGRATION.md" || file === "api.md" || file.startsWith("llms") || file.startsWith("reference/") || file.startsWith("skills/") || file.startsWith("quickstart")) return "docs";
  if (file === "sdk.py" || file === "adapter.py" || file === "webhooks.py" || file === "pyproject.toml" || file.startsWith("src/") || /^tests\/.*\.py$/.test(file)) return "python";
  if (file === "sdk.ts" || file === "adapter.ts" || file === "webhooks.ts" || file === "tsconfig.json" || file === "package.json" || file.startsWith("sdk/") || file.startsWith("dist/sdk") || /^tests\/.*\.mjs$/.test(file)) return "typescript";
  return "release";
}

export function parseSpec(path: string, text: string, project?: ProjectConfig): ApiIR {
  return isGraphqlSource(path)
    ? legacyApi(path, { text, ...(project?.name ? { graphqlName: project.name } : {}) })
    : legacyApi(path, { text, ...projectLoadOptions(project) });
}

export interface KitInputs {
  project?: ProjectConfig;
  specText?: string;
  /** Overrides publish.version from the project. */
  version?: string;
  /** The kit's CHANGELOG.md as the repository holds it, or as the bump writes it. */
  changelog?: string;
  /** The kit's lockstep.lock, ci/lockstep.yml and lockstep.yaml as the repository holds them. */
  lock?: string;
  workflow?: string;
  projectFile?: string;
  /** The kit's stored spec copy as the repository holds it: a v1 lock is migrated against it. */
  storedSpec?: { path: string; text: string };
}

/**
 * The kit files generation reads from a kit folder, read from a repository instead (`read` takes a path in the
 * kit): the lock, the changelog, the action pin's workflow, the kit's own lockstep.yaml and its stored spec copy.
 */
export async function readRepoKit(read: (name: string) => Promise<string | undefined>, sourceName: string): Promise<Pick<KitInputs, "lock" | "changelog" | "workflow" | "projectFile" | "storedSpec">> {
  const [lock, changelog, workflow, projectFile, stored] = await Promise.all([read("lockstep.lock"), read("CHANGELOG.md"), read("ci/lockstep.yml"), read("lockstep.yaml"), read(sourceName)]);
  return {
    ...(lock !== undefined ? { lock } : {}),
    ...(changelog !== undefined ? { changelog } : {}),
    ...(workflow !== undefined ? { workflow } : {}),
    ...(projectFile !== undefined ? { projectFile } : {}),
    ...(stored !== undefined ? { storedSpec: { path: sourceName, text: stored } } : {}),
  };
}

/**
 * The generation inputs of a kit a repository holds: inputsOf (the rules resolveInputs applies to a folder) over
 * the files read from the repository, so pr-check regenerates what `lockstep generate` writes for the same kit.
 */
export function repoKitInputs(inputs: KitInputs = {}): GenerationInputs {
  const stored = inputs.storedSpec;
  return inputsOf({
    ...(inputs.lock !== undefined ? { lock: inputs.lock } : {}),
    ...(inputs.changelog !== undefined ? { changelog: inputs.changelog } : {}),
    ...(inputs.workflow !== undefined ? { workflow: inputs.workflow } : {}),
    ...(inputs.projectFile !== undefined ? { projectFile: inputs.projectFile } : {}),
    ...(stored ? { storedSpec: () => stored } : {}),
  }, {
    cwd: process.cwd(),
    project: inputs.project ?? null,
    specOverride: inputs.project?.spec ?? "spec",
    // No spec text: the kit holds no source copy and no project file of its own.
    specText: inputs.specText ?? "",
    ...(inputs.version ? { version: inputs.version } : {}),
  });
}

/** Generate a kit with the inputs `lockstep generate` resolves for this project and the repository's kit files. */
export function generateRepoKit(api: ApiIR, inputs: KitInputs = {}): Record<string, string> {
  return kitFiles(generateKit(graphOfView(api), repoKitInputs(inputs), { view: api }));
}

/** The names of the kit a repository's spec generates, planned with the same inputs as generateRepoKit. */
export function repoKitNames(api: ApiIR, project?: ProjectConfig): LegacyNames {
  const inputs = repoKitInputs({ ...(project ? { project } : {}) });
  const graph = graphOfView(api);
  return legacyNamesOf(api, graph, planClient(graph, inputs.client, inputs.lock), inputs.options.sanitizeIds);
}

export function surfacePlanOf(api: ApiIR, project?: ProjectConfig): readonly SurfaceOperationPlan[] {
  return repoKitNames(api, project).surface.operations;
}

/** The SHA-1 git gives a blob with this content. Lets us compare to a tree without downloading files. */
export function gitBlobSha(content: string | Buffer): string {
  const bytes = typeof content === "string" ? Buffer.from(content, "utf8") : content;
  return createHash("sha1").update(`blob ${bytes.length}\0`).update(bytes).digest("hex");
}

export function sha256Hex(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}
