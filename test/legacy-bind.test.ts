// bind over the emitters' own accounts (design-pr3 4.16): every legacy emitter reports the methods, commands,
// tools and anchors it wrote, and generateSurfaces runs bind on them before it returns a file. Here the real
// TypeScript emitter runs on Harbor with a collector; with one method taken out of its account, bind fails with a
// BindError that names the operation. No HTTP.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { bind, BindError, type EmittedSymbols } from "../src/client/bind.js";
import { legacyNames } from "../src/legacy-emit/adapter.js";
import { generateTsSdkMarked } from "../src/legacy-emit/ts-runtime.js";
import { tsSdkBrand } from "../src/legacy-emit/ts.js";
import { generateSurfaces, parseOpenApi } from "./helpers/compat.js";

const HARBOR = "examples/harbor/openapi.yaml";

function harborTs(): { names: ReturnType<typeof legacyNames>; emitted: EmittedSymbols[] } {
  const api = parseOpenApi(HARBOR, readFileSync(HARBOR, "utf8"));
  const names = legacyNames(api);
  const emitted: EmittedSymbols[] = [];
  generateTsSdkMarked(api, names, undefined, undefined, tsSdkBrand(api, names.model.identity), undefined, emitted);
  return { names, emitted };
}

describe("bind over the emitters' accounts", () => {
  it("generateSurfaces binds every target on Harbor", () => {
    const api = parseOpenApi(HARBOR, readFileSync(HARBOR, "utf8"));
    expect(() => generateSurfaces(api)).not.toThrow();
  });

  it("the TypeScript emitter's account matches the model", () => {
    const { names, emitted } = harborTs();
    expect(emitted.map((set) => set.target)).toEqual(["ts"]);
    expect(emitted[0]!.operations).toHaveLength(names.model.operations.size);
    expect(() => bind(names.model, emitted)).not.toThrow();
  });

  it("a method the TypeScript emitter did not write is a BindError naming the operation", () => {
    const { names, emitted } = harborTs();
    const [dropped, ...rest] = emitted[0]!.operations;
    let error: unknown;
    try {
      bind(names.model, [{ target: "ts", operations: rest }]);
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(BindError);
    const problems = (error as BindError).problems;
    expect(problems).toEqual([{ target: "ts", key: dropped!.key, planned: dropped!.path.join(" "), kind: "missing" }]);
    expect((error as Error).message).toContain(dropped!.key);
  });

  it("a method written under another name is a BindError too", () => {
    const { names, emitted } = harborTs();
    const operations = emitted[0]!.operations.map((symbol, at) => (at === 0 ? { ...symbol, path: [...symbol.path.slice(0, -1), "renamed"] } : symbol));
    expect(() => bind(names.model, [{ target: "ts", operations }])).toThrow(BindError);
  });
});
