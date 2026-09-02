import { describe, expect, it } from "vitest";
import { operationsOf } from "../src/ir.js";
import { parseOpenApi } from "../src/parse.js";

describe("OpenAPI operation security", () => {
  it("selects the ambient token transport from operation security when root security is absent", () => {
    const ir = parseOpenApi(
      "operation-security.yaml",
      `openapi: 3.1.0
info: { title: Operation Security, version: "1" }
components:
  securitySchemes:
    UnusedHeader: { type: apiKey, in: header, name: X-Unused-Key }
    RequiredQuery: { type: apiKey, in: query, name: api_key }
paths:
  /widgets:
    get:
      operationId: widgets
      security: [{ RequiredQuery: [] }]
      responses: { "200": { description: ok } }
  /things:
    get:
      operationId: things
      security: [{ RequiredQuery: [] }]
      responses: { "200": { description: ok } }
`,
    );

    expect(ir.authScheme).toEqual({ kind: "apiKey", in: "query", name: "api_key" });
  });

  it("selects an operation security transport when root security is explicitly public", () => {
    const ir = parseOpenApi(
      "public-root-operation-security.yaml",
      `openapi: 3.1.0
info: { title: Public Root Operation Security, version: "1" }
components:
  securitySchemes:
    RequiredQuery: { type: apiKey, in: query, name: api_key }
security: []
paths:
  /widgets:
    get:
      operationId: widgets
      security: [{ RequiredQuery: [] }]
      responses: { "200": { description: ok } }
`,
    );

    expect(ir.authScheme).toEqual({ kind: "apiKey", in: "query", name: "api_key" });
    expect(operationsOf(ir)[0]?.security).toEqual([
      { schemes: [{ name: "RequiredQuery", scopes: [] }] },
    ]);
  });

  it("selects an operation security transport when the root only allows anonymous access", () => {
    const ir = parseOpenApi(
      "anonymous-root-operation-security.yaml",
      `openapi: 3.1.0
info: { title: Anonymous Root Operation Security, version: "1" }
components:
  securitySchemes:
    RequiredQuery: { type: apiKey, in: query, name: api_key }
security: [{}]
paths:
  /widgets:
    get:
      operationId: widgets
      security: [{ RequiredQuery: [] }]
      responses: { "200": { description: ok } }
`,
    );

    expect(ir.authScheme).toEqual({ kind: "apiKey", in: "query", name: "api_key" });
    expect(operationsOf(ir)[0]?.security).toEqual([
      { schemes: [{ name: "RequiredQuery", scopes: [] }] },
    ]);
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

    expect(byId.get("open")?.security).toEqual([]);
    expect(byId.get("secured")?.security).toEqual([
      { schemes: [{ name: "HeaderKey", scopes: [] }] },
    ]);
  });

  it("keeps a secured root that one declared scheme cannot satisfy alone", () => {
    const anded = parseOpenApi(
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
    const mismatched = parseOpenApi(
      "mismatched-root-security.yaml",
      `openapi: 3.1.0
info: { title: Mismatched Root Security, version: "1" }
components:
  securitySchemes:
    BearerAuth: { type: http, scheme: bearer }
security: [{ bearerAuth: [] }]
paths:
  /widgets:
    get:
      operationId: widgets
      responses: { "200": { description: ok } }
`,
    );

    expect(anded.auth).toBe("apiKey");
    expect(anded.authScheme).toEqual({ kind: "apiKey", in: "header", name: "X-App-Id" });
    expect(mismatched.auth).toBe("bearer");
    expect(mismatched.authScheme).toEqual({ kind: "bearer", in: "header", name: "Authorization", scheme: "bearer" });
  });

  it("leaves security undefined when the spec never declares any", () => {
    const ir = parseOpenApi(
      "no-security-anywhere.yaml",
      `openapi: 3.1.0
info: { title: No Security Anywhere, version: "1" }
paths:
  /open:
    get:
      operationId: open
      responses: { "200": { description: ok } }
`,
    );

    expect(operationsOf(ir)[0]?.security).toBeUndefined();
  });

  it("prefers an apiKey or bearer alternative over basic when tied transports cover every operation", () => {
    const ir = parseOpenApi(
      "operation-security-basic-tie.yaml",
      `openapi: 3.1.0
info: { title: Operation Security Basic Tie, version: "1" }
components:
  securitySchemes:
    BasicAuth: { type: http, scheme: basic }
    QueryKey: { type: apiKey, in: query, name: api_key }
paths:
  /widgets:
    get:
      operationId: widgets
      security: [{ BasicAuth: [] }, { QueryKey: [] }]
      responses: { "200": { description: ok } }
  /things:
    get:
      operationId: things
      security: [{ BasicAuth: [] }, { QueryKey: [] }]
      responses: { "200": { description: ok } }
`,
    );

    expect(ir.authScheme).toEqual({ kind: "apiKey", in: "query", name: "api_key" });
  });

  it("selects the first transport when every operation offers the same auth alternatives", () => {
    const ir = parseOpenApi(
      "operation-security-or.yaml",
      `openapi: 3.1.0
info: { title: Operation Security OR, version: "1" }
components:
  securitySchemes:
    HeaderKey: { type: apiKey, in: header, name: X-API-Key }
    QueryKey: { type: apiKey, in: query, name: api_key }
paths:
  /widgets:
    get:
      operationId: widgets
      security: [{ HeaderKey: [] }, { QueryKey: [] }]
      responses: { "200": { description: ok } }
  /things:
    get:
      operationId: things
      security: [{ HeaderKey: [] }, { QueryKey: [] }]
      responses: { "200": { description: ok } }
`,
    );

    expect(ir.authScheme).toEqual({ kind: "apiKey", in: "header", name: "X-API-Key" });
  });

  it("selects a satisfiable singleton alternative instead of one member of an AND requirement", () => {
    const ir = parseOpenApi(
      "operation-security-and-or.yaml",
      `openapi: 3.1.0
info: { title: Operation Security AND OR, version: "1" }
components:
  securitySchemes:
    HeaderKey: { type: apiKey, in: header, name: X-API-Key }
    OtherKey: { type: apiKey, in: header, name: X-Other-Key }
    QueryKey: { type: apiKey, in: query, name: api_key }
paths:
  /widgets:
    get:
      operationId: widgets
      security: [{ HeaderKey: [], OtherKey: [] }, { QueryKey: [] }]
      responses: { "200": { description: ok } }
  /things:
    get:
      operationId: things
      security: [{ HeaderKey: [], OtherKey: [] }, { QueryKey: [] }]
      responses: { "200": { description: ok } }
`,
    );

    expect(ir.authScheme).toEqual({ kind: "apiKey", in: "query", name: "api_key" });
  });

  it("selects the ambient token transport from root security, not component order", () => {
    const ir = parseOpenApi(
      "root-security.yaml",
      `openapi: 3.1.0
info: { title: Root Security, version: "1" }
components:
  securitySchemes:
    UnusedHeader: { type: apiKey, in: header, name: X-Unused-Key }
    OtherHeader: { type: apiKey, in: header, name: X-Other-Key }
    RequiredQuery: { type: apiKey, in: query, name: api_key }
security: [{ UnusedHeader: [], OtherHeader: [] }, { RequiredQuery: [] }]
paths:
  /widgets:
    get:
      operationId: widgets
      responses: { "200": { description: ok } }
`,
    );

    expect(ir.authScheme).toEqual({ kind: "apiKey", in: "query", name: "api_key" });
  });

  it("resolves root inheritance, operation overrides, scopes, and explicit public access", () => {
    const ir = parseOpenApi(
      "security.yaml",
      `openapi: 3.1.0
info: { title: Security, version: "1" }
security:
  - OAuth: [write, read]
    ApiKey: []
  - MutualTLS: []
paths:
  /inherited:
    get:
      operationId: inherited
      responses: { "200": { description: ok } }
  /override:
    get:
      operationId: override
      security:
        - Zeta: [second, first]
          Alpha: []
      responses: { "200": { description: ok } }
  /public:
    get:
      operationId: public
      security: []
      responses: { "200": { description: ok } }
`,
    );
    const byId = new Map(operationsOf(ir).map((op) => [op.id, op]));

    expect(byId.get("inherited")?.security).toEqual([
      {
        schemes: [
          { name: "ApiKey", scopes: [] },
          { name: "OAuth", scopes: ["read", "write"] },
        ],
      },
      { schemes: [{ name: "MutualTLS", scopes: [] }] },
    ]);
    expect(byId.get("override")?.security).toEqual([
      {
        schemes: [
          { name: "Alpha", scopes: [] },
          { name: "Zeta", scopes: ["first", "second"] },
        ],
      },
    ]);
    expect(byId.get("public")?.security).toEqual([]);
  });
});
