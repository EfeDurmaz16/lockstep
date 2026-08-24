import { describe, expect, it } from "vitest";
import { parseOpenApi } from "../src/parse.js";
import { generateSurfaces, kitCalls } from "../src/generate.js";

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

describe("CLI argument edge cases", () => {
  it("treats a boolean flag with no value as missing, not as true", () => {
    const source = cli("boolean");
    expect(source).toContain('if (value === "true" || value === "1") return true;');
    expect(source).not.toContain('value === "" || value === "true"');
  });

  it("parses a path param whose type is a union of one scalar kind", () => {
    const spec = JSON.stringify({
      openapi: "3.1.0",
      info: { title: "Union", version: "1.0.0" },
      servers: [{ url: "https://union.example" }],
      paths: {
        "/things/{id}": {
          get: {
            operationId: "getThing",
            parameters: [
              { in: "path", name: "id", required: true, schema: { oneOf: [{ type: "integer" }, { type: "number" }] } },
            ],
            responses: {
              "200": { description: "ok", content: { "application/json": { schema: { type: "object" } } } },
            },
          },
        },
      },
    });
    const files = generateSurfaces(parseOpenApi("union.json", spec)).files;
    expect(files["cli.ts"]).toContain('cliNumber("id", flags["id"])');
  });

  it("seeds a mixed nested path with a value per parameter type", () => {
    const spec = JSON.stringify({
      openapi: "3.1.0",
      info: { title: "Nested", version: "1.0.0" },
      servers: [{ url: "https://nested.example" }],
      paths: {
        "/orgs/{orgSlug}/items/{id}": {
          get: {
            operationId: "getItem",
            parameters: [
              { in: "path", name: "orgSlug", required: true, schema: { type: "string" } },
              { in: "path", name: "id", required: true, schema: { type: "integer" } },
            ],
            responses: {
              "200": {
                description: "ok",
                content: { "application/json": { schema: { type: "object", properties: { name: { type: "string" } } } } },
              },
            },
          },
        },
      },
    });
    const calls = kitCalls(parseOpenApi("nested.json", spec));
    const call = calls.find((row) => row.pathCount === 2);
    // The string parent must not receive the numeric identity seed.
    expect(call?.tsExpr).toMatch(/\("[^"]+", 1\)$/);
  });
});

describe("kit seeds match the declared parameter type", () => {
  it("seeds a boolean path param as a boolean", () => {
    const spec = JSON.stringify({
      openapi: "3.1.0",
      info: { title: "Flagged", version: "1.0.0" },
      servers: [{ url: "https://flagged.example" }],
      paths: {
        "/things/{draft}": {
          get: {
            operationId: "getThing",
            parameters: [{ in: "path", name: "draft", required: true, schema: { type: "boolean" } }],
            responses: {
              "200": {
                description: "ok",
                content: { "application/json": { schema: { type: "object", properties: { name: { type: "string" } } } } },
              },
            },
          },
        },
      },
    });
    const call = kitCalls(parseOpenApi("flagged.json", spec))[0];
    expect(call?.tsExpr).toContain("(true)");
    expect(call?.cliArgs).toContain("true");
  });
});
