import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { editKit, engineCheck, kitFilesEnding } from "./helpers/engine-check.js";

describe("corpus result falsification", () => {
  it("turns Widget red when a generated Python route is wrong", async () => {
    // check runs the package under src/widget/, so break the route wherever Python code carries it.
    let routed: string[] = [];
    const report = await engineCheck("examples/widget/openapi.yaml", {
      edit: (kit) => {
        routed = kitFilesEnding(kit, ".py").filter((path) => readFileSync(join(kit, path), "utf8").includes('f"/users'));
        for (const path of routed) editKit(kit, path, (text) => text.replaceAll('f"/users', 'f"/broken-users'));
      },
    });
    expect(routed).toContain("src/widget/resources/users.py");
    expect(report.ok).toBe(false);
    const python = report.gating.filter((finding) => finding.subject === "sdk:python");
    expect(python.map((finding) => finding.code)).toContain("LS-REQ-ROUTE");
    expect(report.gating.filter((finding) => finding.subject === "sdk:typescript")).toEqual([]);
  }, 180_000);
});
