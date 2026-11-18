// The legacy emitter now lives in src/legacy-emit (design-pr3 G0.1). This barrel keeps every name
// src/generate.ts exported at 6f9db3e6 so its importers do not change. Stage M2 deletes it.
export {
  MCP_CLASSIC_MAX, type McpMode, type GenerateStyle, DEFAULT_GENERATE_STYLE, resolveStyle
} from "./kit/options.js";
export { validateValue } from "./legacy-emit/shared.js";
export {
  PAGER_PRIMARY, nsPagerName, PAGER_DEPRECATED, type GenerateOptions, orderOperations, asyncClientClassName,
  clientClassName, type SurfaceOperationPlan, type PythonSemanticFieldPlan, type PythonSemanticInputPlan,
  type SurfaceNamespacePlan, type SurfacePlan, surfacePlanFromFiles, buildSurfacePlan, setLockForAliases,
  isPageable, type GenerateResult, kitVersion, generateSurfaces, operationByKind, type GeneratedMethodPath,
  generatedMethodPaths
} from "./legacy-emit/plan.js";
export { docCommentLines, type TsSdkBrand, tsEnvPrefix, tsSdkBrand } from "./legacy-emit/ts.js";
export { type PySdkOutput } from "./legacy-emit/py.js";
export { goMethodNames } from "./legacy-emit/go.js";
export {
  mcpToolsListJson, type McpOperationSeed, mcpServerAuthSchemes, mcpOperationSeeds
} from "./legacy-emit/mcp-code.js";
export { agentSurfaceLines, type KitCall, kitCalls } from "./legacy-emit/docs.js";
