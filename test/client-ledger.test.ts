// The capability ledger (design-pr3 4.15): what each target keeps, degrades or omits, and the rows
// `generate --strict` fails on. Graphs are written by hand or come from graphFromLegacyIr; no HTTP.
import { describe, expect, it } from "vitest";
import type { ApiGraph, OperationNode, ParamDecl } from "../src/graph/types.js";
import { buildLedger, strictFailures, type LedgerRow } from "../src/client/ledger.js";
import { planClient, type ClientConfig } from "../src/client/plan.js";
import { PROFILES, TARGETS } from "../src/client/targets/registry.js";
import { literalGraph } from "./support/graph-literal.js";
import { legacyGraph } from "./fixtures/graph-infra/graphs.js";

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
  it("omits an octet-stream request body on every target without bytes, and keeps the method", () => {
    const graph = graphWith("post", "/uploads", (node) => ({
      ...node,
      body: {
        required: true,
        media: [{ mediaType: "application/octet-stream", kind: "bytes", type: { scalar: { kind: "binary" }, nullable: false, origin: "#/paths/~1uploads/post/requestBody" }, pointer: "#/paths/~1uploads/post/requestBody/content/application~1octet-stream" }],
        chosen: 0,
      },
    }));
    const model = planClient(graph, BASE);
    const body = rowsFor(model.ledger, "body.encoding");
    for (const target of TARGETS) {
      const status = PROFILES[target].capabilities.bodies.has("bytes") ? "kept" : "omitted";
      expect(body[target]).toBe(status);
    }
    // No registry target sends bytes today, so every target lists it for --strict.
    expect(strictFailures(model.ledger).filter((row) => row.construct === "body.encoding").map((row) => row.target)).toEqual([...TARGETS]);
    // The method is still emitted (the call is refused at run time), so the symbol stays planned.
    expect(model.operations.get("POST /uploads" as never)!.names.ts).toBeDefined();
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
