// The code table: every code of DESIGN is there, every code a judge emits is there, and every row says what a report needs.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { makeFinding } from "../src/findings/index.js";
import { CODES, codeInfo } from "../src/judge/codes.js";

/** Every LS- code named in design-pr5.md (sections 4.1, 4.4, 4.5, 4.6), read off the document. */
const DESIGN_CODES = [
  "LS-REQ-ROUTE", "LS-REQ-METHOD", "LS-REQ-OPERATION", "LS-REQ-AUTH-MISSING", "LS-REQ-AUTH-PLACEMENT", "LS-REQ-HEADER-MISSING", "LS-REQ-HEADER-SCHEMA",
  "LS-REQ-CONTENT-TYPE", "LS-REQ-BODY-UNDECLARED", "LS-REQ-QUERY-STYLE", "LS-REQ-PARAM-MISSING", "LS-REQ-PARAM-SCHEMA", "LS-REQ-QUERY-VALUE",
  "LS-REQ-QUERY-UNDECLARED", "LS-REQ-BODY-MISSING", "LS-REQ-BODY-MALFORMED", "LS-REQ-BODY-SCHEMA", "LS-REQ-BODY-FIELD-DROPPED", "LS-REQ-BODY-FIELD-CHANGED",
  "LS-REQ-BODY-FIELD-ADDED", "LS-REQ-READONLY-SENT",
  "LS-RES-STATUS-UNDECLARED", "LS-RES-CONTENT-TYPE", "LS-RES-HEADER-MISSING", "LS-RES-SCHEMA", "LS-RES-PAGINATION", "LS-RES-FIELD-UNDECLARED",
  "LS-API-ROUTE-MISSING", "LS-API-AUTH-REQUIRED", "LS-API-REJECTS-VALID",
  "LS-ATT-UNSAFE-REPEATED", "LS-ATT-KEY-MISSING", "LS-ATT-KEY-UNSTABLE", "LS-ATT-NO-RETRY", "LS-ATT-RETRIED-4XX", "LS-ATT-RETRY-AFTER-IGNORED", "LS-ATT-TOO-MANY", "LS-ATT-BODY-CHANGED",
  "LS-DEC-THREW-ON-SUCCESS", "LS-DEC-FORWARD-COMPAT", "LS-DEC-ERROR-STATUS-LOST", "LS-DEC-ERROR-SWALLOWED", "LS-DEC-FIELD-DROPPED", "LS-DEC-VALUE-CHANGED",
  "LS-DEC-ITEMS-DROPPED", "LS-DEC-EMPTY-RESULT",
  "LS-KIT-COMPILE", "LS-KIT-CONSTRUCT-DROPPED", "LS-SPEC-KEYWORD-NOT-JUDGED", "LS-SPEC-EXAMPLE-INVALID",
];

describe("CODES", () => {
  it("holds every code DESIGN names (50)", () => {
    expect(DESIGN_CODES.length).toBe(50);
    expect(DESIGN_CODES.filter((code) => codeInfo(code) === undefined)).toEqual([]);
  });

  it("holds the not-judged kind of DESIGN 4.12", () => {
    expect(Object.values(CODES).filter((info) => info.kind === "not-judged").map((info) => [info.code, info.tier])).toEqual([["LS-KIT-NOT-JUDGED", "advisory"]]);
  });

  it("every row is keyed by its code, is a code the kernel accepts, and says what a report prints", () => {
    for (const [key, info] of Object.entries(CODES)) {
      expect(info.code).toBe(key);
      expect(() => makeFinding({ code: info.code, tool: "check", kind: info.kind, claim: info.title, blame: "sdk", subject: "sdk:typescript", evidence: [], severity: info.severity, confidence: "high" })).not.toThrow();
      expect(info.kind, key).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/);
      expect(info.title.length, key).toBeGreaterThan(15);
      // what it means, how to confirm it by hand, the usual causes
      expect(info.explain, key).toMatch(/Confirm by hand: /);
      expect(info.explain, key).toMatch(/Usual causes?: /);
      expect(info.explain.indexOf("Confirm by hand"), key).toBeGreaterThan(40);
      expect(info.fix, key).toMatch(/^(SDK|API|Spec|Input|Lockstep)[^:]*: \S/);
      expect(["gating", "advisory"]).toContain(info.tier);
      expect(`${info.title}${info.explain}${info.fix}`, key).not.toContain(String.fromCharCode(0x2014));
    }
  });

  it("kinds are unique, so a kind names one code", () => {
    const kinds = Object.values(CODES).map((info) => info.kind);
    expect(new Set(kinds).size).toBe(kinds.length);
  });

  it("the kinds DESIGN and the labels name", () => {
    expect([codeInfo("LS-REQ-ROUTE")!.kind, codeInfo("LS-REQ-METHOD")!.kind, codeInfo("LS-REQ-OPERATION")!.kind, codeInfo("LS-ATT-UNSAFE-REPEATED")!.kind]).toEqual(["wrong-route", "wrong-method", "wrong-operation", "double-post"]);
  });

  it("an info or low code never gates, and codeInfo does not read Object.prototype", () => {
    for (const info of Object.values(CODES)) if (info.severity === "info" || info.severity === "low") expect(info.tier, info.code).toBe("advisory");
    // DESIGN 4.11, decision D13: forward-compat findings are advisory unless the run asks for --evolve=gate (VerdictInput.tiers).
    expect(CODES["LS-DEC-FORWARD-COMPAT"]!.tier).toBe("advisory");
    expect([codeInfo("toString"), codeInfo("LS-NOPE")]).toEqual([undefined, undefined]);
  });
});

describe("every code a judge can emit is in CODES", () => {
  const dir = "src/judge";
  const files = readdirSync(dir).filter((name) => name.endsWith(".ts") && name !== "codes.ts");

  it("walks the source of src/judge for LS- literals", () => {
    const emitted = new Map<string, string>();
    for (const file of files) for (const found of readFileSync(join(dir, file), "utf8").matchAll(/["'`](LS-[A-Z0-9]+(?:-[A-Z0-9]+)+)["'`]/g)) emitted.set(found[1]!, file);
    // The request, response and blame files are in the walk and emit most of the table.
    expect(files).toEqual(expect.arrayContaining(["blame.ts", "index.ts", "request.ts", "response.ts"]));
    expect([...emitted.keys()].filter((code) => code.startsWith("LS-REQ-") || code.startsWith("LS-RES-") || code.startsWith("LS-API-")).length).toBeGreaterThanOrEqual(31);
    expect([...emitted].filter(([code]) => codeInfo(code) === undefined).map(([code, file]) => `${code} (${file})`)).toEqual([]);
  });

  it("a kind written next to a code in request.ts and response.ts is the code's kind", () => {
    for (const file of ["request.ts", "response.ts"]) {
      const text = readFileSync(join(dir, file), "utf8");
      for (const found of text.matchAll(/code: "(LS-[A-Z0-9-]+)",\s*kind: "([a-z0-9-]+)"/g)) expect(`${found[1]} ${found[2]}`, file).toBe(`${found[1]} ${codeInfo(found[1]!)!.kind}`);
    }
  });
});
