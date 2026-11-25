import { describe, expect, it } from "vitest";
import { parseOpenApi } from "./helpers/compat.js";

/** Sardis `GET /api/v2/ledger/entries`: offset and limit params beside a 200 body
 *  declared as a bare `type: object`. FastAPI writes this for every `-> dict`
 *  handler. There is nowhere in that shape for rows, so a pager that reads the
 *  envelope as one row sees the same page forever. */
function spec(success: Record<string, unknown>): string {
  return JSON.stringify({
    openapi: "3.1.0",
    info: { title: "Ledger", version: "1.0.0" },
    servers: [{ url: "https://ledger.example" }],
    paths: {
      "/entries": {
        get: {
          operationId: "listEntries",
          parameters: [
            { in: "query", name: "limit", schema: { type: "integer", default: 50 } },
            { in: "query", name: "offset", schema: { type: "integer", default: 0 } },
          ],
          responses: {
            "200": { description: "ok", content: { "application/json": { schema: success } } },
          },
        },
      },
    },
  });
}

function listEntries(success: Record<string, unknown>) {
  const ir = parseOpenApi("spec.json", spec(success));
  const op = ir.resources.flatMap((resource) => resource.operations).find((candidate) => candidate.id === "listEntries");
  if (!op) throw new Error("listEntries missing");
  return op;
}

describe("opaque page", () => {
  it("an offset param beside a bare object declares no pager", () => {
    const op = listEntries({ type: "object" });
    expect(op.kind).toBe("list");
    expect(op.pagination).toBeUndefined();
    expect(op.queryParams.map((param) => param.name)).toEqual(["limit", "offset"]);
  });

  it("an object with no properties and only additionalProperties is opaque too", () => {
    const op = listEntries({ type: "object", additionalProperties: true });
    expect(op.pagination).toBeUndefined();
  });

  it("rows under a declared array key keep the pager", () => {
    const op = listEntries({
      type: "object",
      properties: {
        entries: { type: "array", items: { type: "object", properties: { tx_id: { type: "string" } } } },
        total: { type: "integer" },
      },
    });
    expect(op.pagination?.style).toBe("offset");
    expect(op.pagination?.itemsPath).toBe("$.entries");
  });

  it("a bare array page keeps the pager", () => {
    const op = listEntries({ type: "array", items: { type: "object", properties: { tx_id: { type: "string" } } } });
    expect(op.pagination?.style).toBe("offset");
    expect(op.pagination?.itemsPath).toBe("$");
  });
});
