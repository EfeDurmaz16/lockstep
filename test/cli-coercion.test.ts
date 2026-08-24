import { describe, expect, it } from "vitest";
import { parseOpenApi } from "../src/parse.js";
import { generateSurfaces } from "../src/generate.js";

function specWith(kind: string): string {
  return JSON.stringify({
    openapi: "3.1.0",
    info: { title: "Coerce", version: "1.0.0" },
    servers: [{ url: "https://coerce.example" }],
    paths: {
      "/things/{id}": {
        get: {
          operationId: "getThing",
          parameters: [{ in: "path", name: "id", required: true, schema: { type: kind } }],
          responses: {
            "200": {
              description: "ok",
              content: { "application/json": { schema: { type: "object", properties: { id: { type: kind } } } } },
            },
          },
        },
      },
    },
  });
}

function cli(kind: string): string {
  return generateSurfaces(parseOpenApi(`${kind}.json`, specWith(kind))).files["cli.ts"] ?? "";
}

describe("generated CLI argument types", () => {
  it("parses a numeric path param before calling the SDK", () => {
    expect(cli("integer")).toContain('cliNumber("id", flags["id"])');
    expect(cli("number")).toContain('cliNumber("id", flags["id"])');
  });

  it("parses a boolean path param before calling the SDK", () => {
    expect(cli("boolean")).toContain('cliBoolean("id", flags["id"])');
  });

  it("leaves a string path param alone", () => {
    const source = cli("string");
    expect(source).toContain('client.getThing(flags["id"])');
    expect(source).not.toContain("cliNumber");
  });
});
