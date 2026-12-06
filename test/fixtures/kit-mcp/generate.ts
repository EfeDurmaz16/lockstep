// A kit generated in process (its MCP server, CLI and docs come from the contract renderers, src/surfaces), with the
// project's `mcp:` block and contract evidence a test names.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { graphOfView, legacyApi } from "../../../src/graph/legacy.js";
import { generateKit, writeKit, type GeneratedKit } from "../../../src/kit/generate.js";
import { inputsOf, type GenerationInputs } from "../../../src/kit/inputs.js";
import type { ContractEvidenceFile } from "../../../src/kit-runtime/core/row.js";

export const ROOT = resolve(".");
export const HARBOR = resolve(ROOT, "examples/harbor/openapi.yaml");

export interface McpKitOptions {
  /** lockstep.yaml `mcp:` of the generation. */
  readonly mcp?: GenerationInputs["options"]["mcpServer"];
  readonly contracts?: ContractEvidenceFile;
}

/** The kit of `spec`, not written. */
export function mcpKit(spec: string, options: McpKitOptions = {}): GeneratedKit {
  const text = readFileSync(spec, "utf8");
  const view = legacyApi(spec, { text });
  const base = inputsOf({}, { cwd: ROOT, project: null, specOverride: spec, specText: text });
  const inputs: GenerationInputs = {
    ...base,
    ...(options.contracts ? { contracts: options.contracts } : {}),
    ...(options.mcp ? { options: { ...base.options, mcpServer: options.mcp } } : {}),
  };
  return generateKit(graphOfView(view), inputs, { view });
}

/** The kit of `spec` written to `dir`. */
export function writeMcpKit(spec: string, dir: string, options: McpKitOptions = {}): GeneratedKit {
  const kit = mcpKit(spec, options);
  writeKit(kit, dir);
  return kit;
}
