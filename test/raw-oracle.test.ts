import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parse as parseYaml } from "yaml";
import { describe, expect, it } from "vitest";
import { compileRawOracle, loadRawSpec, multipartParts, OracleRecorder, type ObservedRequest } from "../src/raw-oracle.js";
import { parseOpenApi } from "../src/parse.js";
import { startReferenceServer } from "../src/serve.js";

const swagger = parseYaml(readFileSync(resolve("test/fixtures/swagger2-notes.yaml"), "utf8"));

function request(method: string, url: string, init: { headers?: Record<string, string>; body?: string | Buffer } = {}): ObservedRequest {
  const parsed = new URL(url, "http://127.0.0.1");
  return {
    method,
    path: parsed.pathname,
    query: parsed.searchParams,
    headers: Object.fromEntries(Object.entries(init.headers ?? {}).map(([key, value]) => [key.toLowerCase(), value])),
    body: typeof init.body === "string" ? Buffer.from(init.body) : init.body ?? Buffer.alloc(0),
  };
}

function multipart(parts: Array<{ name: string; filename?: string; content: string }>): { headers: Record<string, string>; body: string } {
  const boundary = "----lockstepboundary";
  const body = parts
    .map((part) => `--${boundary}\r\nContent-Disposition: form-data; name="${part.name}"${part.filename ? `; filename="${part.filename}"` : ""}\r\n\r\n${part.content}\r\n`)
    .join("") + `--${boundary}--\r\n`;
  return { headers: { "content-type": `multipart/form-data; boundary=${boundary}` }, body };
}

const OAS3 = {
  openapi: "3.0.3",
  info: { title: "Orders", version: "1" },
  servers: [{ url: "https://api.example.test/v2" }],
  components: {
    securitySchemes: {
      bearer: { type: "http", scheme: "bearer" },
      mtls: { type: "mutualTLS" },
    },
    schemas: {
      Order: {
        type: "object",
        required: ["id", "customer", "lines"],
        properties: {
          id: { type: "string", readOnly: true },
          customer: { type: "object", required: ["email"], properties: { email: { type: "string" } } },
          lines: { type: "array", items: { type: "object", required: ["sku"], properties: { sku: { type: "string" } } } },
        },
      },
    },
  },
  security: [{ bearer: [] }],
  paths: {
    "/orders": {
      post: {
        operationId: "createOrder",
        parameters: [
          { name: "Idempotency-Key", in: "header", required: true, schema: { type: "string" } },
          { name: "Authorization", in: "header", required: true, schema: { type: "string" } },
        ],
        requestBody: { required: true, content: { "application/json": { schema: { $ref: "#/components/schemas/Order" } } } },
        responses: { "201": { description: "ok" } },
      },
      get: {
        operationId: "listOrders",
        parameters: [{ name: "account", in: "query", required: true, schema: { type: "string" } }],
        responses: { "200": { description: "ok" } },
      },
    },
    // Declared before the template on purpose: a "last match wins" router would pick getOrder.
    "/orders/export": { get: { operationId: "exportOrders", security: [], responses: { "200": { description: "ok" } } } },
    "/orders/{id}": { get: { operationId: "getOrder", responses: { "200": { description: "ok" } } } },
    "/pay": {
      post: {
        operationId: "pay",
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                oneOf: [
                  { type: "object", required: ["card"], properties: { card: { type: "string" } } },
                  { type: "object", required: ["iban"], properties: { iban: { type: "string" } } },
                ],
              },
            },
          },
        },
        responses: { "200": { description: "ok" } },
      },
    },
    "/vault": { get: { operationId: "vault", security: [{ mtls: [] }], responses: { "200": { description: "ok" } } } },
    "/loose": {
      post: {
        operationId: "loose",
        requestBody: { required: true, content: { "application/json": { schema: { $ref: "#/components/schemas/Missing" } } } },
        responses: { "200": { description: "ok" } },
      },
    },
  },
};

const auth = { authorization: "Bearer t" };
const json = { ...auth, "content-type": "application/json" };

describe("raw-spec oracle", () => {
  const notes = compileRawOracle(swagger);
  const orders = compileRawOracle(OAS3);
  const kinds = (oracle: typeof notes, req: ObservedRequest) => oracle.validate(req).violations.map((row) => row.kind);
  const messages = (oracle: typeof notes, req: ObservedRequest) => oracle.validate(req).violations.map((row) => row.message).join("\n");

  it("rejects a Swagger 2 form login that sends no credentials", () => {
    const text = messages(notes, request("POST", "/login"));
    expect(text).toContain("no request body was sent");
    expect(text).toContain("username, password");
    expect(notes.validate(request("POST", "/login", {
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: "username=a&password=b",
    })).violations).toEqual([]);
  });

  it("names the form field a login left out", () => {
    const req = request("POST", "/login", { headers: { "content-type": "application/x-www-form-urlencoded" }, body: "username=a" });
    expect(kinds(notes, req)).toEqual(["body-field"]);
    expect(messages(notes, req)).toContain("required form field password missing");
  });

  it("rejects a form body sent as JSON and still reads its fields", () => {
    const req = request("POST", "/login", { headers: { "content-type": "application/json" }, body: JSON.stringify({ username: "a" }) });
    expect(kinds(notes, req)).toEqual(["content-type", "body-field"]);
    expect(messages(notes, req)).toContain("sent content type application/json; the spec accepts application/x-www-form-urlencoded");
  });

  it("rejects an upload that carries no file part, or an empty one", () => {
    const key = { "x-api-key": "k" };
    const none = multipart([{ name: "note", content: "hello" }]);
    expect(messages(notes, request("POST", "/notes/1/attachments", { headers: { ...key, ...none.headers }, body: none.body })))
      .toContain("required multipart part file missing");
    const empty = multipart([{ name: "file", filename: "a.bin", content: "" }]);
    expect(messages(notes, request("POST", "/notes/1/attachments", { headers: { ...key, ...empty.headers }, body: empty.body })))
      .toContain("file part file was sent empty");
    const good = multipart([{ name: "file", filename: "a.bin", content: "bytes" }]);
    expect(notes.validate(request("POST", "/notes/1/attachments", { headers: { ...key, ...good.headers }, body: good.body })).violations).toEqual([]);
  });

  it("requires the declared credential and honours an operation that opts out", () => {
    expect(messages(notes, request("GET", "/notes"))).toContain("no credential was sent; the spec requires header X-Api-Key");
    expect(notes.validate(request("GET", "/notes", { headers: { "x-api-key": "k" } })).violations).toEqual([]);
    expect(messages(orders, request("GET", "/orders/1", { headers: { authorization: "Basic abc" } }))).toContain("Authorization: Bearer");
    expect(orders.validate(request("GET", "/orders/export")).violations).toEqual([]);
  });

  it("does not judge a scheme it cannot observe", () => {
    expect(orders.validate(request("GET", "/vault")).violations).toEqual([]);
  });

  it("requires nested required JSON fields and skips readOnly ones", () => {
    const headers = { ...json, "idempotency-key": "k" };
    const req = request("POST", "/orders", { headers, body: JSON.stringify({ customer: {}, lines: [{ sku: "a" }, {}] }) });
    expect(messages(orders, req)).toContain("required fields customer.email, lines[1].sku missing");
    const good = request("POST", "/orders", { headers, body: JSON.stringify({ customer: { email: "a@b.test" }, lines: [] }) });
    expect(orders.validate(good).violations).toEqual([]);
  });

  it("rejects malformed JSON", () => {
    const req = request("POST", "/orders", { headers: { ...json, "idempotency-key": "k" }, body: "{nope" });
    expect(kinds(orders, req)).toEqual(["body-malformed"]);
  });

  it("accepts oneOf when one branch is satisfied and names the nearest miss otherwise", () => {
    expect(orders.validate(request("POST", "/pay", { headers: json, body: JSON.stringify({ iban: "x" }) })).violations).toEqual([]);
    expect(messages(orders, request("POST", "/pay", { headers: json, body: "{}" }))).toContain("required field card or iban missing");
  });

  it("requires required query and header parameters, but not the ones OpenAPI ignores", () => {
    expect(messages(orders, request("GET", "/orders", { headers: auth }))).toContain("required query parameter account was not sent");
    const req = request("POST", "/orders", { headers: json, body: JSON.stringify({ customer: { email: "a" }, lines: [] }) });
    expect(orders.validate(req).violations.map((row) => row.message)).toEqual(["required header Idempotency-Key was not sent"]);
  });

  it("routes by template, prefers literal segments, and strips a server prefix", () => {
    expect(orders.validate(request("GET", "/orders/export")).operation?.operationId).toBe("exportOrders");
    expect(orders.validate(request("GET", "/v2/orders/abc", { headers: auth })).operation?.operationId).toBe("getOrder");
    expect(notes.validate(request("GET", "/v1/notes/7", { headers: { "x-api-key": "k" } })).operation?.key).toBe("GET /notes/{id}");
  });

  it("routes a path the document wrote regex-escaped, as GitLab's NuGet feed does", () => {
    const oracle = compileRawOracle({
      openapi: "3.0.1",
      paths: { "/api/v4/projects/{project_id}/packages/nuget/v2/Packages\\(\\)": { get: { operationId: "nugetPackages", responses: { "200": { description: "ok" } } } } },
    });
    expect(oracle.validate(request("GET", "/api/v4/projects/7/packages/nuget/v2/Packages()")).operation?.operationId).toBe("nugetPackages");
    // A client that sends the path as written arrives as `/Packages/(/)`: HTTP clients turn `\\` into `/`.
    expect(oracle.validate(request("GET", "/api/v4/projects/7/packages/nuget/v2/Packages/(/)")).operation?.operationId).toBe("nugetPackages");
    expect(oracle.validate(request("GET", "/api/v4/projects/7/packages/nuget/v2/Packages(/)")).violations.map((row) => row.kind)).toEqual(["route"]);
  });

  it("flags a path or a method the document does not declare", () => {
    expect(messages(orders, request("GET", "/refunds", { headers: auth }))).toBe("the spec declares no such path");
    expect(messages(orders, request("DELETE", "/orders/1", { headers: auth }))).toContain("not the DELETE method");
    expect(orders.validate(request("OPTIONS", "/refunds")).violations).toEqual([]);
  });

  it("reads required lists that live only inside anyOf, as OpenAI's file batch does", () => {
    // Cut from the public OpenAI document: POST /vector_stores/{id}/file_batches.
    const oracle = compileRawOracle({
      openapi: "3.1.0",
      paths: {
        "/vector_stores/{vector_store_id}/file_batches": {
          post: {
            requestBody: {
              required: true,
              content: {
                "application/json": {
                  schema: {
                    type: "object",
                    properties: { file_ids: { type: "array", items: { type: "string" } }, files: { type: "array" } },
                    anyOf: [{ required: ["file_ids"] }, { required: ["files"] }],
                  },
                },
              },
            },
            responses: { "200": { description: "ok" } },
          },
        },
      },
    });
    const send = (body: unknown) => oracle.validate(request("POST", "/vector_stores/vs_1/file_batches", {
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    })).violations.map((row) => row.message);
    expect(send({ attributes: {} })).toEqual(["required field file_ids or files missing from the request body"]);
    expect(send({ files: [] })).toEqual([]);
  });

  it("does not demand a multipart part the document calls nullable, as GitLab's avatar upload does", () => {
    // Cut from the public GitLab document: PUT /api/v4/user/avatar. A form cannot carry null.
    const body = (nullable: boolean) => compileRawOracle({
      openapi: "3.0.1",
      paths: {
        "/api/v4/user/avatar": {
          put: {
            requestBody: {
              required: true,
              content: {
                "multipart/form-data": {
                  schema: { type: "object", required: ["avatar"], properties: { avatar: { type: "string", format: "binary", nullable } } },
                },
              },
            },
            responses: { "200": { description: "ok" } },
          },
        },
      },
    });
    const empty = multipart([]);
    const sent = request("PUT", "/api/v4/user/avatar", { headers: empty.headers, body: `${empty.body}` });
    expect(body(true).validate(sent).violations).toEqual([]);
    expect(body(false).validate(sent).violations.map((row) => row.message)).toEqual(["required multipart part avatar missing from the request body"]);
  });

  it("rejects an empty body the document leaves optional but whose fields it requires", () => {
    // OpenAPI 3 form login written without `requestBody.required: true`, the
    // common style: Adyen Checkout marks 1 of 24 bodies required, and 22 of
    // the other 23 require fields inside the body.
    const doc = {
      openapi: "3.0.3",
      info: { title: "login", version: "1" },
      paths: {
        "/login": {
          post: {
            requestBody: {
              content: {
                "application/x-www-form-urlencoded": {
                  schema: { type: "object", required: ["username", "password"], properties: { username: { type: "string" }, password: { type: "string" } } },
                },
              },
            },
            responses: { "200": { description: "ok" } },
          },
        },
        "/search": {
          post: {
            requestBody: { content: { "application/json": { schema: { type: "object", properties: { q: { type: "string" } } } } } },
            responses: { "200": { description: "ok" } },
          },
        },
      },
    };
    const oracle = compileRawOracle(doc);
    expect(oracle.validate(request("POST", "/login")).violations).toEqual([{
      operation: "POST /login",
      kind: "body-missing",
      message: "no request body was sent; the spec leaves the body optional but requires username, password inside it (application/x-www-form-urlencoded)",
    }]);
    // Nothing required inside: an optional body may be left out.
    expect(oracle.validate(request("POST", "/search")).violations).toEqual([]);
    // A body that carries the fields is fine.
    const sent = request("POST", "/login", { headers: { "content-type": "application/x-www-form-urlencoded" }, body: "username=a&password=b" });
    expect(oracle.validate(sent).violations).toEqual([]);
  });

  describe("presence checks a wrong request used to pass", () => {
    const LOGIN = { type: "object", required: ["username", "password"], properties: { username: { type: "string" }, password: { type: "string" } } };
    const doc = {
      openapi: "3.1.0",
      info: { title: "presence", version: "1" },
      paths: {
        "/login-required": {
          post: { requestBody: { required: true, content: { "application/json": { schema: LOGIN } } }, responses: {} },
        },
        "/accounts": {
          get: { parameters: [{ name: "account_id", in: "query", required: true, schema: { type: "string" } }], responses: {} },
        },
        "/flags": {
          get: { parameters: [{ name: "verbose", in: "query", required: true, allowEmptyValue: true, schema: { type: "string" } }], responses: {} },
        },
        "/sibling": {
          post: {
            requestBody: { required: true, content: { "application/json": { schema: { $ref: "#/components/schemas/Base", required: ["extra"] } } } },
            responses: {},
          },
        },
        "/upload": {
          post: {
            requestBody: {
              required: true,
              content: { "multipart/form-data": { schema: { type: "object", required: ["file"], properties: { file: { type: "string", format: "binary" }, note: { type: "string", format: "binary" } } } } },
            },
            responses: {},
          },
        },
        "/items": { get: { responses: {} } },
      },
      components: { schemas: { Base: { type: "object", required: ["name"], properties: { name: { type: "string" }, extra: { type: "string" } } } } },
    };
    const oracle = compileRawOracle(doc);
    const json = (path: string, body: string) => request("POST", path, { headers: { "content-type": "application/json" }, body });
    const kinds = (verdict: ReturnType<typeof oracle.validate>) => verdict.violations.map((row) => `${row.kind}: ${row.message}`);

    it("a JSON body that is not an object misses every required field", () => {
      for (const body of ["null", "[]", "\"x\"", "3"]) {
        expect(kinds(oracle.validate(json("/login-required", body))), body).toEqual(["body-field: required fields username, password missing from the request body"]);
      }
      expect(kinds(oracle.validate(json("/login-required", '{"username":"a","password":"b"}')))).toEqual([]);
    });

    it("a required query parameter sent empty is missing, unless the document allows an empty value", () => {
      expect(kinds(oracle.validate(request("GET", "/accounts?account_id=")))).toEqual(["parameter: required query parameter account_id was sent empty"]);
      expect(kinds(oracle.validate(request("GET", "/accounts?account_id=acct_1")))).toEqual([]);
      expect(kinds(oracle.validate(request("GET", "/flags?verbose=")))).toEqual([]);
    });

    it("reads a required list beside a $ref in OpenAPI 3.1", () => {
      expect(kinds(oracle.validate(json("/sibling", '{"name":"a"}')))).toEqual(["body-field: required field extra missing from the request body"]);
      expect(kinds(oracle.validate(json("/sibling", '{"extra":"a"}')))).toEqual(["body-field: required field name missing from the request body"]);
      // OpenAPI 3.0 ignores siblings of $ref, so the oracle does too.
      const legacy = compileRawOracle({ ...doc, openapi: "3.0.3" });
      expect(legacy.validate(json("/sibling", '{"name":"a"}')).violations).toEqual([]);
    });

    it("a required file part sent as a plain field, with no filename, is not a file", () => {
      const plain = multipart([{ name: "file", content: "not a file" }]);
      expect(kinds(oracle.validate(request("POST", "/upload", plain)))).toEqual(["body-field: file part file was sent as a plain field, with no filename"]);
      const file = multipart([{ name: "file", filename: "a.txt", content: "bytes" }, { name: "note", content: "optional binary as text" }]);
      expect(kinds(oracle.validate(request("POST", "/upload", file)))).toEqual([]);
    });

    it("a GET that carries a body the document does not declare", () => {
      expect(kinds(oracle.validate(request("GET", "/items", { headers: { "content-type": "application/json" }, body: "{}" })))).toEqual([
        "body-unexpected: a GET request carried a body; the spec declares none for it",
      ]);
      expect(kinds(oracle.validate(request("GET", "/items")))).toEqual([]);
    });
  });

  it("matches a template whose literal text the client percent-encodes", () => {
    const oracle = compileRawOracle({
      openapi: "3.0.3",
      paths: {
        "/a b/{id}": { get: { responses: {} } },
        "/users/{id}:activate": { post: { responses: {} } },
        "/files/{path}": { get: { responses: {} } },
      },
    });
    expect(oracle.validate(request("GET", "/a%20b/1")).violations).toEqual([]);
    expect(oracle.validate(request("POST", "/users/1%3Aactivate")).violations).toEqual([]);
    expect(oracle.validate(request("POST", "/users/1:activate")).violations).toEqual([]);
    // An encoded slash inside a parameter stays inside its segment.
    expect(oracle.validate(request("GET", "/files/dir%2Fname.txt")).operation?.key).toBe("GET /files/{path}");
    expect(oracle.validate(request("GET", "/a%20c/1")).violations.map((row) => row.kind)).toEqual(["route"]);
  });

  it("stays silent on a schema it cannot resolve", () => {
    expect(orders.validate(request("POST", "/loose", { headers: json, body: "{}" })).violations).toEqual([]);
  });

  it("parses multipart parts with and without filenames", () => {
    const built = multipart([{ name: "a", content: "1" }, { name: "f", filename: "x.txt", content: "abc" }]);
    expect(multipartParts(Buffer.from(built.body), built.headers["content-type"]!)).toEqual([
      { name: "a", size: 1 },
      { name: "f", filename: "x.txt", size: 3 },
    ]);
    expect(multipartParts(Buffer.from("x"), "multipart/form-data")).toBeUndefined();
  });

  it("records one row per distinct violation with its phase and senders", () => {
    const recorder = new OracleRecorder(notes);
    recorder.phase = "scenarios";
    recorder.observe(request("POST", "/login", { headers: { "user-agent": "lockstep/0.1" } }));
    recorder.observe(request("POST", "/login", { headers: { "user-agent": "lockstep-generated/0.1" } }));
    recorder.phase = "docs";
    recorder.observe(request("GET", "/notes", { headers: { "x-api-key": "k" } }));
    expect(recorder.requests).toBe(3);
    expect(recorder.violations()).toHaveLength(1);
    expect(recorder.violations("scenarios")[0]).toMatchObject({ operation: "POST /login", count: 2, agents: ["HTTP harness", "generated client"] });
    expect(recorder.violations("docs")).toEqual([]);
    expect(recorder.operationLog().get("GET /notes")).toEqual({ requests: 1, phases: ["docs"], violations: 0 });
  });

  it("reads a spec file without the IR and declines a non-OpenAPI source", () => {
    expect(compileRawOracle(loadRawSpec(resolve("test/fixtures/swagger2-notes.yaml"))).operations).toHaveLength(7);
    expect(loadRawSpec(resolve("package.json"))).toBeUndefined();
    expect(loadRawSpec(resolve("does-not-exist.yaml"))).toBeUndefined();
  });

  it("lets the reference server still read a body the observe hook drained", async () => {
    const ir = parseOpenApi("harbor", readFileSync(resolve("examples/harbor/openapi.yaml"), "utf8"));
    const seen: ObservedRequest[] = [];
    const server = await startReferenceServer(ir, 0, { observe: (req) => seen.push(req) });
    try {
      const create = ir.resources.flatMap((resource) => resource.operations).find((op) => op.kind === "create" && !op.pathParams.length);
      expect(create).toBeDefined();
      const body = JSON.stringify({ name: "Observed Co", email: "observed@example.test" });
      const response = await fetch(`${server.url}${create!.path}`, {
        method: "POST",
        headers: { authorization: `Bearer ${server.token}`, "content-type": "application/json" },
        body,
      });
      const text = await response.text();
      expect(seen).toHaveLength(1);
      expect(seen[0]!.body.toString("utf8")).toBe(body);
      expect(seen[0]!.path).toBe(create!.path);
      // The handler parsed the same bytes: either it stored them or it named a field it wanted.
      expect(response.status).not.toBe(500);
      expect(text).not.toContain('"error":"server"');
    } finally {
      await server.close();
    }
  });
});
