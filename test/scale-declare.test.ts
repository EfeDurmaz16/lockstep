import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

describe("scale S1 declaration", () => {
  it("declares every corpus spec over 100 operations and no others", () => {
    const declared = JSON.parse(readFileSync(resolve("experiments/scale/DECLARE.json"), "utf8")) as {
      denominator: number;
      ids: string[];
      old_sample: { ids: string[] };
    };
    const lab = JSON.parse(readFileSync(resolve("experiments/generation/results.json"), "utf8")) as {
      apis: Array<{ id: string; operation_count: number }>;
    };
    const over = lab.apis.filter((row) => row.operation_count > 100).map((row) => row.id).sort();
    expect(declared.ids).toEqual(over);
    expect(declared.denominator).toBe(51);
    expect(declared.ids).toHaveLength(51);
    expect(new Set(declared.ids).size).toBe(51);
    expect(declared.old_sample.ids).toHaveLength(10);
    expect(declared.old_sample.ids.every((id) => declared.ids.includes(id))).toBe(true);
  });

  it("s1.json accounts for every declared id and drops none", () => {
    const declared = JSON.parse(readFileSync(resolve("experiments/scale/DECLARE.json"), "utf8")) as {
      ids: string[];
    };
    const s1 = JSON.parse(readFileSync(resolve("experiments/scale/s1.json"), "utf8")) as {
      summary: { declared: number; present: number; cannot_run: number };
      rows: Array<{ id: string; claims_status: string }>;
    };
    expect(s1.rows.map((row) => row.id)).toEqual(declared.ids);
    expect(s1.summary.declared).toBe(declared.ids.length);
    expect(s1.summary.present).toBe(declared.ids.length);
    expect(s1.rows).toHaveLength(declared.ids.length);
    expect(s1.rows.every((row) => row.claims_status === "pass" || row.claims_status === "fail")).toBe(true);
  });
});
