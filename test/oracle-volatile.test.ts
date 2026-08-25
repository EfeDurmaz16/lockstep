import { describe, expect, it } from "vitest";
import { VOLATILE_KEY, jsonEqual } from "../src/normalize.js";

const vol = (key: string): boolean => VOLATILE_KEY.test(key);

describe("volatile key detection is case sensitive on camelCase arms", () => {
  it("matches real volatile names", () => {
    for (const k of ["id", "_id", "user_id", "userId", "created_at", "createdAt", "reset", "cursor", "nextCursor", "updatedAt"]) {
      expect(vol(k), k).toBe(true);
    }
  });
  it("does not waive plain words that merely end in at/id", () => {
    for (const k of ["format", "vat", "lat", "stat", "seat", "chat", "flat", "valid", "grid"]) {
      expect(vol(k), k).toBe(false);
    }
  });
});

describe("volatile compare waives value but keeps presence, type, and structure", () => {
  it("waives a drifting scalar value", () => {
    expect(jsonEqual({ createdAt: "2026-01-01" }, { createdAt: "2026-02-02" }, [], vol)).toBe(true);
  });
  it("still fails a non-volatile value difference", () => {
    expect(jsonEqual({ format: "PNG" }, { format: "png" }, [], vol)).toBe(false);
  });
  it("still fails a dropped or retyped volatile field", () => {
    expect(jsonEqual({ id: "x", n: 1 }, { n: 1 }, [], vol)).toBe(false);
    expect(jsonEqual({ id: "x" }, { id: 5 }, [], vol)).toBe(false);
  });
  it("does not flatten a volatile object or array: structure still compared", () => {
    expect(jsonEqual({ id: { ws: "a" } }, { id: { different: "a" } }, [], vol)).toBe(false);
    expect(jsonEqual({ id: [1, 2, 3] }, { id: [1] }, [], vol)).toBe(false);
    // only the leaf values inside are waived
    expect(jsonEqual({ id: { ws: "a" } }, { id: { ws: "b" } }, [], vol)).toBe(true);
  });
});
