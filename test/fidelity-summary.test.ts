import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { fidelityLines, fidelitySummary } from "../src/fidelity.js";
import { generateSurfaces, parseOpenApi } from "./helpers/compat.js";
import type { Omission } from "../src/ir.js";

const fixture = (name: string): string => readFileSync(new URL(`./fixtures/parse-fidelity/${name}`, import.meta.url), "utf8");

describe("reduced fidelity is said where the buyer looks", () => {
  it("the kit README lists auth and base URL rows in full and counts the rest", () => {
    const ir = parseOpenApi("stripe.json", fixture("stripe.json"));
    const readme = generateSurfaces(ir, { sanitizeIds: true }).files["README.md"] ?? "";
    const summary = fidelitySummary(ir);
    expect(summary?.degraded).toBeGreaterThan(0);
    expect(readme).toContain(`- Reduced fidelity: ${summary?.degraded} constructs the kit keeps with less fidelity than the spec states`);
    for (const entry of summary?.byConstruct ?? []) expect(readme).toContain(`- \`${entry.construct}\`: ${entry.count}`);
  });

  it("counts an aggregated row by its count and leaves info rows out", () => {
    const rows: Omission[] = [
      { path: "#/components", reason: "r", construct: "schema.numericEnum", severity: "degraded", count: 7 },
      { path: "#/components", reason: "r", construct: "operation.callbacks", severity: "info", count: 40 },
      { path: "/x", method: "get", reason: "scheme k is not declared", construct: "auth.unusable", severity: "degraded" },
    ];
    expect(fidelitySummary({ degraded: rows })).toEqual({
      degraded: 8,
      reach: [rows[2]],
      byConstruct: [{ construct: "schema.numericEnum", count: 7 }],
    });
    expect(fidelityLines({ degraded: rows.slice(1, 2) })).toEqual([]);
  });
});
