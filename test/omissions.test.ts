import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parse as parseYaml } from "yaml";
import { formatInspect } from "../src/adapter.js";
import { operationsOf } from "../src/ir.js";
import { DIAGNOSTIC_CODE_TABLE as UNMODELED, formatOmissionRows as formatDegraded, omissionSeverity } from "../src/graph/diagnostics.js";
import { scanUnmodeled } from "../src/graph/legacy-loss.js";
import { parseOpenApi } from "./helpers/compat.js";

const fixture = (name: string): string => readFileSync(new URL(`./fixtures/parse-fidelity/${name}`, import.meta.url), "utf8");

describe("no silent drops", () => {
  it("yields exactly one typed omission for each unmodeled construct", () => {
    const rows = ["unmodeled.yaml", "unmodeled-swagger2.yaml"].flatMap((name) => scanUnmodeled(parseYaml(fixture(name))));
    const counts = Object.fromEntries(Object.keys(UNMODELED).map((construct) => [construct, 0]));
    for (const row of rows) counts[row.construct ?? "?"] = (counts[row.construct ?? "?"] ?? 0) + 1;

    expect(counts).toEqual(Object.fromEntries(Object.keys(UNMODELED).map((construct) => [construct, 1])));
    for (const row of rows) {
      expect(row.pointer, row.construct).toMatch(/^#\//);
      expect(row.reason.length, row.construct).toBeGreaterThan(10);
      // An optional transport header is info; the fixture's Accept is required, so every row has the table's severity.
      expect(omissionSeverity(row)).toBe(UNMODELED[row.construct as keyof typeof UNMODELED].severity);
    }
  });

  it("points at the construct, not at the schema that holds it", () => {
    const rows = scanUnmodeled(parseYaml(fixture("unmodeled.yaml")));
    const pointerOf = (construct: string) => rows.find((row) => row.construct === construct)?.pointer;
    expect(pointerOf("schema.prefixItems")).toBe("#/components/schemas/Tuple/prefixItems");
    expect(pointerOf("operation.servers")).toBe("#/paths/~1things/post/servers");
    expect(pointerOf("media.encoding")).toBe("#/paths/~1things/post/requestBody/content/multipart~1form-data/encoding");
    expect(rows.find((row) => row.construct === "operation.servers")).toMatchObject({ path: "/things", method: "post" });
  });

  it("reports a shared schema once however many operations use it", () => {
    const doc = {
      openapi: "3.1.0",
      info: { title: "Shared", version: "1" },
      components: { schemas: { Pair: { type: "array", prefixItems: [{ type: "string" }, { type: "string" }] } } },
      paths: Object.fromEntries(["/a", "/b", "/c"].map((path) => [path, {
        get: { responses: { "200": { description: "ok", content: { "application/json": { schema: { $ref: "#/components/schemas/Pair" } } } } } },
      }])),
    };
    expect(scanUnmodeled(doc).filter((row) => row.construct === "schema.prefixItems")).toHaveLength(1);
  });

  it("counts an aggregated construct instead of writing a row per occurrence", () => {
    const properties = Object.fromEntries(["a", "b", "c"].map((name) => [name, { type: "string", maxLength: 4, pattern: "^x" }]));
    const rows = scanUnmodeled({ openapi: "3.0.3", info: { title: "C", version: "1" }, paths: {}, components: { schemas: { Thing: { type: "object", properties } } } });
    expect(rows).toMatchObject([{ construct: "schema.constraints", severity: "info", count: 6, pointer: "#/components/schemas/Thing/properties/a/pattern" }]);
    expect(rows[0]?.reason).toContain("maxLength, pattern");
  });

  it("does not mistake a property named like a keyword for the keyword", () => {
    const rows = scanUnmodeled({
      openapi: "3.1.0",
      info: { title: "Names", version: "1" },
      paths: {},
      components: { schemas: { Rule: { type: "object", properties: { not: { type: "string" }, if: { type: "string" }, prefixItems: { type: "string" }, pattern: { type: "string" } } } } },
    });
    expect(rows).toEqual([]);
  });

  it("puts the scan into the IR and into inspect, and keeps operation rows separate", () => {
    const ir = parseOpenApi("unmodeled.yaml", fixture("unmodeled.yaml"));
    expect(ir.omitted).toBeUndefined();
    expect(operationsOf(ir).map((op) => op.id).sort()).toEqual(["createThing", "listEvents", "listLines"]);
    const swagger2 = parseOpenApi("unmodeled-swagger2.yaml", fixture("unmodeled-swagger2.yaml"));
    expect(new Set([...(ir.degraded ?? []), ...(swagger2.degraded ?? [])].map((row) => row.construct))).toEqual(new Set(Object.keys(UNMODELED)));
    expect(ir.degraded?.every((row) => omissionSeverity(row) !== "operation")).toBe(true);

    const text = formatInspect(ir);
    expect(text).toContain("constructs kept with reduced fidelity");
    expect(text).toContain("- [degraded] schema.prefixItems x1: tuple positions are not modeled");
    expect(text).toContain("#/components/schemas/Tuple/prefixItems");
    expect(text).toContain("- [info] schema.constraints x1");
  });

  it("prints nothing when nothing was reduced", () => {
    expect(formatDegraded(undefined)).toEqual([]);
    const ir = parseOpenApi("clean.json", JSON.stringify({
      openapi: "3.0.3",
      info: { title: "Clean", version: "1" },
      paths: { "/ping": { get: { operationId: "ping", responses: { "200": { description: "ok" } } } } },
    }));
    expect(ir.degraded).toBeUndefined();
    expect(formatInspect(ir)).not.toContain("reduced fidelity");
  });

  it("writes the same list for the same document", () => {
    const first = parseOpenApi("unmodeled.yaml", fixture("unmodeled.yaml")).degraded;
    const second = parseOpenApi("unmodeled.yaml", fixture("unmodeled.yaml")).degraded;
    expect(second).toEqual(first);
    const severities = (first ?? []).map(omissionSeverity);
    expect(severities).toEqual([...severities].sort((a, b) => (a === b ? 0 : a === "degraded" ? -1 : 1)));
  });
});
