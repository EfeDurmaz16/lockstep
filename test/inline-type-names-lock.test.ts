/**
 * Inline type names come from the shape's place (its breadcrumb id: owner operation, role, steps), the same words in
 * TypeScript, Python and Go. A kit locked before that rule keeps every locked type name; only a kit without a lock
 * takes the new names, once. The lock fixture and the names it pins were captured from the planner before the change.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { parseLock } from "../src/lock/v2.js";
import { generateSurfaces, parseOpenApi } from "./helpers/compat.js";
import { tsProbe, writeKit } from "./helpers/kit-probe.js";

type Names = Record<string, Partial<Record<"ts" | "python" | "go", string>>>;

const SPEC = resolve("test/fixtures/inline-names.json");
const LOCKED: Names = JSON.parse(readFileSync(resolve("test/fixtures/inline-names/types.json"), "utf8"));

function typeNames(files: Readonly<Record<string, string>>): Names {
  const contract = JSON.parse(files["surface-contract.json"] ?? "{}") as { types: { id: string; names: Names[string] }[] };
  return Object.fromEntries(contract.types.map((row) => [row.id, row.names]));
}

function generate(lock?: unknown) {
  const ir = parseOpenApi("inline-names", readFileSync(SPEC, "utf8"));
  return generateSurfaces(ir, { sanitizeIds: true, ...(lock ? { lockfile: parseLock(lock) } : {}) }).files;
}

describe("inline type names and the lock", () => {
  it("keeps every locked type name in every language when a locked kit is regenerated", () => {
    const files = generate(JSON.parse(readFileSync(resolve("test/fixtures/inline-names.lock"), "utf8")));
    expect(typeNames(files)).toEqual(LOCKED);
    // The locked names are what the kit declares: a consumer of the old names still compiles.
    expect(tsProbe(writeKit(files, "locked"), `import type { DataAttributesResponse, ResponseSchema2, ErrorSchema, RequestSchema } from "./sdk/index.ts";
export type Kept = [DataAttributesResponse, ResponseSchema2, ErrorSchema, RequestSchema];
`)).toEqual([]);
  });

  it("names a kit with no lock by place, the same words in TypeScript, Python and Go", () => {
    const names = typeNames(generate());
    expect(names["i:GET /payments/res.200/p.data/items/p.attributes"]).toEqual({
      ts: "PaymentsListResponseDataItemAttributes", python: "PaymentsListResponseDataItemAttributesType", go: "PaymentsListResponseDataItemAttributes",
    });
    expect(names["i:GET /payments/res.402"]).toEqual({ ts: "PaymentsListError402", python: "PaymentsListError402Type", go: "PaymentsListError402" });
    expect(names["i:POST /refunds/body"]).toEqual({ ts: "RefundsCreateBody", python: "RefundsCreateBodyType", go: "RefundsCreateBody" });
    // No counter and no collision suffix anywhere: every name is unique by place.
    for (const row of Object.values(names)) for (const name of Object.values(row)) expect(name.replace(/Error\d+/, "")).not.toMatch(/\d|Schema(?:Type)?$/);
  });
});
