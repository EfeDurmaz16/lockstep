import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { parseOpenApi } from "../src/parse.js";
import { startReferenceServer } from "../src/serve.js";
import { runTrust, trustVerdict, writeTrustFolder } from "../src/trust.js";
import { formatHelp } from "../src/help.js";
import { defaultRegistryPath } from "../src/adapt.js";
import { liveHostReachable, warnOfflineSkip } from "./helpers/live-host.js";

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

  it("writes a PokeAPI folder from live GET", async ({ skip }) => {
    if (!(await liveHostReachable("pokeapi.co"))) {
      warnOfflineSkip("pokeapi.co", "paginate walk; trust live GET");
      skip();
    }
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
    expect(formatHelp()).toContain("--registry");
    expect(formatHelp("trust")).toContain("GET only");
    expect(formatHelp("trust")).toContain("--registry");
  });

  it("uses --registry for surface lag instead of the default adapter registry", async () => {
    const ir = parseOpenApi("c10-scratch", readFileSync(resolve("test/fixtures/c10-scratch.yaml"), "utf8"));
    const server = await startReferenceServer(ir);
    const dir = mkdtempSync(join(tmpdir(), "lockstep-trust-registry-"));
    const registry = join(dir, "registry.json");
    writeFileSync(
      registry,
      `${JSON.stringify({
        version: 1,
        updated: "2026-08-23",
        packages: {
          "@tmp/scratch-sdk": {
            package: "@tmp/scratch-sdk",
            language: "ts",
            mappings: [
              {
                operationId: "listWidgets",
                method: "GET",
                path: "/c10/widgets",
                target: "widgets.list",
                confidence: "high",
                pathParams: [],
              },
            ],
          },
        },
      })}\n`,
    );
    try {
      expect(registry).not.toBe(defaultRegistryPath());
      const withRegistry = await runTrust(ir, { baseUrl: server.url, token: server.token, registry });
      expect(withRegistry.surfaceLag.map((lag) => lag.package)).toContain("@tmp/scratch-sdk");
      const house = await runTrust(ir, { baseUrl: server.url, token: server.token });
      expect(house.surfaceLag.map((lag) => lag.package)).not.toContain("@tmp/scratch-sdk");
    } finally {
      await server.close();
    }
  });

  it("probes GET routes whose operation ids collide", async () => {
    const ir = parseOpenApi(
      "duplicate-get-ids",
      `openapi: 3.0.3
info: { title: Duplicate Get Ids, version: "1" }
paths:
  /alpha:
    get:
      operationId: get
      responses:
        "200":
          description: alpha
          content:
            application/json:
              schema: { type: object }
  /beta:
    get:
      operationId: get
      responses:
        "200":
          description: beta
          content:
            application/json:
              schema: { type: object }
`,
    );
    const server = await startReferenceServer(ir);
    try {
      const report = await runTrust(ir, { baseUrl: server.url, limit: 2 });
      expect(report.probed).toHaveLength(2);
      expect(report.probed.map((row) => row.path)).toEqual(["/alpha", "/beta"]);
      expect(report.probed.every((row) => row.ok)).toBe(true);
    } finally {
      await server.close();
    }
  });

  it("labels a 402 failed GET as payment required, not auth or missing", () => {
    const payment = trustVerdict({
      findings: [],
      surfaceLag: [],
      probed: [{ operationId: "getQuote", method: "GET", path: "/quote/{symbol}", status: 402, ok: false }],
    });
    expect(payment).not.toMatch(/auth or missing/i);
    expect(payment).toMatch(/402|payment/i);
    const auth = trustVerdict({
      findings: [],
      surfaceLag: [],
      probed: [{ operationId: "listWidgets", method: "GET", path: "/c10/widgets", status: 401, ok: false }],
    });
    expect(auth).toMatch(/auth/i);
  });
});
