// The generated kit's semantic surface (the method a caller writes: client.purchases.create) as
// engine subjects: each call is sent by the kit's own TypeScript, Python sync and Python async SDK
// over a real socket to a recording server, and judged by judgeCall against the spec. The naming
// overlay of the project file renames the orders resource to purchases across every artifact.
// Toolchain test: the Python subjects need uv.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readCliSpec } from "../src/cli-kit/emit.js";
import { readMcpCatalog } from "./helpers/kit-source.js";
import type { KitSubjectId } from "../src/subjects/types.js";
import { readSurfaceManifest } from "../src/surface/manifest.js";
import { header } from "../src/wirekit/exchange.js";
import type { Script } from "../src/wirekit/script.js";
import { editKit, kitFilesEnding } from "./helpers/engine-check.js";
import { openKitCalls, type KitCalls } from "./support/kit-calls.js";

const SPEC = JSON.stringify({
  openapi: "3.0.3",
  info: { title: "Semantic Orders", version: "1.0.0" },
  servers: [{ url: "https://orders.example" }],
  paths: {
    "/orders": {
      get: {
        operationId: "listOrders",
        parameters: [{ name: "cursor", in: "query", schema: { type: "string" } }],
        responses: {
          "200": {
            description: "orders",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  required: ["items"],
                  properties: {
                    items: { type: "array", items: { type: "object", required: ["id"], properties: { id: { type: "string" } } } },
                    next_cursor: { type: "string", nullable: true },
                  },
                },
              },
            },
          },
        },
      },
    },
    "/orders/{order_id}": {
      post: {
        operationId: "createOrder",
        parameters: [
          { name: "order_id", in: "path", required: true, schema: { type: "string" } },
          { name: "include_details", in: "query", schema: { type: "boolean" } },
          { name: "X-Trace", in: "header", schema: { type: "string" } },
          { name: "session_id", in: "cookie", schema: { type: "string" } },
        ],
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                additionalProperties: true,
                required: ["display-name"],
                properties: {
                  "display-name": { type: "string" },
                  note: { type: "string", nullable: true },
                },
              },
            },
          },
        },
        responses: {
          "200": {
            description: "order",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  required: ["id", "display-name"],
                  properties: {
                    id: { type: "string" },
                    "display-name": { type: "string" },
                    note: { type: "string", nullable: true },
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

const NULLABLE_SPEC = JSON.stringify({
  openapi: "3.0.3",
  info: { title: "Nullable Body", version: "1.0.0" },
  paths: {
    "/nullable": {
      post: {
        operationId: "sendNullable",
        requestBody: {
          content: {
            "application/json": {
              schema: {
                type: "object",
                nullable: true,
                properties: { label: { type: "string" } },
              },
            },
          },
        },
        responses: {
          "200": {
            description: "ok",
            content: { "application/json": { schema: { type: "object", required: ["ok"], properties: { ok: { type: "boolean" } } } } },
          },
        },
      },
    },
  },
});

const PROJECT = ["naming:", "  resources:", "    orders: purchases", ""].join("\n");
const SDKS: readonly KitSubjectId[] = ["ts", "python", "python-async"];
const PYTHONS: readonly KitSubjectId[] = ["python", "python-async"];
const CREATE = "POST /orders/{order_id}";
const LIST = "GET /orders";

// `future` is a field the open body schema does not declare. The Python host cannot pass it (it binds
// body fields to keywords, and the SDK takes extra fields as extra_body), so Python is sent the declared fields.
const createInput = (orderId = "o_1", id: KitSubjectId = "ts") => ({
  path: { order_id: orderId },
  query: { include_details: true },
  headers: { "X-Trace": "trace-1" },
  // A space and a bang: every surface must serialize the cookie the same way.
  cookies: { session_id: "session 1!" },
  body: id === "ts" ? { "display-name": "Ada", note: null, future: 7 } : { "display-name": "Ada", note: null },
});

const created = (orderId: string, payload: unknown): Script => ({
  steps: [{ match: { method: "POST", path: `/orders/${orderId}` }, respond: [{ status: 200, body: { json: payload } }] }],
});

const twoPages: Script = {
  steps: [
    { match: { method: "GET", path: "/orders", query: { cursor: "^next$" } }, respond: [{ status: 200, body: { json: { items: [{ id: "o_2" }], next_cursor: null } } }] },
    { match: { method: "GET", path: "/orders" }, respond: [{ status: 200, body: { json: { items: [{ id: "o_1" }], next_cursor: "next" } } }] },
  ],
};

const bodyText = (request: { bodyBase64: string }): string => Buffer.from(request.bodyBase64, "base64").toString("utf8");

describe("generated semantic conformance", () => {
  let kit: KitCalls;
  beforeAll(async () => {
    kit = await openKitCalls(SPEC, { ids: SDKS, project: PROJECT, specName: "semantic-orders.json" });
  }, 400_000);
  afterAll(async () => {
    await kit?.close();
  });

  it("keeps an omitted body distinct from explicit empty object and JSON null", async () => {
    const nullable = await openKitCalls(NULLABLE_SPEC, { ids: SDKS, specName: "nullable-body.json" });
    try {
      const ok: Script = { steps: [{ match: { method: "POST", path: "/nullable" }, respond: [{ status: 200, body: { json: { ok: true } } }] }] };
      const sent: Record<string, string[]> = {};
      for (const id of SDKS) {
        // The Python host binds a body of fields to keywords (src/wirekit/hosts/python.ts build_kwargs):
        // an empty object binds no keyword and a JSON null is refused, so only TypeScript is handed them.
        for (const body of id === "ts" ? [undefined, {}, null] : [undefined]) {
          const input = { path: {}, query: {}, headers: {}, cookies: {}, ...(body === undefined ? {} : { body }) };
          const run = await nullable.call(id, { operationKey: "POST /nullable", input, script: ok });
          expect(run.records, `${id} ${JSON.stringify(body)} ${JSON.stringify(run.outcome)}`).toHaveLength(1);
          expect(run.findings, `${id} ${JSON.stringify(body)}`).toEqual([]);
          (sent[id] ??= []).push(bodyText(run.records[0]!.exchange.request));
        }
      }
      expect(sent).toEqual({ ts: ["", "{}", "null"], python: [""], "python-async": [""] });
    } finally {
      await nullable.close();
    }
  }, 400_000);

  it("preserves omitted optional response fields while retaining explicit null", async () => {
    for (const id of PYTHONS) {
      const omitted = await kit.call(id, { operationKey: CREATE, input: createInput("o_omitted", id), script: created("o_omitted", { id: "o_omitted", "display-name": "Ada" }) });
      const explicit = await kit.call(id, { operationKey: CREATE, input: createInput("o_null", id), script: created("o_null", { id: "o_null", "display-name": "Ada", note: null }) });
      expect(omitted.findings, id).toEqual([]);
      expect(explicit.findings, id).toEqual([]);
      expect(omitted.outcome, id).toEqual({ kind: "value", value: { id: "o_omitted", "display-name": "Ada" } });
      expect(explicit.outcome, id).toEqual({ kind: "value", value: { id: "o_null", "display-name": "Ada", note: null } });
    }
  }, 120_000);

  it("uses the overlay plan across artifacts and semantic TS, Python sync, Python async, and pagers", async () => {
    for (const id of SDKS) {
      const run = await kit.call(id, { operationKey: CREATE, input: createInput("o_1", id), script: created("o_1", { id: "o_1", "display-name": "Ada" }) });
      expect(run.findings, id).toEqual([]);
      expect(run.judged?.proven, id).toBe(true);
      expect(run.records, id).toHaveLength(1);
      const request = run.records[0]!.exchange.request;
      expect(`${request.path}?${request.query}`, id).toBe("/orders/o_1?include_details=true");
      expect(JSON.parse(bodyText(request)), id).toEqual(createInput("o_1", id).body);
      expect(header(request, "x-trace"), id).toBe("trace-1");
      expect(header(request, "cookie"), id).toBe("session_id=session%201!");

      const walk = await kit.call(id, { operationKey: LIST, input: { path: {}, query: {}, headers: {}, cookies: {} }, mode: "iterate", script: twoPages });
      expect(walk.findings, id).toEqual([]);
      expect(walk.records.map((record) => record.exchange.request.query), id).toEqual(["", "cursor=next"]);
      expect(walk.outcome?.kind === "value" ? walk.outcome.items : undefined, id).toEqual([{ id: "o_1" }, { id: "o_2" }]);
    }

    const row = readSurfaceManifest(kit.kitDir).manifest.operations.find((operation) => operation.operationId === "listOrders")!;
    expect(row.ts?.path[0]).toBe("purchases");
    expect(row.python?.path[0]).toBe("purchases");
    const file = (name: string) => readFileSync(join(kit.kitDir, name), "utf8");
    expect(file("README.md")).toContain("client.purchases.list");
    expect(file("README.md")).not.toContain("client.orders.list");
    expect(readCliSpec(file("cli.ts"))?.resources[0]?.name).toBe("purchases");
    expect(readMcpCatalog(file("mcp.ts")).find((entry) => entry.operationId === "listOrders")?.resource).toBe("purchases");
    expect(file("mcp.ts")).toContain("client.purchases.list");
  }, 120_000);

  it("reds deliberately broken semantic methods on every SDK", async () => {
    // The kit's built TypeScript (dist) and its Python package both return a made-up order from createOrder. The
    // native kit names each operation by a descriptor constant whose key is the route; the call still goes out.
    const descriptor = (text: string): string | undefined => new RegExp(`(_OP_[A-Z0-9_]+)(?:: OperationDescriptor)? = \\{\\s*"id": "[^"]+",\\s*"key": "${CREATE.replace(/[{}]/g, "\\$&")}"`).exec(text)?.[1];
    const broken = await openKitCalls(SPEC, {
      ids: SDKS,
      project: PROJECT,
      specName: "semantic-orders.json",
      edit: (dir) => {
        const ts = kitFilesEnding(dir, ".mjs").filter((name) => name.startsWith("dist/sdk/resources/") && descriptor(readFileSync(join(dir, name), "utf8")));
        expect(ts.length).toBeGreaterThan(0);
        for (const name of ts) {
          editKit(dir, name, (text) => {
            const id = descriptor(text)!;
            return text.replace(new RegExp(`(this\\.#client\\.call\\(${id}, [^\\n]*\\))`), '$1.then(() => ({ id: "broken", "display-name": "broken" }))');
          });
        }
        const py = kitFilesEnding(dir, ".py").filter((name) => name.startsWith("src/") && descriptor(readFileSync(join(dir, name), "utf8")));
        expect(py.length).toBeGreaterThan(0);
        for (const name of py) {
          editKit(dir, name, (text) => {
            const id = descriptor(text)!;
            // Sync and async: the call is made, and the method returns the made-up order instead of its result.
            return text.replace(new RegExp(`^( +)return (await )?self\\._client\\.call\\(\\n(\\s+${id},[\\s\\S]*?\\n\\1\\))\\n`, "gm"), '$1_sent = $2self._client.call(\n$3\n$1return {"id": "broken", "display-name": "broken"}\n');
          });
        }
      },
    });
    try {
      for (const id of SDKS) {
        const run = await broken.call(id, { operationKey: CREATE, input: createInput("o_1", id), script: created("o_1", { id: "o_1", "display-name": "Ada" }) });
        expect(run.records, id).toHaveLength(1);
        const subject = id === "ts" ? "sdk:typescript" : "sdk:python";
        expect(run.findings, id).toEqual(expect.arrayContaining([`LS-DEC-VALUE-CHANGED ${subject}`]));
      }
    } finally {
      await broken.close();
    }
  }, 400_000);
});
