// bind over the emitters' own accounts (design-pr3 4.16): every emitter reports the methods, commands, tools and
// anchors it wrote, and generateSurfaces runs bind on them before it returns a file. Here the native TypeScript
// pack runs on Harbor; with one method taken out of its account, bind fails with a BindError that names the
// operation. No HTTP.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { bind, BindError, type EmittedSymbols } from "../src/client/bind.js";
import type { ClientModel } from "../src/client/model.js";
import { planClient } from "../src/client/plan.js";
import { emitContextOf } from "../src/emit/registry.js";
import { tsPack } from "../src/emit/ts/index.js";
import { indexGraph } from "../src/graph/index.js";
import { graphOfView, legacyApi } from "../src/graph/legacy.js";
import { inputsOf } from "../src/kit/inputs.js";
import { generateSurfaces, parseOpenApi } from "./helpers/compat.js";

const HARBOR = "examples/harbor/openapi.yaml";

function harborTs(): { model: ClientModel; emitted: EmittedSymbols[] } {
  const text = readFileSync(HARBOR, "utf8");
  const inputs = inputsOf({}, { cwd: process.cwd(), project: null, specOverride: HARBOR, specText: text });
  const graph = graphOfView(legacyApi(HARBOR, { text }));
  const model = planClient(graph, inputs.client, inputs.lock);
  return { model, emitted: [tsPack.emit(emitContextOf(model, graph, indexGraph(graph), inputs, "ts")).emitted] };
}

describe("bind over the emitters' accounts", () => {
  it("generateSurfaces binds every target on Harbor", () => {
    const api = parseOpenApi(HARBOR, readFileSync(HARBOR, "utf8"));
    expect(() => generateSurfaces(api)).not.toThrow();
  });

  it("the TypeScript pack's account matches the model", () => {
    const { model, emitted } = harborTs();
    expect(emitted.map((set) => set.target)).toEqual(["ts"]);
    expect(emitted[0]!.operations).toHaveLength(model.operations.size);
    expect(() => bind(model, emitted)).not.toThrow();
  });

  it("a method the TypeScript pack did not write is a BindError naming the operation", () => {
    const { model, emitted } = harborTs();
    const [dropped, ...rest] = emitted[0]!.operations;
    let error: unknown;
    try {
      bind(model, [{ target: "ts", operations: rest }]);
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(BindError);
    const problems = (error as BindError).problems;
    expect(problems).toEqual([{ target: "ts", key: dropped!.key, planned: dropped!.path.join(" "), kind: "missing" }]);
    expect((error as Error).message).toContain(dropped!.key);
  });

  it("a method written under another name is a BindError too", () => {
    const { model, emitted } = harborTs();
    const operations = emitted[0]!.operations.map((symbol, at) => (at === 0 ? { ...symbol, path: [...symbol.path.slice(0, -1), "renamed"] } : symbol));
    expect(() => bind(model, [{ target: "ts", operations }])).toThrow(BindError);
  });
});
