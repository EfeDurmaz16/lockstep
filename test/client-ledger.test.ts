// The capability ledger (design-pr3 4.15): what each target keeps, degrades or omits, and the rows
// `generate --strict` fails on. Graphs are written by hand, come from graphFromLegacyIr, or are lowered by
// openApi from a fixture or from spec text held here; no HTTP.
import { describe, expect, it } from "vitest";
import type { ApiGraph, OperationNode, ParamDecl } from "../src/graph/types.js";
import { buildLedger, strictFailures, type LedgerRow } from "../src/client/ledger.js";
import { planClient, type ClientConfig } from "../src/client/plan.js";
import { PROFILES, TARGETS } from "../src/client/targets/registry.js";
import { literalGraph } from "./support/graph-literal.js";
import { legacyGraph } from "./fixtures/graph-infra/graphs.js";
import { openApi } from "../src/graph/lower.js";
import { componentTypeId } from "../src/graph/schema.js";

const BASE: ClientConfig = { identity: {}, mcpMode: "code" };

/** A literal graph whose one operation is changed by `edit`. */
function graphWith(method: "post" | "get", path: string, edit: (node: OperationNode) => OperationNode): ApiGraph {
  const graph = literalGraph({ title: "Ledger API", operations: [{ method, path, operationId: "op" }] });
  const [key, node] = [...graph.operations.entries()][0]!;
  return { ...graph, operations: new Map([[key, edit(node)]]) };
}

function rowsFor(ledger: readonly LedgerRow[], construct: LedgerRow["construct"]): Record<string, string> {
  return Object.fromEntries(ledger.filter((row) => row.construct === construct).map((row) => [row.target, row.status]));
}

describe("buildLedger", () => {
  it("sends an octet-stream request body from the SDKs; the CLI, MCP and docs emit no method for it and say why", () => {
    const graph = graphWith("post", "/uploads", (node) => ({
      ...node,
      body: {
        required: true,
        media: [{ mediaType: "application/octet-stream", kind: "bytes", type: { scalar: { kind: "binary" }, nullable: false, origin: "#/paths/~1uploads/post/requestBody" }, pointer: "#/paths/~1uploads/post/requestBody/content/application~1octet-stream" }],
        chosen: 0,
      },
    }));
    const model = planClient(graph, BASE);
    const sdks = ["ts", "python", "go"] as const;
    const legacy = ["cli", "mcp", "docs"] as const;
    const body = rowsFor(model.ledger, "body.encoding");
    for (const target of sdks) expect(body[target], target).toBe("kept");
    const operation = rowsFor(model.ledger, "operation");
    for (const target of legacy) expect(operation[target], target).toBe("omitted");
    const why = model.ledger.find((row) => row.construct === "operation" && row.target === "cli")?.why;
    expect(why).toContain("application/octet-stream");
    // The SDK methods are planned and emitted; the legacy surfaces hold no symbol, so nothing claims a command.
    const contract = model.operations.get("POST /uploads")!;
    for (const target of sdks) expect(contract.names[target], target).toBeDefined();
    for (const target of legacy) expect(contract.names[target], target).toBeUndefined();
    expect(contract.body).toMatchObject({ encoding: "bytes", required: true });
    expect(strictFailures(model.ledger).filter((row) => row.subject === "POST /uploads").map((row) => row.target).sort()).toEqual([...legacy].sort());
  });

  it("degrades a deepObject query parameter on every target", () => {
    const param: ParamDecl = {
      in: "query",
      wire: "filter",
      type: { scalar: { kind: "unknown" }, nullable: false, origin: "#/paths/~1items/get/parameters/0/schema" },
      required: false,
      style: { style: "deepObject", explode: true },
      pointer: "#/paths/~1items/get/parameters/0",
    };
    const graph = graphWith("get", "/items", (node) => ({ ...node, params: [param] }));
    const ledger = buildLedger(graph, planClient(graph, BASE).operations.values(), PROFILES);
    const rows = ledger.filter((row) => row.construct === "param.style");
    expect(rows.map((row) => [row.target, row.status])).toEqual(TARGETS.map((target) => [target, "degraded"]));
    expect(rows[0]!.why).toContain("filter");
    expect(rows[0]!.pointer).toBe(param.pointer);
  });

  it("writes no param.style row for a parameter in its location's default style", () => {
    const param: ParamDecl = {
      in: "query",
      wire: "limit",
      type: { scalar: { kind: "integer", format: "int32" }, nullable: false, origin: "#" },
      required: false,
      style: { style: "form", explode: true },
      pointer: "#/paths/~1items/get/parameters/0",
    };
    const graph = graphWith("get", "/items", (node) => ({ ...node, params: [param] }));
    expect(planClient(graph, BASE).ledger.filter((row) => row.construct === "param.style")).toEqual([]);
  });

  it("keeps a JSON operation on every target", () => {
    const { graph } = legacyGraph("examples/harbor/openapi.yaml");
    const model = planClient(graph, BASE);
    const statuses = new Set(model.ledger.filter((row) => row.construct === "operation" || row.construct === "body.encoding").map((row) => row.status));
    expect([...statuses]).toEqual(["kept"]);
    expect(model.ledger.filter((row) => row.construct === "operation").length).toBe(model.operations.size * TARGETS.length);
  });
});

describe("strictFailures on the binary and stream trap", () => {
  const { graph } = legacyGraph("test/fixtures/traps-pr3/binary-sse.yaml");
  const model = planClient(graph, BASE);

  it("lists the omitted rows: the raw-bytes upload no target can call, grouped by target", () => {
    const failures = strictFailures(model.ledger);
    expect(failures.map((row) => `${row.target} ${row.construct} ${row.subject}`)).toEqual(TARGETS.map((target) => `${target} operation POST /files`));
    expect(failures.every((row) => row.status === "omitted" && /octet-stream/.test(row.why ?? ""))).toBe(true);
  });

  it("degrades what a target reads with less fidelity instead of failing it", () => {
    const text = rowsFor(model.ledger.filter((row) => row.subject === "GET /files/{file_id}/summary"), "response.kind");
    expect(text).toEqual({ ts: "kept", python: "kept", go: "degraded", cli: "kept", mcp: "kept", docs: "kept" });
    const stream = rowsFor(model.ledger.filter((row) => row.subject === "GET /events"), "stream");
    expect(stream).toEqual(Object.fromEntries(TARGETS.map((target) => [target, "kept"])));
    const bytes = rowsFor(model.ledger.filter((row) => row.subject === "GET /files/{file_id}/content"), "response.kind");
    expect(bytes).toEqual(Object.fromEntries(TARGETS.map((target) => [target, "kept"])));
  });

  it("is empty when nothing is omitted", () => {
    expect(strictFailures(planClient(legacyGraph("examples/harbor/openapi.yaml").graph, BASE).ledger)).toEqual([]);
  });
});

/** A spec held here, not under test/fixtures, so the v1 differential does not read it. */
const CARRIED = `openapi: 3.1.0
info: { title: Carried, version: "1" }
servers:
  - url: https://{region}.carried.test
    variables:
      region: { default: eu, enum: [eu, us] }
  - url: https://sandbox.carried.test
paths:
  /items:
    get:
      operationId: listItems
      parameters:
        - { name: q, in: query, schema: { type: string, minLength: 2, pattern: "^[a-z]+$" } }
        - { name: size, in: query, schema: { type: integer, maximum: 100 } }
      responses:
        "200":
          description: ok
          headers:
            X-Total: { schema: { type: integer } }
          content:
            application/json:
              schema: { type: array, items: { $ref: "#/components/schemas/Item" } }
        "206":
          description: partial
          content:
            application/json:
              schema: { type: array, items: { $ref: "#/components/schemas/Item" } }
    post:
      operationId: createItem
      requestBody:
        content:
          application/json:
            schema: { $ref: "#/components/schemas/Item" }
          application/x-www-form-urlencoded:
            schema: { $ref: "#/components/schemas/Item" }
      responses:
        "201":
          description: created
          content:
            application/json:
              schema: { $ref: "#/components/schemas/Item" }
components:
  schemas:
    Item:
      type: object
      properties:
        id: { type: string }
        level: { type: integer, enum: [1, 2, 3] }
        flag: { const: true }
    Level:
      type: integer
      enum: [1, 2, 3]
`;

describe("rows for what the graph carries and the legacy emitters drop", () => {
  const ROWS = (ledger: readonly LedgerRow[], construct: LedgerRow["construct"], subject: string): Record<string, string> =>
    rowsFor(ledger.filter((row) => row.subject === subject), construct);
  const typed = Object.fromEntries((["ts", "python", "go"] as const).map((target) => [target, "degraded"]));
  const calling = Object.fromEntries((["ts", "python", "go", "cli", "mcp"] as const).map((target) => [target, "degraded"]));

  it("types: readOnly, int64, open enums, tuples, map values and constraints (test/fixtures/graph/facts.yaml)", () => {
    const { graph } = openApi("test/fixtures/graph/facts.yaml");
    const ledger = planClient(graph, BASE).ledger;
    const thing = componentTypeId("Thing");
    expect(ROWS(ledger, "type.readWrite", thing)).toEqual(typed);
    expect(ROWS(ledger, "type.int64", thing)).toEqual({ ts: "degraded", python: "kept", go: "kept" });
    expect(ROWS(ledger, "type.constraint", thing)).toEqual(calling);
    expect(ledger.find((row) => row.construct === "type.constraint" && row.subject === thing)!.why).toBe("maxLength, minimum, requiredOneOf not checked or declared by the target; the API enforces them");
    const openEnum = ledger.filter((row) => row.construct === "type.openEnum");
    expect(new Set(openEnum.map((row) => row.subject)).size).toBe(1);
    expect(rowsFor(openEnum, "type.openEnum")).toEqual(typed);
    expect(rowsFor(ledger.filter((row) => row.construct === "type.tuple"), "type.tuple")).toEqual(typed);
    expect(rowsFor(ledger.filter((row) => row.construct === "type.mapValues"), "type.mapValues")).toEqual(typed);
    for (const row of ledger) expect(row.status === "omitted" && row.construct.startsWith("type.")).toBe(false);
  });

  it("operations: parameter constraints, other request media, other successes, response headers, and servers", () => {
    const { graph } = openApi("carried.yaml", { text: CARRIED });
    const ledger = planClient(graph, BASE).ledger;
    const params = ledger.filter((row) => row.construct === "type.constraint" && row.subject === "GET /items");
    expect(params.map((row) => [row.target, row.why])).toEqual([
      ...["ts", "python", "go", "cli", "mcp"].map((target) => [target, "query parameter q: minLength, pattern not checked or declared by the target; the API enforces them"]),
      ...["ts", "python", "go", "cli", "mcp"].map((target) => [target, "query parameter size: maximum not checked or declared by the target; the API enforces them"]),
    ]);
    expect(ROWS(ledger, "body.alternate", "POST /items")).toEqual(calling);
    expect(ledger.find((row) => row.construct === "body.alternate")!.why).toBe("only application/json is sent; application/x-www-form-urlencoded is not offered");
    expect(ROWS(ledger, "response.alternate", "GET /items")).toEqual(calling);
    expect(ledger.find((row) => row.construct === "response.alternate")!.why).toBe("only the 200 answer is typed; 206 is read as it");
    expect(ROWS(ledger, "response.headers", "GET /items")).toEqual(typed);
    expect(ledger.find((row) => row.construct === "response.headers")!.why).toContain("X-Total");
    expect(ROWS(ledger, "servers", "servers")).toEqual(Object.fromEntries(TARGETS.map((target) => [target, "degraded"])));
    expect(ledger.find((row) => row.construct === "servers")!.why).toBe("1 other server is not listed, server variables are not templated; their defaults are filled in; set the base URL to reach them");
    // A number enum loses its values, as a field and as a component; a boolean const becomes a boolean.
    expect(ledger.find((row) => row.construct === "type.constraint" && row.subject === componentTypeId("Level"))!.why).toBe("enum not checked or declared by the target; the API enforces them");
    expect(ledger.find((row) => row.construct === "type.constraint" && row.subject === componentTypeId("Item"))!.why).toBe("const not checked or declared by the target; the API enforces them");
    expect(strictFailures(ledger)).toEqual([]);
  });

  it("a GET request body is not sent: degraded when it has fields, no row when it is empty and closed", () => {
    const text = `openapi: 3.0.3
info: { title: Get Bodies, version: "1" }
paths:
  /search:
    get:
      operationId: search
      requestBody:
        content:
          application/json:
            schema: { type: object, properties: { q: { type: string } } }
      responses: { "200": { description: ok } }
  /empty:
    get:
      operationId: empty
      requestBody:
        content:
          application/x-www-form-urlencoded:
            schema: { type: object, properties: {}, additionalProperties: false }
      responses: { "200": { description: ok } }
`;
    const ledger = planClient(openApi("get-bodies.yaml", { text }).graph, BASE).ledger;
    expect(ROWS(ledger, "body.encoding", "GET /search")).toEqual(Object.fromEntries(TARGETS.map((target) => [target, "degraded"])));
    expect(ledger.find((row) => row.construct === "body.encoding" && row.subject === "GET /search")!.why).toBe("the optional GET request body is not sent");
    expect(ROWS(ledger, "body.encoding", "GET /empty")).toEqual({});
    expect(strictFailures(ledger)).toEqual([]);
  });

  it("writes none of them for a spec that declares none (Harbor)", () => {
    const ledger = planClient(openApi("examples/harbor/openapi.yaml").graph, BASE).ledger;
    const carried = new Set(["type.tuple", "type.mapValues", "type.openEnum", "body.alternate", "response.alternate", "servers"]);
    expect(ledger.filter((row) => carried.has(row.construct)).map((row) => `${row.construct} ${row.subject}`)).toEqual([]);
  });
});
