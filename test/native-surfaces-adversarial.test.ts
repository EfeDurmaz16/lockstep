import { tsSdkSource, pySdkSource } from "./helpers/kit-source.js";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { strictTypeErrors } from "../src/typecheck.js";
import { generateSurfaces, parseOpenApi } from "./helpers/compat.js";
import { buildSurfacePlan } from "./helpers/compat.js";
import { spawnSyncPython } from "../src/python-floor.js";
import { writeGenerated } from "../src/write.js";
import { manifestOps } from "./helpers/kit-wire.js";

const PY_ENV = { ...process.env, UV_CACHE_DIR: process.env.UV_CACHE_DIR ?? "/tmp/lockstep-uv-cache" };

const ADVERSARIAL_SPEC = JSON.stringify({
  openapi: "3.0.3",
  info: { title: "Adversarial API", version: "1" },
  components: {
    schemas: {
      OrdersItemsResource: {
        type: "object",
        properties: { schema_marker: { type: "string" } },
      },
      AsyncOrdersItemsResource_2: {
        type: "object",
        properties: { async_schema_marker: { type: "string" } },
      },
    },
  },
  paths: {
    "/orders-items/{timeout}/{userId}": {
      get: {
        operationId: "getOrdersItems",
        parameters: [
          { name: "timeout", in: "path", required: true, schema: { type: "string" } },
          { name: "userId", in: "path", required: true, schema: { type: "string" } },
        ],
        responses: {
          "200": {
            description: "nullable collision row",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  nullable: true,
                  required: ["model_config", "model_dump", "model_validate", "dict", "update_forward_refs", "items"],
                  properties: {
                    model_config: { type: "string" },
                    model_dump: { type: "string" },
                    model_validate: { type: "string" },
                    dict: { type: "string" },
                    update_forward_refs: { type: "string" },
                    items: { type: "array", items: { type: "integer" } },
                  },
                },
              },
            },
          },
        },
      },
    },
    "/orders-items/{timeout}/bulk-send": {
      post: {
        operationId: "bulkSendOrdersItems",
        parameters: [{ name: "timeout", in: "path", required: true, schema: { type: "string" } }],
        responses: { "200": { description: "ok", content: { "application/json": { schema: { type: "string" } } } } },
      },
    },
    "/files/{opts}": {
      post: {
        operationId: "createFile",
        parameters: [{ name: "opts", in: "path", required: true, schema: { type: "string" } }],
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                additionalProperties: true,
                properties: { known: { type: "string" } },
              },
            },
          },
        },
        responses: { "200": { description: "ok", content: { "application/json": { schema: { type: "object" } } } } },
      },
    },
    "/async-orders-items": {
      get: {
        operationId: "listAsyncOrdersItems",
        responses: { "200": { description: "ok", content: { "application/json": { schema: { type: "array", items: { type: "string" } } } } } },
      },
    },
    "/metadata": {
      post: {
        operationId: "replaceMetadata",
        requestBody: {
          required: true,
          content: { "application/json": { schema: { type: "object", additionalProperties: true } } },
        },
        responses: { "200": { description: "ok", content: { "application/json": { schema: { type: "object" } } } } },
      },
    },
    "/nullable-body": {
      post: {
        operationId: "sendNullableBody",
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                nullable: true,
                additionalProperties: false,
                required: ["value"],
                properties: { value: { type: "string" } },
              },
            },
          },
        },
        responses: { "200": { description: "ok", content: { "application/json": { schema: { type: "object" } } } } },
      },
    },
    "/nullable-optional": {
      post: {
        operationId: "optionalNullableBody",
        requestBody: {
          required: false,
          content: {
            "application/json": {
              schema: {
                type: "object",
                nullable: true,
                additionalProperties: false,
                properties: { value: { type: "string" } },
              },
            },
          },
        },
        responses: { "200": { description: "ok", content: { "application/json": { schema: { type: "object" } } } } },
      },
    },
    "/nullable-empty": {
      post: {
        operationId: "sendNullableEmpty",
        requestBody: {
          required: true,
          content: { "application/json": { schema: {
            type: "object",
            nullable: true,
            additionalProperties: false,
            properties: { note: { type: "string" } },
          } } },
        },
        responses: { "200": { description: "ok", content: { "application/json": { schema: { type: "object" } } } } },
      },
    },
    "/nullable-optional-required": {
      post: {
        operationId: "optionalNullableRequired",
        requestBody: {
          content: { "application/json": { schema: {
            type: "object",
            nullable: true,
            additionalProperties: false,
            required: ["theme"],
            properties: { note: { type: "string" }, theme: { type: "string" } },
          } } },
        },
        responses: { "200": { description: "ok", content: { "application/json": { schema: { type: "object" } } } } },
      },
    },
    "/optional-object": {
      post: {
        operationId: "optionalObjectBody",
        requestBody: {
          content: { "application/json": { schema: {
            type: "object",
            additionalProperties: false,
            properties: { note: { type: "string" } },
          } } },
        },
        responses: { "200": { description: "ok", content: { "application/json": { schema: { type: "object" } } } } },
      },
    },
  },
});

/** Writes the kit and returns its Python source root (src/), the import root of the kit's own package. */
function pythonKit(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), "lockstep-native-adversarial-py-"));
  writeGenerated(dir, files);
  return join(dir, "src");
}

/**
 * Runs Python lines with the kit's package importable and a local HTTP server: `url` is its base URL, `seen` the
 * requests it got (method, path, body, content type), `answers` the bodies it sends next (default `{}`).
 */
function pythonOnServer(src: string, body: readonly string[]) {
  const probe = [
    "import json, sys, threading",
    "from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer",
    "sys.path.insert(0, sys.argv[1])",
    "seen = []",
    "answers = []",
    "class Handler(BaseHTTPRequestHandler):",
    "    def record(self):",
    "        length = int(self.headers.get('content-length', '0'))",
    "        seen.append({'method': self.command, 'path': self.path, 'body': self.rfile.read(length), 'type': self.headers.get('content-type')})",
    "        payload = answers.pop(0) if answers else b'{}'",
    "        self.send_response(200)",
    "        self.send_header('content-type', 'application/json')",
    "        self.send_header('content-length', str(len(payload)))",
    "        self.end_headers()",
    "        self.wfile.write(payload)",
    "    do_POST = record",
    "    do_GET = record",
    "    def log_message(self, *args):",
    "        pass",
    "server = ThreadingHTTPServer(('127.0.0.1', 0), Handler)",
    "threading.Thread(target=server.serve_forever, daemon=True).start()",
    "url = f'http://127.0.0.1:{server.server_port}'",
    "try:",
    ...body.map((line) => `    ${line}`),
    "finally:",
    "    server.shutdown()",
  ].join("\n");
  return spawnSyncPython(["-c", probe, src], { encoding: "utf8", env: PY_ENV });
}

function everyPublicObjectFrozen(value: unknown): boolean {
  if (typeof value !== "object" || value === null) return true;
  if (!Object.isFrozen(value)) return false;
  return Object.values(value).every(everyPublicObjectFrozen);
}

describe("adversarial native SDK surfaces", () => {
  it("keeps Harbor's default-open declared body typed with an extra-body escape hatch", () => {
    const ir = parseOpenApi("harbor", readFileSync(resolve("examples/harbor/openapi.yaml"), "utf8"));
    const create = buildSurfacePlan(ir).operations.find((row) => row.operationId === "createCustomer")!;

    expect(create.semantic.py.inputs.body).toMatchObject({
      kind: "fields",
      extraBody: "extra_body",
      fields: expect.arrayContaining([
        expect.objectContaining({ wire: "email", name: "email" }),
        expect.objectContaining({ wire: "name", name: "name" }),
      ]),
    });
    // The native method takes the declared fields as keywords and extra_body as a request option
    // (design-pr6 4.12 make_options); both reach the wire in one body.
    const src = pythonKit(generateSurfaces(ir).files);
    const result = pythonOnServer(src, [
      "import inspect",
      "import harbor",
      "params = inspect.signature(harbor.HarborClient(api_key='k').customers.create).parameters",
      "assert params['email'].kind is inspect.Parameter.KEYWORD_ONLY and 'name' in params",
      "client = harbor.HarborClient(api_key='k', base_url=url, max_retries=0)",
      "client.customers.create(email='ada@example.com', name='Ada', extra_body={'vip': True})",
      "assert json.loads(seen[-1]['body']) == {'email': 'ada@example.com', 'name': 'Ada', 'vip': True}, seen[-1]",
    ]);
    expect(result.status, String(result.stderr || result.stdout)).toBe(0);
  });

  it("allocates one collision-free type namespace and reserves transport parameters", async () => {
    const ir = parseOpenApi("adversarial", ADVERSARIAL_SPEC);
    const files = generateSurfaces(ir, { sanitizeIds: true }).files;
    const dir = mkdtempSync(join(tmpdir(), "lockstep-native-adversarial-"));
    writeGenerated(dir, files);

    expect(strictTypeErrors(dir, ["sdk.ts"])).toEqual([]);
    // A path parameter named after a transport control (timeout, opts) takes another name, so the control stays the
    // runtime's: the calls below pass the path value and the request option side by side, over a real socket.
    const seen: string[] = [];
    const server = createServer((request, response) => {
      seen.push(`${request.method} ${request.url}`);
      response.writeHead(200, { "content-type": "application/json" });
      response.end("{}");
    });
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    try {
      const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      const mod = await import(pathToFileURL(join(dir, "dist/sdk/index.mjs")).href) as Record<string, new (options: object) => Record<string, Record<string, (...args: unknown[]) => Promise<unknown>>>>;
      const client = new mod.AdversarialClient!({ baseUrl: url, maxRetries: 0 });
      await client.files!.create!("wire-opts", { known: "typed" }, { timeout: 5_000 });
      await client.ordersItems!.get!("wire-timeout", "wire-user", { timeout: 5_000 });
    } finally {
      await new Promise<void>((done) => server.close(() => done()));
    }
    expect(seen).toEqual(["POST /files/wire-opts", "GET /orders-items/wire-timeout/wire-user"]);
    const py = pythonOnServer(join(dir, "src"), [
      "import adversarial_api",
      "client = adversarial_api.AdversarialClient(base_url=url, max_retries=0)",
      "client.orders_items.get('wire-timeout', 'wire-user', timeout=5.0)",
      "client.files.create('wire-opts', known='typed', timeout=5.0)",
      "assert [row['path'] for row in seen] == ['/orders-items/wire-timeout/wire-user', '/files/wire-opts'], seen",
    ]);
    expect(py.status, String(py.stderr || py.stdout)).toBe(0);

    const plan = buildSurfacePlan(ir);
    const orders = plan.operations.find((row) => row.operationId === "getOrdersItems")!;
    const asyncOrders = plan.operations.find((row) => row.operationId === "listAsyncOrdersItems")!;
    // One TypeScript namespace: the package root exports the resource class under the plan's name, and the schema
    // that shares that name is exported under another one (a repeated export would fail the strict tsc above).
    const root = await import(pathToFileURL(join(dir, "dist/sdk/index.mjs")).href) as Record<string, unknown>;
    expect(typeof root[orders.semantic.ts.resourceClass]).toBe("function");
    // Python schema types carry a Type suffix, so a schema named after a resource
    // class no longer forces a rename. The invariant is that one name is never
    // declared twice in the module, not that this particular name moved.
    expect((pySdkSource(files) ?? "").match(/^class OrdersItemsResource\b/gm) ?? []).toHaveLength(1);
    expect(new Set([
      orders.semantic.py.resourceClass,
      orders.semantic.py.asyncResourceClass,
      asyncOrders.semantic.py.resourceClass,
      asyncOrders.semantic.py.asyncResourceClass,
    ]).size).toBe(4);
  });

  it("round-trips Pydantic collision fields, preserves nullable responses, and keeps open bodies whole", () => {
    const ir = parseOpenApi("adversarial", ADVERSARIAL_SPEC);
    const src = pythonKit(generateSurfaces(ir, { sanitizeIds: true }).files);
    const plan = buildSurfacePlan(ir);
    const createMethod = plan.operations.find((row) => row.operationId === "createFile")!.semantic.py.method;
    const metadata = plan.operations.find((row) => row.operationId === "replaceMetadata")!;
    const payload = { model_config: "cfg", model_dump: "dump", model_validate: "validate", dict: "dict", update_forward_refs: "refs", items: [1, 2] };
    const result = pythonOnServer(src, [
      "import inspect",
      "import adversarial_api",
      `payload = json.loads(${JSON.stringify(JSON.stringify(payload))})`,
      "client = adversarial_api.AdversarialClient(base_url=url, max_retries=0)",
      "answers.append(json.dumps(payload).encode())",
      "value = client.orders_items.get('wire-timeout', 'wire-user')",
      // Fields named after pydantic members do not shadow them, and round-trip by wire name.
      "assert callable(value.model_dump) and callable(type(value).model_validate)",
      "assert value.to_dict() == payload and value.items == [1, 2]",
      "assert type(value).model_validate(payload).model_dump(by_alias=True) == payload",
      // A nullable response stays null.
      "answers.append(b'null')",
      "assert client.orders_items.get('wire-timeout', 'wire-user') is None",
      `getattr(client.files, ${JSON.stringify(createMethod)})('wire-opts', known='typed', extra_body={'extra': 7})`,
      "assert json.loads(seen[-1]['body']) == {'known': 'typed', 'extra': 7}, seen[-1]",
      // extra_body is the runtime's escape hatch and wins over a declared field it repeats (design-pr6 4.12, as openai-python).
      `getattr(client.files, ${JSON.stringify(createMethod)})('wire-opts', known='typed', extra_body={'known': 'shadowed'})`,
      "assert json.loads(seen[-1]['body']) == {'known': 'shadowed'}, seen[-1]",
      `create_params = inspect.signature(getattr(type(client.files), ${JSON.stringify(createMethod)})).parameters`,
      "assert 'known' in create_params and 'body' not in create_params",
      // A free-form body is one value: the whole body keyword.
      `getattr(client.${metadata.semantic.py.resource}, ${JSON.stringify(metadata.semantic.py.method)})(body={'free': 9})`,
      "assert json.loads(seen[-1]['body']) == {'free': 9}, seen[-1]",
      `metadata_params = inspect.signature(getattr(type(client.${metadata.semantic.py.resource}), ${JSON.stringify(metadata.semantic.py.method)})).parameters`,
      "assert 'body' in metadata_params and 'extra_body' not in metadata_params",
    ]);
    expect(result.status, String(result.stderr || result.stdout)).toBe(0);
  });

  it("serializes JSON_NULL distinctly from omitted nullable bodies through the whole-body option", async () => {
    const ir = parseOpenApi("adversarial", ADVERSARIAL_SPEC);
    const plan = buildSurfacePlan(ir);
    const required = plan.operations.find((row) => row.operationId === "sendNullableBody")!;
    const optional = plan.operations.find((row) => row.operationId === "optionalNullableBody")!;
    const optionalRequired = plan.operations.find((row) => row.operationId === "optionalNullableRequired")!;
    const optionalObject = plan.operations.find((row) => row.operationId === "optionalObjectBody")!;
    const parsedRequired = ir.resources.flatMap((resource) => resource.operations).find((op) => op.id === "sendNullableBody")!;
    const parsedOptional = ir.resources.flatMap((resource) => resource.operations).find((op) => op.id === "optionalNullableBody")!;
    expect(parsedRequired.bodyRequired).toBe(true);
    expect(parsedOptional.bodyRequired).toBe(false);
    expect(required.requestBody).toEqual({ required: true, nullable: true });
    expect(optional.requestBody).toEqual({ required: false, nullable: true });
    expect(required.semantic.py.inputs.body).toMatchObject({
      required: true,
      optional: false,
      bodySelector: { name: "body", accepts: ["object", "json_null"] },
      fields: [expect.objectContaining({ wire: "value", required: true })],
    });
    expect(optional.semantic.py.inputs.body).toMatchObject({ required: false, optional: true });
    expect(optionalRequired.semantic.py.inputs.body).toMatchObject({
      required: false,
      optional: true,
      fields: expect.arrayContaining([expect.objectContaining({ wire: "theme", required: true })]),
    });
    expect(optionalObject.semantic.py.inputs.body).toMatchObject({
      required: false,
      optional: true,
      bodySelector: { name: "body", accepts: ["object"] },
    });
    // design-pr6 6.8 (b): a native method takes its body fields as one params object, and a whole body that the
    // fields cannot say (JSON null, {}) goes through the runtime's body option (TypeScript RequestOptions.body with
    // JSON_NULL, Python body=JSON_NULL); there is no client.raw. Omitted, null and {} stay three requests.
    const files = generateSurfaces(ir, { sanitizeIds: true }).files;
    const ts = tsSdkSource(files);
    // Operations live on their resource class under the semantic method name, so each
    // signature is read inside its own class: method names repeat across resources.
    const classBlock = (resourceClass: string): string => {
      const start = ts.indexOf(`export class ${resourceClass} {`);
      expect(start, resourceClass).toBeGreaterThanOrEqual(0);
      return ts.slice(start, ts.indexOf("\n}\n", start));
    };
    const requiredBlock = classBlock(required.semantic.ts.resourceClass);
    expect(requiredBlock).toMatch(new RegExp(`^  ${required.semantic.ts.method}\\(params: [^)]+\\)`, "m"));
    expect(requiredBlock).not.toMatch(new RegExp(`^  ${required.semantic.ts.method}\\(params\\?:`, "m"));
    expect(classBlock(optional.semantic.ts.resourceClass)).toMatch(new RegExp(`^  ${optional.semantic.ts.method}\\(params\\?:`, "m"));

    const ops = manifestOps(files);
    const tsPath = (operationId: string): string[] => [...ops.find((op) => op.operationId === operationId)!.ts.path];
    const pyPath = (operationId: string): string => ops.find((op) => op.operationId === operationId)!.python.path.join(".");
    const dir = mkdtempSync(join(tmpdir(), "lockstep-native-json-null-"));
    writeGenerated(dir, files);
    const seen: Array<[string, string, string | undefined]> = [];
    const server = createServer((request, response) => {
      const chunks: Buffer[] = [];
      request.on("data", (chunk: Buffer) => chunks.push(chunk));
      request.on("end", () => {
        seen.push([request.method ?? "", Buffer.concat(chunks).toString("utf8"), request.headers["content-type"]]);
        response.writeHead(200, { "content-type": "application/json" });
        response.end("{}");
      });
    });
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    try {
      const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      const mod = await import(pathToFileURL(join(dir, "dist/sdk/index.mjs")).href) as Record<string, unknown>;
      const Client = mod.AdversarialClient as new (options: object) => Record<string, unknown>;
      const client = new Client({ baseUrl: url, maxRetries: 0 });
      const call = (operationId: string, ...args: unknown[]): Promise<unknown> => {
        const path = tsPath(operationId);
        const owner = path.slice(0, -1).reduce<Record<string, unknown>>((at, part) => at[part] as Record<string, unknown>, client);
        return (owner[path.at(-1)!] as (...values: unknown[]) => Promise<unknown>).call(owner, ...args);
      };
      const NULL = { body: mod.JSON_NULL };
      await call("sendNullableBody", { value: "semantic" });
      await call("sendNullableBody", {}, NULL);
      await call("optionalNullableBody");
      await call("optionalNullableBody", undefined, NULL);
      await call("optionalNullableBody", undefined, { body: {} });
      await call("optionalNullableBody", { value: "semantic-optional" });
      // A body missing a spec-required field is sent as given; the server decides.
      await call("optionalNullableRequired", { note: "missing-theme" });
      await call("optionalObjectBody");
      await call("optionalObjectBody", undefined, { body: {} });
    } finally {
      await new Promise<void>((done) => server.close(() => done()));
    }
    const json = "application/json";
    expect(seen).toEqual([
      ["POST", JSON.stringify({ value: "semantic" }), json],
      ["POST", "null", json],
      ["POST", "", undefined],
      ["POST", "null", json],
      ["POST", "{}", json],
      ["POST", JSON.stringify({ value: "semantic-optional" }), json],
      ["POST", JSON.stringify({ note: "missing-theme" }), json],
      ["POST", "", undefined],
      ["POST", "{}", json],
    ]);

    const result = pythonOnServer(join(dir, "src"), [
      "import adversarial_api",
      "client = adversarial_api.AdversarialClient(base_url=url, max_retries=0)",
      "def method(path):",
      "    owner = client",
      "    for part in path.split('.')[:-1]:",
      "        owner = getattr(owner, part)",
      "    return getattr(owner, path.split('.')[-1])",
      `required = method(${JSON.stringify(pyPath("sendNullableBody"))})`,
      `optional = method(${JSON.stringify(pyPath("optionalNullableBody"))})`,
      `optional_required = method(${JSON.stringify(pyPath("optionalNullableRequired"))})`,
      `optional_object = method(${JSON.stringify(pyPath("optionalObjectBody"))})`,
      "required(value='semantic')",
      // The declared field stays keyword-required; the body option replaces the fields it was given (design-pr6 4.12).
      "required(value='replaced', body=adversarial_api.JSON_NULL)",
      // A required body cannot be left out, and None is not JSON null: neither reaches the wire.
      "before = len(seen)",
      "for invalid in (lambda: required(), lambda: required(body=None)):",
      "    try:",
      "        invalid()",
      "        raise AssertionError('an invalid required body reached HTTP')",
      "    except TypeError:",
      "        pass",
      "assert len(seen) == before",
      "optional()",
      "optional(body=adversarial_api.JSON_NULL)",
      "optional(body={})",
      "optional(value='semantic-optional')",
      // Python keeps a member the body schema requires keyword-required (TypeScript sends a partial body as given).
      "optional_required(theme='dark')",
      "optional_object()",
      "optional_object(body={})",
      "got = [(row['method'], row['body'], row['type']) for row in seen]",
      "expected = [",
      "    ('POST', b'{\"value\":\"semantic\"}', 'application/json'),",
      "    ('POST', b'null', 'application/json'),",
      "    ('POST', b'', None),",
      "    ('POST', b'null', 'application/json'),",
      "    ('POST', b'{}', 'application/json'),",
      "    ('POST', b'{\"value\":\"semantic-optional\"}', 'application/json'),",
      "    ('POST', b'{\"theme\":\"dark\"}', 'application/json'),",
      "    ('POST', b'', None),",
      "    ('POST', b'{}', 'application/json'),",
      "]",
      "assert [(m, json.loads(b) if b else b, t) for m, b, t in got] == [(m, json.loads(b) if b else b, t) for m, b, t in expected], got",
    ]);
    expect(result.status, String(result.stderr || result.stdout)).toBe(0);
  });

  it("preserves OpenAPI and Swagger request-body requiredness", () => {
    const openapi = parseOpenApi("oas", JSON.stringify({
      openapi: "3.0.3",
      info: { title: "Bodies", version: "1" },
      paths: {
        "/required": { post: { operationId: "required", requestBody: { required: true, content: { "application/json": { schema: { type: "string", nullable: true } } } }, responses: { "200": { description: "ok" } } } },
        "/default-optional": { post: { operationId: "optional", requestBody: { content: { "application/json": { schema: { type: "string", nullable: true } } } }, responses: { "200": { description: "ok" } } } },
        "/get-body": { get: { operationId: "getBody", requestBody: { required: true, content: { "application/json": { schema: { type: "object" } } } }, responses: { "200": { description: "ok" } } } },
        "/head-body": { head: { operationId: "headBody", requestBody: { content: { "application/json": { schema: { type: "object" } } } }, responses: { "200": { description: "ok" } } } },
      },
    }));
    const oasOps = openapi.resources.flatMap((resource) => resource.operations);
    expect(oasOps.find((op) => op.id === "required")?.bodyRequired).toBe(true);
    expect(oasOps.find((op) => op.id === "optional")?.bodyRequired).toBe(false);
    expect(oasOps.some((op) => op.id === "getBody" || op.id === "headBody")).toBe(false);
    expect(openapi.omitted).toEqual(expect.arrayContaining([
      expect.objectContaining({ method: "get", path: "/get-body", reason: "GET requires a request body; generated transports cannot send a body on GET" }),
      expect.objectContaining({ method: "head", path: "/head-body", reason: "HEAD request body is not supported by generated transports" }),
    ]));
    const readme = generateSurfaces(openapi).files["README.md"] ?? "";
    expect(readme).toContain("GET requires a request body; generated transports cannot send a body on GET");
    expect(readme).toContain("HEAD request body is not supported by generated transports");

    const swagger = parseOpenApi("swagger", JSON.stringify({
      swagger: "2.0",
      info: { title: "Bodies", version: "1" },
      paths: {
        "/required": { post: { operationId: "required", parameters: [{ name: "payload", in: "body", required: true, schema: { type: "string" } }], responses: { "200": { description: "ok" } } } },
        "/optional": { post: { operationId: "optional", parameters: [{ name: "payload", in: "body", schema: { type: "string" } }], responses: { "200": { description: "ok" } } } },
      },
    }));
    const swaggerOps = swagger.resources.flatMap((resource) => resource.operations);
    expect(swaggerOps.find((op) => op.id === "required")?.bodyRequired).toBe(true);
    expect(swaggerOps.find((op) => op.id === "optional")?.bodyRequired).toBe(false);
  });

  it("uses true Python snake_case while keeping raw IDs and explicit plan identity", () => {
    const ir = parseOpenApi("adversarial", ADVERSARIAL_SPEC);
    const plain = buildSurfacePlan(ir, true);
    const renamed = buildSurfacePlan(ir, true, { resources: { ordersItems: "RenamedOrdersItems" } });
    const bulk = plain.operations.find((row) => row.operationId === "bulkSendOrdersItems")!;
    const get = plain.operations.find((row) => row.operationId === "getOrdersItems")!;
    const renamedBulk = renamed.operations.find((row) => row.operationId === "bulkSendOrdersItems")!;

    expect(bulk.semantic.ts.resource).toBe("ordersItems");
    expect(bulk.semantic.py.resource).toBe("orders_items");
    expect(bulk.semantic.py.method).toBe("bulk_send");
    expect(bulk.raw.py).toBe("bulkSendOrdersItems");
    expect(get.semantic.py.inputs.path.map((field) => field.name)).toEqual(["timeout_2", "user_id"]);
    expect(renamedBulk.semantic.py.resource).toBe("renamed_orders_items");
    expect(everyPublicObjectFrozen(plain)).toBe(true);
    expect(Reflect.ownKeys(plain)).toEqual(["version", "operations"]);
    expect(JSON.stringify(plain)).not.toContain("tsIds");

    const unsafe = parseOpenApi("unsafe-id", JSON.stringify({
      openapi: "3.0.3",
      info: { title: "Unsafe", version: "1" },
      paths: { "/things": { get: { operationId: "do-thing", responses: { "200": { description: "ok" } } } } },
    }));
    expect(buildSurfacePlan(unsafe, true).operations[0]?.raw.ts).toBe("do_thing");
    expect(buildSurfacePlan(unsafe, false).operations[0]?.raw.ts).toBe("do-thing");
  });
});
