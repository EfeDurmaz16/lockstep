import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { generateSurfaces } from "../src/generate.js";
import { buildLockfile, methodSurvival, parseLockfile } from "../src/lockfile.js";
import { parseOpenApi } from "../src/parse.js";

const harborPath = resolve("examples/harbor/openapi.yaml");
const bump = { methods: { "GET /v1/customers/{id}": "retrieve" } };

describe("W3 lockfile MSTAB", () => {
  it("keeps every method name when the naming policy changes and the lockfile is present", () => {
    const ir = parseOpenApi(harborPath, readFileSync(harborPath, "utf8"));
    const first = generateSurfaces(ir);
    const lock = parseLockfile(JSON.parse(first.files["lockstep.lock"] ?? "{}"));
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

    const after = buildLockfile(ir, { naming: bump, lockfile: lock });
    const survival = methodSurvival(lock, after);
    expect(survival.rate).toBe(1);
    expect(survival.total).toBeGreaterThan(0);

    const unlocked = buildLockfile(ir, { naming: bump });
    const dropped = methodSurvival(lock, unlocked);
    expect(dropped.rate).toBeLessThan(1);
  });

  it("is deterministic with the same spec and lockfile", () => {
    const ir = parseOpenApi(harborPath, readFileSync(harborPath, "utf8"));
    const first = generateSurfaces(ir);
    const lock = parseLockfile(JSON.parse(first.files["lockstep.lock"] ?? "{}"));
    const again = generateSurfaces(ir, { lockfile: lock });
    expect(again.files["sdk.ts"]).toBe(first.files["sdk.ts"]);
    expect(again.files["lockstep.lock"]).toBe(first.files["lockstep.lock"]);
  });
});
