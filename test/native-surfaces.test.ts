import { pySdkSource } from "./helpers/kit-source.js";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { specView, viewKit } from "./helpers/kit-gen.js";
import { legacyNames } from "../src/legacy-emit/adapter.js";
import { pythonImportArgs, spawnSyncPython } from "../src/python-floor.js";
import { writeGenerated } from "../src/write.js";
import { cliSurface, tableRows } from "./helpers/cli-surface.js";

const SPEC = JSON.stringify({
  openapi: "3.0.3",
  info: { title: "Native API", version: "1.0.0" },
  servers: [{ url: "https://native.example" }],
  paths: {
    "/v1/users": {
      post: {
        operationId: "createUser",
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                additionalProperties: false,
                required: ["email"],
                properties: {
                  email: { type: "string" },
                  "display-name": { type: "string", nullable: true },
                },
              },
            },
          },
        },
        responses: {
          "200": {
            description: "user",
            content: { "application/json": { schema: { type: "object", required: ["id"], properties: { id: { type: "string" } } } } },
          },
        },
      },
    },
    "/v1/users/{user_id}": {
      get: {
        operationId: "getUser",
        parameters: [{ name: "user_id", in: "path", required: true, schema: { type: "string" } }],
        responses: {
          "200": {
            description: "user",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  required: ["id", "display-name"],
                  properties: {
                    id: { type: "string" },
                    "display-name": { type: "string" },
                    future: { type: "string" },
                    "future-value": { type: "string" },
                    "future-ref": { $ref: "#/components/schemas/Missing" },
                    maybe: { type: "string", nullable: true },
                  },
                },
              },
            },
          },
        },
      },
    },
  },
});

const PY_ENV = { ...process.env, UV_CACHE_DIR: process.env.UV_CACHE_DIR ?? "/tmp/lockstep-uv-cache" };

describe("one native surface plan", () => {
  it("drives the SDKs, CLI, MCP, docs, and deterministic manifest", async () => {
    const ir = specView("native.json", SPEC);
    const first = viewKit(ir, { sanitizeIds: true }).files;
    const second = viewKit(specView("native.json", SPEC), { sanitizeIds: true }).files;
    // One plan names every surface (surface-contract.json); surface-manifest.v2.json binds each name to its call.
    const contract = JSON.parse(first["surface-contract.json"] ?? "{}") as { operations: Array<{ operationId: string; names: Record<"ts" | "python" | "cli" | "mcp" | "docs", { name: string; path: string[] }> }> };
    const names = contract.operations.find((operation) => operation.operationId === "getUser")!.names;
    const manifest = JSON.parse(first["surface-manifest.v2.json"] ?? "{}") as { operations: Array<{ operationId: string; ts?: { path: string[] }; python?: { path: string[] }; cli?: { argv: string[] }; mcp?: { tool?: string }; docs?: { resource: string; method: string } }> };
    const row = manifest.operations.find((operation) => operation.operationId === "getUser")!;
    expect(first["surface-manifest.v2.json"]).toBe(second["surface-manifest.v2.json"]);
    expect(first["surface-contract.json"]).toBe(second["surface-contract.json"]);
    // The CLI and MCP take the plan's words: the CLI path, and the MCP tool named after it.
    expect(row.cli?.argv).toEqual(names.cli.path);
    expect(row.mcp?.tool).toBe(names.mcp.name);
    expect(names.mcp.name).toBe(`native_${names.cli.path.join("_").replace(/-/g, "_")}`);
    expect(row.ts?.path).toEqual(names.ts.path);
    expect(row.python?.path).toEqual(names.python.path);
    expect(row.docs).toEqual({ resource: names.ts.path[0], method: names.ts.path[1] });
    expect(pySdkSource(first)).not.toContain("SimpleNamespace");
    // The TypeScript resource class at the plan's accessor; the raw response is per call (asResponse, withResponse),
    // not a `raw` namespace of positional methods (design-pr6 4.12).
    const dir = mkdtempSync(join(tmpdir(), "lockstep-native-ts-"));
    writeGenerated(dir, first);
    const mod = await import(pathToFileURL(join(dir, "dist/sdk/index.mjs")).href) as Record<string, unknown>;
    const Client = mod.NativeClient as new (options: { baseUrl: string }) => Record<string, { constructor: { name: string }; [method: string]: unknown }>;
    const client = new Client({ baseUrl: "https://native.example" });
    const [accessor, method] = names.ts.path as [string, string];
    expect(client[accessor]!.constructor.name).not.toBe("Object");
    expect(typeof client[accessor]![method]).toBe("function");
    const promise = (mod.APIPromise as { prototype: Record<string, unknown> }).prototype;
    expect([typeof promise.asResponse, typeof promise.withResponse]).toEqual(["function", "function"]);
    // The CLI's command table and the kit table the MCP server reads list the same names.
    expect(cliSurface(first).commands.map((command) => command.path.join(" "))).toContain(names.cli.path.join(" "));
    expect(tableRows(first).find((entry) => entry.operationId === "getUser")?.mcp.tool).toBe(names.mcp.name);
    // The docs give the operation its own reference section under the plan's docs name.
    expect(Object.entries(first).some(([path, text]) => path.startsWith("reference/") && text.includes(`## ${names.docs.path.join(".")}\n`))).toBe(true);
  });

  it("exports permissive Pydantic v2 semantic models with opt-in strict parsing", () => {
    const ir = specView("native.json", SPEC);
    const files = viewKit(ir, { sanitizeIds: true }).files;
    expect(files["pyproject.toml"]).toContain('"pydantic>=2.11,<2.14"');

    // The kit's own package, imported from src/ the way sdk.py and an installed wheel do (design-pr6 1.3). Field
    // attributes are read through their wire aliases: the spelling is the kit's, the behavior is what is pinned.
    const dir = mkdtempSync(join(tmpdir(), "lockstep-native-py-"));
    writeGenerated(dir, files);
    const probe = [
      "import inspect, sys",
      "sys.path.insert(0, sys.argv[1])",
      "import native_api",
      "from native_api import types as kit_types",
      "import pydantic",
      "client = native_api.NativeClient(base_url='https://native.example')",
      "assert type(client.users).__name__ == 'UsersResource'",
      "assert callable(client.users.with_raw_response.get)",
      "assert inspect.signature(type(client.users).get).parameters['user_id'].kind is inspect.Parameter.POSITIONAL_OR_KEYWORD",
      "create_params = inspect.signature(type(client.users).create).parameters",
      "assert create_params['email'].kind is inspect.Parameter.KEYWORD_ONLY",
      "display = next(name for name in create_params if name not in ('self', 'email') and create_params[name].kind is inspect.Parameter.KEYWORD_ONLY)",
      "assert create_params[display].default is native_api.NOT_GIVEN",
      "assert 'extra_body' not in create_params",
      "async_client = native_api.AsyncNativeClient(base_url='https://native.example')",
      "assert type(async_client.users).__name__ == 'AsyncUsersResource' and callable(async_client.users.with_raw_response.get)",
      "model = next(value for value in (getattr(kit_types, name) for name in kit_types.__all__) if isinstance(value, type) and issubclass(value, pydantic.BaseModel) and any(field.alias == 'display-name' for field in value.model_fields.values()))",
      "assert model.model_config.get('extra') == 'allow'",
      "attr = {(field.alias or name): name for name, field in model.model_fields.items()}",
      "value = model.model_validate({'id': 'u_1', 'display-name': 'Ada', 'new_field': 7})",
      "assert getattr(value, attr['display-name']) == 'Ada' and value.model_extra == {'new_field': 7}",
      "assert value.future is None and 'future' not in value.model_fields_set",
      "assert 'future' not in value.model_dump(by_alias=True, exclude_unset=True)",
      "present = model.model_validate({'id': 'u_1', 'display-name': 'Ada', 'future': 'kept', 'future-value': 'aliased', 'future-ref': {'kept': True}}, strict=True)",
      "assert present.future.upper() == 'KEPT' and getattr(present, attr['future-value']).upper() == 'ALIASED' and getattr(present, attr['future-ref']) == {'kept': True}",
      "for strict in (False, True):",
      "    for wire in ('future', 'future-value', 'future-ref'):",
      "        try:",
      "            model.model_validate({'id': 'u_1', 'display-name': 'Ada', wire: None}, strict=strict)",
      "        except Exception:",
      "            pass",
      "        else:",
      "            raise AssertionError(f'optional non-null field {wire} accepted explicit null (strict={strict})')",
      "    nullable = model.model_validate({'id': 'u_1', 'display-name': 'Ada', 'maybe': None}, strict=strict)",
      "    assert nullable.maybe is None and 'maybe' in nullable.model_fields_set",
      "try:",
      "    model.model_validate({'id': 7, 'display-name': 'Ada'}, strict=True)",
      "except Exception:",
      "    pass",
      "else:",
      "    raise AssertionError('strict validation accepted an integer id')",
    ].join("\n");
    const executed = spawnSyncPython(["-c", probe, join(dir, "src")], { encoding: "utf8", env: PY_ENV });
    expect(executed.status, String(executed.stderr || executed.stdout)).toBe(0);
  });

  it("keeps semantic and raw Python calls equal on live HTTP", () => {
    const ir = specView("native.json", SPEC);
    const dir = mkdtempSync(join(tmpdir(), "lockstep-native-py-http-"));
    writeGenerated(dir, viewKit(ir, { sanitizeIds: true }).files);
    const probe = [
      "import json, sys, threading",
      "from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer",
      "sys.path.insert(0, sys.argv[1])",
      "import native_api",
      "class Handler(BaseHTTPRequestHandler):",
      "    def do_GET(self):",
      "        payload = json.dumps({'id': 'u_1', 'display-name': 'Ada', 'future': 'kept', 'maybe': None}).encode()",
      "        self.send_response(200)",
      "        self.send_header('content-type', 'application/json')",
      "        self.send_header('content-length', str(len(payload)))",
      "        self.end_headers()",
      "        self.wfile.write(payload)",
      "    def log_message(self, *args):",
      "        pass",
      "server = ThreadingHTTPServer(('127.0.0.1', 0), Handler)",
      "thread = threading.Thread(target=server.serve_forever, daemon=True)",
      "thread.start()",
      "try:",
      "    url = f'http://127.0.0.1:{server.server_port}'",
      "    client = native_api.NativeClient(base_url=url, max_retries=0)",
      "    semantic = client.users.get('u_1')",
      "    raw = client.users.with_raw_response.get('u_1').json()",
      "    assert semantic.to_dict() == raw, (semantic.to_dict(), raw)",
      "    validating = native_api.NativeClient(base_url=url, max_retries=0, strict_responses=True)",
      "    validated = validating.users.get('u_1')",
      "    assert validated.model_dump(by_alias=True, exclude_unset=True) == raw",
      "finally:",
      "    server.shutdown()",
    ].join("\n");
    const executed = spawnSyncPython(["-c", probe, join(dir, "src")], { encoding: "utf8", env: PY_ENV });
    expect(executed.status, String(executed.stderr || executed.stdout)).toBe(0);
  });

  it("keeps the exported plan immutable and collision-stable", () => {
    const ir = specView("collisions", readFileSync(resolve("test/fixtures/collision-widgets.yaml"), "utf8"));
    const plan = legacyNames(ir).surface;
    const names = plan.operations.map((row) => `${row.semantic.ts.resource}.${row.semantic.ts.method}`);

    expect(Object.isFrozen(plan)).toBe(true);
    expect(Object.isFrozen(plan.operations)).toBe(true);
    expect(new Set(names).size).toBe(names.length);
  });

  it("imports a schema-rich generated Python kit with resolved annotations", () => {
    const ir = specView("harbor", readFileSync(resolve("examples/harbor/openapi.yaml"), "utf8"));
    const dir = mkdtempSync(join(tmpdir(), "lockstep-native-harbor-"));
    writeGenerated(dir, viewKit(ir, { sanitizeIds: true }).files);
    const imported = spawnSyncPython(pythonImportArgs(join(dir, "sdk.py")), { encoding: "utf8", env: PY_ENV });
    expect(imported.status, String(imported.stderr || imported.stdout)).toBe(0);
  });
});
