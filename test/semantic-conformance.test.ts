import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { generateSurfaces, parseOpenApi } from "./helpers/compat.js";
import { asyncClientClassName, clientClassName, surfacePlanFromFiles } from "../src/legacy-emit/plan.js";
import { compare, runHttp, runPython, runTs, type Step } from "../src/harness.js";
import { writeGenerated } from "../src/write.js";
import { pythonEntryInDir } from "../src/emit/python/layout.js";
import { readCliSpec } from "../src/cli-kit/emit.js";
import { readMcpCatalog } from "./helpers/kit-source.js";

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

const servers: Array<ReturnType<typeof createServer>> = [];

async function listen(handler: (request: IncomingMessage, response: ServerResponse) => void) {
  const server = createServer(handler);
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("missing test server address");
  return `http://127.0.0.1:${address.port}`;
}

afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => new Promise<void>((resolve) => server.close(() => resolve()))));
});

function kit() {
  const ir = parseOpenApi("semantic-orders.json", SPEC);
  const files = generateSurfaces(ir, { sanitizeIds: true, naming: { resources: { orders: "purchases" } } }).files;
  const dir = mkdtempSync(join(tmpdir(), "lockstep-semantic-conformance-"));
  writeGenerated(dir, files);
  return { ir, files, dir, plan: surfacePlanFromFiles(ir, files) };
}

const createStep: Step = {
  name: "create order",
  operationId: "createOrder",
  args: { order_id: "o_1" },
  body: { "display-name": "Ada", note: null, future: 7 },
  query: { include_details: true },
  headers: { "X-Trace": "trace-1" },
  // A space and a bang: every surface must serialize the cookie the same way.
  cookies: { session_id: "session 1!" },
};

describe("generated semantic conformance", () => {
  it("keeps an omitted body distinct from explicit empty object and JSON null", async () => {
    const nullableSpec = JSON.stringify({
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
    const ir = parseOpenApi("nullable-body.json", nullableSpec);
    const files = generateSurfaces(ir, { sanitizeIds: true }).files;
    const dir = mkdtempSync(join(tmpdir(), "lockstep-nullable-body-"));
    writeGenerated(dir, files);
    const bodies: string[] = [];
    const baseUrl = await listen((request, response) => {
      let text = "";
      request.setEncoding("utf8");
      request.on("data", (chunk) => { text += chunk; });
      request.on("end", () => {
        bodies.push(text);
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify({ ok: true }));
      });
    });
    const steps: Step[] = [
      { name: "omitted body", operationId: "sendNullable", args: {} },
      { name: "explicit empty object body", operationId: "sendNullable", args: {}, body: {} },
      { name: "explicit null body", operationId: "sendNullable", args: {}, body: null },
    ];
    const options = { baseUrl, target: "generated-semantic" as const, surfacePlan: surfacePlanFromFiles(ir, files) };
    const oracle = await runHttp(ir, steps, options);
    const py = await runPython(pythonEntryInDir(dir), clientClassName(ir), ir, steps, options);
    const pyAsync = await runPython(pythonEntryInDir(dir), asyncClientClassName(ir), ir, steps, options);

    expect(compare(oracle, [...py, ...pyAsync], ir.schemas).mismatches).toEqual([]);
    expect(bodies).toEqual([
      "", "{}", "null",
      "", "{}", "null",
      "", "{}", "null",
    ]);
  });

  it("preserves omitted optional response fields while retaining explicit null", async () => {
    const generated = kit();
    const baseUrl = await listen((request, response) => {
      request.resume();
      request.on("end", () => {
        const id = request.url?.includes("o_null") ? "o_null" : "o_omitted";
        const payload = id === "o_null"
          ? { id, "display-name": "Ada", note: null }
          : { id, "display-name": "Ada" };
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify(payload));
      });
    });
    const steps: Step[] = [
      { ...createStep, name: "omitted optional", args: { order_id: "o_omitted" } },
      { ...createStep, name: "explicit null", args: { order_id: "o_null" } },
    ];
    const options = { baseUrl, target: "generated-semantic" as const, surfacePlan: generated.plan };
    const oracle = await runHttp(generated.ir, steps, options);
    const py = await runPython(join(generated.dir, "sdk.py"), clientClassName(generated.ir), generated.ir, steps, options);
    const pyAsync = await runPython(join(generated.dir, "sdk.py"), asyncClientClassName(generated.ir), generated.ir, steps, options);

    expect([...py, ...pyAsync].every((row) => row.ok), JSON.stringify([...py, ...pyAsync], null, 2)).toBe(true);
    expect(compare(oracle, [...py, ...pyAsync], generated.ir.schemas).mismatches).toEqual([]);
    for (const observations of [py, pyAsync]) {
      expect(observations[0]?.value).toEqual({ id: "o_omitted", "display-name": "Ada" });
      expect(observations[1]?.value).toEqual({ id: "o_null", "display-name": "Ada", note: null });
    }
  });

  it("uses the overlay plan across artifacts and semantic TS, Python sync, Python async, and pagers", async () => {
    const generated = kit();
    const seen: Array<{ url: string; body: unknown; trace?: string; cookie?: string }> = [];
    const baseUrl = await listen((request, response) => {
      if (request.method === "GET") {
        const url = new URL(request.url ?? "/", "http://local");
        const cursor = url.searchParams.get("cursor");
        const payload = cursor
          ? { items: [{ id: "o_2" }], next_cursor: null }
          : { items: [{ id: "o_1" }], next_cursor: "next" };
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify(payload));
        return;
      }
      let text = "";
      request.setEncoding("utf8");
      request.on("data", (chunk) => { text += chunk; });
      request.on("end", () => {
        seen.push({
          url: request.url ?? "",
          body: JSON.parse(text),
          trace: request.headers["x-trace"] as string | undefined,
          cookie: request.headers.cookie,
        });
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify({ id: "o_1", "display-name": "Ada" }));
      });
    });
    const options = { baseUrl, target: "generated-semantic" as const, surfacePlan: generated.plan };
    const oracle = await runHttp(generated.ir, [createStep], options);
    const ts = await runTs(join(generated.dir, "sdk.ts"), clientClassName(generated.ir), generated.ir, [createStep], options);
    const py = await runPython(join(generated.dir, "sdk.py"), clientClassName(generated.ir), generated.ir, [createStep], options);
    const pyAsync = await runPython(join(generated.dir, "sdk.py"), asyncClientClassName(generated.ir), generated.ir, [createStep], options);

    expect(compare(oracle, [...ts, ...py, ...pyAsync], generated.ir.schemas).mismatches).toEqual([]);
    expect(seen).toHaveLength(4);
    for (const request of seen) {
      expect(request.url).toBe("/orders/o_1?include_details=true");
      expect(request.body).toEqual({ "display-name": "Ada", note: null, future: 7 });
      expect(request.trace).toBe("trace-1");
      expect(request.cookie).toBe("session_id=session%201!");
    }

    const listStep: Step = { name: "walk orders", operationId: "listOrders", args: {}, walkPages: 2 };
    const listOracle = await runHttp(generated.ir, [listStep], options);
    const listTs = await runTs(join(generated.dir, "sdk.ts"), clientClassName(generated.ir), generated.ir, [listStep], options);
    const listPy = await runPython(join(generated.dir, "sdk.py"), clientClassName(generated.ir), generated.ir, [listStep], options);
    const listPyAsync = await runPython(join(generated.dir, "sdk.py"), asyncClientClassName(generated.ir), generated.ir, [listStep], options);
    expect(compare(listOracle, [...listTs, ...listPy, ...listPyAsync], generated.ir.schemas).mismatches).toEqual([]);
    expect(listTs[0]?.walk?.ids).toEqual(["o_1", "o_2"]);
    expect(listPy[0]?.walk?.ids).toEqual(["o_1", "o_2"]);
    expect(listPyAsync[0]?.walk?.ids).toEqual(["o_1", "o_2"]);

    const manifest = generated.plan.operations.find((row) => row.operationId === "listOrders")!;
    expect(manifest.semantic.ts.resource).toBe("purchases");
    expect(generated.files["README.md"]).toContain("client.purchases.list");
    expect(generated.files["README.md"]).not.toContain("client.orders.list");
    expect(readCliSpec(generated.files["cli.ts"] ?? "")?.resources[0]?.name).toBe("purchases");
    expect(readMcpCatalog(generated.files["mcp.ts"] ?? "").find((entry) => entry.operationId === "listOrders")?.resource).toBe("purchases");
    expect(generated.files["mcp.ts"]).toContain("client.purchases.list");
  });

  it("reds deliberately broken semantic methods in TypeScript, Python sync and Python async", async () => {
    // design-pr6 6.8: the old file patched the single-file sdk.ts and sdk.py text and checked that client.raw still
    // matched HTTP. Native kits have no client.raw (b, removed: CHANGELOG), and a lie is planted on the kit's own
    // resource class at import time instead of in its text (b).
    const generated = kit();
    const baseUrl = await listen((request, response) => {
      request.resume();
      request.on("end", () => {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify({ id: "o_1", "display-name": "Ada" }));
      });
    });
    const binding = (JSON.parse(generated.files["surface-manifest.v2.json"] ?? "{}") as {
      operations: Array<{ operationId: string; ts: { path: string[] }; python: { path: string[] } }>;
    }).operations.find((row) => row.operationId === "createOrder")!;
    const className = clientClassName(generated.ir);
    const [tsResource, tsMethod] = binding.ts.path;
    const tsPath = join(generated.dir, "sdk-broken.ts");
    writeFileSync(tsPath, `export * from "./sdk.ts";
import { ${className} } from "./sdk.ts";
const resource = new ${className}({ baseUrl: "http://127.0.0.1:1" }).${tsResource};
(Object.getPrototypeOf(resource) as Record<string, unknown>)[${JSON.stringify(tsMethod)}] = () => Promise.resolve({ id: "broken", "display-name": "broken" });
`);
    const [pyResource, pyMethod] = binding.python.path;
    const plant = (client: string, body: string) => `from sdk import *  # noqa: F401,F403
import sdk as _sdk
${body}
_owner = type(getattr(_sdk.${client}(base_url="http://127.0.0.1:1"), ${JSON.stringify(pyResource)}))
setattr(_owner, ${JSON.stringify(pyMethod)}, _broken)
`;
    const syncPath = join(generated.dir, "sdk_broken_sync.py");
    writeFileSync(syncPath, plant(className, `def _broken(*args, **kwargs):
    return {"id": "broken", "display-name": "broken"}`));
    const asyncPath = join(generated.dir, "sdk_broken_async.py");
    writeFileSync(asyncPath, plant(asyncClientClassName(generated.ir), `async def _broken(*args, **kwargs):
    return {"id": "broken", "display-name": "broken"}`));

    const semantic = { baseUrl, target: "generated-semantic" as const, surfacePlan: generated.plan };
    const oracle = await runHttp(generated.ir, [createStep], semantic);
    const brokenTs = await runTs(tsPath, className, generated.ir, [createStep], semantic);
    const brokenPy = await runPython(syncPath, className, generated.ir, [createStep], semantic);
    const brokenPyAsync = await runPython(asyncPath, asyncClientClassName(generated.ir), generated.ir, [createStep], semantic);
    // Each client ran and returned the planted value; the comparison, not a crash, is what goes red.
    for (const row of [...brokenTs, ...brokenPy, ...brokenPyAsync]) expect(row, JSON.stringify(row.error)).toMatchObject({ ok: true, value: { id: "broken" } });
    const mismatches = compare(oracle, [...brokenTs, ...brokenPy, ...brokenPyAsync], generated.ir.schemas).mismatches;
    expect(mismatches.map((row) => row.surface).sort()).toEqual(["py", "py", "ts"]);
  });
});
