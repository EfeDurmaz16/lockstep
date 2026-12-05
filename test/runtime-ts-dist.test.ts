// The precompiled runtime table (src/data/runtime-ts-dist.json, src/emit/ts/runtime-dist.ts): it holds what
// compiling the vendored runtime gives today, generate's output with it is byte for byte the output without it,
// and a vendored module whose bytes differ from the table's is compiled from its own bytes.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { runtimeDistTable } from "../src/emit/ts/runtime-dist.js";
import { loadRuntimePacks } from "../src/emit/vendor.js";
import { compileTsSdkModules, loadPrecompiledRuntime, RUNTIME_DIST_FILE, type RuntimeDistTable } from "../src/ts-sdk-modules.js";

const root = resolve(".");
const pack = loadRuntimePacks(root).packs.ts;
const vendored = Object.fromEntries(pack.files.filter((file) => file.role === "runtime").map((file) => [`sdk/core/${file.to}`, file.text] as const));

describe("the precompiled TypeScript runtime", () => {
  it("is what compiling the runtime source gives now (run scripts/pr6/runtime-ts-dist.mjs after a runtime change)", () => {
    const committed = JSON.parse(readFileSync(resolve(root, RUNTIME_DIST_FILE), "utf8")) as RuntimeDistTable;
    expect(committed).toEqual(runtimeDistTable(pack));
  });

  it("gives the same output as compiling every module", () => {
    const table = pack.precompiled;
    expect(table?.modules.size).toBeGreaterThan(10);
    expect(compileTsSdkModules(vendored, table)).toEqual(compileTsSdkModules(vendored));
  });

  it("compiles an edited runtime module from its own bytes", () => {
    const edited = { ...vendored, "sdk/core/retry.ts": `${vendored["sdk/core/retry.ts"]}\nexport const plantedRuntime: number = 1;\n` };
    const out = compileTsSdkModules(edited, loadPrecompiledRuntime(root));
    expect(out["dist/sdk/core/auth.mjs"]).toBe(pack.precompiled!.modules.get("sdk/core/auth.ts")!.mjs);
    expect(out["dist/sdk/core/retry.mjs"]).toContain("export const plantedRuntime = 1;");
    expect(out["dist/sdk/core/retry.d.mts"]).toContain("export declare const plantedRuntime: number;");
  });
});
