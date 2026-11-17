import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { compare, type Observation } from "../src/harness.js";
import { AUDIT_RULES, createAuditNormalizer, type AuditRuleId } from "../src/audit-normalize.js";

interface Side {
  headers: Record<string, string>;
  body?: unknown;
  value: unknown;
  responseHeaders?: Record<string, string>;
}

interface CorpusStep {
  method: string;
  url: string;
  clientUrl?: string;
  http: Side;
  client: Side;
}

/**
 * A normalization rule, or a compare property no rule waives: "finding.lead" (which
 * difference leads a step with several), "json.array-order" (array order is data).
 */
type CorpusTopic = AuditRuleId | "finding.lead" | "json.array-order";

interface CorpusCase {
  id: string;
  rule: CorpusTopic;
  role: "removes" | "keeps";
  source: string;
  strictFires?: boolean;
  ignore?: string[];
  steps: CorpusStep[];
  expect: {
    findings: Array<{ kind: string; path: string; severity: string; cause?: string }>;
    waived?: AuditRuleId[];
  };
}

const corpus = JSON.parse(
  readFileSync(new URL("./fixtures/audit-corpus/cases.json", import.meta.url), "utf8"),
) as { cases: CorpusCase[] };

function observations(item: CorpusCase): { oracle: Observation[]; client: Observation[] } {
  const oracle: Observation[] = [];
  const client: Observation[] = [];
  item.steps.forEach((step, index) => {
    const name = `${item.id} ${index + 1}`;
    const ids = { step: name, stepId: `s${index + 1}`, operationId: `op${index + 1}` };
    oracle.push({
      surface: "http",
      ...ids,
      ok: true,
      status: 200,
      value: step.http.value,
      request: { method: step.method, url: step.url, headers: step.http.headers, body: step.http.body },
      response: { status: 200, headers: step.http.responseHeaders ?? {}, body: step.http.value },
    });
    const url = step.clientUrl ?? step.url;
    client.push({
      surface: "ts",
      ...ids,
      label: "corpus client",
      clientId: "corpus-client",
      ok: true,
      status: 200,
      value: step.client.value,
      request: { method: step.method, url, headers: step.client.headers, body: step.client.body },
      response: { status: 200, headers: step.client.responseHeaders ?? {}, body: step.client.value },
      wire: [{
        method: step.method,
        url,
        requestHeaders: step.client.headers,
        requestBody: step.client.body,
        status: 200,
        responseHeaders: step.client.responseHeaders ?? {},
        responseBody: step.client.value,
        ms: 1,
      }],
    });
  });
  return { oracle, client };
}

function audited(item: CorpusCase) {
  const { oracle, client } = observations(item);
  return compare(oracle, client, {}, item.ignore ?? [], undefined, createAuditNormalizer({ ignore: item.ignore ?? [] }));
}

describe("audit noise corpus", () => {
  it("documents every rule in docs/audit.md", () => {
    const docs = readFileSync(new URL("../docs/audit.md", import.meta.url), "utf8");
    for (const rule of AUDIT_RULES) expect(docs, rule.id).toContain(`\`${rule.id}\``);
  });

  it("has a false positive it removes and a true positive it keeps for every rule", () => {
    for (const rule of AUDIT_RULES) {
      const own = corpus.cases.filter((item) => item.rule === rule.id);
      expect(own.some((item) => item.role === "removes"), `${rule.id} removes`).toBe(true);
      expect(own.some((item) => item.role === "keeps"), `${rule.id} keeps`).toBe(true);
    }
  });

  for (const item of corpus.cases) {
    it(`${item.rule} ${item.role}: ${item.id}`, () => {
      const report = audited(item);
      expect(
        report.mismatches.map((row) => ({ kind: row.difference?.kind, path: row.difference?.path, severity: row.severity })),
        item.source,
      ).toEqual(item.expect.findings.map(({ kind, path, severity }) => ({ kind, path, severity })));
      item.expect.findings.forEach((finding, index) => {
        if (finding.cause) expect(report.mismatches[index]?.cause).toBe(finding.cause);
      });
      const fired = new Set((report.normalization ?? []).map((row) => row.rule));
      for (const rule of item.expect.waived ?? []) expect([...fired], `${rule} should fire`).toContain(rule);
      // A removed false positive must leave a row: deleting the rule's waive() call fails this.
      if (item.role === "removes") expect([...fired]).toContain(item.rule);
    });
  }

  it("the strict compare on main flags every removed false positive marked strictFires", () => {
    // Proves each fixed case was red before audit normalization existed.
    for (const item of corpus.cases.filter((row) => row.role === "removes")) {
      const { oracle, client } = observations(item);
      const strict = compare(oracle, client, {}, item.ignore ?? []);
      expect(strict.mismatches.length > 0, `${item.id} strictFires`).toBe(item.strictFires === true);
    }
  });

  it("records the rule, path and both sides for each waived difference", () => {
    const item = corpus.cases.find((row) => row.id === "resend-send-minted-id")!;
    const rows = (audited(item).normalization ?? []).filter((row) => row.rule === "volatile.minted-id");
    expect(rows).toEqual([expect.objectContaining({
      path: "$.id",
      http: "\"email_7\"",
      client: "\"email_8\"",
      clientId: "corpus-client",
      reason: expect.stringContaining("POST ran once for HTTP and once for the client"),
    })]);
  });

  it("finds a real difference that a waived header used to mask", () => {
    // On main a Content-Type finding ended the step, so the value was never compared.
    const item = corpus.cases.find((row) => row.id === "resend-get-content-type")!;
    const masked: CorpusCase = {
      ...item,
      steps: [{ ...item.steps[0]!, client: { ...item.steps[0]!.client, value: { object: "list", has_more: true, data: [] } } }],
    };
    const report = audited(masked);
    expect(report.mismatches.map((row) => row.cause)).toEqual(["$.has_more: HTTP false, client true"]);
  });
});
