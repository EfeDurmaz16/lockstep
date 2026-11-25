/**
 * The legacy TypeScript SDK group body, moved unchanged out of
 * src/legacy-emit/kit.ts (design-pr6 4.5). One emitter, two layouts: sdk.ts is
 * the modules joined, sdk/ is the modules apart. Lane TS deletes this file when
 * it flips src/emit/switch/ts.ts to native.
 */
import { tsSdkModuleFiles } from "../../ts-sdk-modules.js";
import { TS_MODULE_MARK, tsSdkBrand, stripTsModuleMarks } from "../../legacy-emit/ts.js";
import { generateTsSdkMarked } from "../../legacy-emit/ts-runtime.js";
import { applyErrorNames, type LegacySdkBuild, type LegacySdkResult } from "./shared.js";

export function legacyTsSdk(build: LegacySdkBuild): LegacySdkResult {
  const { api, planned, options, docs, hints, identity, emitted } = build;
  const errorNames = options.naming?.errors;
  let sdkMarked = generateTsSdkMarked(api, planned, options.style, docs, tsSdkBrand(identity), hints, emitted);
  if (errorNames) sdkMarked = applyErrorNames(sdkMarked, errorNames);
  const sdkTs = stripTsModuleMarks(sdkMarked);
  const modules = tsSdkModuleFiles(sdkMarked, TS_MODULE_MARK);
  return {
    files: { "sdk.ts": sdkTs, ...modules },
    package: { sdkTs, sdkModules: modules },
  };
}
