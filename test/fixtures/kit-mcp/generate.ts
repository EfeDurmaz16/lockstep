// A kit whose MCP server comes from the contract renderer (stage m1-mcp-front): generated in process, the way
// test/surfaces-registry.test.ts generates, with `renderers: { mcp: "contract" }` while the switch file says legacy.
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
  /** Also the contract docs renderer: the kit gets examples/catalog.yaml and MCP.md its example calls. */
  readonly docs?: boolean;
}

/** The kit of `spec` with the contract MCP renderer, not written. */
export function mcpKit(spec: string, options: McpKitOptions = {}): GeneratedKit {
  const text = readFileSync(spec, "utf8");
  const view = legacyApi(spec, { text });
  const base = inputsOf({}, { cwd: ROOT, project: null, specOverride: spec, specText: text, renderers: { mcp: "contract", ...(options.docs ? { docs: "contract" as const } : {}) } });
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
