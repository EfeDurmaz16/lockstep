/**
 * The legacy Python SDK group body, moved unchanged out of
 * src/legacy-emit/kit.ts (design-pr6 4.5): sdk.py and its modules (the
 * packages group puts the modules under src/). Lane PY deletes this file when
 * it flips src/emit/switch/python.ts to native.
 */
import { generatePySdk } from "../../legacy-emit/py.js";
import { applyErrorNames, type LegacySdkBuild, type LegacySdkResult } from "./shared.js";

export function legacyPythonSdk(build: LegacySdkBuild): LegacySdkResult {
  const { api, planned, options, docs, pythonFloor, emitted } = build;
  const errorNames = options.naming?.errors;
  const out = generatePySdk(api, options.pythonLie, planned, pythonFloor, options.style, docs, emitted);
  const pythonOut = errorNames
    ? { sdkPy: applyErrorNames(out.singleFile, errorNames), modules: Object.fromEntries(Object.entries(out.modules).map(([file, text]) => [file, applyErrorNames(text, errorNames)])) }
    : { sdkPy: out.singleFile, modules: out.modules };
  return {
    files: { "sdk.py": pythonOut.sdkPy },
    package: { sdkPy: pythonOut.sdkPy, pyModules: pythonOut.modules },
  };
}
