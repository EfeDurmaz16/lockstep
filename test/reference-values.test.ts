// The pure example and seed functions live in src/legacy-emit/reference-values.ts. src/serve.ts is
// the stand-in shim and no longer hands them on, except the two names two files of the engine before
// the evidence engine still read through it until they are deleted.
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

/** src/check.ts reads seedId and src/propose.ts reads requiredExampleValue through src/serve.ts; both files go with the old engine. */
const STILL_HANDED_ON = ["requiredExampleValue", "seedId"];

describe("reference values moved out of src/serve.ts", () => {
  it.each(MOVED)("%s is a function of reference-values", (name) => {
    expect(typeof values[name]).toBe("function");
  });

  it("src/serve.ts exports the shim and nothing of the moved functions but the two the old engine reads", () => {
    expect(Object.keys(serve).sort()).toEqual(["REFERENCE_TOKEN", "contractOfApi", "startReferenceServer", ...STILL_HANDED_ON].sort());
    for (const name of STILL_HANDED_ON) expect((serve as Record<string, unknown>)[name]).toBe((values as Record<string, unknown>)[name]);
  });
});
