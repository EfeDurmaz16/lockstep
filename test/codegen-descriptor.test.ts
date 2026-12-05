import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { clientConfigOf, planClient } from "../src/client/plan.js";
import { descriptorJson, descriptorsOf, type OperationDescriptorData } from "../src/emit/descriptor.js";
import { openApi } from "../src/graph/lower.js";
import { SourceFile, type LanguageWriter } from "../src/codegen/file.js";
import { sym } from "../src/codegen/sym.js";
import { goWriterFor } from "../src/codegen/writers/go.js";
import { pyWriter } from "../src/codegen/writers/py.js";
import { tsWriter } from "../src/codegen/writers/ts.js";
import type { SdkTarget } from "../src/emit/contract.js";
import { readDescriptorConstants } from "../src/emit/descriptor-read.js";
import { canonicalJson } from "../src/corpus-registry.js";

/**
 * Design-pr6 5.8 and decision 0.6: one descriptor value, three renderings that add nothing. Each rendering is read
 * back with the small literal readers of src/emit/descriptor-read.ts (written independently of the writers; the
 * G6-17 kit check uses the same readers) and must equal descriptorJson.
 */

const GO = goWriterFor({ root: "go", modulePath: "example.com/kit" });
const WRITERS: { writer: LanguageWriter; target: SdkTarget; type: ReturnType<typeof sym>; module: string; pkg?: string }[] = [
  { writer: tsWriter, target: "ts", type: sym("sdk/core/descriptor", "OperationDescriptor", "type"), module: "sdk/resources/r" },
  { writer: pyWriter, target: "python", type: sym("pkg/_runtime/_descriptor", "OperationDescriptor", "type"), module: "pkg/resources/r" },
  { writer: GO, target: "go", type: sym("go/internal/runtime/descriptor", "Operation", "type"), module: "go/r", pkg: "kit" },
];

function roundTrip(data: OperationDescriptorData): void {
  for (const entry of WRITERS) {
    const file = new SourceFile({ path: "x", module: entry.module, writer: entry.writer, ...(entry.pkg ? { pkg: entry.pkg } : {}) });
    const name = entry.target === "go" ? "opOrdersList" : "_OP_ORDERS_LIST";
    file.add(entry.writer.descriptor(name, data, entry.type));
    const text = file.render();
    const read = readDescriptorConstants(entry.target, text);
    expect(read.map((item) => item.name), `${entry.writer.language}\n${text}`).toEqual([name]);
    expect(canonicalJson(read[0]!.value), `${entry.writer.language}\n${text}`).toBe(descriptorJson(data));
  }
}

const BASE = { id: "orders.list", key: "GET /v1/orders", method: "get", path: "/v1/orders", fields: [], response: { kind: "json" }, retry: "safe" } as const;
const SYNTHETIC: OperationDescriptorData[] = [
  { ...BASE },
  { ...BASE, fields: [{ wire: "id", in: "path" }, { wire: "tags", in: "query", style: "pipeDelimited", explode: false }, { wire: "x-trace", in: "header", explode: true }, { wire: "c", in: "cookie" }] },
  { ...BASE, method: "post", body: { encoding: "multipart", contentType: "multipart/form-data", files: ["file", "thumb"] }, response: { kind: "jsonOrSse", flag: { in: "body", name: "stream" } }, retry: "with-key", idempotency: { header: "Idempotency-Key", mint: true } },
  { ...BASE, body: { encoding: "bytes", contentType: "application/octet-stream" }, response: { kind: "bytes" }, accept: "application/vnd.x+json", auth: "none", deprecated: true },
  { ...BASE, page: { step: { kind: "cursor", param: { in: "query", name: "cursor" }, next: ["meta", "next"], done: ["meta", "done"] }, items: ["data"], limit: { in: "query", name: "limit" } } },
  { ...BASE, page: { step: { kind: "afterId", param: { in: "body", name: "after" }, id: ["id"], hasMore: ["has_more"] }, items: ["data", 0, "rows"] } },
  { ...BASE, page: { step: { kind: "page", param: { in: "query", name: "page" }, start: 1, current: ["page"], totalPages: ["pages"] }, items: ["items"] } },
  { ...BASE, page: { step: { kind: "page", param: { in: "query", name: "page" }, start: 0 }, items: ["items"] } },
  { ...BASE, page: { step: { kind: "offset", param: { in: "query", name: "offset" }, total: ["total"] }, items: [] } },
  { ...BASE, page: { step: { kind: "linkHeader" }, items: [] } },
  { ...BASE, page: { step: { kind: "nextUrl", next: ["links", "next"] }, items: ["results"] } },
  { ...BASE, auth: [["bearer"], ["apiKey", "secret"]], dispatch: { query: { "api-version": "2" }, headers: { "X-V": "1", A: "b" } }, errorStatuses: [404, "4XX", "default"], deprecated: "Use \"search\" instead.\nTab\there \u0001 é 日本", renamedFrom: ["orders.find", "orders.all"] },
  { ...BASE, method: "post", path: "/graphql", body: { encoding: "json", contentType: "application/json" }, graphql: { document: "query issue($id: String!) {\n  issue(id: $id) { id title }\n}", field: "issue" } },
];

describe("descriptor literals read back to descriptorJson in all three writers", () => {
  test("synthetic descriptors cover every field and every page kind", () => {
    for (const data of SYNTHETIC) roundTrip(data);
  });

  const SPECS = ["examples/harbor/openapi.yaml", "examples/widget/openapi.yaml", "test/fixtures/polar-slice.yaml", "test/fixtures/pagination-union.yaml", "test/fixtures/envelope-create.yaml", "test/fixtures/sse.yaml"];
  for (const rel of SPECS) {
    test(`every descriptor of ${rel}`, () => {
      const spec = join(import.meta.dirname, "..", rel);
      const graph = openApi(spec, { text: readFileSync(spec, "utf8") }).graph;
      const model = planClient(graph, clientConfigOf(undefined));
      let count = 0;
      for (const target of ["ts", "python", "go"] as const) {
        for (const data of descriptorsOf(model, graph, target).values()) {
          roundTrip(data);
          count += 1;
        }
      }
      expect(count).toBeGreaterThan(0);
    });
  }
});
