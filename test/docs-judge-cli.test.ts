// CLI judge (design PR 9 section 4.5, stage E1). The CLI assertions of test/docs-check-sdk.test.ts, ported onto a
// SurfaceInventory of the same commander fixture CLI (test/fixtures/docs-check (cli/src/index.mjs)), written by hand
// in the shape surface-audit/static.ts produces.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { cliJudge } from "../src/docs/judge/cli.js";
import type { Observation } from "../src/docs/judge/types.js";
import { createRuntimeContext } from "../src/runtime/context.js";
import type { SurfaceInventory } from "../src/surface-audit/types.js";
import { E1_DIR, loadModel } from "./fixtures/docs/models/e1/model.js";

const ctx = createRuntimeContext();
const inventory = JSON.parse(readFileSync(join(E1_DIR, "cli-inventory.json"), "utf8")) as SurfaceInventory;

function of(observation: Observation, block: string) {
  return observation.issues.filter((issue) => issue.blocks.includes(block)).map((issue) => [issue.kind, issue.expected]);
}

describe("CLI examples against the CLI's inventory", async () => {
  const observation = await cliJudge.run({ model: loadModel("cli.json"), sdks: [], cli: { artifact: "cli:parcel", bin: "parcel", inventory }, ctx, set: {} });

  it("unknown-cli-command and unknown-cli-flag, with the nearest name", () => {
    expect(of(observation, "typo-command")).toEqual([["unknown-cli-command", "send"]]);
    expect(of(observation, "typo-flag")).toEqual([["unknown-cli-flag", "--subject"]]);
  });

  it("missing-required for a required option the call leaves out", () => {
    expect(of(observation, "missing-subject")).toEqual([["missing-required", "--subject"]]);
    expect(of(observation, "missing-to")).toEqual([["missing-required", "--to"]]);
    expect(of(observation, "equals-form")).toEqual([]);
  });

  it("accepts global flags and positional args", () => {
    expect(of(observation, "global-flag")).toEqual([]);
  });

  it("a call to another binary is not this CLI's to judge", () => {
    expect(observation.notJudged).toEqual([expect.objectContaining({ block: "other-bin", reason: "no-reference" })]);
    expect(observation.judged).toHaveLength(6);
  });

  it("evidence is static-resolved, no blame fixed", () => {
    for (const issue of observation.issues) {
      expect(issue.evidence.map((evidence) => evidence.class)).toEqual(["static-resolved", "static-resolved"]);
      expect(issue.blame).toBeUndefined();
    }
  });
});

describe("without an inventory", () => {
  it("every CLI block is no-reference", async () => {
    const observation = await cliJudge.run({ model: loadModel("cli.json"), sdks: [], ctx, set: {} });
    expect(observation.judged).toEqual([]);
    expect(new Set(observation.notJudged.map((row) => row.reason))).toEqual(new Set(["no-reference"]));
  });
});

describe("the inventory entry a CLI call runs (binding a CLI tab to its operation)", () => {
  it("walks command words, then literal positionals that name a subcommand", async () => {
    const { cliEntryOf, commandTree } = await import("../src/docs/judge/cli.js");
    const tree = commandTree(inventory, "parcel");
    const first = inventory.entries.find((entry) => entry.kind === "command" && entry.name.split(/\s+/).length >= 2)!;
    const words = first.name.split(/\s+/);
    expect(cliEntryOf(tree, { command: words, positionals: [] })?.name).toBe(first.name);
    expect(cliEntryOf(tree, { command: [words[0]!], positionals: words.slice(1).map((word) => ({ t: "lit" as const, v: word })) })?.name).toBe(first.name);
    expect(cliEntryOf(tree, { command: ["no-such-command"], positionals: [] })).toBeUndefined();
  });
});
