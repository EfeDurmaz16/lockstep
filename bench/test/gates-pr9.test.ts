// The PR 9 gate scorers (bench/gates/pr9.ts): every row of bench/data/gates/pr9.json has a scorer of its
// name, the blame rows run the triangulator of the build under test (a stand-in dist here) and refuse a
// build without one, a rubric row is 1 only when every verdict passes, a row whose data is not written
// says so instead of a number, and a plant scorer reads only the planted block.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { checkGates, SCORERS, type GateFile, type GateInputs } from "../gates/check.js";
import { builtBlameRunner, rubricMeasure } from "../gates/pr9.js";
import { dataPath, repoRoot } from "../core/paths.js";
import type { Verdict } from "../core/types.js";
import { scoreBlame, type BlameCase } from "../truth/tools/blame.js";
import { CannotScore } from "../truth/tools/org.js";

const root = mkdtempSync(join(tmpdir(), "gates-pr9-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

function write(path: string, body: string): void {
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, body);
}

const verdict = (status: Verdict["status"], subject = "s"): Verdict => ({ criterion: "drift-matrix/DM-07", version: 1, subject, status, note: status, evidence: [], ms: 0 });

/** A dist with a triangulator that blames the sdk claims whose value differs from the spec's, and the lineage it was given. */
function standInDist(): string {
  const dist = join(root, "dist", "src");
  write(join(dist, "cli.js"), "");
  write(
    join(dist, "triangulate", "blame.js"),
    `export function triangulate(claims, options) {
  const spec = claims.find((claim) => claim.artifact === "spec");
  const odd = claims.filter((claim) => claim.artifact !== "spec" && spec && claim.value !== spec.value && claim.lineage === "built");
  return { disagreements: odd.length ? [{ verdict: { blamed: odd.map((claim) => claim.artifact) } }] : [], agreed: 0, singleVoice: 0 };
}
`,
  );
  write(join(dist, "triangulate", "lineage.js"), `export function lineageOf(artifact, facts) { return facts.built && facts.built[artifact] ? "built" : "own"; }\n`);
  return join(dist, "cli.js");
}

const blameCase = (id: string, split: "tune" | "heldout", control: boolean, sdkValue: string, built: boolean, blamed: string[]): BlameCase => ({
  id,
  split,
  control,
  title: id,
  key: { operation: "GET /v1/a", aspect: "query-param", name: "q" },
  claims: [
    { artifact: "spec", pin: "p", value: "x", evidenceClass: "static-resolved", at: "spec.yaml:1", expectedLineage: "" },
    { artifact: "sdk:node", pin: "p", value: sdkValue, evidenceClass: "static-resolved", at: "a.ts:1", expectedLineage: "" },
  ],
  lineageFacts: { built: built ? { "sdk:node": { fromSpec: "d" } } : {} },
  expected: { blamed: blamed as BlameCase["expected"]["blamed"], blame: "", rule: "" },
  link: "",
});

describe("PR 9 gate scorers", () => {
  it("registers a scorer for every row of bench/data/gates/pr9.json but the founder row", () => {
    const file = JSON.parse(readFileSync(dataPath("gates/pr9.json", repoRoot()), "utf8")) as GateFile;
    const missing = file.rows.filter((row) => row.scorer !== "founder" && !SCORERS[row.scorer]).map((row) => row.scorer);
    expect(missing).toEqual([]);
  });

  it("scores blame with the build's own lineageOf and triangulate, and refuses a build without them", async () => {
    const run = await builtBlameRunner(standInDist());
    const cases = [
      blameCase("right", "tune", false, "y", true, ["sdk:node"]),
      blameCase("control", "heldout", true, "x", true, []),
      // lineageOf says "own", so the stand-in blames nothing: wrong against the label.
      blameCase("wrong", "heldout", false, "y", false, ["sdk:node"]),
    ];
    const score = scoreBlame(cases, run);
    expect(score.correct).toBe(2);
    expect(score.bySplit.heldout).toEqual({ cases: 2, correct: 1 });
    expect(score.controlsBlamed).toBe(0);
    expect(score.wrong.map((item) => item.id)).toEqual(["wrong"]);
    await expect(builtBlameRunner(join(root, "nowhere", "cli.js"))).rejects.toBeInstanceOf(CannotScore);
  });

  it("gives a rubric row 1 only when every verdict passes", () => {
    expect(rubricMeasure("r", [verdict("pass"), verdict("not-applicable", "t")]).value).toBe(1);
    expect(rubricMeasure("r", [verdict("pass"), verdict("partial", "t")]).value).toBe(0);
    expect(rubricMeasure("r", [verdict("fail")]).value).toBe(0);
    expect(() => rubricMeasure("r", [verdict("pass"), verdict("unknown", "t")])).toThrow(CannotScore);
    expect(() => rubricMeasure("r", [verdict("not-applicable")])).toThrow(CannotScore);
    expect(() => rubricMeasure("r", [])).toThrow(CannotScore);
  });

  it("reports rows whose data is not written as cannot run, with the missing file named", async () => {
    const dataDir = join(root, "data");
    write(join(dataDir, "corpus", "docs-sites.lock.json"), JSON.stringify({ sites: [{ id: "resend", url: "u", platform: null, snapshot: { state: "pending", date: null, pages: null, archiveSha256: null, path: null } }] }));
    write(join(dataDir, "plants", "docs", "plants.json"), JSON.stringify({ spec: "s", plants: [], controls: [], missing: { languages: ["java"] } }));
    const inputs: GateInputs = { repoRoot: root, lockstepCli: join(root, "no-cli.js"), storeDir: root, labelsDir: join(dataDir, "labels"), dataDir };
    const rows = (["judged-share", "docs-false-errors", "gold-drift", "docs-speed-cold", "docs-plants-static", "surface-finding-precision"] as const).map((scorer, index) => ({ id: `R${index}`, dataset: "d", scorer, metric: "m", op: ">=" as const, value: 1, today: "", note: "" }));
    const results = await checkGates({ schema: "bench.gates/v1", pr: 9, rows }, "all", inputs);
    expect(results.map((result) => result.status)).toEqual(rows.map(() => "cannot-run"));
    expect(results.map((result) => result.why)).toEqual([
      expect.stringContaining("snapshots are not taken (resend"),
      expect.stringContaining("labels/wire/docs/blocks300.json does not exist"),
      expect.stringContaining("labels/wire/docs/gold-drift.json does not exist"),
      expect.stringContaining("no perf budget docs-5000"),
      expect.stringContaining("no static-tier plant (java"),
      expect.stringContaining("surface/findings.json does not exist"),
    ]);
  });
});
