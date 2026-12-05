import { describe, expect, it } from "vitest";
import { generateSurfaces, parseOpenApi } from "./helpers/compat.js";

function spec(title: string, paths: Record<string, unknown>): string {
  return JSON.stringify({
    openapi: "3.0.3",
    info: { title, version: "1.0.0" },
    servers: [{ url: "https://example.invalid" }],
    paths,
  });
}

const LIST_RESPONSE = {
  "200": {
    description: "ok",
    content: {
      "application/json": {
        schema: { type: "array", items: { type: "object", properties: { id: { type: "string" } } } },
      },
    },
  },
};

describe("consumer quickstart safety", () => {
  it("skips reads whose required headers or cookies have no supplied value", () => {
    const ir = parseOpenApi(
      "required-transport",
      spec("Required Transport", {
        "/a-unsafe": {
          get: {
            operationId: "listUnsafe",
            parameters: [
              { name: "X-Tenant", in: "header", required: true, schema: { type: "string" } },
              { name: "session", in: "cookie", required: true, schema: { type: "string" } },
            ],
            responses: LIST_RESPONSE,
          },
        },
        "/z-safe": { get: { operationId: "listSafe", responses: LIST_RESPONSE } },
      }),
    );
    const files = generateSurfaces(ir).files;
    const readme = files["README.md"] ?? "";
    expect(readme).toContain("client.zSafe.list()");
    expect(readme).not.toContain("client.aUnsafe.list()");
    expect(files["mcp.ts"]).toContain("Example: async () => client.zSafe.list()");
  });

  it("supplies required path and query inputs in the runnable call", () => {
    const ir = parseOpenApi(
      "required-inputs",
      spec("Required Inputs", {
        "/a-path/{id}": {
          get: {
            operationId: "getPath",
            parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
            responses: LIST_RESPONSE,
          },
        },
        "/b-query": {
          get: {
            operationId: "listQuery",
            parameters: [{ name: "filter", in: "query", required: true, schema: { type: "string" } }],
            responses: LIST_RESPONSE,
          },
        },
        "/z-safe": { get: { operationId: "listSafe", responses: LIST_RESPONSE } },
      }),
    );
    const files = generateSurfaces(ir).files;
    expect(files["README.md"]).toMatch(/client\.aPath\.get\("[^"]+"\)/);
    expect(files["reference/b-query.md"]).toMatch(/client\.bQuery\.list\(\{ filter: "[^"]+" \}\)/);
  });

  it("does not seed a required query value the spec constrains by format", () => {
    const ir = parseOpenApi(
      "formatted-query",
      spec("Formatted Query", {
        "/a-items": {
          get: {
            operationId: "listItems",
            parameters: [{ name: "since", in: "query", required: true, schema: { type: "string", format: "date-time" } }],
            responses: LIST_RESPONSE,
          },
        },
        "/z-safe": { get: { operationId: "listSafe", responses: LIST_RESPONSE } },
      }),
    );
    const readme = generateSurfaces(ir).files["README.md"] ?? "";
    expect(readme).toContain("client.zSafe.list()");
    expect(readme).not.toContain("client.aItems.list(");
  });

  it("labels the quickstart unrunnable when every call needs an undeclared input", () => {
    const ir = parseOpenApi(
      "unsafe-only",
      spec("Unsafe Only", {
        "/items": {
          get: {
            operationId: "listItems",
            parameters: [{ name: "X-Tenant", in: "header", required: true, schema: { type: "string" } }],
            responses: LIST_RESPONSE,
          },
        },
      }),
    );
    const files = generateSurfaces(ir).files;
    const readme = files["README.md"] ?? "";
    // The install instructions are the point of the section, so they stay. The
    // call ships labeled unrunnable rather than as a quickstart that 4xxes.
    expect(readme).toContain("npm install /path/to/unsafe-only-kit");
    expect(readme).toContain("```ts\n// unrunnable\n");
    expect(readme).toContain("```python\n# unrunnable\n");
    expect(readme).not.toContain("Output:");
    expect(files["mcp.ts"]).toContain("Example: async () => undefined");
  });

  it("leads with the runnable write and still skips the unsafe read", () => {
    const ir = parseOpenApi(
      "ranked-fallback",
      spec("Ranked Fallback", {
        "/a-items": {
          get: {
            operationId: "listAItems",
            parameters: [{ name: "X-Tenant", in: "header", required: true, schema: { type: "string" } }],
            responses: LIST_RESPONSE,
          },
          post: {
            operationId: "createAItem",
            requestBody: {
              required: true,
              content: {
                "application/json": {
                  schema: { type: "object", required: ["name"], properties: { name: { type: "string" } } },
                },
              },
            },
            responses: LIST_RESPONSE,
          },
        },
        "/z-safe": { get: { operationId: "listSafe", responses: LIST_RESPONSE } },
      }),
    );
    const files = generateSurfaces(ir).files;
    const readme = files["README.md"] ?? "";
    // The README leads with the write a reader came for; the read beside it is
    // the safe one, never the read that needs an undeclared header.
    expect(readme.indexOf("client.aItems.create(")).toBeGreaterThan(-1);
    expect(readme.indexOf("client.aItems.create(")).toBeLessThan(readme.indexOf("client.zSafe.list()"));
    expect(readme).not.toContain("client.aItems.list(");
    expect(files["mcp.ts"]).toContain("Example: async () => client.zSafe.list()");
  });

  it.each([
    ["primitive", { type: "string" }],
    ["array", { type: "array", items: { type: "string" } }],
  ])("does not turn a %s request body into an object quickstart", (_name, bodySchema) => {
    const ir = parseOpenApi(
      "non-object-body",
      spec("Non Object Body", {
        "/messages": {
          post: {
            operationId: "createMessage",
            requestBody: {
              required: true,
              content: { "application/json": { schema: bodySchema } },
            },
            responses: LIST_RESPONSE,
          },
        },
      }),
    );
    const files = generateSurfaces(ir).files;
    const readme = files["README.md"] ?? "";
    expect(readme).toContain("```ts\n// unrunnable\n");
    // The native method takes the whole body as one `body` value in its params (design-pr6 4.12), so the call is
    // `create({ body: <value> })`: the value itself is never spread into invented object fields.
    const literal = _name === "primitive" ? '"Hello, world!"' : '["Hello, world!"]';
    const contract = JSON.parse(files["surface-contract.json"] ?? "{}") as { operations: { operationId: string; fields: { id: string; in: string; names: { ts?: string; python?: string } }[] }[] };
    const create = contract.operations.find((op) => op.operationId === "createMessage");
    // Python takes the same value as the `body` keyword; a method without it sent no body at all.
    expect(create?.fields.filter((field) => field.in === "body").map((field) => [field.id, field.names.ts, field.names.python])).toEqual([["body", "body", "body"]]);
    expect(readme).toContain(`client.messages.create(body=${literal})`);
    expect(readme).toContain(`client.messages.create({ body: ${literal} })`);
    expect(readme).not.toMatch(/client\.messages\.create\(\{ (?!body: )/);
    expect(readme).not.toContain("{ ... }");
    expect(readme).not.toContain("Output:");
    expect(files["mcp.ts"]).toContain("Example: async () => undefined");
  });

  it("uses declared required path and query values without inventing them", () => {
    const ir = parseOpenApi(
      "declared-inputs",
      spec("Declared Inputs", {
        "/flags/{active}": {
          get: {
            operationId: "getFlag",
            parameters: [
              { name: "active", in: "path", required: true, schema: { type: "boolean", default: true } },
              { name: "limit", in: "query", required: true, example: 1, schema: { type: "integer" } },
            ],
            responses: LIST_RESPONSE,
          },
        },
      }),
    );
    const readme = generateSurfaces(ir).files["README.md"] ?? "";
    expect(readme).toContain("client.flags.get(true, { limit: 1 })");
    expect(readme).toContain("client.flags.get(True, limit=1)");
  });

  it("supplies declared required headers and cookies in both runnable examples", () => {
    const ir = parseOpenApi(
      "declared-transport",
      spec("Declared Transport", {
        "/items": {
          get: {
            operationId: "listItems",
            parameters: [
              { name: "X-Tenant", in: "header", required: true, example: "tenant_1", schema: { type: "string" } },
              { name: "session", in: "cookie", required: true, schema: { type: "string", default: "session_1" } },
            ],
            responses: LIST_RESPONSE,
          },
        },
      }),
    );
    const files = generateSurfaces(ir).files;
    const readme = files["README.md"] ?? "";
    // The native TypeScript method takes headers and cookies in its one params object, keyed by the names the
    // surface contract gives them (design-pr6 4.12); the legacy method took them as two positional bags.
    const contract = JSON.parse(files["surface-contract.json"] ?? "{}") as { operations: { operationId: string; fields: { id: string; names: { ts?: string } }[] }[] };
    const names = Object.fromEntries((contract.operations.find((op) => op.operationId === "listItems")?.fields ?? []).map((field) => [field.id, field.names.ts]));
    expect(names).toEqual({ "header:X-Tenant": "X-Tenant", "cookie:session": "session" });
    expect(readme).toContain('client.items.list({ "X-Tenant": "tenant_1", session: "session_1" })');
    expect(readme).toContain('client.items.list(x_tenant="tenant_1", session="session_1")');
  });

  it("never offers a destructive DELETE as the runnable README or MCP example", () => {
    const ir = parseOpenApi(
      "delete-only",
      spec("Delete Only", {
        "/items/{id}": {
          delete: {
            operationId: "deleteItem",
            parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
            responses: { "204": { description: "deleted" } },
          },
        },
      }),
    );
    const files = generateSurfaces(ir).files;
    expect(files["README.md"]).not.toContain("client.items.delete(");
    expect(files["mcp.ts"]).toContain("Example: async () => undefined");
    expect(files["mcp.ts"]).not.toMatch(/Example: async \(\) => client\.[^\n]*delete/);
  });

  it.each(["fs", "path", "http", "inspector"])("keeps the generated %s package distinct from Node builtins", (title) => {
    const ir = parseOpenApi(title, spec(title, { "/items": { get: { operationId: "listItems", responses: LIST_RESPONSE } } }));
    const files = generateSurfaces(ir).files;
    const pkg = JSON.parse(files["package.json"] ?? "{}") as { name?: string; engines?: { node?: string } };
    expect(pkg.name).toBe(`${title}-client`);
    expect(pkg.engines?.node).toBe(">=22.12");
    expect(files["pyproject.toml"]).toContain(`name = ${JSON.stringify(title)}`);
    expect(files["MAINTAINING.md"]).toContain(`The npm name is \`${title}-client\`. The pip name is \`${title}\`.`);
    // No publish target is declared, so the install points at the folder, named by the package.
    expect(files["README.md"]).toContain(`npm install /path/to/${title}-client-kit`);
    expect(files["README.md"]).toContain(`from ${JSON.stringify(`${title}-client`)}`);
    expect(files["README.md"]).not.toContain(`from ${JSON.stringify(title)};`);
  });
});
