import { describe, expect, it } from "vitest";
import { jsonEqual, meaningfulHeaderDiff, normalizeHeaders } from "../src/normalize.js";

describe("normalize", () => {
  it("treats key order as irrelevant and keeps null", () => {
    expect(jsonEqual({ b: 1, a: null }, { a: null, b: 1 })).toBe(true);
    expect(jsonEqual({ email: "a@x.com" }, { email: null })).toBe(false);
  });

  it("treats 1 and 1.0 as equal", () => {
    expect(jsonEqual({ n: 1 }, { n: 1.0 })).toBe(true);
  });

  it("treats Accept */* and application/json as the same", () => {
    expect(normalizeHeaders({ Accept: "*/*" }).accept).toBe("json");
    expect(normalizeHeaders({ accept: "application/json" }).accept).toBe("json");
    expect(meaningfulHeaderDiff({ accept: "*/*" }, { accept: "application/json" })).toBeUndefined();
  });

  it("fails when authorization is missing on one side", () => {
    expect(
      meaningfulHeaderDiff({ authorization: "Bearer a" }, { accept: "application/json" }),
    ).toMatch(/authorization/);
  });
});
