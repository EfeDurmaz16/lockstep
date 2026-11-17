import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { specTextIsStub } from "../src/stub.js";

const ONE_LINE_JSON = '{"openapi":"3.0.3","info":{"title":"Customer API","version":"1","x-lockstep-stub":true},"paths":{"/things":{"get":{"operationId":"listThings","responses":{"200":{"description":"ok"}}}}}}';

describe("specTextIsStub", () => {
  it("finds the marker in the YAML init writes", () => {
    expect(specTextIsStub(readFileSync(resolve("examples/customer/openapi.yaml"), "utf8"))).toBe("marker");
  });

  // review of #89: the marker was matched only at the start of a line.
  it("finds the marker in a stub saved as one-line JSON", () => {
    expect(specTextIsStub(ONE_LINE_JSON)).toBe("marker");
  });

  it("does not call a spec a stub because a description quotes the marker", () => {
    const text = JSON.stringify({ openapi: "3.0.3", info: { title: "Real", version: "1", description: 'Lockstep stubs carry "x-lockstep-stub": true' }, paths: {} });
    expect(specTextIsStub(text)).toBeUndefined();
  });

  it("does not call a marker set to false a stub", () => {
    expect(specTextIsStub(ONE_LINE_JSON.replace('"x-lockstep-stub":true', '"x-lockstep-stub":false'))).toBeUndefined();
  });
});
