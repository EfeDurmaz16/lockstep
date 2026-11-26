import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { generateSurfaces, parseOpenApi } from "./helpers/compat.js";
import { parseLock, type LockV2 } from "../src/lock/v2.js";

const harborPath = resolve("examples/harbor/openapi.yaml");
const bump = { methods: { "GET /v1/customers/{id}": "retrieve" } };

/** How many of `before`'s operation units keep their TypeScript name and chain in `after`. */
function methodSurvival(before: LockV2, after: LockV2): { survived: number; total: number; rate: number } {
  const ops = Object.values(before.units).filter((unit) => unit.kind === "operation" && unit.symbols.ts);
  let survived = 0;
  for (const unit of ops) {
    const next = after.units[unit.key]?.symbols.ts;
    if (next && next.name === unit.symbols.ts!.name && next.path.join(".") === unit.symbols.ts!.path.join(".")) survived += 1;
  }
  return { survived, total: ops.length, rate: ops.length === 0 ? 1 : survived / ops.length };
}

describe("W3 lockfile MSTAB", () => {
  it("keeps every method name when the naming policy changes and the lockfile is present", () => {
    const ir = parseOpenApi(harborPath, readFileSync(harborPath, "utf8"));
    const first = generateSurfaces(ir);
    const lock = parseLock(JSON.parse(first.files["lockstep.lock"] ?? "{}"));
    // CustomersResource is the first resource class, so its methods are read off that block.
    const customers = (sdk: string | undefined): string => sdk?.match(/^export class CustomersResource \{[\s\S]*?\n\}\n/m)?.[0] ?? "";
    expect(customers(first.files["sdk.ts"])).toContain("  get(id: string");
    expect(customers(first.files["sdk.ts"])).not.toContain("  retrieve(");

    const bumped = generateSurfaces(ir, { naming: bump });
    expect(customers(bumped.files["sdk.ts"])).toContain("  retrieve(id: string");
    expect(customers(bumped.files["sdk.ts"])).not.toContain("  get(id: string");

    const frozen = generateSurfaces(ir, { naming: bump, lockfile: lock });
    expect(customers(frozen.files["sdk.ts"])).toContain("  get(id: string");
    expect(customers(frozen.files["sdk.ts"])).not.toContain("  retrieve(");
    expect(frozen.files["sdk.ts"]).toBe(first.files["sdk.ts"]);

    const after = parseLock(JSON.parse(frozen.files["lockstep.lock"] ?? "{}"));
    const survival = methodSurvival(lock, after);
    expect(survival.rate).toBe(1);
    expect(survival.total).toBeGreaterThan(0);

    const unlocked = parseLock(JSON.parse(bumped.files["lockstep.lock"] ?? "{}"));
    const dropped = methodSurvival(lock, unlocked);
    expect(dropped.rate).toBeLessThan(1);
  });

  it("is deterministic with the same spec and lockfile", () => {
    const ir = parseOpenApi(harborPath, readFileSync(harborPath, "utf8"));
    const first = generateSurfaces(ir);
    const lock = parseLock(JSON.parse(first.files["lockstep.lock"] ?? "{}"));
    const again = generateSurfaces(ir, { lockfile: lock });
    expect(again.files["sdk.ts"]).toBe(first.files["sdk.ts"]);
    expect(again.files["lockstep.lock"]).toBe(first.files["lockstep.lock"]);
  });
});
