// Root causes in the docs-check report (src/docs/causes.ts): findings that repeat one fact share a cause, every
// finding is counted once, and the v1 example rows are untouched.
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { causeKey, docsCauses } from "../src/docs/causes.js";
import { checkDocs } from "../src/docs/index.js";
import { formatDocsText } from "../src/docs/report.js";
import type { Finding } from "../src/findings/types.js";
import { createRuntimeContext } from "../src/runtime/context.js";

function finding(over: Partial<Finding> & { found?: string; expected?: string; page?: string }): Finding {
  const { found, expected, page, ...rest } = over;
  return {
    code: "LS-DOCS-TAB-MISMATCH",
    tool: "docs-check",
    kind: "tab-mismatch",
    claim: "claim",
    blame: "docs",
    subject: "docs",
    evidence: [{ class: "static-lexical", source: "docs", file: page ?? "https://docs.example.com/a" }],
    evidenceClass: "static-lexical",
    severity: "medium",
    confidence: "high",
    fingerprint: `fp-${Math.random().toString(36).slice(2)}`,
    anchors: [...(found !== undefined ? [`found:${found}`] : []), ...(expected !== undefined ? [`expected:${expected}`] : [])],
    ...rest,
  } as Finding;
}

describe("causeKey", () => {
  it("drops the page, the operation and the tab language: one curl tab that differs from every other tab is one cause", () => {
    const keys = new Set([
      causeKey(finding({ operationKey: "POST /v2/chat", found: "ruby: body field stream", expected: "curl: no body field stream", page: "https://docs.example.com/v2/chat" })),
      causeKey(finding({ operationKey: "POST /v2/chat", found: "php: body field stream", expected: "curl: no body field stream", page: "https://docs.example.com/v2/chat-stream" })),
      causeKey(finding({ operationKey: "POST /v1/chat", found: "swift: body field stream", expected: "curl: no body field stream" })),
    ]);
    expect([...keys]).toEqual(["LS-DOCS-TAB-MISMATCH | body field stream | no body field stream"]);
  });

  it("keeps different fields, different codes and different values apart", () => {
    const a = causeKey(finding({ found: "ruby: body field stream", expected: "curl: no body field stream" }));
    const b = causeKey(finding({ found: "ruby: body field temperature", expected: "curl: no body field temperature" }));
    const c = causeKey(finding({ code: "LS-DOCS-MISSING-REQUIRED", kind: "missing-required", expected: "stream" }));
    expect(new Set([a, b, c]).size).toBe(3);
  });

  it("reads a twin's language list in any order, and an operation written inside a value as <op>", () => {
    const twin = (list: string) => causeKey(finding({ code: "LS-DOCS-TWIN-LOSSY", kind: "twin-lossy", found: "the markdown twin has no shell sample", expected: `${list} as on the HTML page` }));
    expect(twin("go, python, shell")).toBe(twin("python, shell, go"));
    const schema = (op: string) => causeKey(finding({ code: "LS-DOCS-INVALID-TYPE", kind: "invalid-type", found: `Request body breaks the declared schema on ${op} (at /body)` }));
    expect(schema("POST /a")).toBe(schema("POST /b"));
    // A tab language is stripped only from tab mismatches: elsewhere "id: x" is the value itself.
    expect(causeKey(finding({ code: "LS-DOCS-INVALID-TYPE", kind: "invalid-type", found: "ruby: x" }))).toBe("LS-DOCS-INVALID-TYPE | ruby: x | -");
  });

  it("falls back to code, operation and kind when a finding has no found and no expected value", () => {
    const op = (operationKey: string) => causeKey(finding({ code: "LS-DOCS-UNKNOWN-ENDPOINT", kind: "unknown-endpoint", operationKey }));
    expect(op("GET /a")).toBe("LS-DOCS-UNKNOWN-ENDPOINT | GET /a | unknown-endpoint");
    expect(op("GET /a")).not.toBe(op("GET /b"));
  });
});

describe("docsCauses", () => {
  it("counts every finding once, most first, with the first finding of each cause as its example", () => {
    const findings = [
      finding({ found: "go: body field data", expected: "curl: no body field data", fingerprint: "f1" }),
      finding({ found: "ruby: body field stream", expected: "curl: no body field stream", fingerprint: "f2" }),
      finding({ found: "php: body field stream", expected: "curl: no body field stream", fingerprint: "f3" }),
    ];
    const causes = docsCauses(findings);
    expect(causes).toEqual([
      { key: "LS-DOCS-TAB-MISMATCH | body field stream | no body field stream", code: "LS-DOCS-TAB-MISMATCH", count: 2, example: "f2" },
      { key: "LS-DOCS-TAB-MISMATCH | body field data | no body field data", code: "LS-DOCS-TAB-MISMATCH", count: 1, example: "f1" },
    ]);
    expect(causes.reduce((sum, cause) => sum + cause.count, 0)).toBe(findings.length);
  });
});

describe("the report", () => {
  it("carries causes in JSON and the cause count in the text summary, and keeps every finding and example row", async () => {
    const fixture = join(import.meta.dirname, "fixtures", "docs-check");
    const report = await checkDocs(
      { source: join(fixture, "docs"), spec: [join(fixture, "openapi.yaml")], sdks: [], hosts: [], mode: "static", run: false, set: {}, agentDocs: true },
      createRuntimeContext({ cwd: fixture, processEnv: {} }),
    );
    expect(report.findings.length).toBeGreaterThan(0);
    expect(report.causes).toEqual(docsCauses(report.findings));
    expect(report.causes!.reduce((sum, cause) => sum + cause.count, 0)).toBe(report.findings.length);
    const fingerprints = new Set(report.findings.map((item) => item.fingerprint));
    for (const cause of report.causes!) expect(fingerprints.has(cause.example)).toBe(true);
    for (const row of report.examples) expect(Object.keys(row)).toEqual(expect.arrayContaining(["id", "file", "status"]));
    expect(formatDocsText(report)).toContain(`${report.findings.length} findings from ${report.causes!.length} distinct cause`);
  });
});
