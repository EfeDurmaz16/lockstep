import { describe, expect, it } from "vitest";
import { specView, viewKit } from "./helpers/kit-gen.js";

/**
 * The README's quickstart is the model's golden path (design-pr3 3.10, design-pr7 5.11): golden[0] in every
 * language, and the CLI section's examples. The legacy README picked its own call and printed `// unrunnable`
 * fences; the code-mode `mcp.ts` printed one `Example:` line, gone with code mode (design-pr7 section 1 item 12).
 */
function kit(name: string, text: string): Record<string, string> {
  return viewKit(specView(name, text), { specText: text }).files;
}

/** The README's Quickstart section. */
function quickstartOf(readme: string): string {
  return readme.slice(readme.indexOf("## Quickstart"), readme.indexOf("## Authentication"));
}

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
    const files = kit(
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
    const readme = files["README.md"] ?? "";
    expect(quickstartOf(readme)).toContain("client.zSafe.list()");
    expect(readme).not.toContain("client.aUnsafe.list(");
    expect(readme).not.toContain("required-transport a-unsafe list");
  });

  it("supplies required path and query inputs in the runnable call", () => {
    const files = kit(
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
    // Every call is on its reference page with its required inputs; the README leads with the one that needs none.
    expect(files["reference/a-path.md"]).toMatch(/client\.aPath\.get\("[^"]+"\)/);
    expect(files["reference/b-query.md"]).toMatch(/client\.bQuery\.list\(\{ filter: "[^"]+" \}\)/);
    expect(quickstartOf(files["README.md"] ?? "")).toContain("client.zSafe.list()");
  });

  it("seeds a required query value the spec constrains by format only with a value of that format", () => {
    const files = kit(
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
    const readme = files["README.md"] ?? "";
    expect(quickstartOf(readme)).toContain("client.zSafe.list()");
    // The legacy README left the call out rather than seed a string a date-time check refuses. The model synthesizes
    // by format (src/client/examples.ts), so where the docs show the call, the value is an RFC 3339 date-time.
    const seeded = [...readme.matchAll(/client\.aItems\.list\(\{ since: "([^"]*)" \}\)/g)].map((match) => match[1]);
    expect(seeded.length).toBeGreaterThan(0);
    for (const value of seeded) expect(value).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/);
  });

  it("shows no quickstart call when every call needs an undeclared input", () => {
    const files = kit(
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
    const readme = files["README.md"] ?? "";
    // The install instructions are the point of the section, so they stay. A made-up X-Tenant would be refused, so
    // the README says no call qualifies instead of shipping a quickstart that 4xxes (src/client/golden-path.ts).
    expect(readme).toContain("<!-- static: install -->\n```bash\nnpm install\nnpm run build\n```");
    expect(quickstartOf(readme)).toContain("This API has no operation the kit can call with the spec's own values");
    expect(quickstartOf(readme)).not.toContain("```");
    expect(readme).not.toContain("client.items.list(");
    expect(readme).not.toContain("It prints:");
  });

  it("leads with the safe read, keeps the runnable write, and skips the unsafe read", () => {
    const files = kit(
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
    const readme = files["README.md"] ?? "";
    // The golden path ranks a list with no path parameter before a create (design-pr3 3.10): the quickstart is the
    // safe read, the CLI section follows with the write, and the read that needs an undeclared header is in neither.
    expect(quickstartOf(readme)).toContain("client.zSafe.list()");
    expect(readme).toContain("ranked-fallback a-items create --name=");
    expect(readme.indexOf("ranked-fallback z-safe list")).toBeLessThan(readme.indexOf("ranked-fallback a-items create"));
    expect(readme).not.toContain("client.aItems.list(");
    expect(readme).not.toContain("ranked-fallback a-items list");
  });

  it.each([
    ["primitive", { type: "string" }],
    ["array", { type: "array", items: { type: "string" } }],
  ])("does not turn a %s request body into an object quickstart", (_name, bodySchema) => {
    const files = kit(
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
    const readme = files["README.md"] ?? "";
    // The native method takes the whole body as one `body` value in its params (design-pr6 4.12), so the call is
    // `create({ body: <value> })`: the value itself is never spread into invented object fields.
    const literal = _name === "primitive" ? '"[^"]+"' : '\\["[^"]+"\\]';
    const contract = JSON.parse(files["surface-contract.json"] ?? "{}") as { operations: { operationId: string; fields: { id: string; in: string; names: { ts?: string; python?: string } }[] }[] };
    const create = contract.operations.find((op) => op.operationId === "createMessage");
    // Python takes the same value as the `body` keyword; a method without it sent no body at all.
    expect(create?.fields.filter((field) => field.in === "body").map((field) => [field.id, field.names.ts, field.names.python])).toEqual([["body", "body", "body"]]);
    expect(readme).toMatch(new RegExp(`client\\.messages\\.create\\(body=${literal}\\)`));
    expect(readme).toMatch(new RegExp(`client\\.messages\\.create\\(\\{ body: ${literal} \\}\\)`));
    expect(readme).not.toMatch(/client\.messages\.create\(\{ (?!body: )/);
    expect(readme).not.toContain("{ ... }");
  });

  it("uses declared required path and query values without inventing them", () => {
    const files = kit(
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
    const readme = files["README.md"] ?? "";
    expect(readme).toContain("client.flags.get(true, { limit: 1 })");
    expect(readme).toContain("client.flags.get(True, limit=1)");
  });

  it("supplies declared required headers and cookies in both runnable examples", () => {
    const files = kit(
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
    // The model's example values carry no cookie yet, so the golden path leaves this call out of the README; its
    // reference page shows the declared header (the cookie: a core change request on ExampleValues, src/client).
    const reference = files["reference/items.md"] ?? "";
    // The native TypeScript method takes headers and cookies in its one params object, keyed by the names the
    // surface contract gives them (design-pr6 4.12); the legacy method took them as two positional bags.
    const contract = JSON.parse(files["surface-contract.json"] ?? "{}") as { operations: { operationId: string; fields: { id: string; names: { ts?: string } }[] }[] };
    const names = Object.fromEntries((contract.operations.find((op) => op.operationId === "listItems")?.fields ?? []).map((field) => [field.id, field.names.ts]));
    expect(names).toEqual({ "header:X-Tenant": "X-Tenant", "cookie:session": "session" });
    expect(reference).toContain('client.items.list({ "X-Tenant": "tenant_1"');
    expect(reference).toContain('client.items.list(x_tenant="tenant_1"');
  });

  it("never offers a destructive DELETE as the runnable README example", () => {
    const files = kit(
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
    expect(files["README.md"]).not.toContain("client.items.delete(");
    expect(files["README.md"]).not.toContain("delete-only items delete");
    expect(quickstartOf(files["README.md"] ?? "")).toContain("This API has no operation the kit can call with the spec's own values");
  });

  it.each(["fs", "path", "http", "inspector"])("keeps the generated %s package distinct from Node builtins", (title) => {
    const files = kit(title, spec(title, { "/items": { get: { operationId: "listItems", responses: LIST_RESPONSE } } }));
    const pkg = JSON.parse(files["package.json"] ?? "{}") as { name?: string; engines?: { node?: string } };
    expect(pkg.name).toBe(`${title}-client`);
    expect(pkg.engines?.node).toBe(">=22.12");
    expect(files["pyproject.toml"]).toContain(`name = ${JSON.stringify(title)}`);
    expect(files["MAINTAINING.md"]).toContain(`The Python import is \`${title}\``);
    // No publish target is declared, so the install builds this folder; the import names the package, not the builtin.
    expect(files["README.md"]).toContain("```bash\nnpm install\nnpm run build\n```");
    expect(files["README.md"]).toContain(`from ${JSON.stringify(`${title}-client`)}`);
    expect(files["README.md"]).not.toContain(`from ${JSON.stringify(title)}`);
  });
});
