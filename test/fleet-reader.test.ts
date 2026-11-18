// The fleet seam of design section 6: with the reader's hooks, buildFleet judges a surface by the
// reader's judgment (not its confidence level or the fleet median), reports an SDK as lacking an
// operation only when the absence is proven, and calls nothing undocumented on a thin reference.
// test/fleet.test.ts keeps the behavior without the hooks.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { fleetReport, runFleet } from "../src/routes/command.js";
import { buildFleet, type FleetReaderHooks, type SurfaceInput, type SurfaceRoute } from "../src/routes/fleet.js";

const DIR = resolve("test/fixtures/read/claims/fleet");
const NOW = new Date("2026-11-18T00:00:00Z");
const scratch: string[] = [];
afterAll(() => {
  for (const dir of scratch) rmSync(dir, { recursive: true, force: true });
});

function route(verb: SurfaceRoute["verb"], path: string): SurfaceRoute {
  return { verb, path, query: [], body: [], paramsKnown: false, file: "src.x", line: 1 };
}
function sdk(id: string, routes: SurfaceRoute[]): SurfaceInput {
  return { id: `sdk:${id}`, kind: "sdk", label: id, source: id, routes, confidence: { ratio: 1, level: "high", extracted: routes.length, unparsed: 0 } };
}
const spec = (routes: SurfaceRoute[]): SurfaceInput => ({ id: "spec", kind: "spec", label: "spec", source: "spec.yaml", routes });
const hooks = (overrides: Partial<FleetReaderHooks> = {}): FleetReaderHooks => ({ judged: () => ({ judged: true }), absent: () => "proven", referenceCovers: () => true, ...overrides });
const DRIFT = /verb-drift|prefix-drift|missing-in-sdk|param-drift|undocumented|sdk-only/;

describe("buildFleet with the reader's hooks", () => {
  const routes = [route("GET", "/notes"), route("POST", "/notes"), route("GET", "/notes/{id}"), route("GET", "/tags")];

  it("builds no drift from a source the reader does not judge, and says why", () => {
    const report = buildFleet([sdk("a", routes.slice(0, 3)), sdk("b", [route("GET", "/notes")]), spec(routes)], {
      now: NOW,
      reader: hooks({ judged: (id) => (id === "sdk:b" ? { judged: false, reason: "1 of 9 sites read, under the 0.8 bar (call-style-unread)" } : { judged: true }) }),
    });
    expect(report.surfaces.find((surface) => surface.id === "sdk:b")).toMatchObject({ judged: false, notJudged: "not judged: 1 of 9 sites read, under the 0.8 bar (call-style-unread)" });
    expect(report.findings.filter((finding) => finding.surfaces.includes("sdk:b")).map((finding) => finding.kind)).toEqual(["not-judged"]);
    expect(report.findings.filter((finding) => DRIFT.test(finding.kind)).flatMap((finding) => finding.surfaces)).toEqual(["sdk:a"]);
  });

  it("leaves an unproven absence out of missing-in-sdk and counts it in one not-confirmed line per surface", () => {
    const report = buildFleet([sdk("a", routes.slice(0, 2)), spec(routes)], { now: NOW, reader: hooks({ absent: (_, shape) => (shape === "GET /notes/{}" ? "unproven" : "proven") }) });
    const missing = report.findings.filter((finding) => finding.kind === "missing-in-sdk");
    expect(missing.flatMap((finding) => finding.operations)).toEqual(["GET /tags"]);
    const line = report.findings.filter((finding) => finding.kind === "low-confidence");
    expect(line).toHaveLength(1);
    expect(line[0]).toMatchObject({ severity: "info", title: "1 operation(s) not confirmed absent in a", operations: ["GET /notes/{}"], surfaces: ["sdk:a"] });
  });

  it("calls nothing undocumented or SDK-only when the reference does not cover what the SDKs send", () => {
    const docs: SurfaceInput = { id: "docs", kind: "docs", label: "docs", source: "docs", routes: [route("GET", "/health")] };
    const thin = buildFleet([sdk("a", routes), sdk("b", routes.slice(0, 3)), docs], { now: NOW, reader: hooks({ referenceCovers: () => false }) });
    expect(thin.findings.map((finding) => finding.kind)).not.toContain("undocumented");
    expect(thin.findings.map((finding) => finding.kind)).not.toContain("sdk-only");
    const covered = buildFleet([sdk("a", routes), sdk("b", routes.slice(0, 3)), docs], { now: NOW, reader: hooks() });
    expect(covered.findings.map((finding) => finding.kind)).toContain("undocumented");
  });

  it("judges a small SDK the reader read well, where the fleet median would not", () => {
    const many = Array.from({ length: 20 }, (_, index) => route("GET", `/x/${index}`));
    const inputs = [sdk("a", many), sdk("b", many), sdk("c", many.slice(0, 3))];
    expect(buildFleet(inputs, { now: NOW }).surfaces.find((surface) => surface.id === "sdk:c")!.judged).toBe(false);
    expect(buildFleet(inputs, { now: NOW, reader: hooks() }).surfaces.find((surface) => surface.id === "sdk:c")!.judged).toBe(true);
  });
});

describe("fleet with the reader, on real sources", () => {
  const sources = ["notes=" + join(DIR, "notes-js"), "witnessed=" + join(DIR, "witnessed-js"), "opaque=" + join(DIR, "opaque-js")];

  it("gives 0 drift findings from an unread source and a true not-judged line about it alone", async () => {
    const { report } = await fleetReport({ sources, spec: join(DIR, "notes.yaml"), json: false, registry: false, now: NOW, reader: true });
    expect(report.surfaces.map((surface) => `${surface.id} ${surface.judged}`)).toEqual(["sdk:notes true", "sdk:witnessed true", "sdk:opaque false", "spec true"]);
    // The fetch with a URL built from configuration is an unread site of the evaluator (PR 4 integration), so the
    // source ends call-style-unread; under the old extractors alone that call was dropped and it read as no-http-sites.
    expect(report.surfaces.find((surface) => surface.id === "sdk:opaque")!.notJudged).toMatch(/^not judged: 0 of 4 sites read, .*\(call-style-unread\)$/);
    expect(report.findings.filter((finding) => finding.surfaces.includes("sdk:opaque")).map((finding) => finding.kind)).toEqual(["not-judged"]);
    expect(report.findings.filter((finding) => finding.kind === "not-judged").flatMap((finding) => finding.surfaces)).toEqual(["sdk:opaque"]);
  });

  it("does not call a route missing whose path a string literal names, and proves the one nothing names", async () => {
    const { report } = await fleetReport({ sources, spec: join(DIR, "notes.yaml"), json: false, registry: false, now: NOW, reader: true });
    const missing = report.findings.filter((finding) => finding.kind === "missing-in-sdk");
    expect(missing.map((finding) => `${finding.operations.join(",")} in ${finding.surfaces.join(",")}`)).toEqual(["GET /tags in sdk:notes,sdk:witnessed"]);
    expect(missing[0]!.severity).toBe("high");
    expect(report.findings.find((finding) => finding.kind === "low-confidence")).toMatchObject({ title: "1 operation(s) not confirmed absent in witnessed", operations: ["POST /notes/{}/archive"], surfaces: ["sdk:witnessed"] });
  });

  it("gives no undocumented finding from docs that name one route, and does once the docs cover the SDK", async () => {
    const thin = await fleetReport({ sources: ["notes=" + join(DIR, "notes-js")], docs: join(DIR, "docs-landing"), json: false, registry: false, now: NOW, reader: true });
    expect(thin.report.findings.filter((finding) => /undocumented|sdk-only/.test(finding.kind))).toEqual([]);
    expect(thin.report.notes.join(" ")).toMatch(/The docs list 1 operation\(s\), under 80% of the distinct requests the judged SDKs send/);
    const full = await fleetReport({ sources: ["notes=" + join(DIR, "notes-js")], docs: join(DIR, "docs-full"), json: false, registry: false, now: NOW, reader: true });
    expect(full.report.findings.filter((finding) => finding.kind === "undocumented").flatMap((finding) => finding.operations)).toEqual(["GET /notes/{}/history"]);
  });

  it("prints not judged with the reason in the text report and exits 2 when only one source can be compared", async () => {
    const out = mkdtempSync(join(tmpdir(), "fleet-reader-"));
    scratch.push(out);
    const result = await runFleet({ sources: ["notes=" + join(DIR, "notes-js"), "opaque=" + join(DIR, "opaque-js")], json: false, registry: false, out, reader: true });
    expect(result.exitCode).toBe(2);
    expect(result.stdout).toMatch(/opaque: not compared, not judged: .*\(call-style-unread\)/);
  });
});
