import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startHarborServer } from "../examples/harbor/server.js";
import { loadAuditConfig, runAudit, type AuditConfig } from "../src/audit.js";
import { auditNormalizationRows, renderExplain } from "../src/audit-explain.js";
import { parseOpenApi } from "./helpers/compat.js";
import { executeScenario, type ClientTarget } from "../src/scenario.js";
import { loadScenarios } from "../src/audit.js";
import { startReferenceServer } from "../src/serve.js";

const corpus = resolve("test/fixtures/audit-corpus");
const spec = join(corpus, "resend.yaml");
const token = "corpus-reference-token";
const resendClient: ClientTarget = {
  id: "published-ts",
  label: "resend npm 6.38.1",
  language: "ts",
  path: join(corpus, "resend-6.38.1-wire.ts"),
  className: "ResendPublished",
  kind: "published",
  package: "resend",
  version: "6.38.1",
};

function resendConfig(scenarios: string): AuditConfig {
  return { name: "Resend", mode: "live", spec, scenarios: join(corpus, scenarios), clients: [resendClient] };
}

describe("Resend replay: the audits' false highs are gone, the real divergence stays", () => {
  let server: Awaited<ReturnType<typeof startReferenceServer>>;
  const ir = parseOpenApi(spec, readFileSync(spec, "utf8"));

  beforeAll(async () => {
    server = await startReferenceServer(ir, 0, { token });
  });
  afterAll(async () => {
    await server.close();
  });

  async function strictMismatches(scenarios: string): Promise<string[]> {
    const doc = loadScenarios(join(corpus, scenarios));
    const causes: string[] = [];
    for (const scenario of doc.scenarios) {
      const run = await executeScenario(ir, scenario, { baseUrl: server.url, token }, [resendClient]);
      causes.push(...run.report.mismatches.map((row) => `${row.severity} ${row.cause}`));
    }
    return causes;
  }

  it("cold start: main's 4 findings (3 high) were all noise; the audit now reports 0", async () => {
    // Red before: the strict compare is what main ran for audit.
    expect((await strictMismatches("resend-cold-start.yaml")).sort()).toEqual([
      "high content-type: expected absent, observed application/json",
      "high content-type: expected absent, observed application/json",
      "high content-type: expected absent, observed application/json",
      "medium id: expected string, observed string",
    ]);
    const result = await runAudit(resendConfig("resend-cold-start.yaml"), { baseUrl: server.url, token });
    expect(result.findings).toEqual([]);
    const fired = auditNormalizationRows(result).map((row) => row.rule);
    expect(fired.filter((rule) => rule === "header.bodiless-content-type")).toHaveLength(3);
    expect(fired.filter((rule) => rule === "volatile.minted-id")).toHaveLength(1);
  }, 60_000);

  it("published SDK: 8 findings become the 2 real audiences-to-segments divergences, no false high", async () => {
    const strict = await strictMismatches("resend-published-sdk.yaml");
    expect(strict).toHaveLength(8);
    expect(strict.filter((cause) => cause.includes("content-type"))).toHaveLength(6);
    const result = await runAudit(resendConfig("resend-published-sdk.yaml"), { baseUrl: server.url, token });
    expect(result.findings.map((finding) => [finding.severity, finding.step, finding.cause, finding.confidence])).toEqual([
      ["critical", "get audience", "request path: HTTP /audiences/audience_1, client /segments/audience_1; client got 404", "high"],
      ["high", "list audiences", "request path: HTTP /audiences, client /segments", "high"],
    ]);
    expect(result.findings.every((finding) => finding.class === "client")).toBe(true);
    const explain = renderExplain(result);
    expect(explain).toContain("Severity critical: different path and the client call failed");
    expect(explain).toContain("header.bodiless-content-type: 6");
  }, 60_000);

  it("writes every waiver into normalization.md and EXPLAIN.md", async () => {
    const out = mkdtempSync(join(tmpdir(), "lockstep-audit-replay-"));
    await runAudit(resendConfig("resend-cold-start.yaml"), { baseUrl: server.url, token, out });
    const normalization = readFileSync(join(out, "normalization.md"), "utf8");
    expect(normalization).toContain("| header.bodiless-content-type | 3 |");
    expect(normalization).toContain("| volatile.minted-id | 1 |");
    expect(normalization).toMatch(/list-domains \/ list domains \/ resend npm 6\.38\.1 \| request\.header\.content-type \| absent \| "application\/json"/);
    const report = JSON.parse(readFileSync(join(out, "report.json"), "utf8")) as { normalization: { applications: unknown[] } };
    expect(report.normalization.applications.length).toBeGreaterThanOrEqual(4);
    expect(readFileSync(join(out, "EXPLAIN.md"), "utf8")).toContain("No findings on the executed scenarios.");
    expect(readFileSync(join(out, "report.json"), "utf8")).not.toContain(token);
  }, 60_000);
});

describe("Harbor: the lying published Python SDK still fires", () => {
  it("reports exactly its five real findings with buyer severities, then zero after the fix", async () => {
    const server = await startHarborServer(0);
    try {
      const config = loadAuditConfig(resolve("examples/harbor/audit.json"));
      const before = await runAudit(config, { baseUrl: server.url, token: server.token });
      const rows = before.findings.map((finding) => [finding.severity, finding.client, finding.difference?.kind, finding.difference?.path]);
      expect(rows.sort()).toEqual([
        ["critical", "Published Python 0.1.0", "request.path", "request.path"],
        ["critical", "Published Python 0.1.0", "value.nulled", "$.email"],
        ["high", "Published Python 0.1.0", "request.query", "request.query.cursor"],
        ["high", "Published Python 0.1.0", "value.renamed", "$.status"],
        ["medium", "Published Python 0.1.0", "request.header", "request.header.authorization"],
      ]);
      expect(before.findings.every((finding) => finding.class === "client" && finding.confidence === "high")).toBe(true);
      const fixed = {
        ...config,
        clients: config.clients?.map((client) =>
          client.id === "published-py" ? { ...client, path: resolve("examples/harbor/clients/python-fixed/sdk.py") } : client,
        ),
      };
      const after = await runAudit(fixed, { baseUrl: server.url, token: server.token });
      expect(after.findings).toEqual([]);
    } finally {
      await server.close();
    }
  }, 90_000);
});
