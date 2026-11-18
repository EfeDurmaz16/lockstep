import { describe, expect, it } from "vitest";
import { formatLabHelp, LAB_COMMANDS } from "../../lab/commands.js";
import { LAB_HELP } from "../../lab/help.js";

// The lab help the lockstep CLI used to print under help --all, now under pnpm bench lab help.
describe("bench lab help", () => {
  it("lists every moved lab command", () => {
    const help = formatLabHelp();
    for (const name of [
      "campaign", "generation-lab", "learning-score", "kit-benchmark", "kit-panel", "dx-score", "incident-rules",
      "compare-raw", "compare-b", "compare-mech", "compare-fresh", "mcp-eval", "mcp-bakeoff", "docs-run",
      "types", "patrol", "polar-read", "polar-compare", "ci-proof", "drift",
    ]) {
      expect(LAB_COMMANDS.some((command) => command.name === name), name).toBe(true);
      expect(help).toContain(`  ${name}`);
    }
    expect(help).toContain("types <file.d.ts|.pyi>");
    expect(help).toContain("patrol [--date");
  });

  it("explains a moved command", () => {
    expect(formatLabHelp("learning-score")).toContain("No result can promote");
    expect(formatLabHelp("dx-score")).toContain("bench/lab/docs/dx-spec.md");
    expect(formatLabHelp("mcp-eval")).toContain("no model is run");
    expect(LAB_HELP["patrol"]).toContain("pnpm bench lab patrol");
    expect(formatLabHelp("nope")).toContain("unknown lab command nope");
  });
});
