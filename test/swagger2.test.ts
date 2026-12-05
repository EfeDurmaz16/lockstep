import { describe, expect, it } from "vitest";
import { parseOpenApi, generateSurfaces } from "./helpers/compat.js";

const swagger2 = `{
  "swagger": "2.0",
  "info": { "title": "Echo", "version": "1.0.0" },
  "host": "example.com",
  "basePath": "/v1",
  "schemes": ["https"],
  "securityDefinitions": {
    "key": { "type": "apiKey", "name": "X-Key", "in": "header" }
  },
  "definitions": {
    "Item": {
      "type": "object",
      "required": ["id"],
      "properties": { "id": { "type": "string" } }
    }
  },
  "paths": {
    "/items": {
      "get": {
        "operationId": "listItems",
        "tags": ["items"],
        "responses": {
          "200": {
            "description": "ok",
            "schema": { "type": "array", "items": { "$ref": "#/definitions/Item" } }
          }
        }
      }
    },
    "/items/{id}": {
      "parameters": [
        { "name": "id", "in": "path", "required": true, "type": "string" }
      ],
      "get": {
        "operationId": "getItem",
        "tags": ["items"],
        "responses": {
          "200": {
            "description": "ok",
            "schema": { "$ref": "#/definitions/Item" }
          }
        }
      }
    }
  }
}`;

describe("swagger 2", () => {
  const ir = parseOpenApi("echo", swagger2);

  it("reads host, definitions, path params, and apiKey", () => {
    expect(ir.baseUrl).toBe("https://example.com/v1");
    expect(ir.auth).toBe("apiKey");
    expect(ir.source.openapi).toBe("2.0");
    expect(ir.source.operationCount).toBe(2);
    expect(ir.schemas.Item?.kind).toBe("object");
    const get = ir.resources[0]?.operations.find((op) => op.id === "getItem");
    expect(get?.pathParams.map((p) => p.name)).toEqual(["id"]);
  });

  it("generates compilable-looking identifiers", () => {
    const files = generateSurfaces(ir).files;
    // Native methods are named by the model (nested); the operation id the kit keeps is in its surface manifest.
    expect(files["surface-manifest.v2.json"]).toContain('"operationId": "listItems"');
    expect(files["surface-manifest.v2.json"]).toContain('"operationId": "getItem"');
  });
});
