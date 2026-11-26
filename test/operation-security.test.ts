import { describe, expect, it } from "vitest";
import { operationsOf } from "../src/ir.js";
import { parseOpenApi } from "./helpers/compat.js";

describe("OpenAPI operation security", () => {
  it("keeps an operation override when root security is explicitly public", () => {
    for (const root of ["security: []", "security: [{}]"]) {
      const ir = parseOpenApi(
        "public-root-operation-security.yaml",
        `openapi: 3.1.0
info: { title: Public Root Operation Security, version: "1" }
components:
  securitySchemes:
    RequiredQuery: { type: apiKey, in: query, name: api_key }
${root}
paths:
  /widgets:
    get:
      operationId: widgets
      security: [{ RequiredQuery: [] }]
      responses: { "200": { description: ok } }
`,
      );

      expect(ir.authSchemes?.RequiredQuery).toEqual({ kind: "apiKey", in: "query", name: "api_key" });
      expect(operationsOf(ir)[0]?.authRequirements).toEqual([
        { schemes: [{ name: "RequiredQuery", scopes: [] }] },
      ]);
    }
  });

  it("classifies an operation that omits security as public when a sibling secures itself", () => {
    const ir = parseOpenApi(
      "omitted-operation-security.yaml",
      `openapi: 3.1.0
info: { title: Omitted Operation Security, version: "1" }
components:
  securitySchemes:
    HeaderKey: { type: apiKey, in: header, name: X-API-Key }
paths:
  /secured:
    get:
      operationId: secured
      security: [{ HeaderKey: [] }]
      responses: { "200": { description: ok } }
  /open:
    get:
      operationId: open
      responses: { "200": { description: ok } }
`,
    );
    const byId = new Map(operationsOf(ir).map((op) => [op.id, op]));

    expect(byId.get("open")?.authRequirements).toEqual([]);
    expect(byId.get("secured")?.authRequirements).toEqual([
      { schemes: [{ name: "HeaderKey", scopes: [] }] },
    ]);
  });

  it("keeps a secured root that one declared scheme cannot satisfy alone", () => {
    const ir = parseOpenApi(
      "and-root-security.yaml",
      `openapi: 3.1.0
info: { title: And Root Security, version: "1" }
components:
  securitySchemes:
    AppId: { type: apiKey, in: header, name: X-App-Id }
    AppKey: { type: apiKey, in: header, name: X-App-Key }
security: [{ AppId: [], AppKey: [] }]
paths:
  /widgets:
    get:
      operationId: widgets
      responses: { "200": { description: ok } }
`,
    );

    expect(ir.authRequirements).toEqual([
      {
        schemes: [
          { name: "AppId", scopes: [] },
          { name: "AppKey", scopes: [] },
        ],
      },
    ]);
    expect(ir.auth).toBe("apiKey");
    expect(ir.authScheme).toEqual({ kind: "apiKey", in: "header", name: "X-App-Id" });
  });
});
