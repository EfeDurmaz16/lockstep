// The split of src/serve.ts is a move, not a copy: every pure example and seed function
// an importer reaches through src/serve.ts is the same function object the emitters
// import from src/legacy-emit/reference-values.ts.
import { describe, expect, it } from "vitest";
import * as values from "../src/legacy-emit/reference-values.js";
import * as serve from "../src/serve.js";

const MOVED = [
  "notFoundStatus",
  "requiredExampleValue",
  "exampleValue",
  "deepMerge",
  "shapeSuccess",
  "itemSchema",
  "seedId",
  "seedRecord",
  "exampleBody",
  "applyListFilter",
  "encodedBodySurvives",
  "bodySurvivesEncoding",
  "referenceExample",
  "referencePage",
  "rootFieldOf",
] as const;

describe("reference values moved out of src/serve.ts", () => {
  it.each(MOVED)("%s is one function, reachable from both paths", (name) => {
    expect(typeof values[name]).toBe("function");
    expect(serve[name]).toBe(values[name]);
  });
});
