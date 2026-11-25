import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import type { EmittedSymbols } from "../src/client/bind.js";
import { SDK_TARGETS } from "../src/emit/contract.js";
import type { LegacySdkBuild } from "../src/emit/legacy/shared.js";
import { emitContextOf, packOf, packRegistry, PACKS, SDK_EMITTER, sdkGroups, SWITCHES } from "../src/emit/registry.js";
import type { LanguagePack } from "../src/emit/pack.js";
import { PackNotBuilt } from "../src/emit/pack.js";
import { stubPack } from "../src/emit/packs-test/stub/index.js";
import { generateKit, kitFiles } from "../src/kit/generate.js";
import { inputsOf } from "../src/kit/inputs.js";
import { graphOfView, legacyApi, viewExampleHints } from "../src/graph/legacy.js";
import { indexGraph } from "../src/graph/index.js";
import { legacyNamesOf } from "../src/legacy-emit/adapter.js";
import { defaultOperationDocs } from "../src/legacy-emit/shared.js";
import type { WorkerTarget } from "../src/wirekit/worker.js";

const ROOT = join(import.meta.dirname, "..");
const SPEC = join(ROOT, "examples/harbor/openapi.yaml");

function harbor() {
  const text = readFileSync(SPEC, "utf8");
  const inputs = inputsOf({}, { cwd: ROOT, project: null, specOverride: SPEC, specText: text });
  const view = legacyApi(SPEC, { text });
  const graph = graphOfView(view);
  const kit = generateKit(graph, inputs, { view });
  return { inputs, view, graph, kit };
}

describe("the pack registry and the switch", () => {
  test("three built-in packs, every language legacy until its lane flips it", () => {
    expect(PACKS.map((pack) => pack.id)).toEqual(["ts", "python", "go"]);
    for (const target of SDK_TARGETS) {
      expect(packOf(target)?.id).toBe(target);
      expect(SDK_EMITTER[target]).toBe(SWITCHES[target].emitter);
    }
    expect(SDK_EMITTER).toEqual({ ts: "legacy", python: "legacy", go: "legacy" });
    expect(packOf("ruby")).toBeUndefined();
  });

  test("the stub packs throw PackNotBuilt and name the fixed vector host paths the runtime lanes build", () => {
    const ts = packOf("ts")!;
    expect(() => ts.emit({} as never)).toThrow(PackNotBuilt);
    const host = ts.vectors.runtimeHost("/root", "/scratch");
    expect(host.args).toEqual(["--experimental-strip-types", "/root/runtime/ts/test/vector-host.ts", "--scratch", "/scratch"]);
    const go = packOf("go")!.vectors.runtimeHost("/root", "/scratch");
    expect([go.command, go.args.slice(0, 2), go.cwd]).toEqual(["go", ["run", "./cmd/vectorhost"], "/root/runtime/go"]);
    const python = packOf("python")!;
    expect(python.vectors.targets).toEqual(["python", "python-async"] satisfies WorkerTarget[]);
    const sync = python.vectors.runtimeHost("/root", "/scratch", "python");
    const asyncHost = python.vectors.runtimeHost("/root", "/scratch", "python-async");
    expect(sync.args).toContain("/root/runtime/python/tests/vector_host.py");
    expect(sync.args.slice(-4)).toEqual(["--mode", "sync", "--scratch", "/scratch"]);
    expect(asyncHost.args.slice(-4)).toEqual(["--mode", "async", "--scratch", "/scratch"]);
    expect(sync.env?.PYTHONPATH).toBe("/root/runtime/python");
  });
});

describe("sdkGroups", () => {
  test("legacy groups give the SDK files the kit holds, render once, and record into the build's collector", () => {
    const { inputs, view, graph, kit } = harbor();
    const files = kitFiles(kit);
    const emitted: EmittedSymbols[] = [];
    const calls: string[] = [];
    const counting = Object.fromEntries(SDK_TARGETS.map((target) => {
      const chosen = SWITCHES[target];
      if (chosen.emitter !== "legacy") throw new Error("expected legacy");
      return [target, { emitter: "legacy" as const, legacy: (build: LegacySdkBuild) => (calls.push(target), chosen.legacy(build)) }];
    })) as typeof SWITCHES;
    // The build kitGroups hands the legacy bodies, rebuilt here from the same inputs.
    const planned = legacyNamesOf(view, graph, kit.model, true);
    const build: LegacySdkBuild = {
      api: view, planned, options: { style: inputs.options.style, pythonFloor: inputs.options.pythonFloor },
      docs: (op) => ({ docs: defaultOperationDocs(op), polished: false }), hints: viewExampleHints(view, inputs.spec.text),
      identity: kit.model.identity, pythonFloor: inputs.options.pythonFloor, emitted,
    };
    const groups = sdkGroups(kit.model, graph, indexGraph(graph), inputs, build, { switches: counting });
    expect(groups.map((group) => [group.target, group.emitter])).toEqual([["ts", "legacy"], ["python", "legacy"], ["go", "legacy"]]);
    const ts = groups[0]!.run();
    expect(groups[0]!.run()).toBe(ts);
    expect(ts.files["sdk.ts"]).toBe(files["sdk.ts"]);
    expect(ts.package.sdkTs).toBe(files["sdk.ts"]);
    expect(Object.keys(ts.package.sdkModules ?? {}).every((path) => files[path] === ts.package.sdkModules![path])).toBe(true);
    const python = groups[1]!.run();
    expect(python.files["sdk.py"]).toBe(files["sdk.py"]);
    const go = groups[2]!.run();
    for (const [path, text] of Object.entries(go.files)) expect(files[path]).toBe(text);
    expect(go.extras?.go?.size).toBeGreaterThan(0);
    expect(calls).toEqual(["ts", "python", "go"]);
    expect(emitted.map((set) => set.target)).toEqual(["ts", "python", "go"]);
    expect(ts.emitted).toEqual([]);
  });

  test("a native switch runs the registered pack with one EmitContext, and fails loudly without a pack", () => {
    const { inputs, view, graph, kit } = harbor();
    const build = { api: view } as unknown as LegacySdkBuild;
    const native = { ...SWITCHES, ts: { emitter: "native" as const } };
    const fake: LanguagePack = {
      ...stubPack,
      id: "ts",
      emit(ctx) {
        const result = stubPack.emit(ctx);
        return { ...result, files: [...result.files, { path: "sdk/lib/hooks.ts", text: () => "hooks\n", ownership: "user" as const }], packageFiles: [{ path: "package.json", text: () => "{}\n" }] };
      },
    };
    const groups = sdkGroups(kit.model, graph, indexGraph(graph), inputs, build, { switches: native, registry: packRegistry([fake]) });
    expect(groups[0]!.emitter).toBe("native");
    const run = groups[0]!.run();
    expect(Object.keys(run.files)).toEqual(["stub/operations.txt", "sdk/lib/hooks.ts"]);
    expect(run.userOwned).toEqual(["sdk/lib/hooks.ts"]);
    expect(run.packageFiles).toEqual({ "package.json": "{}\n" });
    expect(run.emitted).toHaveLength(1);
    expect(run.stamp?.target).toBe("ts");
    expect(() => sdkGroups(kit.model, graph, indexGraph(graph), inputs, build, { switches: native, registry: packRegistry([]) })[0]!.run()).toThrow(/no pack is registered/);
  });

  test("emitContextOf: constants, descriptors and the type plan of one target, from the inputs' runtime packs", () => {
    const { inputs, graph, kit } = harbor();
    const ctx = emitContextOf(kit.model, graph, indexGraph(graph), inputs, "python");
    expect(ctx.runtime).toBe(inputs.runtimes.packs.python);
    expect(ctx.contract).toBe(inputs.runtimes.contract);
    expect(ctx.constants.userAgent).toBe(kit.model.identity.userAgent.python);
    expect(ctx.descriptors.size).toBe([...kit.model.operations.values()].filter((contract) => contract.names.python).length);
    expect(ctx.types.target).toBe("python");
    for (const rows of ctx.types.modules.values()) for (const row of rows) expect(row.module.startsWith(`${kit.model.identity.packages.pyImport}/types/`)).toBe(true);
  });
});
