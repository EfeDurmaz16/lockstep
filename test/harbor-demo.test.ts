import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { formatHelp } from "../src/help.js";
import { renderHarborDemoHtml, runHarborDemo } from "../src/harbor-demo.js";

describe("harbor demo html", () => {
  it("prints only the finding counts from the run, never a hardcoded 4", () => {
    const before = {
      name: "Harbor",
      date: "2026-08-21",
      findings: [
        { severity: "high" as const, id: "H1", title: "email null", step: "get customer", cause: "email: expected string, observed null" },
        { severity: "medium" as const, id: "H2", title: "status", step: "get order", cause: "status renamed to state" },
      ],
      runs: [{}, {}],
    };
    const after = {
      name: "Harbor",
      date: "2026-08-21",
      findings: [],
      runs: [{}, {}, {}],
    };
    const html = renderHarborDemoHtml(before, after);
    expect(html).toContain("2 findings");
    expect(html).toContain("0 findings");
    expect(html).toContain("2 scenarios");
    expect(html).toContain("3 scenarios");
    expect(html).toContain("email: expected string, observed null");
    expect(html).toContain("Not a customer");
    expect(html).toContain("lockstep audit --demo");
    expect(html).not.toContain("22,000");
    expect(html).not.toContain("4 findings");
  });
});

describe("lockstep audit --demo", () => {
  it("writes Harbor before/after folders and a one-page html from a live reference run", async () => {
    const out = mkdtempSync(join(tmpdir(), "lockstep-demo-"));
    const demo = await runHarborDemo(out);
    const html = readFileSync(join(out, "harbor-demo.html"), "utf8");
    const executive = readFileSync(join(out, "harbor-before", "EXECUTIVE.md"), "utf8");
    const surfaceLag = readFileSync(join(out, "harbor-before", "surface-lag.md"), "utf8");

    expect(demo.before.findings.length).toBeGreaterThanOrEqual(4);
    expect(demo.after.findings).toHaveLength(0);
    expect(existsSync(join(out, "harbor-before", "EXECUTIVE.md"))).toBe(true);
    expect(existsSync(join(out, "harbor-after", "EXECUTIVE.md"))).toBe(true);
    expect(html).toContain(`${demo.before.findings.length} findings`);
    expect(html).toContain(`${demo.after.findings.length} findings`);
    expect(html).toContain(`${demo.before.runs.length} scenarios`);
    expect(html).toContain("Not a customer");
    expect(html).not.toContain(demo.url);
    expect(html).not.toMatch(/harbor_test_[A-Za-z0-9_-]+/);
    expect(executive).not.toMatch(/polar/i);
    expect(surfaceLag).not.toMatch(/polar/i);
    // Harbor ships vendored clients. They are named as unattributable, not dropped from the report.
    expect(surfaceLag).toContain("published client mapping unavailable");
    expect(surfaceLag).toContain("audit client is a local artifact with no registry-attributable package");
    expect(surfaceLag).not.toMatch(/published client covers/);
    expect(formatHelp("audit")).toContain("audit --demo");
  }, 90_000);
});
