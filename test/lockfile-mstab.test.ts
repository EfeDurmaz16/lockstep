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

/** The TypeScript method names of one resource, as the kit records them (surface-manifest.v2.json). */
function methodsOf(files: Record<string, string>, resource: string): string[] {
  const manifest = JSON.parse(files["surface-manifest.v2.json"] ?? "{}") as { operations: { ts?: { path: string[] } }[] };
  return manifest.operations.flatMap((row) => (row.ts && row.ts.path.length === 2 && row.ts.path[0] === resource ? [row.ts.path[1]!] : [])).sort();
}

/** The TypeScript SDK as files: the sdk/ module tree (sdk.ts only re-exports it). */
function sdkTree(files: Record<string, string>): string {
  return JSON.stringify(Object.entries(files).filter(([path]) => path.startsWith("sdk/") || path === "sdk.ts").sort(([a], [b]) => (a < b ? -1 : 1)));
}

describe("W3 lockfile MSTAB", () => {
  it("keeps every method name when the naming policy changes and the lockfile is present", () => {
    const ir = parseOpenApi(harborPath, readFileSync(harborPath, "utf8"));
    const first = generateSurfaces(ir);
    const lock = parseLock(JSON.parse(first.files["lockstep.lock"] ?? "{}"));
    expect(methodsOf(first.files, "customers")).toContain("get");
    expect(methodsOf(first.files, "customers")).not.toContain("retrieve");

    const bumped = generateSurfaces(ir, { naming: bump });
    expect(methodsOf(bumped.files, "customers")).toContain("retrieve");
    expect(methodsOf(bumped.files, "customers")).not.toContain("get");

    const frozen = generateSurfaces(ir, { naming: bump, lockfile: lock });
    expect(methodsOf(frozen.files, "customers")).toContain("get");
    expect(methodsOf(frozen.files, "customers")).not.toContain("retrieve");
    expect(sdkTree(frozen.files)).toBe(sdkTree(first.files));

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
    expect(sdkTree(again.files)).toBe(sdkTree(first.files));
    expect(again.files["lockstep.lock"]).toBe(first.files["lockstep.lock"]);
  });
});
