import { mkdtempSync, rmSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  EVIDENCE_CLASSES,
  evidenceLocation,
  fingerprint,
  isFinding,
  loadPrecision,
  makeFinding,
  precisionFor,
  weakestClass,
  type Finding,
} from "../src/findings/index.js";

const base: Omit<Finding, "fingerprint" | "evidenceClass"> = {
  code: "LS-FLEET-VERB-DRIFT",
  tool: "fleet",
  kind: "verb-drift",
  claim: "The Python SDK sends POST /v1/orders where the spec says PUT.",
  blame: "sdk",
  subject: "sdk:python",
  operationKey: "PUT /v1/orders",
  evidence: [{ class: "static-lexical", source: "sdk:python", file: "orders.py", line: 41 }],
  severity: "high",
  confidence: "high",
  anchors: ["method"],
};

describe("fingerprint", () => {
  const fp = makeFinding(base).fingerprint;

  it("has the lsf_ shape", () => {
    expect(fp).toMatch(/^lsf_[0-9a-f]{16}$/);
  });

  it("is stable when the claim, a line number, the version or the evidence changes", () => {
    expect(makeFinding({ ...base, claim: "Reworded: POST is sent, PUT is declared." }).fingerprint).toBe(fp);
    expect(makeFinding({ ...base, evidence: [{ class: "static-lexical", source: "sdk:python", file: "orders.py", line: 977 }] }).fingerprint).toBe(fp);
    expect(makeFinding({ ...base, repro: { command: "lockstep fleet pypi:acme==2.0.0" } }).fingerprint).toBe(fp);
    expect(makeFinding({ ...base, severity: "low", confidence: "medium" }).fingerprint).toBe(fp);
  });

  it("does not depend on anchor order", () => {
    const two = makeFinding({ ...base, anchors: ["method", "path"] }).fingerprint;
    expect(makeFinding({ ...base, anchors: ["path", "method"] }).fingerprint).toBe(two);
  });

  it("changes when the blame, an anchor, the subject, the kind or the operation changes", () => {
    const others = [
      makeFinding({ ...base, blame: "spec" }).fingerprint,
      makeFinding({ ...base, anchors: ["path"] }).fingerprint,
      makeFinding({ ...base, subject: "sdk:ts" }).fingerprint,
      makeFinding({ ...base, kind: "prefix-drift" }).fingerprint,
      makeFinding({ ...base, operationKey: "PUT /v1/orders/{id}" }).fingerprint,
      makeFinding({ ...base, code: "LS-FLEET-PREFIX-DRIFT" }).fingerprint,
    ];
    for (const other of others) expect(other).not.toBe(fp);
    expect(new Set(others).size).toBe(others.length);
  });

  it("fingerprint() and makeFinding() agree", () => {
    expect(fingerprint(base)).toBe(fp);
  });
});

describe("makeFinding", () => {
  it("fills the weakest evidence class", () => {
    const finding = makeFinding({
      ...base,
      evidence: [
        { class: "executed-wire", source: "api", exchange: 3 },
        { class: "declared", source: "spec", file: "openapi.yaml" },
      ],
    });
    expect(finding.evidenceClass).toBe("declared");
    expect(makeFinding({ ...base, evidence: [] }).evidenceClass).toBe("inferred");
  });

  it("cuts a long excerpt to 240 characters", () => {
    const finding = makeFinding({ ...base, evidence: [{ class: "static-lexical", source: "sdk:python", excerpt: "x".repeat(500) }] });
    expect(finding.evidence[0]!.excerpt).toHaveLength(240);
  });

  it("refuses a code that is not LS-<AREA>-<NAME> and an empty claim", () => {
    expect(() => makeFinding({ ...base, code: "LS-fleet-x" as "LS-x" })).toThrow(/LS-<AREA>-<NAME>/);
    expect(() => makeFinding({ ...base, claim: "  " })).toThrow(/empty claim/);
  });

  it("isFinding accepts a made finding and rejects a broken one", () => {
    const finding = makeFinding(base);
    expect(isFinding(finding)).toBe(true);
    expect(isFinding(JSON.parse(JSON.stringify(finding)))).toBe(true);
    expect(isFinding({ ...finding, blame: "nobody" })).toBe(false);
    expect(isFinding({ ...finding, fingerprint: "abc" })).toBe(false);
    expect(isFinding({ ...finding, evidence: [{ class: "vibes", source: "x" }] })).toBe(false);
    expect(isFinding(null)).toBe(false);
  });
});

describe("evidence", () => {
  it("orders the classes strongest first and picks the weakest", () => {
    expect(EVIDENCE_CLASSES[0]).toBe("executed-wire");
    expect(EVIDENCE_CLASSES.at(-1)).toBe("inferred");
    expect(weakestClass(["compiled", "executed-wire", "static-lexical"])).toBe("static-lexical");
    expect(weakestClass([])).toBe("inferred");
  });

  it("formats a location from what is present", () => {
    expect(evidenceLocation({ file: "a.ts", line: 3, anchor: "x" })).toBe("a.ts:3#x");
    expect(evidenceLocation({ file: "a.ts" })).toBe("a.ts");
    expect(evidenceLocation({})).toBe("");
  });
});

describe("precision table", () => {
  it("the shipped table loads and is empty until bench truth --export fills it", () => {
    const table = loadPrecision();
    expect(table.schema).toBe("lockstep.precision/v1");
    expect(Array.isArray(table.cells)).toBe(true);
  });

  it("a missing file is an empty table and a cell is found by kind and class", () => {
    const root = mkdtempSync(join(tmpdir(), "lockstep-precision-"));
    try {
      expect(loadPrecision(root).cells).toEqual([]);
      mkdirSync(join(root, "src", "data"), { recursive: true });
      writeFileSync(
        join(root, "src", "data", "precision.json"),
        JSON.stringify({
          schema: "lockstep.precision/v1",
          corpusHash: "abc",
          date: "2026-11-18",
          cells: [{ kind: "verb-drift", evidenceClass: "static-lexical", n: 30, defect: 30, trueNotDefect: 0, false: 0, lowerBound: 0.886 }],
        }),
      );
      const table = loadPrecision(root);
      expect(precisionFor(table, "verb-drift", "static-lexical")?.lowerBound).toBe(0.886);
      expect(precisionFor(table, "verb-drift", "executed-wire")).toBeUndefined();
      writeFileSync(join(root, "src", "data", "precision.json"), JSON.stringify({ schema: "other", cells: [] }));
      expect(() => loadPrecision(root)).toThrow(/schema/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
