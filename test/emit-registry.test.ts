import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { SDK_TARGETS } from "../src/emit/contract.js";
import type { LegacySdkBuild } from "../src/emit/legacy/shared.js";
import { emitContextOf, packOf, packRegistry, PACKS, SDK_EMITTER, sdkGroups, SWITCHES } from "../src/emit/registry.js";
import type { LanguagePack } from "../src/emit/pack.js";
import { stubPack } from "../src/emit/packs-test/stub/index.js";
import { generateKit, kitFiles } from "../src/kit/generate.js";
import { inputsOf } from "../src/kit/inputs.js";
import { graphOfView, legacyApi } from "../src/graph/legacy.js";
import { indexGraph } from "../src/graph/index.js";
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
  test("three built-in packs, every language native since its lane flipped it", () => {
    expect(PACKS.map((pack) => pack.id)).toEqual(["ts", "python", "go"]);
    for (const target of SDK_TARGETS) {
      expect(packOf(target)?.id).toBe(target);
      expect(SDK_EMITTER[target]).toBe(SWITCHES[target].emitter);
    }
    expect(SDK_EMITTER).toEqual({ ts: "native", python: "native", go: "native" });
    expect(packOf("ruby")).toBeUndefined();
  });

  test("the language packs name the fixed vector host paths the runtime lanes build", () => {
    const ts = packOf("ts")!;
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
  test("native groups give the SDK files the kit holds, render once, and report a binding per operation", () => {
    const { inputs, view, graph, kit } = harbor();
    const files = kitFiles(kit);
    const build = { api: view } as unknown as LegacySdkBuild;
    const groups = sdkGroups(kit.model, graph, indexGraph(graph), inputs, build);
    expect(groups.map((group) => [group.target, group.emitter])).toEqual([["ts", "native"], ["python", "native"], ["go", "native"]]);
    for (const group of groups) {
      const run = group.run();
      expect(group.run(), group.target).toBe(run);
      for (const [path, text] of Object.entries(run.files)) expect(files[path], `${group.target} ${path}`).toBe(text);
      expect(run.emitted.map((set) => set.target)).toEqual([group.target]);
      const operations = run.emitted[0]!.operations;
      expect(operations.length, group.target).toBe([...kit.model.operations.values()].filter((contract) => contract.names[group.target]).length);
      for (const row of operations) expect(row.binding?.kind, `${group.target} ${row.key}`).toBe(group.target);
      expect(run.stamp?.target).toBe(group.target);
    }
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
    const others = PACKS.filter((pack) => pack.id !== "ts");
    const groups = sdkGroups(kit.model, graph, indexGraph(graph), inputs, build, { switches: native, registry: packRegistry([fake, ...others]) });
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
