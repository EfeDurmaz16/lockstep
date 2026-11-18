import { describe, expect, it } from "vitest";
import { formatHelp } from "../src/help.js";

describe("cli help", () => {
  it("leads with the product loop, not the lab dump", () => {
    const help = formatHelp();
    expect(help).toContain("inspect [spec]");
    expect(help).toContain("generate [spec]");
    expect(help).toContain("polish [spec]");
    expect(help).toContain("upgrade [spec]");
    expect(help).toContain("audit [--config lockstep.yaml]");
    expect(help).toContain("trust [spec]");
    expect(help).toContain("Integrator");
    expect(help).toContain("adapt <package>");
    expect(help).toContain("lockstep.yaml is the project file");
    expect(help).not.toContain("polar-read");
    expect(help).not.toContain("campaign");
    expect(help).not.toContain("patrol");
  });

  // Behavior changed on purpose (PR 1, K2): lab instruments moved to `pnpm bench lab`, so help --all
  // lists only the infra and demo commands that stay in the CLI. The lab texts are pinned in
  // bench/test/lab/lab-help.test.ts.
  it("shows infra commands under --all and points at bench for the lab", () => {
    const help = formatHelp(undefined, true);
    expect(help).toContain("quality-pass");
    expect(help).toContain("corpus-check <manifest.json>");
    expect(help).toContain("surface-manifest [spec]");
    expect(help).toContain("demo-lies");
    expect(help).toContain("pnpm bench lab help");
    for (const moved of ["polar-read", "generation-lab", "learning-score", "patrol [--date", "kit-benchmark", "dx-score", "compare-mech"]) {
      expect(help).not.toContain(moved);
    }
  });

  it("explains a single command", () => {
    expect(formatHelp("check")).toContain("four sampled checks");
    // --against gaps are every unsuccessful response, not just 404/501, and the
    // operation limit is a documented flag rather than a silent truncation.
    expect(formatHelp("check")).toContain("--against <url> [--limit N]");
    expect(formatHelp("check")).toContain("auth or rate-limit refusal");
    expect(formatHelp("check")).toContain("left eligible GETs unprobed");
    expect(formatHelp("check")).not.toContain("(404 or 501)");
    expect(formatHelp("generate")).toContain("source copy at openapi.yaml");
    expect(formatHelp("check")).toContain("Reachable zero coverage");
    expect(formatHelp("generate")).toContain("source copy at openapi.yaml or schema.graphql");
    expect(formatHelp("generate")).toContain("selected input text");
    expect(formatHelp("generate")).toContain("one tool definition and dispatch branch per modeled operation");
    expect(formatHelp("upgrade")).toContain("--accept");
    expect(formatHelp("trust")).toContain("GET only");
    expect(formatHelp("diff")).toContain("--observe --base-url");
    expect(formatHelp("quality-pass")).toContain("never invokes a model");
    expect(formatHelp("nope")).toContain("unknown command nope");
  });
});
