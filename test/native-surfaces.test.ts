import { tsSdkSource, pySdkSource } from "./helpers/kit-source.js";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { generateSurfaces, parseOpenApi } from "./helpers/compat.js";
import { buildSurfacePlan } from "./helpers/compat.js";
import { pythonImportArgs, spawnSyncPython } from "../src/python-floor.js";
import { writeGenerated } from "../src/write.js";
import { readCliSpec } from "../src/cli-kit/emit.js";
import { kebab } from "../src/cli-kit/model.js";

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

const PY_ENV = { ...process.env, UV_CACHE_DIR: "/tmp/lockstep-uv-cache" };

describe("one native surface plan", () => {
  it("drives the SDKs, CLI, MCP, docs, and deterministic manifest", () => {
    const ir = parseOpenApi("native.json", SPEC);
    const first = generateSurfaces(ir, { sanitizeIds: true }).files;
    const second = generateSurfaces(parseOpenApi("native.json", SPEC), { sanitizeIds: true }).files;
    const manifest = JSON.parse(first["surface-manifest.json"] ?? "{}") as {
      version: number;
      operations: Array<{
        operationId: string;
        raw: { ts: string; py: string };
        semantic: { ts: { resource: string; method: string }; py: { resource: string; method: string } };
        cli: { resource: string; command: string };
        mcp: { resource: string; verb: string };
        docs: { resource: string; method: string };
      }>;
    };
    const row = manifest.operations.find((operation) => operation.operationId === "getUser")!;

    expect(manifest.version).toBe(1);
    expect(first["surface-manifest.json"]).toBe(second["surface-manifest.json"]);
    // The CLI uses the same words in CLI casing: kebab-case of the MCP resource and verb.
    expect(row.cli.resource).toBe(kebab(row.mcp.resource));
    expect(row.cli.command).toBe(kebab(row.mcp.verb));
    expect(row.docs).toEqual({ resource: row.semantic.ts.resource, method: row.semantic.ts.method });
    expect(tsSdkSource(first)).toContain(`export class ${row.semantic.ts.resource[0]!.toUpperCase()}${row.semantic.ts.resource.slice(1)}Resource`);
    expect(tsSdkSource(first)).toContain("readonly raw: ");
    expect(tsSdkSource(first)).toMatch(new RegExp(`^  ${row.raw.ts}: \\w+Resource\\["${row.semantic.ts.method}"\\];$`, "m"));
    expect(pySdkSource(first)).toContain(`def ${row.semantic.py.method}(self, user_id: str, *`);
    // RawAPI is composed of one operations mixin per resource module.
    expect(pySdkSource(first)).toMatch(/^class RawAPI\(_[A-Za-z]+Operations[^)]*\):$/m);
    expect(pySdkSource(first)).toMatch(/^class AsyncRawAPI\(_Async[A-Za-z]+Operations[^)]*\):$/m);
    expect(pySdkSource(first)).not.toContain("SimpleNamespace");
    expect(readCliSpec(first["cli.ts"] ?? "")?.commands.map((command) => command.key)).toContain(`${row.cli.resource} ${row.cli.command}`);
    expect(first["mcp.ts"]).toContain(`"verb": ${JSON.stringify(row.mcp.verb)}`);
    expect(first["README.md"]).toContain(row.docs.method);
  });

  it("exports permissive Pydantic v2 semantic models with opt-in strict parsing", () => {
    const ir = parseOpenApi("native.json", SPEC);
    const py = pySdkSource(generateSurfaces(ir, { sanitizeIds: true }).files) ?? "";

    expect(py).toContain("from pydantic import BaseModel as _BaseModel, ConfigDict as _ConfigDict, Field as _Field");
    // ClassVar matches BaseModel's own declaration; defer_build compiles the schema on first use, not at import.
    expect(py).toContain('model_config: ClassVar[_ConfigDict] = _ConfigDict(extra="allow", validate_by_alias=True, validate_by_name=True, defer_build=True)');
    expect(py).toContain('display_name: str = _Field(alias="display-name")');
    expect(py).toContain("future: Optional[str] = _Field(default=None)");
    expect(py).toContain('future_value: Optional[str] = _Field(default=None, alias="future-value")');
    expect(py).toContain('future_ref: Optional[dict[str, object]] = _Field(default=None, alias="future-ref")');
    expect(py).toContain("maybe: Optional[str] = _Field(default=None)");
    expect(py).toContain('@_field_validator("future", "future_value", "future_ref", mode="before")');
    expect(py).not.toContain('@_field_validator("maybe", mode="before")');
    expect(py).toContain("strict_response_validation: bool = False");
    expect(py).toContain("model_validate(_data, strict=self._client._strict_response_validation)");
    expect(py).toMatch(/class \w+Resource:/);
    expect(py).toMatch(/class Async\w+Resource:/);
    expect(generateSurfaces(ir, { sanitizeIds: true }).files["pyproject.toml"]).toContain('"pydantic>=2.11,<2.14"');

    const dir = mkdtempSync(join(tmpdir(), "lockstep-native-py-"));
    const file = join(dir, "sdk.py");
    writeFileSync(file, py);
    const compiled = spawnSyncPython(["-c", "import pathlib, sys; compile(pathlib.Path(sys.argv[1]).read_text(), sys.argv[1], 'exec')", file], { encoding: "utf8", env: PY_ENV });
    expect(compiled.status, String(compiled.stderr || compiled.stdout)).toBe(0);
    const probe = [
      "import importlib.util, inspect, sys",
      "spec = importlib.util.spec_from_file_location('sdk', sys.argv[1])",
      "sdk = importlib.util.module_from_spec(spec)",
      "sys.modules['sdk'] = sdk",
      "spec.loader.exec_module(sdk)",
      "client = sdk.NativeClient('https://native.example')",
      "assert type(client.users).__name__ == 'UsersResource'",
      "assert callable(client.raw.getUser)",
      "assert inspect.signature(type(client.users).get).parameters['user_id'].kind is inspect.Parameter.POSITIONAL_OR_KEYWORD",
      "create_params = inspect.signature(type(client.users).create).parameters",
      "assert create_params['email'].kind is inspect.Parameter.KEYWORD_ONLY",
      "assert create_params['display_name'].kind is inspect.Parameter.KEYWORD_ONLY",
      "assert create_params['display_name'].default is sdk.NOT_GIVEN",
      "assert 'extra_body' not in create_params",
      "async_client = sdk.AsyncNativeClient('https://native.example')",
      "assert type(async_client.users).__name__ == 'AsyncUsersResource' and callable(async_client.raw.getUser)",
      "model = next(value for name, value in vars(sdk).items() if name.endswith('ResponseModel') and isinstance(value, type) and 'display_name' in getattr(value, 'model_fields', {}))",
      "value = model.model_validate({'id': 'u_1', 'display-name': 'Ada', 'new_field': 7})",
      "assert value.display_name == 'Ada' and value.model_extra == {'new_field': 7}",
      "assert value.future is None and 'future' not in value.model_fields_set",
      "assert 'future' not in value.model_dump(by_alias=True, exclude_unset=True)",
      "present = model.model_validate({'id': 'u_1', 'display-name': 'Ada', 'future': 'kept', 'future-value': 'aliased', 'future-ref': {'kept': True}}, strict=True)",
      "assert present.future.upper() == 'KEPT' and present.future_value.upper() == 'ALIASED' and present.future_ref == {'kept': True}",
      "for strict in (False, True):",
      "    try:",
      "        model.model_validate({'id': 'u_1', 'display-name': 'Ada', 'future': None}, strict=strict)",
      "    except Exception:",
      "        pass",
      "    else:",
      "        raise AssertionError('optional non-null field accepted explicit null')",
      "    try:",
      "        model.model_validate({'id': 'u_1', 'display-name': 'Ada', 'future-value': None}, strict=strict)",
      "    except Exception:",
      "        pass",
      "    else:",
      "        raise AssertionError('aliased optional non-null field accepted explicit null')",
      "    try:",
      "        model.model_validate({'id': 'u_1', 'display-name': 'Ada', 'future-ref': None}, strict=strict)",
      "    except Exception:",
      "        pass",
      "    else:",
      "        raise AssertionError('unresolved-ref optional non-null field accepted explicit null')",
      "    nullable = model.model_validate({'id': 'u_1', 'display-name': 'Ada', 'maybe': None}, strict=strict)",
      "    assert nullable.maybe is None and 'maybe' in nullable.model_fields_set",
      "try:",
      "    model.model_validate({'id': 7, 'display-name': 'Ada'}, strict=True)",
      "except Exception:",
      "    pass",
      "else:",
      "    raise AssertionError('strict validation accepted an integer id')",
    ].join("\n");
    const executed = spawnSyncPython(["-c", probe, file], { encoding: "utf8", env: PY_ENV });
    expect(executed.status, String(executed.stderr || executed.stdout)).toBe(0);
  });

  it("keeps semantic and raw Python calls equal on live HTTP", () => {
    const ir = parseOpenApi("native.json", SPEC);
    const dir = mkdtempSync(join(tmpdir(), "lockstep-native-py-http-"));
    const file = join(dir, "sdk.py");
    writeFileSync(file, pySdkSource(generateSurfaces(ir, { sanitizeIds: true }).files) ?? "");
    const probe = [
      "import importlib.util, json, sys, threading",
      "from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer",
      "spec = importlib.util.spec_from_file_location('sdk', sys.argv[1])",
      "sdk = importlib.util.module_from_spec(spec)",
      "sys.modules['sdk'] = sdk",
      "spec.loader.exec_module(sdk)",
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
      "    client = sdk.NativeClient(f'http://127.0.0.1:{server.server_port}')",
      "    semantic = client.users.get('u_1')",
      "    raw = client.raw.getUser('u_1')",
      "    assert semantic == raw",
      "    validating = sdk.NativeClient(f'http://127.0.0.1:{server.server_port}', validate=True)",
      "    validated = validating.users.get('u_1')",
      "    assert validated.model_dump(by_alias=True, exclude_unset=True) == raw",
      "finally:",
      "    server.shutdown()",
    ].join("\n");
    const executed = spawnSyncPython(["-c", probe, file], { encoding: "utf8", env: PY_ENV });
    expect(executed.status, String(executed.stderr || executed.stdout)).toBe(0);
  });

  it("keeps the exported plan immutable and collision-stable", () => {
    const ir = parseOpenApi("collisions", readFileSync(resolve("test/fixtures/collision-widgets.yaml"), "utf8"));
    const plan = buildSurfacePlan(ir);
    const names = plan.operations.map((row) => `${row.semantic.ts.resource}.${row.semantic.ts.method}`);

    expect(Object.isFrozen(plan)).toBe(true);
    expect(Object.isFrozen(plan.operations)).toBe(true);
    expect(new Set(names).size).toBe(names.length);
  });

  it("imports a schema-rich generated Python kit with resolved annotations", () => {
    const ir = parseOpenApi("harbor", readFileSync(resolve("examples/harbor/openapi.yaml"), "utf8"));
    const dir = mkdtempSync(join(tmpdir(), "lockstep-native-harbor-"));
    writeGenerated(dir, generateSurfaces(ir, { sanitizeIds: true }).files);
    const imported = spawnSyncPython(pythonImportArgs(join(dir, "sdk.py")), { encoding: "utf8", env: PY_ENV });
    expect(imported.status, String(imported.stderr || imported.stdout)).toBe(0);
  });
});
