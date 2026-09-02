import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { clientClassName, generateSurfaces } from "../src/generate.js";
import { parseOpenApi } from "../src/parse.js";
import { captureValue, executeScenario, getPath, parseScenarioDoc, substitute } from "../src/scenario.js";
import { startReferenceServer } from "../src/serve.js";
import { writeGenerated } from "../src/write.js";

describe("scenario language", () => {
  it("parses yaml and substitutes captures", () => {
    const doc = parseScenarioDoc(`
scenarios:
  - name: get-after-create
    steps:
      - operation: createCustomer
        body: { email: a@example.com, name: Ada }
        capture: { customer_id: $.id }
      - operation: getCustomer
        args: { id: $customer_id }
`);
    expect(doc.scenarios[0]?.steps).toHaveLength(2);
    const bindings = { customer_id: "cus_1" };
    expect(substitute({ id: "$customer_id" }, bindings)).toEqual({ id: "cus_1" });
    expect(getPath({ id: "cus_9", email: "a@example.com" }, "$.id")).toBe("cus_9");
  });

  it("parses expect.status on a missing-id step", () => {
    const doc = parseScenarioDoc(`
scenarios:
  - name: missing
    steps:
      - operation: getCustomer
        args: { id: cus_missing }
        expect: { status: 404 }
`);
    expect(doc.scenarios[0]?.steps[0]?.expect?.status).toBe(404);
  });

  it("refuses stable ids that are not unique nonempty strings", () => {
    expect(() => parseScenarioDoc("scenarios:\n  - id: 1\n    name: numeric\n    steps: []\n"))
      .toThrow(/id must be a nonempty string/);
    expect(() => parseScenarioDoc(
      "scenarios:\n  - name: repeat\n    steps:\n      - id: same\n        operation: getCustomer\n      - id: same\n        operation: getCustomer\n",
    )).toThrow(/duplicate step id same/);
  });

  it("reads a list item field when the capture path assumed a bare array", () => {
    expect(captureValue({ results: [{ title: "Home" }] }, "$.0.title")).toBe("Home");
    expect(captureValue({ results: [{ title: "Home" }] }, "$.0.id")).toBeUndefined();
    expect(captureValue({ data: [{ id: "p1" }] }, "$.0.id")).toBe("p1");
  });

  it("captures either form of an expandable id", () => {
    expect(captureValue({ id: { attribute_id: "attr_1" } }, "$.id.attribute_id")).toBe("attr_1");
    expect(captureValue({ id: "attr_1" }, "$.id.attribute_id")).toBe("attr_1");
    expect(captureValue({ user: "alice" }, "$.user.id")).toBeUndefined();
  });

  it("replays each lifecycle client from the same reference state", async () => {
    const ir = parseOpenApi("harbor", readFileSync(resolve("examples/harbor/openapi.yaml"), "utf8"));
    const dir = mkdtempSync(join(tmpdir(), "lockstep-lifecycle-"));
    writeGenerated(dir, generateSurfaces(ir, { sanitizeIds: true }).files);
    const server = await startReferenceServer(ir);
    try {
      const run = await executeScenario(
        ir,
        {
          name: "lifecycle",
          steps: [
            {
              name: "create",
              operation: "createCustomer",
              body: { email: "created@example.com", name: "Created" },
              capture: { customer_id: "$.id" },
            },
            { name: "get created", operation: "getCustomer", args: { id: "$customer_id" } },
            {
              name: "update",
              operation: "updateCustomer",
              args: { id: "$customer_id" },
              body: { name: "Updated" },
            },
            { name: "get updated", operation: "getCustomer", args: { id: "$customer_id" } },
          ],
        },
        { baseUrl: server.url, token: server.token, reset: server.reset },
        [
          {
            id: "generated-ts",
            label: "generated TypeScript",
            language: "ts",
            path: join(dir, "sdk.ts"),
            className: clientClassName(ir),
            kind: "generated",
          },
        ],
      );
      expect(run.report.ok, run.report.mismatches.map((row) => row.cause).join("; ")).toBe(true);
    } finally {
      await server.close();
    }
  }, 20_000);

  it("runs a route-form reference through generated Python for a unique operation id", async () => {
    const ir = parseOpenApi(
      "route-form-python",
      `openapi: 3.0.3
info: { title: Route Form Python, version: "1" }
paths:
  /items/{item_id}:
    get:
      operationId: getItem
      parameters:
        - { in: path, name: item_id, required: true, schema: { type: string } }
      responses:
        "200":
          description: found
          content:
            application/json:
              schema:
                type: object
                required: [id]
                properties: { id: { type: string } }
`,
    );
    const dir = mkdtempSync(join(tmpdir(), "lockstep-route-ref-"));
    writeGenerated(dir, generateSurfaces(ir, { sanitizeIds: true }).files);
    const server = await startReferenceServer(ir);
    try {
      const run = await executeScenario(
        ir,
        {
          name: "route ref",
          steps: [{
            name: "get item",
            operation: "GET /items/{item_id}",
            args: { item_id: "item_1" },
          }],
        },
        { baseUrl: server.url, token: server.token, reset: server.reset },
        [{
          id: "generated-py",
          label: "generated Python",
          language: "py",
          path: join(dir, "sdk.py"),
          className: clientClassName(ir),
          kind: "generated",
        }],
      );
      expect(run.report.ok, run.report.mismatches.map((row) => row.cause).join("; ")).toBe(true);
    } finally {
      await server.close();
    }
  }, 20_000);
});
