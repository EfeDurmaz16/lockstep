import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { parseOpenApi } from "../src/parse.js";
import { runLocalCheck } from "../src/check.js";
import { clientClassName, generateSurfaces } from "../src/generate.js";
import { writeGenerated } from "../src/write.js";
import { startReferenceServer } from "../src/serve.js";

describe("local check", () => {
  it("generates surfaces and matches HTTP on Harbor's reference server", async () => {
    const ir = parseOpenApi("harbor", readFileSync(resolve("examples/harbor/openapi.yaml"), "utf8"));
    const report = await runLocalCheck(ir, 12);
    expect(report.ok).toBe(true);
    expect(report.findings).toBe(0);
  });

  it("generates surfaces and matches HTTP on the Polar slice reference server", async () => {
    const ir = parseOpenApi("polar-slice", readFileSync(resolve("test/fixtures/polar-slice.yaml"), "utf8"));
    const sdk = generateSurfaces(ir).files["sdk.ts"] ?? "";
    expect(sdk).toContain("class ApiError");
    expect(sdk).toContain("this.customers =");
    const report = await runLocalCheck(ir, 20);
    expect(report.ok).toBe(true);
    expect(report.scenarios).toBeGreaterThan(0);
    expect(report.findings).toBe(0);
  });

  it("passes check on the lockstep init stub spec", async () => {
    const ir = parseOpenApi("customer", readFileSync(resolve("examples/customer/openapi.yaml"), "utf8"));
    const report = await runLocalCheck(ir, 8);
    expect(report.ok).toBe(true);
    expect(report.findings).toBe(0);
  });

  it("walks Harbor listAll across pages", async () => {
    const ir = parseOpenApi("harbor", readFileSync(resolve("examples/harbor/openapi.yaml"), "utf8"));
    const dir = mkdtempSync(join(tmpdir(), "lockstep-listall-"));
    writeGenerated(dir, generateSurfaces(ir).files);
    const source = readFileSync(join(dir, "sdk.ts"), "utf8");
    const js = ts.transpileModule(source, {
      compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
      fileName: "sdk.ts",
    }).outputText;
    const out = join(dir, ".sdk.js");
    writeFileSync(out, js);
    const server = await startReferenceServer(ir);
    try {
      const mod = await import(pathToFileURL(out).href);
      const Client = mod[clientClassName(ir)];
      const client = new Client({ baseUrl: server.url, token: server.token });
      const rows: unknown[] = [];
      for await (const row of client.orders.listAll({ limit: 2 })) rows.push(row);
      expect(rows.length).toBe(5);
    } finally {
      await server.close();
    }
  });
});

describe("audit html", () => {
  it("renders a finding that has no expected or observed body", async () => {
    const { renderHtml } = await import("../src/audit.js");
    const html = renderHtml({
      name: "Cold",
      company: "Cold",
      mode: "live",
      findings: [{ id: "F1", severity: "high", title: "client never executed", cause: "import failed", expected: undefined, observed: undefined, impact: undefined, scenario: "s", operation: "op" }],
      runs: [{ scenario: "s", report: { ok: false, mismatches: [{ cause: "boom" }] } }],
    } as never);
    expect(html).toContain("client never executed");
  });
});
