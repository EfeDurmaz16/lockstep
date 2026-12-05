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
    expect(help).toContain("parity [kit] [--surfaces a,b] [--shard i/n] [--jobs n] [--record] [--json]");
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
    // check on the evidence engine: what is judged, what a live target may receive, and what the exit codes mean.
    expect(formatHelp("check")).toContain("judges what\nwent over HTTP against the spec itself");
    expect(formatHelp("check")).toContain("--base-url <url> (alias --against) checks a live API instead");
    expect(formatHelp("check")).toContain("only GET and HEAD are sent");
    expect(formatHelp("check")).toContain("no subject process ever holds it");
    expect(formatHelp("check")).toContain("Exit 2: cannot judge");
    expect(formatHelp("check")).not.toContain("four sampled checks");
    expect(formatHelp("generate")).toContain("source copy at openapi.yaml");
    expect(formatHelp("check")).toContain("operations that could not be proven\nare listed, they do not fail it");
    expect(formatHelp("generate")).toContain("source copy at openapi.yaml or schema.graphql");
    expect(formatHelp("generate")).toContain("selected input text");
    expect(formatHelp("generate")).toContain("--mcp is still parsed and changes nothing");
    expect(formatHelp("generate")).not.toContain("dispatch branch");
    expect(formatHelp("upgrade")).toContain("--accept");
    expect(formatHelp("trust")).toContain("GET only");
    expect(formatHelp("diff")).toContain("--observe --base-url");
    expect(formatHelp("quality-pass")).toContain("never invokes a model");
    expect(formatHelp("nope")).toContain("unknown command nope");
  });
});
