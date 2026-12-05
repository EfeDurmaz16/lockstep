// G6-09: mcp.ts wrote its code-mode catalog pretty-printed, one key per line, so Cloudflare's mcp.ts was 71,926
// lines. The catalog is one entry per line, and it still parses back to the same entries.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { generateSurfaces, parseOpenApi } from "./helpers/compat.js";

describe("the mcp.ts catalog", () => {
  it("is one line per operation and parses back whole", () => {
    const ir = parseOpenApi("harbor", readFileSync(resolve("examples/harbor/openapi.yaml"), "utf8"));
    const mcp = generateSurfaces(ir).files["mcp.ts"] ?? "";
    const match = /export const catalog = (\[[\s\S]*?\]) as const;/.exec(mcp);
    expect(match).not.toBeNull();
    const catalog = JSON.parse(match![1]!) as Array<{ operationId: string }>;
    expect(catalog.length).toBeGreaterThan(5);
    expect(match![1]!.split("\n").length).toBe(catalog.length + 2);
  });
});
