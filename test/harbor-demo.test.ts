import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { formatHelp } from "../src/help.js";
import { renderHarborDemoHtml, runHarborDemo } from "../src/harbor-demo.js";
import { auditRuntime, uv } from "./fixtures/audit-engine/support.js";
import { filesUnder } from "./fixtures/targets/harness.js";

describe("harbor demo html", () => {
  it("prints only the finding counts from the run, never a hardcoded 4", () => {
    const before = {
      name: "Harbor",
      date: "2026-08-21",
      findings: [
        { severity: "high", step: "GET /v1/customers/{id}", cause: "email: expected string, observed null", client: "sdk:published-py" },
        { severity: "medium", step: "GET /v1/orders/{id}", cause: "status renamed to state", client: "sdk:published-py" },
      ],
      runs: { length: 2 },
    };
    const after = { name: "Harbor", date: "2026-08-21", findings: [], runs: { length: 3 } };
    const html = renderHarborDemoHtml(before, after);
    expect(html).toContain("2 findings");
    expect(html).toContain("0 findings");
    expect(html).toContain("2 operations");
    expect(html).toContain("3 operations");
    expect(html).toContain("email: expected string, observed null");
    expect(html).toContain("Not a customer");
    expect(html).toContain("lockstep audit --demo");
    expect(html).not.toContain("22,000");
    expect(html).not.toContain("4 findings");
  });
});

describe("lockstep audit --demo", () => {
  // The planted lies are in the Python client, so the before and after need uv.
  it.skipIf(!uv)("writes Harbor before/after folders and a one-page html from a live reference run", async () => {
    const out = mkdtempSync(join(tmpdir(), "lockstep-demo-"));
    const runtime = auditRuntime(join(out, "runtime"));
    const demo = await runHarborDemo(out, undefined, runtime);
    await runtime.workspace.dispose();
    const html = readFileSync(join(out, "harbor-demo.html"), "utf8");
    const report = readFileSync(join(out, "harbor-before", "REPORT.md"), "utf8");

    // Before: the lies of the Python client that its returned values show. Each is a kernel finding
    // blamed on that client. After the fixed client is put in its place, none is left.
    expect(demo.before.findings.length).toBeGreaterThanOrEqual(2);
    expect(demo.before.findings.every((finding) => finding.client === "sdk:published-py")).toBe(true);
    expect(demo.before.findings.map((finding) => finding.step)).toEqual(expect.arrayContaining(["GET /v1/customers/{id}", "GET /v1/orders/{id}"]));
    expect(demo.after.findings).toHaveLength(0);
    expect(demo.after.audit.clients.map((client) => [client.id, client.version])).toContainEqual(["published-py-fixed", "0.1.1"]);
    for (const side of ["harbor-before", "harbor-after"]) {
      for (const name of ["report.json", "REPORT.md", "report.html"]) expect(existsSync(join(out, side, name)), `${side}/${name}`).toBe(true);
    }
    expect(html).toContain(`${demo.before.findings.length} findings`);
    expect(html).toContain(`${demo.after.findings.length} findings`);
    expect(html).toContain(`${demo.before.runs.length} operations`);
    expect(html).toContain("Not a customer");
    expect(html).not.toContain(demo.url);
    for (const file of filesUnder(out).filter((entry) => !entry.path.includes(`${join(out, "runtime")}`))) expect(file.text, file.path).not.toMatch(/harbor_test_[A-Za-z0-9_-]+/);
    expect(report).not.toMatch(/polar/i);
    // Harbor ships vendored clients. They are named as unattributable, not dropped from the report.
    expect(report).toContain("published client mapping unavailable");
    expect(report).toContain("audit client is a local artifact with no registry-attributable package");
    expect(report).not.toMatch(/published client covers/);
    expect(readFileSync(join(out, "harbor-before-after.md"), "utf8")).toMatch(/\| Published Python \| FAIL \(\d+ findings\) \| PASS \|/);
    expect(formatHelp("audit")).toContain("audit --demo");
  }, 90_000);
});
