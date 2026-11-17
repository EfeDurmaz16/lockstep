import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { generateSurfaces } from "../src/generate.js";
import { parseLockfile } from "../src/lockfile.js";
import { parseOpenApi } from "../src/parse.js";
import { applyUpgrade, formatUpgrade } from "../src/upgrade.js";

const harborPath = resolve("examples/harbor/openapi.yaml");
const bump = { methods: { "GET /v1/customers/{id}": "retrieve" } };
const unitKey = "op:GET /v1/customers/{id} getCustomer";

describe("W8 lockstep upgrade", () => {
  it("keeps a frozen get until that unit is accepted", () => {
    const ir = parseOpenApi(harborPath, readFileSync(harborPath, "utf8"));
    const first = generateSurfaces(ir);
    const lock = parseLockfile(JSON.parse(first.files["lockstep.lock"] ?? "{}"));
    // CustomersResource is the first resource class, so its methods are read off that block.
    const customers = (sdk: string | undefined): string => sdk?.match(/^export class CustomersResource \{[\s\S]*?\n\}\n/m)?.[0] ?? "";
    expect(customers(first.files["sdk.ts"])).toContain("  get(id: string");

    const held = applyUpgrade(ir, lock, bump, []);
    expect(held.pending.map((row) => row.key)).toContain(unitKey);
    expect(held.accepted).toEqual([]);
    expect(held.lock.units[unitKey]?.method).toBe("get");
    expect(customers(generateSurfaces(ir, { naming: bump, lockfile: held.lock }).files["sdk.ts"])).toContain("  get(id: string");
    expect(customers(generateSurfaces(ir, { naming: bump, lockfile: held.lock }).files["sdk.ts"])).not.toContain("  retrieve(");

    const taken = applyUpgrade(ir, lock, bump, ["GET /v1/customers/{id}"]);
    expect(taken.accepted.map((row) => row.key)).toContain(unitKey);
    expect(taken.pending.map((row) => row.key)).not.toContain(unitKey);
    expect(taken.lock.units[unitKey]?.method).toBe("retrieve");
    const after = generateSurfaces(ir, { naming: bump, lockfile: taken.lock });
    expect(customers(after.files["sdk.ts"])).toContain("  retrieve(id: string");
    expect(customers(after.files["sdk.ts"])).not.toContain("  get(id: string");
    expect(formatUpgrade(held)).toContain("GET /v1/customers/{id}");
    expect(formatUpgrade(held)).toContain("get -> retrieve");
  });

  it("does not rewrite an unchanged source-hash unit without acceptance", () => {
    const ir = parseOpenApi(harborPath, readFileSync(harborPath, "utf8"));
    const lock = parseLockfile(JSON.parse(generateSurfaces(ir).files["lockstep.lock"] ?? "{}"));
    const all = applyUpgrade(ir, lock, bump, "all");
    expect(all.accepted.length).toBeGreaterThan(0);
    expect(all.pending).toEqual([]);
    expect(all.lock.units[unitKey]?.method).toBe("retrieve");
    expect(all.lock.units[unitKey]?.sourceHash).toBe(lock.units[unitKey]?.sourceHash);
  });
});
