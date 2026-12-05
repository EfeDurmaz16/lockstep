/**
 * The table of the vendored TypeScript runtime's compiled output (src/data/runtime-ts-dist.json). The runtime
 * files are vendored byte for byte (design decision 4), so their dist/sdk/core/*.mjs and .d.mts are the same in
 * every kit: the table holds them, made once by `node scripts/pr6/runtime-ts-dist.mjs`. loadRuntimePacks reads it
 * into the TypeScript pack, and compileTsSdkModules takes an entry only for the exact source bytes it was compiled
 * from, by the same compiler version. test/runtime-ts-dist.test.ts fails when the table and the runtime source
 * disagree.
 */
import { compileTsSdkModules, type RuntimeDistTable } from "../../ts-sdk-modules.js";
import { typescript } from "../../typescript-lazy.js";
import { vendorRuntime, type RuntimePack } from "../vendor.js";
import { CORE_ROOT } from "./layout.js";

/** The table for the TypeScript runtime pack, compiled now (no entry of an older table is reused). */
export function runtimeDistTable(pack: RuntimePack): RuntimeDistTable {
  const { files, stamp } = vendorRuntime(pack, { runtime: CORE_ROOT }, "", { tests: false, otel: false });
  const constants = `${CORE_ROOT}/${pack.constantsPath}`;
  const hashes = new Map(stamp.files.map((entry) => [entry.path, entry.sha256] as const));
  const modules = files.filter((file) => file.path !== constants && file.path.endsWith(".ts")).map((file) => {
    const base = `dist/${file.path.slice(0, -3)}`;
    const compiled = compileTsSdkModules({ [file.path]: file.text() });
    return { path: file.path, sha256: hashes.get(file.path)!, mjs: compiled[`${base}.mjs`]!, dmts: compiled[`${base}.d.mts`]! };
  });
  return { typescript: typescript().version, modules };
}
