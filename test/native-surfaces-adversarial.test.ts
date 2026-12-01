import { tsSdkSource, pySdkSource } from "./helpers/kit-source.js";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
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

  it("serializes JSON_NULL distinctly from omitted nullable bodies on semantic and raw calls", () => {
    const ir = parseOpenApi("adversarial", ADVERSARIAL_SPEC);
    const plan = buildSurfacePlan(ir);
    const required = plan.operations.find((row) => row.operationId === "sendNullableBody")!;
    const optional = plan.operations.find((row) => row.operationId === "optionalNullableBody")!;
    const requiredEmpty = plan.operations.find((row) => row.operationId === "sendNullableEmpty")!;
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
    const ts = tsSdkSource(generateSurfaces(ir, { sanitizeIds: true }).files) ?? "";
    // Operations live on their resource class under the semantic method name, so each
    // signature is read inside its own class: method names repeat across resources.
    const classBlock = (resourceClass: string): string => {
      const start = ts.indexOf(`export class ${resourceClass} {`);
      expect(start, resourceClass).toBeGreaterThanOrEqual(0);
      return ts.slice(start, ts.indexOf("\n}\n", start));
    };
    const requiredBlock = classBlock(required.semantic.ts.resourceClass);
    expect(requiredBlock).toMatch(new RegExp(`^  ${required.semantic.ts.method}\\(body: [^)]+\\)`, "m"));
    expect(requiredBlock).not.toMatch(new RegExp(`^  ${required.semantic.ts.method}\\(body\\?:`, "m"));
    expect(classBlock(optional.semantic.ts.resourceClass)).toMatch(new RegExp(`^  ${optional.semantic.ts.method}\\(body\\?:`, "m"));
    const file = join(mkdtempSync(join(tmpdir(), "lockstep-native-json-null-")), "sdk.py");
    writeFileSync(file, pySdkSource(generateSurfaces(ir, { sanitizeIds: true }).files) ?? "");
    const probe = [
      "import importlib.util, inspect, json, sys, threading",
      "from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer",
      "spec = importlib.util.spec_from_file_location('sdk', sys.argv[1])",
      "sdk = importlib.util.module_from_spec(spec)",
      "sys.modules['sdk'] = sdk",
      "spec.loader.exec_module(sdk)",
      "seen = []",
      "class Handler(BaseHTTPRequestHandler):",
      "    def record(self):",
      "        length = int(self.headers.get('content-length', '0'))",
      "        seen.append((self.command, self.rfile.read(length), self.headers.get('content-type')))",
      "        payload = b'{}'",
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
      "thread = threading.Thread(target=server.serve_forever, daemon=True)",
      "thread.start()",
      "try:",
      "    client = sdk.AdversarialClient(f'http://127.0.0.1:{server.server_port}')",
      `    semantic_required = getattr(client.${required.semantic.py.resource}, ${JSON.stringify(required.semantic.py.method)})`,
      `    semantic_optional = getattr(client.${optional.semantic.py.resource}, ${JSON.stringify(optional.semantic.py.method)})`,
      `    semantic_empty = getattr(client.${requiredEmpty.semantic.py.resource}, ${JSON.stringify(requiredEmpty.semantic.py.method)})`,
      `    semantic_optional_required = getattr(client.${optionalRequired.semantic.py.resource}, ${JSON.stringify(optionalRequired.semantic.py.method)})`,
      `    semantic_optional_object = getattr(client.${optionalObject.semantic.py.resource}, ${JSON.stringify(optionalObject.semantic.py.method)})`,
      "    semantic_body = inspect.signature(semantic_required).parameters['body']",
      "    raw_body = inspect.signature(client.raw.sendNullableBody).parameters['body']",
      "    assert semantic_body.default is sdk.NOT_GIVEN and 'dict[str, object]' in str(semantic_body.annotation)",
      "    assert raw_body.default is inspect.Parameter.empty and 'JsonNull' in str(raw_body.annotation) and 'None' not in str(raw_body.annotation)",
      "    raw_optional_nullable_body = inspect.signature(client.raw.optionalNullableBody).parameters['body']",
      "    assert raw_optional_nullable_body.default is sdk.NOT_GIVEN and 'JsonNull' in str(raw_optional_nullable_body.annotation) and 'None' not in str(raw_optional_nullable_body.annotation)",
      "    optional_object_body = inspect.signature(semantic_optional_object).parameters['body']",
      "    assert optional_object_body.default is sdk.NOT_GIVEN and 'None' not in str(optional_object_body.annotation)",
      "    raw_optional_object_body = inspect.signature(client.raw.optionalObjectBody).parameters['body']",
      "    assert raw_optional_object_body.default is sdk.NOT_GIVEN and 'None' not in str(raw_optional_object_body.annotation)",
      "    semantic_required(body=sdk.JSON_NULL)",
      "    client.raw.sendNullableBody(body=sdk.JSON_NULL)",
      "    semantic_required(value='semantic')",
      "    client.raw.sendNullableBody(body={'value': 'raw'})",
      "    before_invalid = len(seen)",
      "    for invalid in (lambda: semantic_required(), lambda: client.raw.sendNullableBody(body=None)):",
      "        try:",
      "            invalid()",
      "            raise AssertionError('invalid required object reached HTTP')",
      "        except TypeError:",
      "            pass",
      "    assert len(seen) == before_invalid",
      "    # A body missing spec-required fields is sent as given, like the TypeScript surface and HTTP; no client-side gate.",
      "    semantic_required(body={})",
      "    assert seen[-1][1] == b'{}'",
      "    try:",
      "        client.raw.sendNullableBody()",
      "        raise AssertionError('required raw body was omitted')",
      "    except TypeError:",
      "        pass",
      "    try:",
      "        client.raw.sendNullableBody(body=sdk.NOT_GIVEN)",
      "        raise AssertionError('required raw body accepted NOT_GIVEN')",
      "    except TypeError:",
      "        pass",
      "    semantic_empty()",
      "    semantic_optional()",
      "    client.raw.optionalNullableBody()",
      "    semantic_optional(body=sdk.JSON_NULL)",
      "    client.raw.optionalNullableBody(body=sdk.JSON_NULL)",
      "    semantic_optional(body={})",
      "    client.raw.optionalNullableBody(body={})",
      "    semantic_optional(value='semantic-optional')",
      "    client.raw.optionalNullableBody(body={'value': 'raw-optional'})",
      "    before_optional_invalid = len(seen)",
      "    for invalid in (lambda: client.raw.optionalNullableBody(body=None), lambda: client.raw.optionalObjectBody(body=None)):",
      "        try:",
      "            invalid()",
      "            raise AssertionError('invalid optional object reached HTTP')",
      "        except TypeError:",
      "            pass",
      "    assert len(seen) == before_optional_invalid",
      "    # Partial optional bodies are sent as given, like the TypeScript surface; the server decides.",
      "    semantic_optional_required(note='missing-theme')",
      "    assert json.loads(seen[-1][1]) == {'note': 'missing-theme'}",
      "    semantic_optional_required(body={'note': 'missing-theme'})",
      "    assert json.loads(seen[-1][1]) == {'note': 'missing-theme'}",
      "    semantic_optional_required(theme='dark')",
      "    semantic_optional_object()",
      "    client.raw.optionalObjectBody()",
      "    semantic_optional_object(body={})",
      "    client.raw.optionalObjectBody(body={})",
      "finally:",
      "    server.shutdown()",
      "expected = [",
      "    ('POST', b'null', 'application/json'), ('POST', b'null', 'application/json'),",
      "    ('POST', b'{\"value\": \"semantic\"}', 'application/json'),",
      "    ('POST', b'{\"value\": \"raw\"}', 'application/json'),",
      "    ('POST', b'{}', 'application/json'), ('POST', b'{}', 'application/json'),",
      "    ('POST', b'', None), ('POST', b'', None),",
      "    ('POST', b'null', 'application/json'), ('POST', b'null', 'application/json'),",
      "    ('POST', b'{}', 'application/json'), ('POST', b'{}', 'application/json'),",
      "    ('POST', b'{\"value\": \"semantic-optional\"}', 'application/json'),",
      "    ('POST', b'{\"value\": \"raw-optional\"}', 'application/json'),",
      "    ('POST', b'{\"note\": \"missing-theme\"}', 'application/json'),",
      "    ('POST', b'{\"note\": \"missing-theme\"}', 'application/json'),",
      "    ('POST', b'{\"theme\": \"dark\"}', 'application/json'),",
      "    ('POST', b'', None), ('POST', b'', None),",
      "    ('POST', b'{}', 'application/json'), ('POST', b'{}', 'application/json'),",
      "]",
      "assert seen == expected, (seen, expected)",
    ].join("\n");
    const result = spawnSyncPython(["-c", probe, file], { encoding: "utf8", env: PY_ENV });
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
