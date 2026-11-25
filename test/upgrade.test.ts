import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { generateSurfaces, parseOpenApi } from "./helpers/compat.js";
import { generationClientConfig } from "../src/client/plan.js";
import { lockedClientConfig, parseLock } from "../src/lock/v2.js";
import { applyUpgrade, formatUpgrade } from "../src/upgrade.js";

const harborPath = resolve("examples/harbor/openapi.yaml");
const bump = { methods: { "GET /v1/customers/{id}": "retrieve" } };
const unitKey = "op:id:getCustomer";

/** The TypeScript method names of one resource, as the kit records them (surface-manifest.v2.json). */
function methodsOf(files: Record<string, string>, resource: string): string[] {
  const manifest = JSON.parse(files["surface-manifest.v2.json"] ?? "{}") as { operations: { ts?: { path: string[] } }[] };
  return manifest.operations.flatMap((row) => (row.ts && row.ts.path.length === 2 && row.ts.path[0] === resource ? [row.ts.path[1]!] : [])).sort();
}

describe("W8 lockstep upgrade", () => {
  it("keeps a frozen get until that unit is accepted", () => {
    const ir = parseOpenApi(harborPath, readFileSync(harborPath, "utf8"));
    const first = generateSurfaces(ir);
    const lock = parseLock(JSON.parse(first.files["lockstep.lock"] ?? "{}"));
    const config = lockedClientConfig(generationClientConfig({ naming: bump }), lock);
    expect(methodsOf(first.files, "customers")).toContain("get");

    const held = applyUpgrade(ir, lock, config, []);
    expect(held.pending.map((row) => row.key)).toContain(unitKey);
    expect(held.accepted).toEqual([]);
    expect(held.lock.units[unitKey]?.symbols.ts?.name).toBe("get");
    const heldKit = generateSurfaces(ir, { naming: bump, lockfile: held.lock }).files;
    expect(methodsOf(heldKit, "customers")).toContain("get");
    expect(methodsOf(heldKit, "customers")).not.toContain("retrieve");

    const taken = applyUpgrade(ir, lock, config, ["GET /v1/customers/{id}"]);
    expect(taken.accepted.map((row) => row.key)).toContain(unitKey);
    expect(taken.pending.map((row) => row.key)).not.toContain(unitKey);
    expect(taken.lock.units[unitKey]?.symbols.ts?.name).toBe("retrieve");
    const after = generateSurfaces(ir, { naming: bump, lockfile: taken.lock });
    expect(methodsOf(after.files, "customers")).toContain("retrieve");
    expect(methodsOf(after.files, "customers")).not.toContain("get");
    expect(formatUpgrade(held)).toContain("GET /v1/customers/{id}");
    expect(formatUpgrade(held)).toContain("get -> retrieve");
  });

  it("does not rewrite an unchanged contract unit without acceptance", () => {
    const ir = parseOpenApi(harborPath, readFileSync(harborPath, "utf8"));
    const lock = parseLock(JSON.parse(generateSurfaces(ir).files["lockstep.lock"] ?? "{}"));
    const all = applyUpgrade(ir, lock, lockedClientConfig(generationClientConfig({ naming: bump }), lock), "all");
    expect(all.accepted.length).toBeGreaterThan(0);
    expect(all.pending).toEqual([]);
    expect(all.lock.units[unitKey]?.symbols.ts?.name).toBe("retrieve");
    expect(all.lock.units[unitKey]?.contract).toBe(lock.units[unitKey]?.contract);
  });
});
