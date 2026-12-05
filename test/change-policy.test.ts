import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { DEFAULT_POLICY } from "../src/change/model.js";
import { policyOf } from "../src/change/policy.js";
import { loadProjectFile } from "../src/project.js";

describe("policyOf", () => {
  it("is the default with no project and no flags", () => {
    expect(policyOf(undefined)).toEqual(DEFAULT_POLICY);
  });

  it("takes the project's release block, then the flags", () => {
    const dir = mkdtempSync(join(tmpdir(), "lockstep-policy-"));
    try {
      const file = join(dir, "lockstep.yaml");
      writeFileSync(file, [
        "spec: openapi.yaml",
        "release:",
        "  mode: pragmatic",
        "  wireOnlyBreak: major",
        "  preOneShift: false",
        "  failOn: observed",
        "  rules:",
        "    request-property-max-length-decreased:",
        "      requires: patch",
        "      reason: the server never accepted longer values",
        "",
      ].join("\n"));
      const project = loadProjectFile(file);
      const policy = policyOf(project);
      expect(policy).toEqual({
        mode: "pragmatic",
        wireOnlyBreak: "major",
        behavioral: "minor",
        preOneShift: false,
        rules: { "request-property-max-length-decreased": { requires: "patch", reason: "the server never accepted longer values" } },
        failOn: "observed",
      });
      expect(policyOf(project, { failOn: "never", mode: "compile" })).toMatchObject({ failOn: "never", mode: "compile", wireOnlyBreak: "major" });
      expect(Object.isFrozen(policy)).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
