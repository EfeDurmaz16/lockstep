import { describe, expect, it } from "vitest";
import { CODES } from "../src/judge/codes.js";
import { explainCode } from "../src/verdict/explain.js";

describe("explainCode", () => {
  it("knows every code of the table and prints its title, meaning and fix", () => {
    const codes = Object.keys(CODES);
    expect(codes.length).toBeGreaterThan(40);
    for (const code of codes) {
      const info = CODES[code]!;
      const text = explainCode(code);
      expect(text, code).toBeDefined();
      expect(text, code).toContain(`${code}  ${info.title}`);
      expect(text, code).toContain(info.explain);
      expect(text, code).toContain(info.fix);
      expect(text, code).toContain(info.tier === "gating" ? "fails a run" : "advisory");
      expect(text, code).not.toContain(String.fromCharCode(0x2014));
    }
  });

  it("reads a code in lower case and with spaces around it", () => {
    expect(explainCode(" ls-res-schema ")).toBe(explainCode("LS-RES-SCHEMA"));
  });

  it("returns undefined for a code the table does not hold", () => {
    for (const code of ["LS-NOPE", "", "toString", "__proto__", "constructor", "LS-RES"]) expect(explainCode(code), code).toBeUndefined();
  });
});
