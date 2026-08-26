import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { compileCorpusSpec } from "../src/corpus-compile.js";

describe("corpus-compile helper", () => {
  it("reports a clean result for a spec that parses, generates, and typechecks", () => {
    const text = readFileSync(resolve("examples/widget/openapi.yaml"), "utf8");
    const result = compileCorpusSpec("widget", resolve("examples/widget/openapi.yaml"), text);
    expect(result).toEqual({ name: "widget", status: "ok", tscErrors: 0, errorCodes: [] });
  });

  it("reports parse-fail with a detail message for a spec that cannot be read as OpenAPI, without throwing", () => {
    const result = compileCorpusSpec("broken", "broken", "not even yaml : : : {{{");
    expect(result.status).toBe("parse-fail");
    expect(result.tscErrors).toBe(0);
    expect(result.detail).toBeTruthy();
  });
});
