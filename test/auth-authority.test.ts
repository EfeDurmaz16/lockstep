import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { contractDigest } from "../src/graph/hash.js";
import { indexGraph } from "../src/graph/index.js";
import { legacyOperationKey } from "../src/graph/legacy.js";
import { graphOf, parseOpenApi } from "./helpers/compat.js";

const fixture = readFileSync(resolve("test/fixtures/auth-authority.openapi.json"), "utf8");

function operation(ir: ReturnType<typeof parseOpenApi>, id: string) {
  const found = ir.resources.flatMap((resource) => resource.operations).find((item) => item.id === id);
  if (!found) throw new Error(`missing operation ${id}`);
  return found;
}

/** The lock's contract digest of one operation (lock format 2): what decides whether its polished docs are reused. */
function operationContract(ir: ReturnType<typeof parseOpenApi>, id: string): string {
  return contractDigest(indexGraph(graphOf(ir)), { operation: legacyOperationKey(operation(ir, id))! });
}

function minimalDoc(extra: Record<string, unknown>): string {
  return JSON.stringify({
    openapi: "3.1.0",
    info: { title: "Auth", version: "1" },
    paths: {
      "/items": {
        get: {
          operationId: "getItems",
          responses: { "200": { description: "ok" } },
        },
      },
    },
    ...extra,
  });
}

describe("OpenAPI auth authority", () => {
  it("preserves scheme wire details and global OR plus per-alternative AND", () => {
    const ir = parseOpenApi("auth-authority.openapi.json", fixture);

    expect(ir.authSchemes).toEqual({
      BasicAuth: { kind: "basic", in: "header", name: "Authorization", scheme: "basic" },
      BearerAuth: { kind: "bearer", in: "header", name: "Authorization", scheme: "bearer" },
      CookieKey: { kind: "apiKey", in: "cookie", name: "session" },
      HeaderKey: { kind: "apiKey", in: "header", name: "X-API-Key" },
      QueryKey: { kind: "apiKey", in: "query", name: "api_key" },
    });
    expect(ir.authRequirements).toEqual([
      { schemes: [{ name: "BearerAuth", scopes: [] }] },
      {
        schemes: [
          { name: "CookieKey", scopes: [] },
          { name: "HeaderKey", scopes: [] },
        ],
      },
    ]);
    expect(operation(ir, "getInherited").authRequirements).toEqual(ir.authRequirements);
  });

  it("distinguishes inheritance, explicit no-auth, override, and anonymous auth alternative", () => {
    const ir = parseOpenApi("auth-authority.openapi.json", fixture);

    expect(operation(ir, "getPublic").authRequirements).toEqual([]);
    expect(operation(ir, "getQuery").authRequirements).toEqual([
      { schemes: [{ name: "QueryKey", scopes: [] }] },
    ]);
    expect(operation(ir, "getOptional").authRequirements).toEqual([
      { schemes: [] },
      { schemes: [{ name: "BasicAuth", scopes: [] }] },
    ]);
  });

  it("normalizes requirement key and scope sets deterministically", () => {
    const components = {
      securitySchemes: {
        A: { type: "oauth2", flows: {} },
        B: { type: "apiKey", in: "header", name: "X-B" },
      },
    };
    const first = parseOpenApi("first.json", minimalDoc({ components, security: [{ B: [], A: ["write", "read", "read"] }] }));
    const second = parseOpenApi("second.json", minimalDoc({ components, security: [{ A: ["read", "write"], B: [] }] }));

    expect(first.authRequirements).toEqual([
      {
        schemes: [
          { name: "A", scopes: ["read", "write"] },
          { name: "B", scopes: [] },
        ],
      },
    ]);
    expect(first.authRequirements).toEqual(second.authRequirements);
    expect(operationContract(first, "getItems")).toBe(operationContract(second, "getItems"));
  });

  it("makes effective auth part of the lock contract", () => {
    const ir = parseOpenApi("auth-authority.openapi.json", fixture);
    expect(operationContract(ir, "getInherited")).not.toBe(operationContract(ir, "getPublic"));
    expect(operationContract(ir, "getInherited")).not.toBe(operationContract(ir, "getQuery"));
  });

  it("supports Swagger 2 basic and apiKey requirements with operation no-auth override", () => {
    const ir = parseOpenApi(
      "swagger.json",
      JSON.stringify({
        swagger: "2.0",
        info: { title: "Swagger Auth", version: "1" },
        securityDefinitions: {
          basic: { type: "basic" },
          key: { type: "apiKey", in: "header", name: "X-Key" },
        },
        security: [{ basic: [], key: [] }],
        paths: {
          "/private": {
            get: { operationId: "getPrivate", responses: { "200": { description: "ok" } } },
          },
          "/public": {
            get: { operationId: "getPublic", security: [], responses: { "200": { description: "ok" } } },
          },
        },
      }),
    );

    expect(ir.authSchemes).toEqual({
      basic: { kind: "basic", in: "header", name: "Authorization", scheme: "basic" },
      key: { kind: "apiKey", in: "header", name: "X-Key" },
    });
    expect(operation(ir, "getPrivate").authRequirements).toEqual([
      {
        schemes: [
          { name: "basic", scopes: [] },
          { name: "key", scopes: [] },
        ],
      },
    ]);
    expect(operation(ir, "getPublic").authRequirements).toEqual([]);
  });

  it("keeps the first declared usable scheme when the spec has no security block", () => {
    const ir = parseOpenApi(
      "declared-only.json",
      minimalDoc({
        components: {
          securitySchemes: {
            Key: { type: "apiKey", in: "header", name: "X-Key" },
            Legacy: { type: "http", scheme: "digest" },
          },
        },
      }),
    );

    expect(ir.authRequirements).toEqual([{ schemes: [{ name: "Key", scopes: [] }] }]);
    expect(operation(ir, "getItems").authRequirements).toEqual(ir.authRequirements);
    expect(ir.authScheme).toEqual({ kind: "apiKey", in: "header", name: "X-Key" });

    const allUnsupported = parseOpenApi(
      "declared-unsupported.json",
      minimalDoc({
        components: { securitySchemes: { Legacy: { type: "http", scheme: "digest" } } },
      }),
    );
    expect(allUnsupported.authRequirements).toEqual([]);
    expect(allUnsupported.auth).toBe("none");
  });

  it("names malformed, unknown, and unsupported security instead of refusing the spec", () => {
    const degradedOf = (extra: Record<string, unknown>) => {
      const ir = parseOpenApi("bad.json", minimalDoc(extra));
      expect(operation(ir, "getItems").id).toBe("getItems");
      return { ir, rows: (ir.degraded ?? []).filter((row) => row.construct?.startsWith("auth.")) };
    };

    const notArray = degradedOf({ security: { bearer: [] } });
    expect(notArray.rows).toMatchObject([{ construct: "auth.unusable", pointer: "#/security", severity: "degraded" }]);
    expect(notArray.rows[0]?.reason).toMatch(/security is not an array; read as not declared/);
    expect(notArray.ir.authRequirements).toEqual([]);

    expect(degradedOf({ security: ["bearer"] }).rows[0]?.reason).toMatch(/security alternative 1 is not an object/);
    expect(degradedOf({ security: [{ missing: [] }] }).rows[0]?.reason).toMatch(/scheme missing is not declared/);

    const badScopes = degradedOf({
      components: { securitySchemes: { bearer: { type: "http", scheme: "bearer" } } },
      security: [{ bearer: ["read", 7] }],
    });
    expect(badScopes.rows).toMatchObject([{ construct: "auth.scopes" }]);
    expect(badScopes.ir.authRequirements).toEqual([{ schemes: [{ name: "bearer", scopes: ["read"] }] }]);

    const digest = degradedOf({
      components: { securitySchemes: { digest: { type: "http", scheme: "digest" } } },
      security: [{ digest: [] }],
    });
    expect(digest.rows[0]?.reason).toMatch(/scheme digest is not supported \(digest\)/);
    expect(digest.ir.auth).toBe("none");
  });

  it("resolves referenced security scheme declarations", () => {
    const ir = parseOpenApi(
      "ref.json",
      minimalDoc({
        components: {
          securitySchemes: { Key: { $ref: "#/components/x-auth/Key" } },
          "x-auth": { Key: { type: "apiKey", in: "cookie", name: "session_id" } },
        },
        security: [{ Key: [] }],
      }),
    );

    expect(ir.authSchemes?.Key).toEqual({ kind: "apiKey", in: "cookie", name: "session_id" });
    expect(operation(ir, "getItems").authRequirements).toEqual([
      { schemes: [{ name: "Key", scopes: [] }] },
    ]);
  });
});
