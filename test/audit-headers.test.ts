import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { loadAuditConfig, writeAuditFolder } from "../src/audit.js";
import { defaultRegistryPath, loadRegistry, matchingRegistryPackages, surfaceLag } from "../src/adapt.js";
import { parseOpenApi } from "../src/parse.js";

describe("audit headers", () => {
  it("reads api.headers from lockstep.yaml", () => {
    const dir = mkdtempSync(join(tmpdir(), "lockstep-headers-"));
    writeFileSync(join(dir, "openapi.yaml"), "openapi: 3.0.3\ninfo: { title: T, version: '1' }\npaths: {}\n");
    writeFileSync(
      join(dir, "lockstep.yaml"),
      [
        "name: T",
        "mode: live",
        "api:",
        "  spec: ./openapi.yaml",
        "  baseUrl: https://example.test",
        "  headers:",
        '    Api-Version-Date: "2026-07-20"',
        "",
      ].join("\n"),
    );
    const config = loadAuditConfig(join(dir, "lockstep.yaml"));
    expect(config.headers).toEqual({ "Api-Version-Date": "2026-07-20" });
  });
});

describe("audit surface lag", () => {
  it("writes published-client coverage into the audit folder", () => {
    const spec = readFileSync(resolve("test/fixtures/polar-slice.yaml"), "utf8");
    const ir = parseOpenApi("polar-slice", spec);
    const entry = matchingRegistryPackages(ir, loadRegistry(defaultRegistryPath()))[0];
    if (!entry) throw new Error("polar registry missing");
    const lag = surfaceLag(ir, entry.mappings, entry.package, entry.language);
    const out = mkdtempSync(join(tmpdir(), "lockstep-lag-"));
    writeAuditFolder(
      out,
      {
        name: "Polar Slice",
        mode: "static",
        date: "2026-08-21",
        ir,
        operations: ir.source.operationCount,
        resources: ir.resources.length,
        auth: ir.auth,
        generated: false,
        tsCompile: true,
        pyCompile: true,
        packages: [],
        runs: [],
        findings: [],
        surfaceLag: [lag],
      },
      spec,
      {},
      { name: "Polar Slice", mode: "static", spec: resolve("test/fixtures/polar-slice.yaml") },
    );
    const text = readFileSync(join(out, "surface-lag.md"), "utf8");
    expect(text).toMatch(/published client covers \d+ of \d+ operations/);
    expect(text).toContain("GET /v1/health");
    expect(readFileSync(join(out, "EXECUTIVE.md"), "utf8")).toContain("published client covers");
  });
});
