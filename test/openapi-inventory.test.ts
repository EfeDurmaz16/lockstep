import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { OPENAPI_INVENTORY_VERSION, inventorySpec } from "../src/openapi-inventory.js";

describe("OpenAPI feature inventory", () => {
  it("counts the widget fixture without recording time or source paths", () => {
    const text = readFileSync(resolve("examples/widget/openapi.yaml"), "utf8");
    const inventory = inventorySpec(text);

    expect(OPENAPI_INVENTORY_VERSION).toBe(1);
    expect(inventory.openapi_version).toMatch(/^3\./);
    expect(inventory.operations).toBe(5);
    expect(inventory.paths).toBeGreaterThan(0);
    expect(inventory.schemas).toBeGreaterThan(0);
    expect(inventory.remote_refs).toBe(0);
    expect(Object.keys(inventory)).not.toContain("timestamp");
    expect(Object.keys(inventory)).not.toContain("path");
  });

  it("sorts set-like auth schemes and content types deterministically", () => {
    const text = JSON.stringify({
      openapi: "3.1.0",
      info: { title: "Inventory", version: "1" },
      paths: {
        "/items": {
          get: {
            responses: {
              "200": {
                description: "ok",
                content: {
                  "text/plain": { schema: { type: "string" } },
                  "application/json": { schema: { type: "object" } },
                },
              },
            },
          },
        },
      },
      components: {
        securitySchemes: {
          z_token: { type: "http", scheme: "bearer" },
          a_key: { type: "apiKey", in: "header", name: "X-Key" },
        },
      },
    });

    expect(inventorySpec(text)).toMatchObject({
      auth_schemes: ["a_key:apiKey:header", "z_token:http"],
      content_types: ["application/json", "text/plain"],
    });
  });

  it("does not count security schemes as request parameters", () => {
    const inventory = inventorySpec(`openapi: 3.0.3
info: { title: Auth Only, version: "1" }
components:
  securitySchemes:
    api_key:
      type: apiKey
      in: header
      name: X-API-Key
    session:
      type: apiKey
      in: cookie
      name: sid
paths:
  /ok:
    get:
      responses:
        "200": { description: ok }
`);

    expect(inventory.header_params).toBe(0);
    expect(inventory.cookie_params).toBe(0);
    expect(inventory.auth_schemes).toEqual(["api_key:apiKey:header", "session:apiKey:cookie"]);
  });
});
