export type { ApiIR, Schema, Resource, Operation } from "./ir.js";
export { openApi } from "./graph/lower.js";
export { resolveInputs, type GenerationInputs } from "./kit/inputs.js";
export { generateKit, kitFiles, writeKit, type GeneratedKit } from "./kit/generate.js";
export { clientClassName } from "./legacy-emit/plan.js";
export { validateValue } from "./legacy-emit/shared.js";
export { writeGenerated } from "./write.js";
export {
  runHttp,
  runTs,
  runPython,
  compare,
  formatReport,
  type Step,
  type ConformanceReport,
} from "./harness.js";
export { parseScenarioDoc, executeScenario } from "./scenario.js";
export { proposeScenarios, coverageOf } from "./propose.js";
export { runAudit, loadAuditConfig } from "./audit.js";
export { findProject, loadProjectFile } from "./project.js";
export { diffIr, formatImpact, impactExitCode, observeImpact } from "./impact.js";
export { startReferenceServer } from "./serve.js";
export { runLocalCheck } from "./check.js";
export { runOracleCheck, formatOracleCheck, withEmulator } from "./oracle-check.js";
export { formatFailures } from "./format.js";
export { NORMALIZE_RULES } from "./normalize.js";
