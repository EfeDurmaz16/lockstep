import { tsSdkSource, pySdkSource } from "./helpers/kit-source.js";
import { describe, expect, it } from "vitest";
import { parseOpenApi, generateSurfaces } from "./helpers/compat.js";

const spec = JSON.stringify({
  openapi: "3.1.0",
  info: { title: "Camel", version: "1.0.0" },
  servers: [{ url: "https://camel.example" }],
  paths: {
    "/things": {
      get: {
        operationId: "listThings",
        parameters: [
          { in: "query", name: "after", schema: { type: "string" } },
          { in: "query", name: "limit", schema: { type: "integer" } },
        ],
        responses: {
          "200": {
            description: "ok",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: {
                    data: { type: "array", items: { type: "object", properties: { id: { type: "string" } } } },
                    nextCursor: { type: "string" },
                  },
                  required: ["data", "nextCursor"],
                },
              },
            },
          },
        },
      },
    },
  },
});

describe("camelCase cursor envelopes", () => {
  const ir = parseOpenApi("camel.json", spec);
  const list = ir.resources[0]?.operations.find((op) => op.id === "listThings");

  it("records the camelCase cursor field in the IR", () => {
    expect(list?.pagination?.cursorPath).toBe("$.nextCursor");
  });

  it("reads that field in the generated paginators", () => {
    const files = generateSurfaces(ir).files;
    expect(tsSdkSource(files)).toContain("page?.nextCursor");
    expect(pySdkSource(files)).toContain('page.get("nextCursor")');
  });
});
