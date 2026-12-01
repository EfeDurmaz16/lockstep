// The docs-check report v2 (design PR 9 section 3.9): the exit policy of v1, byte-identical JSON for two runs on
// one snapshot (gate G9-17), fence contracts that expect a failure, and no finding on a localhost block (G9-14).
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { checkDocs, type CheckDocsOptions } from "../src/docs/index.js";
import { docsExitCode, docsReportJson, type DocsCounts, type DocsReport } from "../src/docs/report.js";
import type { Finding } from "../src/findings/types.js";
import { createRuntimeContext } from "../src/runtime/context.js";

const fixture = join(import.meta.dirname, "fixtures", "docs-check");
const contractSite = join(import.meta.dirname, "fixtures", "docs", "sites", "harbor-contract");
const HARBOR_SPEC = join(import.meta.dirname, "..", "examples", "harbor", "openapi.yaml");

function options(extra: Partial<CheckDocsOptions>): CheckDocsOptions {
  return { source: join(fixture, "docs"), spec: [join(fixture, "openapi.yaml")], sdks: [], hosts: [], mode: "static", run: false, set: {}, agentDocs: true, ...extra };
}

async function run(extra: Partial<CheckDocsOptions>): Promise<DocsReport> {
  return checkDocs(options(extra), createRuntimeContext({ cwd: fixture, processEnv: {} }));
}

describe("docsExitCode: the v1 policy (v1 docs-check report.ts:19-27)", () => {
  const counts = (over: Partial<DocsCounts>): DocsCounts => ({
    pages: 1, examples: 1, checked: 1, ok: 1, drift: 0, skipped: 0, paramDocs: 0, findings: 0, errors: 0, warnings: 0,
    apiRelevant: 1, judged: 1, judgedShare: 1, outOfScopeLanguage: 0, byTier: { sent: 0, ran: 0, compiled: 0, static: 1 }, notJudged: {}, ...over,
  });
  const report = (over: Partial<DocsCounts>, extra: Partial<DocsReport> = {}): DocsReport => ({
    schema: "lockstep.docs-check/v2", version: 2, source: "docs", sdks: [],
    site: { origin: "docs", scope: "", platform: "generic", llms: { nested: [] }, specs: [], complete: true, pages: 1, skipped: 0 },
    counts: counts(over), examples: [], findings: [] as Finding[], suppressed: 0, disagreements: [], notes: [], ...extra,
  });

  it("2 with no page or nothing judged; 1 on an error; warnings only with --strict; 0 otherwise", () => {
    expect(docsExitCode(report({ pages: 0 }))).toBe(2);
    expect(docsExitCode(report({ checked: 0, ok: 0 }))).toBe(2);
    expect(docsExitCode(report({ checked: 0, ok: 0, paramDocs: 2 }))).toBe(0);
    expect(docsExitCode(report({ errors: 1 }))).toBe(1);
    expect(docsExitCode(report({ warnings: 1 }))).toBe(0);
    expect(docsExitCode(report({ warnings: 1 }), true)).toBe(1);
    expect(docsExitCode(report({}, { unmatchedHost: { host: "api.other.com", skipped: 3, requests: 4 } }), true)).toBe(2);
    expect(docsExitCode(report({}, { unmatchedHost: { host: "api.other.com", skipped: 3, requests: 4 } }))).toBe(0);
  });
});

describe("the report body", () => {
  it("is byte-identical across two runs on one snapshot, and holds no timestamp (gate G9-17)", async () => {
    const all: Partial<CheckDocsOptions> = { sdks: [join(fixture, "sdk-ts"), `py:${join(fixture, "sdk-py")}`], cli: { name: "parcel", source: join(fixture, "cli") } };
    const first = docsReportJson(await run(all));
    const second = docsReportJson(await run(all));
    expect(second).toBe(first);
    expect(first).not.toMatch(/"(ms|time|date|generatedAt|startedAt)":/);
  }, 120_000);

  it("drops the findings of a block meant to fail, reports one that passes, and judges no localhost block", async () => {
    const report = await run({ source: contractSite, spec: [HARBOR_SPEC], hosts: ["api.harbor.test"] });
    const rows = new Map(report.examples.map((row) => [row.line, row]));
    const refused = rows.get(10)!;
    const passed = rows.get(19)!;
    const local = rows.get(30)!;
    expect(refused.findings).toEqual([]);
    expect(refused.status).toBe("ok");
    const passing = report.findings.filter((finding) => passed.findings.includes(finding.fingerprint));
    expect(passing.map((finding) => [finding.kind, finding.blame, finding.severity])).toEqual([["expected-failure-passed", "docs", "low"]]);
    expect(local).toMatchObject({ hostClass: "localhost", status: "skipped", findings: [] });
    expect(rows.get(36)!.status).toBe("ok");
    expect(report.findings.filter((finding) => finding.anchors?.includes(`block:${local.block}`))).toEqual([]);
    expect(docsExitCode(report)).toBe(0);
    expect(docsExitCode(report, true)).toBe(1);
  }, 120_000);
});

describe("an endpoint named in prose is one finding (Resend oauth/authorize gave unknown-endpoint and LS-TRI-OPERATION)", () => {
  it("does not report the docs-vs-spec disagreement on the same route a second time", async () => {
    const dir = mkdtempSync(join(tmpdir(), "docs-prose-endpoint-"));
    try {
      mkdirSync(join(dir, "docs"));
      writeFileSync(join(dir, "docs", "scopes.md"), "# Scopes\n\nThe `emails:send` scope is enough for `POST /email/sending`.\n");
      writeFileSync(join(dir, "openapi.yaml"), "openapi: 3.0.3\ninfo: { title: T, version: '1' }\nservers: [{ url: 'https://api.example.test' }]\npaths:\n  /emails:\n    post:\n      responses: { '200': { description: ok } }\n");
      const report = await checkDocs({ source: join(dir, "docs"), spec: [join(dir, "openapi.yaml")], sdks: [], hosts: [], mode: "static", run: false, set: {}, agentDocs: false }, createRuntimeContext({ cwd: dir, processEnv: {} }));
      const routes = report.findings.filter((finding) => (finding.anchors ?? []).some((anchor) => anchor.includes("/email/sending")) || finding.operationKey === "POST /email/sending");
      expect(routes.map((finding) => finding.code)).toEqual(["LS-DOCS-UNKNOWN-ENDPOINT"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
