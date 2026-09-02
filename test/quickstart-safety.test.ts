import { describe, expect, it } from "vitest";
import { generateSurfaces } from "../src/generate.js";
import { parseOpenApi } from "../src/parse.js";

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
    const readme = generateSurfaces(ir).files["README.md"] ?? "";
    expect(readme).toMatch(/client\.bQuery\.list\(\{"filter":"[^"]+"\}\)/);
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
    expect(readme).toContain("pnpm add /path/to/unsafe-only-kit");
    expect(readme).toContain("### TypeScript (unrunnable)");
    expect(readme).toContain("### Python (unrunnable)");
    expect(readme).not.toContain("Expected output from the Lockstep reference server");
    expect(files["mcp.ts"]).toContain("Example: async () => undefined");
  });

  it("keeps read-first ranking when an earlier resource has only an unsafe read and a runnable write", () => {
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
    expect(readme).toContain("client.zSafe.list()");
    expect(readme).not.toContain("client.aItems.create(");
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
    expect(readme).toContain("### TypeScript (unrunnable)");
    expect(readme).toContain("client.messages.create({ ... })");
    expect(readme).not.toContain("client.messages.create({})");
    expect(readme).not.toContain("Expected output from the Lockstep reference server");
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
    expect(readme).toContain('client.flags.get(true, {"limit":1})');
    expect(readme).toContain('client.flags.get(True, query={"limit": 1})');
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
    const readme = generateSurfaces(ir).files["README.md"] ?? "";
    expect(readme).toContain('client.items.list({"X-Tenant":"tenant_1"}, {"session":"session_1"})');
    expect(readme).toContain('headers={"X-Tenant": "tenant_1"}, cookies={"session": "session_1"}');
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
    expect(files["README.md"]).not.toContain("<!-- lockstep:examples:start -->");
    expect(files["mcp.ts"]).toContain("Example: async () => undefined");
    expect(files["mcp.ts"]).not.toMatch(/Example: async \(\) => client\.[^\n]*delete/);
  });

  it.each(["fs", "path", "http", "inspector"])("keeps the generated %s package distinct from Node builtins", (title) => {
    const ir = parseOpenApi(title, spec(title, { "/items": { get: { operationId: "listItems", responses: LIST_RESPONSE } } }));
    const files = generateSurfaces(ir).files;
    const pkg = JSON.parse(files["package.json"] ?? "{}") as { name?: string; engines?: { node?: string } };
    expect(pkg.name).toBe(`${title}-client`);
    expect(pkg.engines?.node).toBe(">=22.18.0 <23 || >=23.6.0");
    expect(files["pyproject.toml"]).toContain(`name = ${JSON.stringify(title)}`);
    expect(files["README.md"]).toContain(`The npm name is \`${title}-client\`. The pip name is \`${title}\`.`);
    expect(files["README.md"]).toContain(`from ${JSON.stringify(`${title}-client`)}`);
    expect(files["README.md"]).not.toContain(`from ${JSON.stringify(title)};`);
  });
});
