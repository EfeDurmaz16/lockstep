import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { planClient } from "../src/client/plan.js";
import { emitContextOf, packRegistry, PACKS } from "../src/emit/registry.js";
import { stubPack } from "../src/emit/packs-test/stub/index.js";
import { openApi } from "../src/graph/lower.js";
import { inputsOf } from "../src/kit/inputs.js";

const ROOT = join(import.meta.dirname, "..");

describe("G6-13: a pack added in its own folder and a registry emits through LanguagePack", () => {
  test("the stub pack emits one file for the Harbor model", () => {
    const spec = join(ROOT, "examples/harbor/openapi.yaml");
    const text = readFileSync(spec, "utf8");
    const { graph, index } = openApi(spec, { text });
    const inputs = inputsOf({}, { cwd: ROOT, project: null, specOverride: spec, specText: text });
    const model = planClient(graph, inputs.client, inputs.lock);
    const registry = packRegistry([stubPack]);
    expect(registry.packOf("stub")).toBe(stubPack);
    // The product registry does not list it: nothing outside the stub folder and this test changed.
    expect(PACKS.map((pack) => pack.id)).not.toContain("stub");
    const pack = registry.packOf("stub")!;
    const result = pack.emit(emitContextOf(model, graph, index, inputs, "ts"));
    expect(result.files.map((file) => file.path)).toEqual(["stub/operations.txt"]);
    const body = result.files[0]!.text().split("\n");
    expect(body[0]).toBe(`${model.identity.product} 1.0.0`);
    expect(body.filter(Boolean).length - 1).toBe([...model.operations.values()].filter((contract) => contract.names.ts).length);
    expect(result.stats.operations).toBe(result.files[0]!.text().trim().split("\n").length - 1);
  });

  test("a registry refuses two packs with one id", () => {
    expect(() => packRegistry([stubPack, stubPack])).toThrow(/two packs have the id stub/);
  });
});
