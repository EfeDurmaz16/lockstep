import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { parseOpenApi, generateSurfaces } from "./helpers/compat.js";

/** Every operation descriptor of the native TypeScript kit: the one row the vendored runtime sends a request from. */
function descriptors(files: Record<string, string>): Array<{ key: string; method: string; fields: Array<{ wire: string; in: string }>; body?: unknown }> {
  const out = [];
  for (const [path, text] of Object.entries(files)) {
    if (!/^sdk\/resources\/.+\.ts$/.test(path)) continue;
    for (const match of text.matchAll(/^const _OP_\w+ = (\{.*\}) as const satisfies OperationDescriptor;$/gm)) out.push(JSON.parse(match[1]!));
  }
  return out;
}

describe("Harbor generator", () => {
  it("does not send query parameters as a GET body", () => {
    const spec = readFileSync(resolve("examples/harbor/openapi.yaml"), "utf8");
    const ir = parseOpenApi("harbor", spec);
    const rows = descriptors(generateSurfaces(ir).files);
    // The list request names its query, and no GET request carries a body.
    const list = rows.find((row) => row.key === "GET /v1/orders");
    expect(list?.fields.filter((field) => field.in === "query").map((field) => field.wire)).toEqual(["cursor", "limit", "status", "sort"]);
    const gets = rows.filter((row) => row.method === "get");
    expect(gets.length).toBeGreaterThan(1);
    expect(gets.filter((row) => row.body !== undefined).map((row) => row.key)).toEqual([]);
  });
});
