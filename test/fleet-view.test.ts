import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { judgedExit, toFleetV1, type FleetV1, type FleetV1Finding } from "../src/org/report/fleet-view.js";
import type { JudgedReport } from "../src/org/report/model.js";
import {
  buildHarbor,
  CORE,
  emptyLedgerReport,
  harborColumns,
  harborLimits,
  harborReport,
  hidden,
  inputLagReport,
  SPEC_FILE,
  typesReport,
  undocumentedMetrics,
} from "./fixtures/org-judged/report/harbor.js";

/** The bench's DRIFT filter (bench/criteria/fleet-report/fleet.ts), copied so a change there shows here. */
const DRIFT = (finding: FleetV1Finding): boolean => !/not-judged|info|release|not-published|unreleased|lag/i.test(`${finding.kind} ${finding.severity}`);
/** FR-10's route test: the first static path segment of one of the finding's operations. */
const segment = (operation: string): string => operation.split(" ")[1]!.replace(/\{\}/g, "").split("/").filter(Boolean)[0] ?? "\0";

describe("fleet view (lockstep.fleet/v1)", () => {
  const report = harborReport();
  const view = toFleetV1(report);

  it("FR-04: no drift row names the unread source, and every not-judged row names only it", () => {
    const opaque = view.findings.filter((row) => DRIFT(row) && row.surfaces.includes("sdk:opaque"));
    expect(opaque).toEqual([]);
    const notJudged = view.findings.filter((row) => /not-judged/.test(row.kind));
    expect(notJudged).toHaveLength(1);
    for (const row of notJudged) expect(row.surfaces).toEqual(["sdk:opaque"]);
    // The family-level row (a probe that needs a sandbox) is a note, not a finding about a surface.
    expect(view.notes.some((note) => /sandbox URL or a key/.test(note))).toBe(true);
    expect(view.surfaces.find((row) => row.id === "sdk:opaque")).toMatchObject({ judged: false, notJudged: expect.stringContaining("run time") });
  });

  it("FR-05: docs barely read give no undocumented row", () => {
    const thin = buildHarbor({
      columns: harborColumns().filter((column) => column.surface === "docs" || column.surface === "local/python").map((column) => ({ ...column, judged: column.surface === "docs" })),
      references: [{ family: "", from: { kind: "user-docs", link: `${CORE}/docs` }, operations: 1, coverage: 0.1, deprecatedCount: 0 }],
      findings: [hidden("sdk-calls-undocumented", undocumentedMetrics(), "local/python")],
      notJudged: [{ family: "", surface: "local/python", probe: "reference", code: "reference-too-thin", side: "input", detail: "the docs name 1 of 9 operations", evidence: [] }],
    });
    const rows = toFleetV1(thin).findings;
    expect(rows.filter((row) => /undocumented|not in the docs/i.test(`${row.kind} ${row.title}`))).toEqual([]);
    expect(rows.map((row) => row.kind)).toEqual(["not-judged"]);
  });

  it("FR-06: surfaces carry docs and sdk:<label>, and matrix rows count what each SDK covers of the docs", () => {
    const docs = view.surfaces.find((row) => row.id === "docs" || row.id.startsWith("docs"));
    expect(docs).toBeDefined();
    const sdks = view.surfaces.filter((row) => row.id.startsWith("sdk:"));
    expect(sdks.map((row) => [row.id, row.label])).toEqual([["sdk:node", "node"], ["sdk:python", "python"], ["sdk:opaque", "opaque"]]);
    const covered = (id: string): number => view.matrix.filter((row) => row.presentIn.includes(docs!.id) && row.presentIn.includes(id)).length;
    const expected = (surface: string): number => report.matrix.rows.filter((row) => row.presentIn.includes("docs") && row.presentIn.includes(surface)).length;
    expect(covered("sdk:node")).toBe(expected("local/node"));
    expect(covered("sdk:python")).toBe(expected("local/python"));
    expect(covered("sdk:node")).toBe(3);
    expect(view.matrix).toHaveLength(report.matrix.rows.length);
    expect(view.matrix.find((row) => row.path === "/v1/shipments")).toMatchObject({ missingIn: ["sdk:node"], shape: "POST /v1/shipments" });
  });

  it("FR-08: each surface carries its release state from the inventory", () => {
    expect(view.surfaces.find((row) => row.id === "sdk:node")?.release?.state).toBe("not-published");
    expect(view.surfaces.find((row) => row.id === "sdk:node")?.package).toMatchObject({ system: "npm", name: "harbor-node", version: "2.3.1" });
  });

  it("FR-10: every drift row has, per side, a file and line that carry the route, plus blame and fingerprint", () => {
    const roots: Record<string, string> = Object.fromEntries(view.surfaces.map((row) => [row.id, row.source]));
    const drift = view.findings.filter(DRIFT);
    expect(drift.length).toBe(2);
    for (const finding of drift) {
      const sides = new Set([...finding.surfaces, ...finding.evidence.map((item) => item.surface)]);
      expect(sides.has("spec")).toBe(true);
      for (const side of sides) {
        const carried = finding.evidence.filter((item) => item.surface === side).some((item) => {
          if (!item.file || !item.line) return false;
          const file = side === "spec" ? SPEC_FILE : join(roots[side] ?? "", item.file);
          const line = readFileSync(file, "utf8").split("\n")[item.line - 1] ?? "";
          return finding.operations.some((operation) => line.includes(segment(operation)));
        });
        expect(carried, `${finding.id} ${side}`).toBe(true);
      }
      expect(finding.blame).toBe("sdk");
      expect(finding.fingerprint).toMatch(/^lsf_[0-9a-f]{16}$/);
    }
  });

  it("DM-05: a field-name row names both fields in the findings JSON", () => {
    const text = JSON.stringify(toFleetV1(typesReport()).findings);
    expect(text).toMatch(/\bcreated\b(?!_)/);
    expect(text).toMatch(/created_at/);
  });

  it("keeps each shown kernel finding unchanged, and the grouped members under their head", () => {
    const kernels = view.findings.flatMap((row) => row.kernels);
    for (const row of report.findings.filter((finding) => finding.disposition === "shown")) expect(kernels).toContainEqual(row.finding);
    const lag = inputLagReport();
    const head = toFleetV1(lag).findings.find((row) => row.judgedKind === "api-version-lag")!;
    const member = lag.findings.find((row) => row.hiddenBecause === "grouped-under-cause")!;
    expect(head.kernels.map((finding) => finding.fingerprint)).toEqual([head.fingerprint, member.finding.fingerprint]);
    const notJudged = view.findings.find((row) => row.kind === "not-judged")!;
    expect(notJudged.kernels).toHaveLength(1);
    expect(notJudged.kernels[0]).toMatchObject({ tool: "fleet", kind: "not-judged", subject: "sdk:opaque", blame: "input", severity: "info", anchors: ["reason:dynamic-dispatch"] });
  });

  it("states the verdict and the exit code the command returns", () => {
    expect(view.summary).toMatchObject({ verdict: "drift", exit: 1, operations: 14 });
    expect(judgedExit(report)).toBe(1);
    expect(view.summary.findings.high).toBe(1);
    expect(view.summary.inEverySurface).toBe(report.matrix.rows.filter((row) => row.presentIn.includes("local/node") && row.presentIn.includes("local/python")).length);
    const quiet = toFleetV1(emptyLedgerReport());
    expect(quiet.summary).toMatchObject({ verdict: "no-drift", exit: 0 });
    expect(quiet.summary.reason).toMatch(/held back/);
    const partial = buildHarbor({ limits: harborLimits({ complete: false, stoppedBy: "budget" }) });
    expect(toFleetV1(partial).summary).toMatchObject({ verdict: "cannot-judge", exit: 2 });
    const unread = buildHarbor({ columns: harborColumns().map((column) => (column.kind === "sdk" ? { ...column, judged: false } : column)), findings: [] });
    expect(judgedExit(unread)).toBe(2);
  });

  it("is the same view from the same report, with ids in order and the report's digest", () => {
    const again: FleetV1 = toFleetV1(JSON.parse(JSON.stringify(report)) as JudgedReport);
    expect(again).toEqual(view);
    expect(view.schema).toBe("lockstep.fleet/v1");
    expect(view.findings.map((row) => row.id)).toEqual(view.findings.map((_, index) => `F${String(index + 1).padStart(2, "0")}`));
    expect(view.digest).toBe(report.digest);
    expect(view.reference).toBe("spec");
  });
});
