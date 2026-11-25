import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { emptyLock, formatLock, LOCK_FORMAT, parseLock, type LockUnitV2 } from "../src/lock/v2.js";
import type { OperationKey } from "../src/match/key.js";

// Lock format 2 (design-pr3 3.11): the polish freeze holds unit by unit. A unit's contract digest decides
// whether its polished docs are reused, as the v1 source hash did.
describe("lockfile contract", () => {
  it("records the polish freeze in DECISIONS and keeps the polish module", () => {
    const decisions = readFileSync(resolve("DECISIONS.md"), "utf8");
    expect(decisions).toContain("A model may improve generated surfaces, under a freeze.");
    expect(decisions).toContain("It never runs in the build path.");
    expect(decisions).toContain("lockstep.lock");
    expect(decisions).toContain("The model may only change prose: doc comments and descriptions.");
    expect(decisions).toContain("source hash");
    expect(decisions).toContain("Lessons, never text.");
    expect(existsSync(resolve("src/polish.ts"))).toBe(true);
  });

  it("requires a contract digest and the polish fields on every unit", () => {
    const lock = emptyLock();
    expect(lock.format).toBe(LOCK_FORMAT);
    expect(lock.polishVersion).toBe("");
    expect(lock.modelId).toBe("");
    expect(lock.promptHash).toBe("");
    const key = "op:id:getCustomer";
    const contract = `sha256:${"a".repeat(64)}` as const;
    const unit: LockUnitV2 = {
      kind: "operation",
      key,
      contract,
      canonical: { resourcePath: ["customers"], verb: ["get"] },
      symbols: { ts: { name: "get", path: ["customers", "get"] } },
      route: "GET /customers/{id}" as OperationKey,
      polishVersion: "",
      modelId: "",
      promptHash: "",
    };
    lock.units[key] = unit;
    const roundTrip = parseLock(JSON.parse(formatLock(lock)));
    expect(roundTrip.units[key]?.contract).toBe(contract);
    expect(roundTrip.units[key]?.polishVersion).toBe("");
    expect(roundTrip.units[key]?.symbols.ts?.name).toBe("get");
  });

  it("refuses a unit that drops the polish identity fields", () => {
    expect(() =>
      parseLock({
        format: 2,
        graph: `sha256:${"0".repeat(64)}`,
        polishVersion: "",
        modelId: "",
        promptHash: "",
        units: {
          "op:id:x": { kind: "operation", contract: `sha256:${"0".repeat(64)}`, symbols: {} },
        },
      }),
    ).toThrow(/polishVersion/);
  });
});
