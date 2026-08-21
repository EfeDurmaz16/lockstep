import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { parseReportSpec, reportSpecIssues } from "../src/report-spec.js";

const SPEC = resolve("docs/report-spec.md");

const STUB = `# Report specification

### RPT-A Agent surface today

**Claims.** Whether a public agent surface exists.
**Measured.** Presence of an official MCP listing.
**Source.** Their public docs.
**Does not claim.** That a listed server works.
**Reproduce.** Fetch the recorded URLs.

### RPT-B Catalog cost

**Claims.** Token cost of one tool per endpoint versus code mode.
**Measured.** chars/4 on both catalogs.
**Source.** Their public OpenAPI.
**Does not claim.** Billed tokens on a vendor model.
**Reproduce.** Parse the spec and estimate.

### RPT-C Agent task completion

**Claims.** Completed over attempted on a reference server, not their production API.
**Measured.** IR-derived tasks on the generated code-mode surface against a reference server.
**Source.** Their public spec.
**Does not claim.** That production would complete the same tasks.
**Reproduce.** Re-run the command.

### RPT-D Spec truth

**Claims.** Live GET disagrees with the spec.
**Measured.** GET only. missing_required, type, extra_field.
**Source.** Public spec plus public GET.
**Does not claim.** Write paths.
**Reproduce.** Replay the probed URLs.

### RPT-E Client coverage

**Claims.** Published SDK coverage of spec operations.
**Measured.** covered / total.
**Source.** Public npm or PyPI package.
**Does not claim.** That missing operations are unused.
**Reproduce.** Re-adapt the recorded package.
`;

describe("report spec catalog", () => {
  it("loads five sections with claim, measure, source, non-claim, and reproduce", () => {
    const markdown = readFileSync(SPEC, "utf8");
    const sections = parseReportSpec(markdown);
    expect(sections.map((section) => section.id)).toEqual([
      "surface",
      "catalog",
      "tasks",
      "spec-wire",
      "coverage",
    ]);
    for (const section of sections) {
      expect(section.claims.length).toBeGreaterThan(20);
      expect(section.measured.length).toBeGreaterThan(20);
      expect(section.source.length).toBeGreaterThan(20);
      expect(section.doesNotClaim.length).toBeGreaterThan(20);
      expect(section.reproduce.length).toBeGreaterThan(20);
    }
    expect(reportSpecIssues(markdown)).toEqual([]);
  });

  it("rejects a section that depends on login", () => {
    const poisoned = STUB.replace(
      "**Source.** Their public docs.",
      "**Source.** Their admin dashboard after login.",
    );
    expect(reportSpecIssues(poisoned)).toContain("surface: depends on private or write access");
  });

  it("rejects a stub that drops a non-claim", () => {
    const incomplete = STUB.replace("**Does not claim.** That a listed server works.\n", "");
    expect(parseReportSpec(incomplete).map((section) => section.id)).not.toContain("surface");
    expect(reportSpecIssues(incomplete)).toContain("missing section surface");
  });

  it("rejects task scoring that hides the reference server", () => {
    const live = STUB.replace(
      "**Measured.** IR-derived tasks on the generated code-mode surface against a reference server.",
      "**Measured.** IR-derived tasks against their live API.",
    ).replace(", not their production API.", ".");
    const issues = reportSpecIssues(live);
    expect(issues.some((issue) => issue.startsWith("tasks:"))).toBe(true);
  });
});
