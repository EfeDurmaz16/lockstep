// `analyze <spec> --out <file>` after the flip (design-pr3 3.15, G4.4): a path ending in .json gets the legacy
// ir.json (the resolved legacy view) and a one-line notice on stderr; any other path gets graph.ndjson. Bench
// reads `analyze <spec> --out <kit>/.bench-ir.json` as a legacy IR when a kit has no ir.json
// (bench/core/kits.ts), so the file must be the view the differential test classifies against v1: the same
// differences, every one an intended delta, and v1's omitted and degraded lists. Runs the built CLI from a
// scratch directory, so no project file is picked up.
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { graphDigest } from "../src/graph/hash.js";
import { legacyApi } from "../src/graph/legacy.js";
import { lowerApi } from "../src/graph/lower.js";
import { readGraph } from "../src/graph/serialize.js";
import type { ApiIR } from "../src/ir.js";
import { loadApi } from "../src/source/load.js";
import { comparable, compareSpec, deepDiff, pathText } from "./support/graph-diff.js";
import { deltaCounts } from "./support/parse-v1/deltas.js";

const CLI = resolve("dist/src/cli.js");
const SPECS = ["examples/harbor/openapi.yaml", "examples/widget/openapi.yaml", "test/fixtures/graph/response-ref.yaml", "test/fixtures/openrouter-management-auth.yaml"];
const scratch = mkdtempSync(join(tmpdir(), "lockstep-analyze-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

function analyze(spec: string, out: string): { status: number | null; stdout: string; stderr: string } {
  const run = spawnSync(process.execPath, [CLI, "analyze", resolve(spec), "--out", out], { cwd: scratch, encoding: "utf8" });
  return { status: run.status, stdout: run.stdout, stderr: run.stderr };
}

describe.skipIf(!existsSync(CLI))("analyze --out", () => {
  for (const spec of SPECS) {
    it(`${spec}: a .json path is the legacy view bench reads, equal to v1 but for intended deltas`, () => {
      const out = join(scratch, spec.replace(/\W+/g, "-"), ".bench-ir.json");
      const run = analyze(spec, out);
      expect(run.status, run.stderr).toBe(0);
      expect(run.stderr.trim().split("\n").filter((line) => line.startsWith("analyze:"))).toHaveLength(1);
      expect(JSON.parse(run.stdout)).toMatchObject({ operations: expect.any(Number) });
      const file = JSON.parse(readFileSync(out, "utf8")) as ApiIR;
      // The file is the product's legacy view, written as JSON.
      expect(file).toEqual(JSON.parse(JSON.stringify(legacyApi(resolve(spec), { text: readFileSync(spec, "utf8") }))));
      // Against v1 in ref-normal form it differs exactly where the differential found intended deltas.
      const comparison = compareSpec(resolve(spec));
      const { unexplained } = deltaCounts(comparison.entries, comparison.context);
      expect(unexplained.map((entry) => pathText(entry.path))).toEqual([]);
      const { inlined: _a, collapsed: _b, ...v1 } = comparable(comparison.context.v1);
      const { inlined: _c, collapsed: _d, ...fromFile } = comparable(file);
      expect(deepDiff(v1, fromFile).map((entry) => pathText(entry.path))).toEqual(deepDiff(comparison.context.sides.a, comparison.context.sides.b).map((entry) => pathText(entry.path)));
      // And it lists what v1 listed, in v1's order.
      expect(file.omitted ?? []).toEqual(JSON.parse(JSON.stringify(comparison.context.v1.omitted ?? [])));
      expect(file.degraded ?? []).toEqual(JSON.parse(JSON.stringify(comparison.context.v1.degraded ?? [])));
    }, 60_000);
  }

  it("any other path gets graph.ndjson, which reads back to the same graph", () => {
    const spec = "examples/harbor/openapi.yaml";
    const out = join(scratch, "harbor", "graph.ndjson");
    const run = analyze(spec, out);
    expect(run.status, run.stderr).toBe(0);
    expect(run.stderr).not.toMatch(/^analyze:/m);
    const graph = readGraph(readFileSync(out, "utf8"));
    expect(graphDigest(graph)).toBe(graphDigest(lowerApi(loadApi(resolve(spec), { text: readFileSync(spec, "utf8") }))));
  }, 60_000);
});
