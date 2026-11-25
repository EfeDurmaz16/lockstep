// Owner hints through lowerApi (design-pr3 G3.3, 6.2 G3): the hint fixtures cut from Cloudflare (Fern),
// Polar (Speakeasy) and OpenAI (Stainless) lowered whole, so hints reach grouping.hints, pagination and
// TypeDecl.hints of the graph, and `readOwnerHints: false` turns vendor hints off.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { lowerApi } from "../src/graph/lower.js";
import type { ApiGraph, OperationNode, TypeId } from "../src/graph/types.js";
import { isRecord } from "../src/source/json.js";
import { loadApi } from "../src/source/load.js";

const CLOUDFLARE = "test/fixtures/hints/cloudflare-slice.json";
const POLAR = "test/fixtures/hints/polar-slice.json";
const OPENAI = "test/fixtures/hints/openai-slice.json";

function lowered(file: string, readOwnerHints?: boolean): { graph: ApiGraph; raw: (node: OperationNode) => Record<string, unknown> } {
  const doc = loadApi(file, { text: readFileSync(file, "utf8") });
  const graph = lowerApi(doc, readOwnerHints === undefined ? {} : { readOwnerHints });
  return { graph, raw: (node) => doc.get(node.pointer) as Record<string, unknown> };
}

describe("owner hints in the lowered graph", () => {
  it("Polar: every declared pagination is the owner's, with the declared total-pages terminal", () => {
    const { graph, raw } = lowered(POLAR);
    const declared = [...graph.operations.values()].filter((node) => raw(node)["x-speakeasy-pagination"] !== undefined);
    expect(declared.length).toBe(4);
    for (const node of declared) {
      expect(node.pagination?.source, node.key).toBe("owner-hint");
      expect(node.pagination?.confidence).toBe("high");
      expect(node.pagination?.value.scheme).toMatchObject({ kind: "page", in: { name: "page" }, terminal: { totalPagesPath: ["pagination", "max_page"] } });
      expect(node.pagination?.value.itemsPath).toEqual(["items"]);
      expect(node.pagination?.value.limit?.name).toBe("limit");
    }
    // Group and method come from x-speakeasy-group and x-speakeasy-name-override, as written.
    for (const node of graph.operations.values()) {
      const op = raw(node);
      if (typeof op["x-speakeasy-group"] === "string") expect(node.grouping.hints?.group?.value).toEqual((op["x-speakeasy-group"] as string).split("."));
      if (typeof op["x-speakeasy-name-override"] === "string") expect(node.grouping.hints?.method?.value).toBe(op["x-speakeasy-name-override"]);
      expect(node.grouping.hints?.vendor).toBe("speakeasy");
    }
  });

  it("Cloudflare: Fern group and method on every operation that declares them, and both Fern paginations", () => {
    const { graph, raw } = lowered(CLOUDFLARE);
    let named = 0;
    for (const node of graph.operations.values()) {
      const op = raw(node);
      if (typeof op["x-fern-sdk-group-name"] === "string") {
        named += 1;
        expect(node.grouping.hints?.group?.value, node.key).toEqual((op["x-fern-sdk-group-name"] as string).split("."));
        expect(node.grouping.hints?.method?.value).toBe(op["x-fern-sdk-method-name"]);
        expect(node.grouping.hints?.group?.source).toBe("owner-hint");
        expect(node.grouping.hints?.vendor).toBe("fern");
      }
      if (isRecord(op["x-fern-pagination"])) {
        expect(node.pagination?.source, node.key).toBe("owner-hint");
        expect(node.pagination?.value.scheme).toMatchObject({ kind: "cursor", nextPath: ["result_info", "next_page_token"] });
      }
    }
    expect(named).toBeGreaterThanOrEqual(6);
    expect([...graph.operations.values()].filter((node) => node.pagination?.source === "owner-hint")).toHaveLength(2);
    // A schema's owner type name reaches the decl.
    expect(graph.types.get("c:stream_liveInput" as TypeId)?.hints?.name).toMatchObject({ value: "LiveInputId", source: "owner-hint" });
  });

  it("OpenAI: x-stainless-* keys mark the vendor, and a key the reader does not know is an info row", () => {
    const { graph, raw } = lowered(OPENAI);
    const stainless = [...graph.operations.values()].filter((node) => Object.keys(raw(node)).some((key) => key.startsWith("x-stainless-")));
    for (const node of stainless) expect(node.grouping.hints?.vendor).toBe("stainless");
    for (const row of graph.diagnostics.filter((entry) => entry.code === "hint.stainless")) {
      expect(row.severity).toBe("info");
      expect(graph.operations.has(row.operation!)).toBe(true);
    }
  });

  it("readOwnerHints false reads only x-lockstep-name: no vendor group, method, pagination or type name", () => {
    for (const file of [CLOUDFLARE, POLAR, OPENAI]) {
      const { graph } = lowered(file, false);
      for (const node of graph.operations.values()) {
        expect(node.grouping.hints?.group).toBeUndefined();
        expect(node.grouping.hints?.method).toBeUndefined();
        expect(node.grouping.hints?.vendor).toBeUndefined();
        expect(node.pagination?.source).not.toBe("owner-hint");
      }
      for (const decl of graph.types.values()) expect(decl.hints).toBeUndefined();
    }
  });
});
