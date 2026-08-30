import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { strictTypeErrors } from "../src/check.js";
import { buildSurfacePlan, generateSurfaces } from "../src/generate.js";
import { parseOpenApi } from "../src/parse.js";
import { spawnSyncPython } from "../src/python-floor.js";
import { writeGenerated } from "../src/write.js";

const PY_ENV = { ...process.env, UV_CACHE_DIR: "/tmp/lockstep-uv-cache" };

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
    "/orders-items/{timeout}": {
      get: {
        operationId: "getOrdersItems",
        parameters: [{ name: "timeout", in: "path", required: true, schema: { type: "string" } }],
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
  },
});

function everyPublicObjectFrozen(value: unknown): boolean {
  if (typeof value !== "object" || value === null) return true;
  if (!Object.isFrozen(value)) return false;
  return Object.values(value).every(everyPublicObjectFrozen);
}

describe("adversarial native SDK surfaces", () => {
  it("allocates one collision-free type namespace and reserves transport parameters", () => {
    const ir = parseOpenApi("adversarial", ADVERSARIAL_SPEC);
    const files = generateSurfaces(ir, { sanitizeIds: true }).files;
    const dir = mkdtempSync(join(tmpdir(), "lockstep-native-adversarial-"));
    writeGenerated(dir, files);

    expect(strictTypeErrors(dir, ["sdk.ts"])).toEqual([]);
    expect(files["sdk.ts"]).toMatch(/opts_2: string/);
    expect(files["sdk.ts"]).toContain("opts?: RequestOptions");
    expect(files["sdk.py"]).toMatch(/def get\(self, timeout_2: str, \*/);
    expect(files["sdk.py"]).toMatch(/timeout: Optional\[float\] = None/);

    const plan = buildSurfacePlan(ir);
    const orders = plan.operations.find((row) => row.operationId === "getOrdersItems")!;
    const asyncOrders = plan.operations.find((row) => row.operationId === "listAsyncOrdersItems")!;
    expect(orders.semantic.ts.resourceClass).not.toBe("OrdersItemsResource");
    expect(orders.semantic.py.resourceClass).not.toBe("OrdersItemsResource");
    expect(new Set([
      orders.semantic.py.resourceClass,
      orders.semantic.py.asyncResourceClass,
      asyncOrders.semantic.py.resourceClass,
      asyncOrders.semantic.py.asyncResourceClass,
    ]).size).toBe(4);
  });

  it("round-trips Pydantic collision fields, preserves nullable responses, and keeps open bodies whole", () => {
    const ir = parseOpenApi("adversarial", ADVERSARIAL_SPEC);
    const file = join(mkdtempSync(join(tmpdir(), "lockstep-native-adversarial-py-")), "sdk.py");
    writeFileSync(file, generateSurfaces(ir, { sanitizeIds: true }).files["sdk.py"] ?? "");
    const createMethod = buildSurfacePlan(ir).operations.find((row) => row.operationId === "createFile")!.semantic.py.method;
    const probe = [
      "import importlib.util, inspect, sys",
      "spec = importlib.util.spec_from_file_location('sdk', sys.argv[1])",
      "sdk = importlib.util.module_from_spec(spec)",
      "sys.modules['sdk'] = sdk",
      "spec.loader.exec_module(sdk)",
      "model = next(value for name, value in vars(sdk).items() if name.endswith('ResponseModel') and isinstance(value, type) and any(field.alias == 'model_config' for field in getattr(value, 'model_fields', {}).values()))",
      "payload = {'model_config': 'cfg', 'model_dump': 'dump', 'model_validate': 'validate', 'dict': 'dict', 'update_forward_refs': 'refs', 'items': [1, 2]}",
      "value = model.model_validate(payload)",
      "assert callable(value.model_dump) and callable(model.model_validate)",
      "assert value.model_dump(by_alias=True) == payload",
      "assert value['model_config'] == 'cfg' and value.items == [1, 2]",
      "client = sdk.AdversarialClient('https://example.test')",
      "assert type(client.orders_items).__name__ != 'OrdersItemsResource'",
      "assert hasattr(client.raw, 'getOrdersItems')",
      "client.raw.getOrdersItems = lambda *args, **kwargs: None",
      "assert client.orders_items.get('wire-timeout') is None",
      "captured = {}",
      "def create_file(*args, **kwargs):",
      "    captured['body'] = args[1]",
      "    return {}",
      "client.raw.createFile = create_file",
      `getattr(client.files, ${JSON.stringify(createMethod)})('wire-opts', body={'known': 'yes', 'extra': 7})`,
      "assert captured['body'] == {'known': 'yes', 'extra': 7}",
      `create_params = inspect.signature(getattr(type(client.files), ${JSON.stringify(createMethod)})).parameters`,
      "assert 'body' in create_params and 'known' not in create_params",
    ].join("\n");
    const result = spawnSyncPython(["-c", probe, file], { encoding: "utf8", env: PY_ENV });
    expect(result.status, String(result.stderr || result.stdout)).toBe(0);
  });

  it("uses true Python snake_case while keeping raw IDs and explicit plan identity", () => {
    const ir = parseOpenApi("adversarial", ADVERSARIAL_SPEC);
    const plain = buildSurfacePlan(ir, true);
    const renamed = buildSurfacePlan(ir, true, { resources: { ordersItems: "RenamedOrdersItems" } });
    const bulk = plain.operations.find((row) => row.operationId === "bulkSendOrdersItems")!;
    const renamedBulk = renamed.operations.find((row) => row.operationId === "bulkSendOrdersItems")!;

    expect(bulk.semantic.ts.resource).toBe("ordersItems");
    expect(bulk.semantic.py.resource).toBe("orders_items");
    expect(bulk.semantic.py.method).toBe("bulk_send");
    expect(bulk.raw.py).toBe("bulkSendOrdersItems");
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
