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

  it("hides lab commands until --all", () => {
    const help = formatHelp(undefined, true);
    expect(help).toContain("polar-read");
    expect(help).toContain("campaign");
    expect(help).toContain("generation-lab");
    expect(help).toContain("quality-pass");
    expect(help).toContain("learning-score");
    expect(help).toContain("types <file.d.ts|.pyi>");
    expect(help).toContain("patrol [--date");
    expect(help).toContain("ci-proof");
    expect(help).toContain("mcp-bakeoff");
    expect(help).toContain("docs-run");
    expect(help).toContain("kit-benchmark");
    expect(help).toContain("kit-panel");
    expect(help).toContain("dx-score");
    expect(help).toContain("incident-rules");
    expect(help).toContain("compare-raw");
    expect(help).toContain("compare-b");
    expect(help).toContain("compare-mech");
    expect(help).toContain("compare-fresh");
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
    expect(formatHelp("learning-score")).toContain("No result can promote");
    expect(formatHelp("nope")).toContain("unknown command nope");
  });
});
