import { describe, expect, it } from "vitest";
import { DIGEST_EXCLUDED, orderFindings, reportDigest, toJudgedJson } from "../src/org/report/model.js";
import { buildHarbor, harborLimits, harborReport } from "./fixtures/org-judged/report/harbor.js";

describe("judged report model", () => {
  const report = harborReport();

  it("lists shown findings first, then facts, then hidden, each group by severity", () => {
    expect(report.findings.map((row) => row.disposition)).toEqual(["shown", "shown", "fact", "fact", "hidden"]);
    const shownRows = report.findings.filter((row) => row.disposition === "shown");
    expect(shownRows.map((row) => row.shownSeverity)).toEqual(["high", "medium"]);
    // The order does not depend on the order the candidates came in.
    const reversed = buildHarbor({ findings: [...report.findings].reverse() });
    expect(reversed.findings.map((row) => row.finding.fingerprint)).toEqual(report.findings.map((row) => row.finding.fingerprint));
    expect(orderFindings(report.findings)).toEqual(report.findings);
  });

  it("digests everything but the time, the build and the duration", () => {
    expect(reportDigest(report)).toBe(report.digest);
    expect(report.digest).toMatch(/^[0-9a-f]{64}$/);
    for (const path of ["generatedAt", "tool.version", "limits.wallMs"]) expect(DIGEST_EXCLUDED).toContain(path);
    const later = buildHarbor({ generatedAt: "2027-01-02T03:04:05.000Z", version: "9.9.9", limits: harborLimits({ wallMs: 99_999 }) });
    expect(later.digest).toBe(report.digest);
    expect(later.generatedAt).not.toBe(report.generatedAt);
    // A changed count is a changed report.
    expect(buildHarbor({ limits: harborLimits({ reads: 4 }) }).digest).not.toBe(report.digest);
    expect(buildHarbor({ findings: report.findings.slice(1) }).digest).not.toBe(report.digest);
  });

  it("writes JSON with sorted keys, two-space indent and one trailing newline", () => {
    const json = toJudgedJson(report);
    expect(json.endsWith("}\n")).toBe(true);
    expect(json.endsWith("\n\n")).toBe(false);
    expect(json.split("\n")[1]).toMatch(/^ {2}"/);
    expect(JSON.parse(json)).toEqual(JSON.parse(JSON.stringify(report)));
    const top = Object.keys(JSON.parse(json) as Record<string, unknown>);
    expect(top).toEqual([...top].sort());
    expect(toJudgedJson(buildHarbor())).toBe(json);
    expect(report.schema).toBe("lockstep.org-report/v2");
    expect(report.privacy).toBe("private");
  });
});
