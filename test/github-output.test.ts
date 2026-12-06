import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { buildChangeSet } from "../src/change/changeset.js";
import { DEFAULT_POLICY, type ChangeSet } from "../src/change/model.js";
import { renderAnnotations, type Annotation as Annotation2 } from "../src/change/render/annotations.js";
import { inputsOf } from "../src/kit/inputs.js";
import { createRuntimeContext } from "../src/runtime/context.js";
import { specLines } from "../src/source/lines.js";
import { annotationCommand, annotationCommands, appendJobSummary, fitSummary, SUMMARY_LIMIT_BYTES, toSarif, type Annotation } from "../src/github/output.js";
import { HARBOR_V1, HARBOR_V2, harbor } from "./helpers/github-fixture.js";

const base: Annotation = { level: "error", file: "openapi.yaml", line: 19, title: "C01 breaking: now nullable", message: "email can be null", rule: "lockstep/nullable", key: "nullable:schema.Customer.email" };

describe("workflow annotations", () => {
  it("escapes newlines, commas and colons so a message cannot start a second command", () => {
    const line = annotationCommand({ ...base, file: "specs/a,b.yaml", title: "C01: a, b", message: "line one\n::error::injected\r\n100% sure" });
    expect(line).toBe("::error file=specs/a%2Cb.yaml,line=19,title=C01%3A a%2C b::line one%0A::error::injected%0D%0A100%25 sure");
    expect(line.split("\n")).toHaveLength(1);
  });

  it("stops at ten per level, the number GitHub shows, and says how many were cut", () => {
    const many = Array.from({ length: 14 }, (_, index) => ({ ...base, line: index + 1 }));
    const lines = annotationCommands([...many, { ...base, level: "warning" as const }]);
    expect(lines.filter((line) => line.startsWith("::error "))).toHaveLength(10);
    expect(lines.filter((line) => line.startsWith("::warning "))).toHaveLength(1);
    expect(lines.find((line) => line.startsWith("::notice "))).toContain("4 more error annotations were not shown");
  });
});

describe("job summary", () => {
  it("appends to the summary file and reports when there is none", () => {
    const path = join(mkdtempSync(join(tmpdir(), "lockstep-summary-")), "summary.md");
    expect(appendJobSummary(undefined, "x")).toBe(false);
    expect(appendJobSummary(path, "## one")).toBe(true);
    appendJobSummary(path, "## two");
    expect(readFileSync(path, "utf8")).toBe("## one\n\n## two\n\n");
  });

  it("cuts a summary over 1 MiB, which GitHub would otherwise drop whole", () => {
    const cut = fitSummary("é".repeat(700_000));
    expect(Buffer.byteLength(cut, "utf8")).toBeLessThanOrEqual(SUMMARY_LIMIT_BYTES);
    expect(cut).toContain("Cut to fit");
  });
});

describe("SARIF", () => {
  it("emits one result per finding with a line, a rule and a fingerprint that survives a line move", () => {
    const sarif = toSarif([base, { ...base, level: "notice", line: 22, rule: "lockstep/field-added", key: "field-added:schema.Customer.note", title: "C02 safe: field added" }]);
    const run = sarif.runs[0];
    expect(sarif.version).toBe("2.1.0");
    expect(run?.tool.driver.rules.map((rule) => rule.id)).toEqual(["lockstep/field-added", "lockstep/nullable"]);
    expect(run?.results.map((result) => [result.ruleId, result.level, result.locations[0]?.physicalLocation.region.startLine])).toEqual([
      ["lockstep/nullable", "error", 19],
      ["lockstep/field-added", "note", 22],
    ]);
    const moved = toSarif([{ ...base, line: 40 }]);
    expect(moved.runs[0]?.results[0]?.partialFingerprints).toEqual(run?.results[0]?.partialFingerprints);
  });
});

describe("spec line lookup", () => {
  // The legacy specLocator moved into the ChangeSet: every wire row carries its spec line (src/change/wire/resolve.ts
  // lineOf), and renderAnnotations puts each cause on it. The native engine runs here so no oasdiff binary is needed.
  const lines = harbor(2).text.split("\n");
  const built = (() => {
    let memo: Promise<ChangeSet> | undefined;
    return (): Promise<ChangeSet> => {
      memo ??= (async () => {
        const root = mkdtempSync(join(tmpdir(), "lockstep-output-"));
        const runtime = createRuntimeContext({ cwd: root, processEnv: { PATH: process.env.PATH ?? "" }, cacheDir: join(root, "cache") });
        const side = (path: string) => inputsOf({}, { cwd: root, project: null, specOverride: path, specText: readFileSync(path, "utf8") });
        return buildChangeSet({ base: side(HARBOR_V1), head: side(HARBOR_V2), policy: DEFAULT_POLICY }, runtime, { engine: "native" });
      })();
      return memo;
    };
  })();
  const lineFor = (rows: readonly Annotation2[], rule: RegExp): string => lines[(rows.find((row) => rule.test(row.rule))?.line ?? 0) - 1]?.trim() ?? "";

  it("puts each Harbor change on the spec line that caused it", async () => {
    const rows = renderAnnotations({ set: await built(), specPath: "openapi.yaml", detail: true });
    expect(lineFor(rows, /became-nullable/)).toMatch(/^email: \{.*nullable: true/);
    expect(lineFor(rows, /new-required-request-property/)).toBe("country: { type: string }");
    expect(lineFor(rows, /optional-property-added/)).toBe("note: { type: string }");
    const added = rows.find((row) => /endpoint-added/.test(row.rule))!.line;
    expect(lines[added - 1]?.trim()).toBe("get:");
    expect(lines[added]?.trim()).toBe("operationId: listShipments");
    expect(rows.every((row) => row.path === "openapi.yaml")).toBe(true);
  });

  it("puts a removal on the nearest node the head file still holds, never on a base-only line", async () => {
    const rows = renderAnnotations({ set: await built(), specPath: "openapi.yaml", detail: true });
    const removed = rows.filter((row) => /enum-value-removed/.test(row.rule));
    expect(removed.length).toBeGreaterThan(0);
    for (const row of removed) expect(lines[row.line - 1]?.trim()).toMatch(/^(status:|- name: status|enum:|status: \{)/);
  });

  it("reads JSON specs too", () => {
    const json = JSON.stringify({ openapi: "3.0.0", paths: { "/a": { get: { operationId: "getA" } } }, components: { schemas: { A: { properties: { x: { type: "string" } } } } } }, null, 2);
    const line = specLines(json).locate(["components", "schemas", "A", "properties", "x"])?.line ?? 0;
    expect(json.split("\n")[line - 1]?.trim()).toBe('"x": {');
  });

  it("marks breaking changes as errors only while the verdict is failing", async () => {
    const set = await built();
    const failing = renderAnnotations({ set, specPath: "openapi.yaml", detail: true });
    expect(set.verdict.conclusion).toBe("failure");
    const errors = failing.filter((row) => row.level === "error" && row.rule !== "lockstep/release-gate");
    expect(errors.length).toBeGreaterThan(0);
    const approved: ChangeSet = { ...set, verdict: { ...set.verdict, conclusion: "success" }, causes: set.causes.map((cause) => ({ ...cause, approval: { by: "label" as const, reason: "lockstep:breaking-ok" } })) };
    const accepted = renderAnnotations({ set: approved, specPath: "openapi.yaml", detail: true });
    expect(accepted.filter((row) => row.level === "error" && row.rule !== "lockstep/release-gate")).toHaveLength(0);
    expect(accepted.filter((row) => row.level === "warning").length).toBeGreaterThanOrEqual(errors.length);
  });
});
