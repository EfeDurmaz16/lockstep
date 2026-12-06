// Live drift-matrix plants (truth/tools/plants.ts): truth reads the plants of a cell from the verdicts
// of the bench run that asked for it. The lines below are the ones the criteria wrote in a real merge
// run of the drift-matrix area (2026-11-23). Each test names one way the reading could lie.
import { describe, expect, it } from "vitest";
import { benchEnv } from "../core/paths.js";
import type { Verdict } from "../core/types.js";
import { DATASETS } from "../truth/datasets.js";
import { labelsDir } from "../truth/lock.js";
import { scoreTool } from "../truth/score.js";
import { readCell } from "../truth/tools/plants.js";

const verdict = (id: string, status: Verdict["status"], summaries: string[] = [], over: Partial<Verdict> = {}): Verdict => ({
  criterion: `drift-matrix/${id}` as Verdict["criterion"],
  version: 1,
  subject: "s-1",
  status,
  note: "",
  evidence: summaries.map((summary) => ({ kind: "exit" as const, summary })),
  ms: 1,
  ...over,
});

const DOCS_API = ["docs-api-removed", "docs-api-renamed", "docs-api-auth"];
const DM06_LINES = [
  "docs-check --base-url, correct API: exit 0, 0.3 s: {",
  "endpoint removed on the live API (items.md): exit 1, reported",
  "response field renamed on the live API (order.md): exit 0, not reported",
  "public endpoint now answers 401 (health.md): exit 0, not reported",
];

describe("live drift-matrix plants", () => {
  it("read each docs-against-API plant from its own line, not from the row's status", () => {
    const reading = readCell("docs-vs-api", DOCS_API, [verdict("DM-06", "fail", DM06_LINES)]);
    expect([...reading.measured]).toEqual([["docs-api-removed", true], ["docs-api-renamed", false], ["docs-api-auth", false]]);
  });

  it("take the missed docs-against-SDK plants from the list, and nothing when the count disagrees", () => {
    const line = (text: string) => [verdict("DM-07", "fail", ["docs-check buyer --spec --sdk ts --sdk py: exit 1, 0.6 s: {", text])];
    const sdk = ["docs-sdk-method", "docs-sdk-field", "docs-sdk-argument"];
    expect([...readCell("docs-vs-sdk", sdk, line("4 of 5 plants reported (D2 renamed response field); 2 of 2 controls clean")).measured]).toEqual([["docs-sdk-method", true], ["docs-sdk-field", false], ["docs-sdk-argument", true]]);
    // D4 and D5 are the docs-against-spec cell's plants: the same line, the other cell.
    expect([...readCell("docs-vs-spec", ["docs-spec-enum", "docs-spec-json-field"], line("3 of 5 plants reported (D4 enum value the spec does not allow, D5 response field the schema does not have); 2 of 2 controls clean")).measured]).toEqual([["docs-spec-enum", false], ["docs-spec-json-field", false]]);
    expect(readCell("docs-vs-sdk", sdk, line("3 of 5 plants reported (D2 renamed response field); 2 of 2 controls clean")).measured.size).toBe(0);
  });

  it("measure nothing from a row that could not run or that changed version", () => {
    expect(readCell("mcp-vs-sdk", ["mcp-drops-email"], [verdict("DM-09", "unknown")]).measured.size).toBe(0);
    expect(readCell("mcp-vs-sdk", ["mcp-drops-email"], []).measured.size).toBe(0);
    const bumped = readCell("mcp-vs-sdk", ["mcp-drops-email"], [verdict("DM-09", "pass", [], { version: 3 })]);
    expect(bumped.measured.size).toBe(0);
    expect(bumped.why).toMatch(/version 3/);
    // Evidence data { plant, caught } is read at any version and wins over the status.
    const data = verdict("DM-09", "pass", [], { version: 3, evidence: [{ kind: "exit", summary: "planted", data: { plant: "mcp-drops-email", caught: false } }] });
    expect([...readCell("mcp-vs-sdk", ["mcp-drops-email"], [data]).measured]).toEqual([["mcp-drops-email", false]]);
  });

  it("score a cell live only where a plant was measured, and keep the regrade's verdict for the rest", async () => {
    const sets = DATASETS.find((dataset) => dataset.id === "wire/drift-matrix/plants")!.sets(labelsDir(benchEnv().repoRoot));
    const cell = (name: string) => sets.find((set) => set.file.id.endsWith(`#${name}`))!;
    const run = { verdicts: [verdict("DM-08", "pass", [], { version: 2 }), verdict("DM-06", "fail", DM06_LINES), verdict("DM-09", "unknown", [], { version: 2 })], tier: "merge" as const };

    // cli-vs-sdk: DM-08 re-plants one of three. The regrade missed it (2 of 3); a pass now makes 3 of 3.
    const cli = await cell("cli-vs-sdk").live!(benchEnv(), run);
    expect(cli.get("cli-drops-carrier-unsampled")).toEqual({ caught: { "cli-drops-carrier-unsampled/reported": true } });
    expect(cli.get("cli-drops-email-sampled")?.note).toMatch(/^recorded at 9338690: .*1 of the 3 plants/);
    expect(scoreTool(cell("cli-vs-sdk").file, cli, "live").found).toBe(3);

    // docs-vs-api: the regrade missed all three; the removed endpoint is reported now.
    expect(scoreTool(cell("docs-vs-api").file, await cell("docs-vs-api").live!(benchEnv(), run), "live").found).toBe(1);

    // mcp-vs-sdk: DM-09 did not run to a verdict, so every output is the recorded one (run.ts then says mode recorded).
    const mcp = await cell("mcp-vs-sdk").live!(benchEnv(), run);
    expect([...mcp.values()].every((output) => output.note?.startsWith("recorded at 9338690"))).toBe(true);

    // published-vs-generated: nothing re-plants it, so it has no live source at all.
    expect(cell("published-vs-generated").live).toBeUndefined();
  });
});
