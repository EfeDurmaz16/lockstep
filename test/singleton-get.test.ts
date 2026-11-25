import { describe, expect, it } from "vitest";
import { parseOpenApi } from "./helpers/compat.js";
import { buildSurfacePlan } from "./helpers/compat.js";

const ok = (schema: Record<string, unknown>) => ({ "200": { description: "ok", content: { "application/json": { schema } } } });
const thing = { type: "object", required: ["id"], properties: { id: { type: "string" } } };

const SPEC = JSON.stringify({
  openapi: "3.1.0",
  info: { title: "Singleton", version: "1" },
  servers: [{ url: "http://127.0.0.1" }],
  paths: {
    "/me": { get: { operationId: "getMe", responses: ok({ type: "object", required: ["agent"], properties: { agent: thing } }) } },
    "/accounts/{id}/balance": {
      get: { operationId: "getAccountBalance", parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }], responses: ok({ type: "object", required: ["amount"], properties: { amount: { type: "string" } } }) },
    },
    "/accounts": { get: { operationId: "listAccounts", responses: ok({ type: "object", required: ["accounts"], properties: { accounts: { type: "array", items: thing } } }) } },
    "/events": {
      get: {
        operationId: "listEvents",
        parameters: [{ name: "offset", in: "query", schema: { type: "integer" } }, { name: "limit", in: "query", schema: { type: "integer" } }],
        responses: ok({ type: "object", required: ["events", "total"], properties: { events: { type: "array", items: thing }, total: { type: "integer" } } }),
      },
    },
  },
});

describe("singleton GET", () => {
  it("reads a GET that answers one object as get, and keeps collections and pagers as list", () => {
    const ir = parseOpenApi("singleton", SPEC);
    const kinds = Object.fromEntries(ir.resources.flatMap((r) => r.operations).map((op) => [op.path, op.kind]));
    expect(kinds).toEqual({ "/me": "get", "/accounts/{id}/balance": "get", "/accounts": "list", "/events": "list" });
  });

  it("names the surface after the read, not after a list", () => {
    const ir = parseOpenApi("singleton", SPEC);
    const plan = buildSurfacePlan(ir);
    const names = Object.fromEntries(plan.operations.map((row) => [row.operationId, `${row.semantic.ts.resource}.${row.semantic.ts.method}`]));
    expect(names.getMe).toBe("me.get");
    expect(names.getAccountBalance).toBe("accounts.getBalance");
    expect(names.listAccounts).toBe("accounts.list");
  });
});
