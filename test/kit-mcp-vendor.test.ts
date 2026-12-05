import { describe, expect, it } from "vitest";
import { vendorMcpServer, VENDOR_MAX_BYTES } from "../src/surfaces/mcp/vendor.js";

describe("vendored MCP server package", () => {
  it("is the import closure of the pinned package, under budget, with its licenses", () => {
    const vendored = vendorMcpServer();
    expect(vendored.packages.map((entry) => `${entry.name}@${entry.version}`)).toEqual(["@modelcontextprotocol/core@2.4.0", "@modelcontextprotocol/server@2.4.0", "zod@4.6.7"]);
    expect(vendored.runtimeBytes).toBeLessThanOrEqual(VENDOR_MAX_BYTES);
    const paths = Object.keys(vendored.files);
    for (const entry of vendored.packages) expect(paths.some((path) => path.startsWith(`${entry.name}/`) && /\/LICENSE[^/]*$/i.test(path)), entry.name).toBe(true);
    // zod's locales are reached only through `export * as`: the closure must follow re-exports, not just imports.
    expect(paths.some((path) => path.startsWith("zod/") && path.includes("/locales/"))).toBe(true);
  });
});
