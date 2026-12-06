import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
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
import { SDK } from "./fixtures/org-judged/core/harbor.js";
import { copyOf, judgeDoor, smallSdks, type DoorRun } from "./fixtures/org-judged/door.js";
import { typedClaimsFleetFixtures, typedFleetFixtures } from "./helpers/read.js";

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
    // Nothing clears the bar while opaque is not judged: the run cannot say no drift (docs/fleet.md), and says why.
    const held = toFleetV1(emptyLedgerReport());
    expect(held.summary).toMatchObject({ verdict: "cannot-judge", exit: 2 });
    expect(held.summary.reason).toMatch(/opaque could not be judged/);
    const empty = emptyLedgerReport();
    const judgedOnly = { ...empty, notJudged: empty.notJudged.filter((row) => row.surface !== "local/opaque"), matrix: { ...empty.matrix, columns: empty.matrix.columns.filter((column) => column.surface !== "local/opaque") } };
    // Every source judged, nothing shown, and candidates the show rule held back: the run declined to judge them, so it
    // cannot say "no drift" either (review S1), and says how many it held back.
    const quiet = toFleetV1(judgedOnly);
    expect(quiet.summary).toMatchObject({ verdict: "cannot-judge", exit: 2 });
    expect(judgedExit(judgedOnly)).toBe(2);
    expect(quiet.summary.reason).toMatch(/^No difference clears the measured bar, but \d+ candidate differences are held back/);
    // No candidate at all: "no drift" and 0. Candidates the user's own baseline hid are a decision, not a doubt: also 0.
    const clean = { ...judgedOnly, findings: judgedOnly.findings.filter((row) => row.disposition !== "hidden") };
    expect(toFleetV1(clean).summary).toMatchObject({ verdict: "no-drift", exit: 0 });
    const baselined = { ...judgedOnly, findings: judgedOnly.findings.map((row) => (row.disposition === "hidden" ? { ...row, hiddenBecause: "baseline" as const } : row)) };
    expect(toFleetV1(baselined).summary).toMatchObject({ verdict: "no-drift", exit: 0 });
    expect(toFleetV1(baselined).summary.reason).toMatch(/held back with the reason in report.json/);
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

// The cases below came from test/fleet.test.ts and test/fleet-reader.test.ts, which drove routes/fleet.ts buildFleet
// (removed in PR 10). Each now runs the fleet door (explicitInventory, buildJudgedReport) on real source folders,
// with every reader kind passing the precision bar, and asserts the kind the old case asserted, or what the judged
// tier says instead. The reference of an SDK-only fleet is now the consensus of the judged SDKs (view reference
// "majority"); docs that name fewer than 20 operations are not a reference.
const shownKinds = (run: DoorRun): string[] => run.view.findings.filter((row) => row.disposition === "shown").map((row) => `${row.kind} ${row.surfaces.join(",")} ${row.operations.join(",")}`);

describe("fleet door: six SDKs and docs (ported from test/fleet.test.ts)", async () => {
  const typed = typedFleetFixtures();
  afterAll(() => typed.remove());
  const run = await judgeDoor(typed.dir, ["node=node", "python=python", "go=go", "php=php", "ruby=ruby", "java=java"], { docs: "docs" });
  const rows = (kind: string) => run.view.findings.filter((row) => row.kind === kind);

  it("reports the verb disagreement with evidence on both sides", () => {
    const [finding] = rows("verb-drift");
    expect(finding).toMatchObject({ severity: "high", surfaces: ["sdk:node"], operations: ["GET /user/history"] });
    expect(finding!.evidence).toContainEqual(expect.objectContaining({ surface: "sdk:node", file: "lib/user.ts", line: 20 }));
    // The other side is the consensus the five agreeing SDKs make, with the line of one of them.
    expect(finding!.evidence.find((item) => item.surface === "consensus")).toMatchObject({ where: "GET /user/history", line: expect.any(Number) });
  });

  it("reports the stray /v1 prefix once, not also as a missing route", () => {
    expect(rows("prefix-drift").map((row) => `${row.surfaces.join(",")} ${row.operations.join(",")}`)).toEqual(["sdk:node GET /user/logout"]);
    expect(run.view.findings.filter((row) => row.operations.some((operation) => operation.endsWith("/user/logout")))).toHaveLength(1);
    expect(run.view.matrix.filter((row) => row.shape.endsWith("/user/logout")).every((row) => row.missingIn.length === 0)).toBe(true);
  });

  it("names the one SDK that lacks a route the others send", () => {
    expect(rows("missing-in-sdk").find((row) => row.surfaces.includes("sdk:php"))).toMatchObject({ severity: "medium", surfaces: ["sdk:php"], operations: ["DELETE /form/{}"] });
    expect(run.view.matrix.find((row) => row.shape === "DELETE /form/{}")).toMatchObject({ missingIn: ["sdk:php"] });
  });

  it("joins a docs example value with the SDK parameter in the same position", () => {
    expect(run.view.matrix.find((row) => row.shape === "DELETE /form/{}")!.presentIn).toContain("docs");
    expect(run.view.matrix.some((row) => `${row.shape} ${row.path}`.includes("231456789012"))).toBe(false);
  });

  it("orders findings high first and says the verdict", () => {
    const order = run.view.findings.map((row) => row.severity);
    expect(order).toEqual([...order].sort((a, b) => ["critical", "high", "medium", "low", "info"].indexOf(a) - ["critical", "high", "medium", "low", "info"].indexOf(b)));
    expect(run.view.summary).toMatchObject({ verdict: "drift", exit: 1 });
    // The docs name too few operations to be the reference; the SDKs' consensus is.
    expect(run.view.reference).toBe("majority");
    expect(run.report.references.map((row) => row.from.kind)).toEqual(["consensus"]);
  });
});

describe("fleet door: small fleets (ported from test/fleet.test.ts)", () => {
  it("builds the reference from the SDKs when there is no spec or docs", async () => {
    const root = smallSdks({ one: ["GET /a", "GET /b"], two: ["GET /a", "GET /b"], three: ["GET /a"] });
    const run = await judgeDoor(root, ["one=one", "two=two", "three=three"]);
    expect(run.view.reference).toBe("majority");
    expect(run.report.references[0]!.from).toEqual({ kind: "consensus", link: "one, three, two" });
    // three's absence has no file and line on its side, so the evidence check holds it back, and the matrix says
    // "not confirmed" instead of "lacks" (review T1): the table states no absence the findings do not.
    expect(run.report.findings.find((row) => row.surface === "local/three" && row.finding.operationKey === "GET /b")).toMatchObject({ disposition: "hidden", hiddenBecause: "evidence-incomplete" });
    expect(run.view.matrix.find((row) => row.shape === "GET /b")).toMatchObject({ presentIn: ["sdk:one", "sdk:two"], missingIn: [], notConfirmed: ["sdk:three"] });
  });

  it("keeps docs it could not read a page of as a column that is not judged, and says why", async () => {
    const root = smallSdks({ one: ["GET /a", "GET /b"], two: ["GET /a", "GET /b"] });
    mkdirSync(join(root, "docs-empty"));
    const run = await judgeDoor(root, ["one=one", "two=two"], { docs: "docs-empty" });
    expect(run.view.surfaces.find((row) => row.id === "docs")).toMatchObject({ judged: false, operations: 0, notJudged: expect.stringContaining("no page of the docs") });
  });

  it("does not call a /v1 prefix shared by a whole surface drift", async () => {
    const root = smallSdks({ one: ["GET /v1/a", "GET /v1/b", "GET /v1/c"], two: ["GET /a", "GET /b", "GET /c"] });
    const run = await judgeDoor(root, ["one=one", "two=two"]);
    expect(run.view.findings.filter(DRIFT)).toEqual([]);
    expect(run.view.summary.verdict).not.toBe("drift");
  });

  it("does not call an extra verb on one side verb drift", async () => {
    const root = smallSdks({ one: ["GET /a", "POST /a"], two: ["GET /a"] });
    const run = await judgeDoor(root, ["one=one", "two=two"]);
    expect(run.view.findings.map((row) => row.kind)).not.toContain("verb-drift");
  });

  it("does not report verb drift between two partial SDKs when a third has both verbs on that path", async () => {
    const root = smallSdks({ full: ["GET /s/{id}", "DELETE /s/{id}"], reads: ["GET /s/{id}"], writes: ["DELETE /s/{id}"] });
    const run = await judgeDoor(root, ["full=full", "reads=reads", "writes=writes"]);
    expect(run.view.findings.map((row) => row.kind)).not.toContain("verb-drift");
    expect(shownKinds(run)).toEqual(["missing-in-sdk sdk:reads DELETE /s/{}", "missing-in-sdk sdk:writes GET /s/{}"]);
  });

  it("still reports drift between the judged surfaces while one is not judged, and names only that one as unread", async () => {
    const root = smallSdks({ full: ["GET /s/{id}", "DELETE /s/{id}"], reads: ["GET /s/{id}"], writes: ["DELETE /s/{id}"], empty: [] });
    const run = await judgeDoor(root, ["full=full", "reads=reads", "writes=writes", "empty=empty"]);
    expect(shownKinds(run)).toEqual(["missing-in-sdk sdk:reads DELETE /s/{}", "missing-in-sdk sdk:writes GET /s/{}"]);
    expect(run.view.findings.filter((row) => row.kind === "not-judged").map((row) => row.surfaces)).toEqual([["sdk:empty"]]);
    expect(run.view.surfaces.find((row) => row.id === "sdk:empty")).toMatchObject({ judged: false });
    // Quiet among the judged: the verdict says nothing clears the bar, and the unread one still has its row.
    const quiet = await judgeDoor(root, ["full=full", "empty=empty"]);
    expect(quiet.view.findings.map((row) => `${row.kind} ${row.surfaces.join(",")}`)).toEqual(["not-judged sdk:empty"]);
    expect(quiet.view.summary.reason).not.toMatch(/no drift/i);
  });
});

describe("fleet door: what the reader could not read (ported from test/fleet.test.ts and test/fleet-reader.test.ts)", async () => {
  const claims = typedClaimsFleetFixtures();
  afterAll(() => claims.remove());
  const withSpec = await judgeDoor(claims.dir, ["notes=notes-js", "witnessed=witnessed-js", "opaque=opaque-js"], { spec: ["notes.yaml"] });

  it("gives 0 drift findings from an unread source and a true not-judged line about it alone", () => {
    expect(withSpec.view.surfaces.map((row) => `${row.id} ${row.judged}`)).toEqual(["sdk:notes true", "sdk:opaque false", "sdk:witnessed true", "spec true"]);
    expect(withSpec.view.surfaces.find((row) => row.id === "sdk:opaque")!.notJudged).toMatch(/0 of 4 sites read, under the 0\.8 bar/);
    expect(withSpec.view.findings.filter((row) => row.surfaces.includes("sdk:opaque")).map((row) => row.kind)).toEqual(["not-judged"]);
    expect(withSpec.report.findings.filter((row) => row.surface === "local/opaque")).toEqual([]);
  });

  it("does not call a route missing whose path a string literal names, and proves the one nothing names", () => {
    const missing = withSpec.report.findings.filter((row) => row.kind === "endpoint-missing-in-sdk");
    expect(missing.map((row) => `${row.finding.operationKey} ${row.surface}`)).toEqual(["GET /tags local/notes", "GET /tags local/witnessed"]);
    expect(missing.every((row) => row.finding.severity === "high" && row.finding.evidenceClass === "absence-proof")).toBe(true);
    // witnessed names POST /notes/{id}/archive in a string the reader did not follow: not confirmed absent, not missing.
    expect(withSpec.view.matrix.find((row) => row.shape === "POST /notes/{}/archive")).toMatchObject({ missingIn: [], notConfirmed: ["sdk:witnessed"] });
  });

  it("calls nothing undocumented from docs that name too few operations to be a reference", async () => {
    for (const docs of ["docs-landing", "docs-full"]) {
      const run = await judgeDoor(claims.dir, ["notes=notes-js"], { docs });
      expect(run.report.findings.filter((row) => row.kind === "sdk-calls-undocumented")).toEqual([]);
      expect(run.view.notes.join(" ")).toMatch(/the docs name \d+ operations, fewer than 20/);
    }
  });

  it("does not judge an SDK whose call style the reader does not know, and names the call it could not follow", async () => {
    const root = copyOf(SDK.node);
    const blind = smallSdks({});
    const { writeFileSync } = await import("node:fs");
    const methods = ["send", "get", "list", "cancel", "update", "remove"].map((name) => `      def ${name}(params) Mailer.deliver_now(:emails, params, :${name}) end`);
    writeFileSync(join(blind, "emails.rb"), ["module Acme", "  module Emails", "    class << self", ...methods, '      def ping() connection.get("/user") end', "    end", "  end", "end"].join("\n"));
    const run = await judgeDoor("/", [`node=${root}`, `ruby=${blind}`]);
    expect(run.view.surfaces.find((row) => row.id === "sdk:ruby")).toMatchObject({ judged: false, notJudged: expect.stringContaining("Mailer.deliver_now") });
    expect(run.view.findings.filter((row) => row.surfaces.includes("sdk:ruby")).map((row) => row.kind)).toEqual(["not-judged"]);
  });

  it("judges a small SDK the reader read well, with no fleet median", async () => {
    const many = Array.from({ length: 20 }, (_, index) => `GET /x/${index}`);
    const root = smallSdks({ a: many, b: many, c: many.slice(0, 3) });
    const run = await judgeDoor(root, ["a=a", "b=b", "c=c"]);
    expect(run.view.surfaces.find((row) => row.id === "sdk:c")).toMatchObject({ judged: true });
  });
});

describe("fleet door: the consensus reference (ported from test/fleet-reader.test.ts)", () => {
  const three = (): string =>
    smallSdks({
      "notes-a": ["GET /v1/notes", "POST /v1/notes", "GET /v1/notes/{id}", "GET /v1/tags"],
      "notes-b": ["GET /v1/notes", "POST /v1/notes", "GET /v1/notes/{id}"],
      "notes-c": ["GET /v1/notes", "GET /v1/notes/{id}", "DELETE /v1/notes/{id}"],
    });

  it("builds a consensus reference from three judged sources and names its members", async () => {
    const run = await judgeDoor(three(), ["notes-a=notes-a", "notes-b=notes-b", "notes-c=notes-c"]);
    expect(run.view.surfaces.map((row) => `${row.id} ${row.judged}`)).toEqual(["sdk:notes-a true", "sdk:notes-b true", "sdk:notes-c true"]);
    expect(run.report.references).toEqual([expect.objectContaining({ from: { kind: "consensus", link: "notes-a, notes-b, notes-c" }, operations: 3 })]);
    // An operation one SDK alone sends is not in the consensus, so nothing is called undocumented.
    expect(run.report.findings.filter((row) => row.kind === "sdk-calls-undocumented")).toEqual([]);
    expect(shownKinds(run)).toEqual(["missing-in-sdk sdk:notes-c POST /v1/notes"]);
  });

  it("builds no consensus from one judged source, or when a spec is the reference", async () => {
    const root = three();
    const one = await judgeDoor(root, ["notes-a=notes-a"]);
    expect(one.report.references).toEqual([]);
    expect(one.view.summary).toMatchObject({ verdict: "cannot-judge", exit: 2 });
    const claims = typedClaimsFleetFixtures();
    try {
      const { cpSync } = await import("node:fs");
      cpSync(join(claims.dir, "notes.yaml"), join(root, "notes.yaml"));
      const withSpec = await judgeDoor(root, ["notes-a=notes-a", "notes-b=notes-b", "notes-c=notes-c"], { spec: ["notes.yaml"] });
      expect(withSpec.report.references.map((row) => row.from.kind)).toEqual(["user-spec"]);
    } finally {
      claims.remove();
    }
  });
});
