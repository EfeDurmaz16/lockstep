import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parse as parseYaml } from "yaml";
import { formatInspect } from "../src/adapter.js";
import { operationsOf, type ApiIR, type Operation, type Schema } from "../src/ir.js";
import { parseOpenApi } from "./helpers/compat.js";
import { dispatchParams } from "../src/schema.js";

const fixture = (name: string): string => readFileSync(new URL(`./fixtures/parse-fidelity/${name}`, import.meta.url), "utf8");
const parseFixture = (name: string): ApiIR => parseOpenApi(name, fixture(name));

function op(ir: ApiIR, id: string): Operation {
  const found = operationsOf(ir).find((item) => item.id === id);
  if (!found) throw new Error(`missing operation ${id}; have ${operationsOf(ir).map((item) => item.id).join(", ")}`);
  return found;
}

function objectBody(operation: Operation): Extract<Schema, { kind: "object" }> {
  if (operation.body?.kind !== "object") throw new Error(`${operation.id} has no object body`);
  return operation.body;
}

function degradedOf(ir: ApiIR, construct: string) {
  return (ir.degraded ?? []).filter((row) => row.construct === construct);
}

const PATH_ITEM_METHODS = ["get", "put", "post", "delete", "options", "head", "patch", "trace", "query"];

/** Operations the raw document declares, counted without the parser. */
function declaredOperations(text: string): number {
  const doc = (text.trimStart().startsWith("{") ? JSON.parse(text) : parseYaml(text)) as { paths?: Record<string, Record<string, unknown>> };
  let count = 0;
  for (const item of Object.values(doc.paths ?? {})) {
    if (typeof item.$ref === "string") continue;
    count += PATH_ITEM_METHODS.filter((method) => typeof item[method] === "object" && item[method] !== null).length;
    count += Object.keys((item.additionalOperations as Record<string, unknown> | undefined) ?? {}).length;
  }
  return count;
}

describe("GET with a request body", () => {
  it("keeps every Stripe GET that declares an empty optional form body", () => {
    const ir = parseFixture("stripe.json");
    expect(ir.omitted).toBeUndefined();
    expect(operationsOf(ir).map((item) => item.id).sort()).toEqual([
      "DeleteCustomersCustomer", "GetAccountsAccount", "GetCustomers", "GetCustomersCustomer",
    ]);
    const list = op(ir, "GetCustomers");
    expect(list.body).toBeUndefined();
    expect(list.bodyRequired).toBe(false);
    expect(list.bodyEncoding).toBeUndefined();
    // An empty closed object can only ever be empty: nothing was lost, so nothing is reported.
    expect(degradedOf(ir, "operation.getBody")).toEqual([]);
  });

  const getWithBody = (requestBody: unknown): ApiIR => parseOpenApi("get-body.json", JSON.stringify({
    openapi: "3.0.3",
    info: { title: "Get Body", version: "1" },
    paths: { "/search": { get: { operationId: "search", requestBody, responses: { "200": { description: "ok" } } } } },
  }));
  const fields = { type: "object", properties: { query: { type: "string" } } };

  it("keeps the operation and names the body when an optional GET body has fields", () => {
    const ir = getWithBody({ content: { "application/json": { schema: fields } } });
    expect(op(ir, "search").body).toBeUndefined();
    expect(ir.omitted).toBeUndefined();
    expect(degradedOf(ir, "operation.getBody")).toMatchObject([{
      method: "get",
      path: "/search",
      severity: "degraded",
      pointer: "#/paths/~1search/get/requestBody",
      reason: "optional GET request body (query) is not sent; generated transports cannot send a body on GET",
    }]);
  });

  it("refuses only a GET the caller cannot make without the body", () => {
    const ir = getWithBody({ required: true, content: { "application/json": { schema: fields } } });
    expect(operationsOf(ir)).toEqual([]);
    expect(ir.omitted).toMatchObject([{
      method: "get",
      path: "/search",
      severity: "operation",
      construct: "operation.getBody",
      pointer: "#/paths/~1search/get",
    }]);
  });
});

describe("security the kit cannot send", () => {
  it("parses Cloudflare: an undeclared scheme falls back to the API default on that operation only", () => {
    const ir = parseFixture("cloudflare.json");
    const fallback = ir.authRequirements;
    expect(fallback?.length).toBe(3);
    expect(op(ir, "worker-assets-upload").authRequirements).toEqual(fallback);
    expect(op(ir, "pages-assets-upload").authRequirements).toEqual(fallback);
    // An operation whose own security is usable keeps exactly what it declared.
    expect(op(ir, "worker-script-list-workers").authRequirements).toHaveLength(2);
    const rows = degradedOf(ir, "auth.unusable");
    expect(rows.map((row) => `${row.method} ${row.path}`)).toEqual([
      "post /accounts/{account_id}/workers/assets/upload",
      "post /pages/assets/upload",
    ]);
    expect(rows[0]?.reason).toBe(
      "scheme assets_jwt is not declared; the operation falls back to the API default (api_email + api_key or api_token or user_service_key) and may be refused by the server",
    );
    expect(rows[0]?.pointer).toBe("#/paths/~1accounts~1{account_id}~1workers~1assets~1upload/post/security");
  });

  it("parses Square: scopes that are null read as no scopes", () => {
    const ir = parseFixture("square.json");
    expect(op(ir, "RevokeToken").authRequirements).toEqual([{ schemes: [{ name: "oauth2", scopes: [] }] }]);
    expect(degradedOf(ir, "auth.scopes")).toMatchObject([{ method: "post", path: "/oauth2/revoke" }]);
    expect(degradedOf(ir, "auth.unusable")).toEqual([]);
  });

  it("parses Sentry: an unsupported alternative is set aside and the usable one is kept", () => {
    const ir = parseFixture("sentry.json");
    const submit = operationsOf(ir).find((item) => item.method === "post")!;
    expect(submit.authRequirements).toEqual([{ schemes: [{ name: "auth_token", scopes: ["project:write"] }] }]);
    expect(degradedOf(ir, "auth.unusable")).toMatchObject([{ method: "post" }]);
    expect(degradedOf(ir, "auth.unusable")[0]?.reason).toBe(
      "scheme dsn is not supported (dsn); that alternative is not offered, the operation authenticates with auth_token",
    );
  });

  it("parses Snyk: an undeclared scheme on some operations does not touch the others", () => {
    const ir = parseFixture("snyk.json");
    expect(operationsOf(ir)).toHaveLength(3);
    expect(degradedOf(ir, "auth.unusable").map((row) => row.path).sort()).toEqual([
      "/groups/{group_id}/export",
      "/groups/{group_id}/export/{export_id}",
    ]);
    expect(degradedOf(ir, "auth.unusable").every((row) => row.reason.includes("TokenAuth is not declared"))).toBe(true);
  });

  it("does not read an operation whose security is unusable as public", () => {
    const ir = parseOpenApi("mixed.json", JSON.stringify({
      openapi: "3.0.3",
      info: { title: "Mixed", version: "1" },
      components: { securitySchemes: { Key: { type: "apiKey", in: "header", name: "X-Key" } } },
      paths: {
        "/secured": { get: { operationId: "secured", security: [{ Key: [] }], responses: { "200": { description: "ok" } } } },
        "/odd": { get: { operationId: "odd", security: [{ Ghost: [] }], responses: { "200": { description: "ok" } } } },
        "/open": { get: { operationId: "open", responses: { "200": { description: "ok" } } } },
      },
    }));
    // No root security: an operation that omits it is public, but one that asked for a scheme is not.
    expect(op(ir, "open").authRequirements).toEqual([]);
    expect(op(ir, "odd").authRequirements).toEqual([{ schemes: [{ name: "Key", scopes: [] }] }]);
  });
});

describe("beta twins", () => {
  it("keeps OpenAI responses.create and exposes the beta twin as a variant", () => {
    const ir = parseFixture("openai.json");
    expect(ir.omitted).toBeUndefined();
    const ga = op(ir, "createResponse");
    const beta = op(ir, "beta_createResponse");
    expect([ga.method, ga.path, ga.name]).toEqual(["post", "/responses", "responses.create"]);
    expect(ga.variant).toBeUndefined();
    expect(ga.dispatch).toBeUndefined();
    expect([beta.method, beta.path, beta.name]).toEqual(["post", "/responses", "responses.createBeta"]);
    expect(beta.variant).toEqual({ of: "createResponse", name: "beta" });
    // The constant in the path string is sent by every surface and routed on by the reference server.
    expect(dispatchParams(beta).query).toEqual({ beta: "true" });
    expect(beta.headerParams.map((param) => param.name)).toContain("openai-beta");
    expect(op(ir, "beta_getResponse").variant).toEqual({ of: "getResponse", name: "beta" });
    expect(op(ir, "beta_deleteResponse").name).toBe("responses.deleteBeta");
    expect(formatInspect(ir)).toContain("- beta_createResponse is the beta variant of createResponse (POST /responses?beta=true)");
  });

  it("keeps Anthropic messages.create with its own body, apart from the beta body", () => {
    const ir = parseFixture("anthropic.json");
    expect(ir.omitted).toBeUndefined();
    const ga = op(ir, "messages_post");
    const beta = op(ir, "beta_messages_post");
    expect(ga.name).toBe("messages.create");
    expect(beta.name).toBe("messages.createBeta");
    expect(objectBody(ga).required).toEqual(["model", "messages", "max_tokens"]);
    expect(Object.keys(objectBody(beta).properties)).toContain("context_management");
    expect(Object.keys(objectBody(ga).properties)).not.toContain("context_management");
    expect(beta.variant).toEqual({ of: "messages_post", name: "beta" });
  });

  it("still refuses two operations nothing on the wire tells apart", () => {
    const same = { responses: { "200": { description: "ok" } } };
    const ir = parseOpenApi("twins.json", JSON.stringify({
      openapi: "3.0.3",
      info: { title: "Twins", version: "1" },
      paths: { "/jobs": { post: { operationId: "a", ...same } }, "/jobs#again": { post: { operationId: "b", ...same } } },
    }));
    expect(operationsOf(ir)).toEqual([]);
    expect(ir.omitted?.map((row) => row.construct)).toEqual(["operation.unaddressable", "operation.unaddressable"]);
    expect(ir.omitted?.map((row) => row.pointer).sort()).toEqual(["#/paths/~1jobs#again/post", "#/paths/~1jobs/post"]);
  });

  it("names a variant after a constant that is not a flag", () => {
    const same = { responses: { "200": { description: "ok" } } };
    const ir = parseOpenApi("versions.json", JSON.stringify({
      openapi: "3.0.3",
      info: { title: "Versions", version: "1" },
      paths: { "/jobs": { get: { operationId: "list", ...same } }, "/jobs?api-version=2": { get: { operationId: "listV2", ...same } } },
    }));
    expect(op(ir, "listV2").variant).toEqual({ of: "list", name: "apiVersion2" });
    expect(dispatchParams(op(ir, "listV2")).query).toEqual({ "api-version": "2" });
  });
});

describe("Swagger 2", () => {
  it("reads Slack chat.postMessage's formData fields as a form body", () => {
    const ir = parseFixture("slack.json");
    const post = op(ir, "chat_postMessage");
    const body = objectBody(post);
    expect(post.bodyEncoding).toBe("form");
    expect(Object.keys(body.properties)).toEqual(expect.arrayContaining(["channel", "text", "blocks", "thread_ts"]));
    expect(body.required).toEqual(["channel"]);
    expect(post.bodyRequired).toBe(true);
    expect(post.headerParams.map((param) => param.name)).toEqual(["token"]);
    expect(op(ir, "conversations_list").body).toBeUndefined();
  });

  it("sends a file field as multipart and a login as urlencoded", () => {
    const ir = parseFixture("swagger2.yaml");
    const upload = op(ir, "uploadAttachment");
    expect(upload.bodyEncoding).toBe("multipart");
    expect(objectBody(upload).properties.file).toEqual({ kind: "string", format: "binary", nullable: false });
    expect(objectBody(upload).required).toEqual(["file"]);
    expect(objectBody(upload).descriptions).toEqual({ file: "The file to attach." });
    const login = op(ir, "login");
    expect(login.bodyEncoding).toBe("form");
    expect(objectBody(login).required).toEqual(["username", "password"]);
    expect(objectBody(login).properties.scopes).toMatchObject({ kind: "array", items: { kind: "string" } });
  });

  it("reads x-nullable on a schema, beside a $ref, and on a parameter", () => {
    const ir = parseFixture("swagger2.yaml");
    const note = ir.schemas.Note as Extract<Schema, { kind: "object" }>;
    expect(note.properties.body).toMatchObject({ kind: "string", nullable: true });
    expect(note.properties.title).toMatchObject({ kind: "string", nullable: false });
    expect(note.properties.author).toMatchObject({ kind: "object", nullable: true });
    const archived = op(ir, "listNotes").queryParams.find((param) => param.name === "archived");
    expect(archived?.schema).toEqual({ kind: "boolean", nullable: true });
  });

  it("reads array items and collectionFormat, and names the formats no transport writes yet", () => {
    const ir = parseFixture("swagger2.yaml");
    const params = Object.fromEntries(op(ir, "listNotes").queryParams.map((param) => [param.name, param]));
    expect(params.ids?.schema).toEqual({ kind: "array", items: { kind: "integer", nullable: false }, nullable: false });
    // Swagger 2 defaults to csv; only `multi` is one key per item.
    expect(params.ids?.arrayFormat).toBe("csv");
    expect(params.sort?.arrayFormat).toBe("pipes");
    expect(params.tag?.arrayFormat).toBeUndefined();
    expect(degradedOf(ir, "parameter.arrayFormat").map((row) => row.reason.match(/\((.*)\)$/)?.[1])).toEqual([
      "ids: csv", "sort: pipes", "scopes: csv",
    ]);
  });

  it("drops a formData body on GET with a name, not in silence", () => {
    const ir = parseFixture("swagger2.yaml");
    expect(op(ir, "searchNotes").body).toBeUndefined();
    expect(degradedOf(ir, "operation.getBody")).toMatchObject([{ method: "get", path: "/search" }]);
    expect(degradedOf(ir, "operation.getBody")[0]?.reason).toContain("(q)");
  });
});

describe("OpenAPI 3.1 and 3.2", () => {
  const note = (): Extract<Schema, { kind: "object" }> => parseFixture("oas31.yaml").schemas.Note as Extract<Schema, { kind: "object" }>;

  it("reads a multi-type as a union, and a type with null as nullable", () => {
    const properties = note().properties;
    expect(properties.body).toEqual({ kind: "string", enum: undefined, format: undefined, nullable: true });
    expect(properties.priority).toEqual({
      kind: "union",
      variants: [{ kind: "integer", nullable: false }, { kind: "string", enum: undefined, format: undefined, nullable: false }],
      nullable: false,
    });
    expect(properties.score).toMatchObject({ kind: "union", nullable: true, variants: [{ kind: "number" }, { kind: "boolean" }] });
  });

  it("reads prefixItems as an array of every positional type, and names the lost positions", () => {
    const properties = note().properties;
    expect(properties.point).toEqual({ kind: "array", items: { kind: "number", format: undefined, nullable: false }, nullable: false });
    expect(properties.range).toMatchObject({
      kind: "array",
      items: { kind: "union", variants: [{ kind: "string" }, { kind: "integer" }, { kind: "boolean" }] },
    });
    expect(degradedOf(parseFixture("oas31.yaml"), "schema.prefixItems").map((row) => row.pointer)).toEqual([
      "#/components/schemas/Note/properties/point/prefixItems",
      "#/components/schemas/Note/properties/range/prefixItems",
    ]);
  });

  it("keeps a patternProperties object open even beside additionalProperties: false", () => {
    expect(note().properties.meta).toMatchObject({ kind: "object", additional: true, properties: {} });
    expect(degradedOf(parseFixture("oas31.yaml"), "schema.patternProperties")).toHaveLength(1);
  });

  it("maps contentMediaType and contentEncoding onto the binary and byte formats", () => {
    const properties = note().properties;
    expect(properties.thumbnail).toMatchObject({ kind: "string", format: "byte" });
    // JSON carried in a string is a string, not a file.
    expect(properties.settings).toMatchObject({ kind: "string", format: undefined });
    const upload = objectBody(op(parseFixture("oas31.yaml"), "uploadAttachment"));
    expect(upload.properties.file).toMatchObject({ kind: "string", format: "binary" });
    expect(upload.properties.raw).toMatchObject({ kind: "string", format: "binary" });
  });

  it("reads nullable beside a $ref", () => {
    expect(note().properties.owner).toMatchObject({ kind: "object", name: "Owner", nullable: true });
  });

  it("names every additionalOperations method as an omitted operation", () => {
    const ir = parseFixture("oas32.yaml");
    expect(operationsOf(ir).map((item) => item.id).sort()).toEqual(["exportNotes", "getNote", "searchNotes", "streamEvents"]);
    expect(ir.omitted).toMatchObject([
      { method: "PURGE", path: "/notes/{id}", construct: "method.additionalOperation", pointer: "#/paths/~1notes~1{id}/additionalOperations/PURGE" },
      { method: "COPY", path: "/notes/{id}", construct: "method.additionalOperation" },
    ]);
  });

  it("types a stream's items from itemSchema, and names itemSchema where it is not read", () => {
    const ir = parseFixture("oas32.yaml");
    const stream = op(ir, "streamEvents");
    expect(stream.stream).toBe(true);
    expect(stream.success).toMatchObject({ kind: "object", required: ["data"], properties: { data: { kind: "string" }, id: { kind: "string" } } });
    expect(degradedOf(ir, "media.itemSchema")).toMatchObject([{ method: "get", path: "/export" }]);
  });
});

describe("the count that must always add up", () => {
  const names = [
    "stripe.json", "cloudflare.json", "square.json", "sentry.json", "snyk.json", "openai.json", "anthropic.json",
    "slack.json", "swagger2.yaml", "oas31.yaml", "oas32.yaml", "unmodeled.yaml",
  ];
  it.each(names)("%s: declared operations = kept + omitted", (name) => {
    const ir = parseFixture(name);
    const omitted = (ir.omitted ?? []).filter((row) => row.method).length;
    expect(operationsOf(ir).length + omitted).toBe(declaredOperations(fixture(name)));
    for (const row of [...(ir.omitted ?? []), ...(ir.degraded ?? [])]) {
      expect(row.pointer, `${row.construct} ${row.path}`).toMatch(/^#\//);
      expect(row.construct, row.reason).toBeTruthy();
      expect(row.severity, row.reason).toBeTruthy();
    }
  });
});

// Review findings on the path query string and the auth fallback.
const oas31 = (extra: Record<string, unknown>): string => JSON.stringify({ openapi: "3.1.0", info: { title: "Loss", version: "1" }, ...extra });

describe("a query string written into the path key", () => {
  const spec = (path: string, parameters: unknown[]): string => oas31({
    paths: { [path]: { get: { operationId: "search", parameters, responses: { "200": { description: "ok" } } } } },
  });

  it("reads a templated value as a required query parameter, not as the literal {query}", () => {
    const ir = parseOpenApi("t.json", spec("/search?q={query}&limit={limit}", [
      { name: "query", in: "path", required: true, schema: { type: "string" } },
      { name: "limit", in: "path", required: true, schema: { type: "integer" } },
    ]));
    const [op] = operationsOf(ir);
    expect(op?.path).toBe("/search");
    expect(op?.dispatch).toBeUndefined();
    expect(op?.pathParams).toEqual([]);
    expect(op?.queryParams.map((param) => [param.name, param.required, param.schema.kind])).toEqual([["q", true, "string"], ["limit", true, "integer"]]);
    expect(op?.variant).toBeUndefined();
  });

  it("names a repeated key and a value that only partly templates", () => {
    const ir = parseOpenApi("t.json", spec("/x?a=1&a=2&b=pre-{v}", []));
    const [op] = operationsOf(ir);
    expect(op?.dispatch?.query).toEqual({ a: "2", b: "pre-{v}" });
    const rows = degradedOf(ir, "path.literalQuery");
    expect(rows.map((row) => row.reason)).toEqual([
      "query key a is repeated in the path string; only the last value (2) is sent",
      "query value pre-{v} for b is partly templated; it is sent as written",
    ]);
    expect(rows[0]).toMatchObject({ path: "/x?a=1&a=2&b=pre-{v}", method: "get", pointer: "#/paths/~1x?a=1&a=2&b=pre-{v}", severity: "degraded" });
  });
});

describe("an operation whose own security cannot be sent", () => {
  const spec = (root: unknown): string => oas31({
    ...(root ? { security: root } : {}),
    components: { securitySchemes: { key: { type: "apiKey", in: "header", name: "X-Key" } } },
    paths: {
      "/admin": { delete: { operationId: "wipe", security: [{ mtls: [] }], responses: { "204": { description: "gone" } } } },
      "/ok": { get: { operationId: "ok", responses: { "200": { description: "ok" } } } },
    },
  });

  it("is marked, so a surface or check can leave it out of auth claims", () => {
    const ir = parseOpenApi("a.json", spec([{ key: [] }]));
    const ops = Object.fromEntries(operationsOf(ir).map((op) => [op.id, op] as const));
    expect(ops.wipe?.authDegraded).toBe(true);
    expect(ops.ok?.authDegraded).toBeUndefined();
    expect(degradedOf(ir, "auth.unusable")[0]?.reason).toContain("falls back to the API default (key)");
  });

  it("says first declared scheme, not API default, when the spec has no root security", () => {
    const ir = parseOpenApi("a.json", spec(undefined));
    expect(degradedOf(ir, "auth.unusable")[0]?.reason).toContain("falls back to the first declared scheme (key)");
    expect(operationsOf(ir).find((op) => op.id === "wipe")?.authDegraded).toBe(true);
  });
});
