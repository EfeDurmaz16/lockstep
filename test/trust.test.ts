import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { parseOpenApi } from "../src/parse.js";
import { startReferenceServer } from "../src/serve.js";
import { runTrust, writeTrustFolder } from "../src/trust.js";
import { formatHelp } from "../src/help.js";

describe("lockstep trust", () => {
  it("writes a Polar slice folder against a real HTTP server", async () => {
    const ir = parseOpenApi("polar-slice", readFileSync(resolve("test/fixtures/polar-slice.yaml"), "utf8"));
    const server = await startReferenceServer(ir);
    const out = mkdtempSync(join(tmpdir(), "lockstep-trust-polar-"));
    try {
      const report = await runTrust(ir, { baseUrl: server.url, token: server.token, limit: 4 });
      writeTrustFolder(out, report, server.token);
      expect(report.probed.length).toBeGreaterThan(0);
      expect(report.probed.every((row) => row.ok)).toBe(true);
      expect(report.findings).toEqual([]);
      expect(report.surfaceLag.some((lag) => lag.package.includes("polar"))).toBe(true);
      expect(readFileSync(join(out, "VERDICT.md"), "utf8")).toContain("Published client coverage lags the spec");
      expect(readFileSync(join(out, "surface-lag.md"), "utf8")).toMatch(/covers \d+ of \d+/);
      expect(readFileSync(join(out, "README.md"), "utf8")).toContain("integrator");
      expect(readFileSync(join(out, "report.html"), "utf8")).toContain("INTEGRATOR TRUST");
      expect(readFileSync(join(out, "report.json"), "utf8")).not.toContain(server.token);
    } finally {
      await server.close();
    }
  });

  it("writes a PokeAPI folder from live GET", async () => {
    const ir = parseOpenApi("pokeapi", readFileSync(resolve("test/fixtures/pokeapi-slice.yaml"), "utf8"));
    const out = mkdtempSync(join(tmpdir(), "lockstep-trust-poke-"));
    const report = await runTrust(ir, { baseUrl: ir.baseUrl, limit: 2 });
    writeTrustFolder(out, report);
    expect(report.probed.length).toBe(2);
    expect(report.probed.every((row) => row.ok && row.status === 200)).toBe(true);
    expect(report.findings.filter((item) => item.severity !== "informational")).toEqual([]);
    expect(readFileSync(join(out, "VERDICT.md"), "utf8")).toContain("Required fields held");
    expect(readFileSync(join(out, "spec-wire.md"), "utf8")).toContain("Spec vs wire");
  });

  it("shows trust in default help", () => {
    expect(formatHelp()).toContain("trust [openapi]");
    expect(formatHelp("trust")).toContain("GET only");
  });
});
