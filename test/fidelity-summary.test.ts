import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { runLocalCheck } from "../src/check.js";
import { fidelityLines, fidelitySummary } from "../src/fidelity.js";
import { generateSurfaces } from "../src/generate.js";
import type { Omission } from "../src/ir.js";
import { parseOpenApi } from "../src/parse.js";

const fixture = (name: string): string => readFileSync(new URL(`./fixtures/parse-fidelity/${name}`, import.meta.url), "utf8");

describe("reduced fidelity is said where the buyer looks", () => {
  it("check names the auth fallback and the unsubstituted base URL beside its PASS", async () => {
    // Sentry: one operation's dsn scheme is set aside, and {region} is set to its default.
    const ir = parseOpenApi("sentry.json", fixture("sentry.json"));
    const report = await runLocalCheck(ir, { limit: 1, files: generateSurfaces(ir, { sanitizeIds: true }).files });
    const text = report.lines.join("\n");
    expect(text).toContain("! 2 constructs kept with reduced fidelity, 2 affect auth or the base URL; run lockstep inspect for the list");
    expect(text).toContain("[auth.unusable] POST /api/0/projects/");
    expect(text).toContain("[servers.variables] #/servers/0 - server URL variables are set to their declared defaults and other values are not offered; a variable with no default stays in the URL as written (https://{region}.sentry.io is https://us.sentry.io)");
    expect(report.reducedFidelity?.reach.map((row) => row.construct)).toEqual(["auth.unusable", "servers.variables"]);
  }, 180_000);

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
