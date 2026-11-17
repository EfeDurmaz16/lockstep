import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { startHarborServer } from "../examples/harbor/server.js";
import { loadAuditConfig, runAudit } from "../src/audit.js";
import { parseOpenApi } from "../src/parse.js";
import { generateSurfaces } from "../src/generate.js";
import { renderAuditRegressionCi, type RegressionCandidatesBlocked } from "../src/regression.js";
import { spawnSyncPython } from "../src/python-floor.js";

function executedPythonVersion(): string {
  const probe = spawnSyncPython(["-c", "import platform; print(platform.python_version())"], { encoding: "utf8" });
  if (probe.status !== 0 || typeof probe.stdout !== "string") throw new Error("cannot probe the audit Python runtime");
  return probe.stdout.trim();
}

describe("Harbor generator", () => {
  it("does not send query parameters as a GET body", () => {
    const spec = readFileSync(resolve("examples/harbor/openapi.yaml"), "utf8");
    const ir = parseOpenApi("harbor", spec);
    const ts = generateSurfaces(ir).files["sdk.ts"] ?? "";
    // The list request names its query, and no GET request carries a body.
    expect(ts).toContain('execute<OrderPage>({ method: "GET", path: "/v1/orders", query, ');
    expect(ts).not.toMatch(/execute<[^>]+>\(\{ method: "GET", path: (?:urlPath`[^`]+`|"[^"]+"), body\b/);
  });
});

describe("Harbor reference sandbox", () => {
  it("detects four published Python lies, then goes green after the fix", async () => {
    const server = await startHarborServer(0);
    const config = loadAuditConfig(resolve("examples/harbor/lockstep.yaml"));
    config.token = server.token;
    // The example pins the runtimes this repo runs; a checkout on a different patch
    // release must still exercise the provenance path past runtime attribution.
    config.regressionCi!.nodeVersion = process.versions.node;
    config.regressionCi!.pythonVersion = executedPythonVersion();
    const beforeDir = mkdtempSync(join(tmpdir(), "harbor-before-"));
    const before = await runAudit(config, {
      baseUrl: server.url,
      token: server.token,
      out: beforeDir,
    });
    const after = await runAudit(
      {
        ...config,
        clients: config.clients?.map((client) =>
          client.id === "published-py"
            ? {
                ...client,
                path: resolve("examples/harbor/clients/python-fixed/sdk.py"),
                label: "Published Python 0.1.1",
              }
            : client,
        ),
      },
      { baseUrl: server.url, token: server.token, out: mkdtempSync(join(tmpdir(), "harbor-after-")) },
    );
    await server.close();

    expect(before.runs).toHaveLength(13);
    expect(before.findings.length).toBeGreaterThanOrEqual(4);
    expect(before.findings.some((finding) => /^\$\.email: HTTP <string, \d+ chars>, client null$/.test(finding.cause))).toBe(true);
    expect(before.findings.some((finding) => /^\$\.status renamed to \$\.state/.test(finding.cause))).toBe(true);
    expect(before.findings.some((finding) => /^request path: HTTP \/v1\/shipments, client \/v1\/shipment/.test(finding.cause))).toBe(true);
    expect(before.findings.some((finding) => finding.step === "list page 2")).toBe(true);
    const publishedTs = before.findings.filter((finding) => finding.client.includes("TypeScript 0.1.0"));
    expect(publishedTs).toHaveLength(0);
    expect(after.findings).toHaveLength(0);
    const workflow = readFileSync(join(beforeDir, "ci/lockstep.yml"), "utf8");
    expect(workflow).toBe(renderAuditRegressionCi(config));
    expect(workflow).toContain("pnpm lockstep audit");
    expect(workflow).toContain("pnpm build");
    expect(workflow).not.toContain("lockstep check");
    const candidates = JSON.parse(
      readFileSync(join(beforeDir, "regression-candidates.json"), "utf8"),
    ) as RegressionCandidatesBlocked;
    expect(candidates).toMatchObject({
      status: "blocked",
      cases: [],
    });
    expect(candidates.reason).toBe(
      "published client published-py local provenance needs isolated runtime module attribution before candidate promotion",
    );
  }, 90_000);
});
