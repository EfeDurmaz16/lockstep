import { describe, expect, it } from "vitest";
import { generateSurfaces } from "../src/generate.js";
import { parseOpenApi } from "../src/parse.js";

// A schema that references itself through oneOf. Before the cycle guard in asObject,
// expanding this union recursed forever and generation died with a stack overflow.
const SELF_REF_SPEC = JSON.stringify({
  openapi: "3.0.0",
  info: { title: "self-ref", version: "1.0.0" },
  paths: {
    "/nodes": {
      post: {
        operationId: "createNode",
        requestBody: {
          content: { "application/json": { schema: { $ref: "#/components/schemas/Node" } } },
        },
        responses: {
          "200": {
            description: "ok",
            content: { "application/json": { schema: { $ref: "#/components/schemas/Node" } } },
          },
        },
      },
    },
  },
  components: {
    schemas: {
      Node: {
        oneOf: [
          { $ref: "#/components/schemas/Node" },
          { type: "object", properties: { value: { type: "string" } } },
        ],
      },
    },
  },
});

describe("self-referential union generation (S4)", () => {
  it("terminates and produces SDK output instead of recursing forever", () => {
    const ir = parseOpenApi("self-ref", SELF_REF_SPEC);
    const result = generateSurfaces(ir);
    expect(result.files["sdk.ts"]?.length ?? 0).toBeGreaterThan(0);
  });
});
