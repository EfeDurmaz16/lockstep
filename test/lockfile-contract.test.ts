import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  emptyLockfile,
  emptyPolishFields,
  formatLockfile,
  hashSource,
  lookupUnit,
  operationUnitKey,
  parseLockfile,
  shouldReuse,
} from "../src/lockfile.js";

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

  it("requires source hash and empty polish fields on every unit", () => {
    const fields = emptyPolishFields();
    expect(fields).toEqual({ polishVersion: "", modelId: "", promptHash: "" });
    const lock = emptyLockfile();
    expect(lock.format).toBe(1);
    expect(lock.polishVersion).toBe("");
    expect(lock.modelId).toBe("");
    expect(lock.promptHash).toBe("");
    const key = operationUnitKey("get", "/customers/{id}", "getCustomer");
    const sourceHash = hashSource({ method: "get", path: "/customers/{id}" });
    lock.units[key] = {
      kind: "operation",
      key,
      sourceHash,
      resource: "customers",
      method: "get",
      httpMethod: "GET",
      path: "/customers/{id}",
      ...fields,
    };
    const roundTrip = parseLockfile(JSON.parse(formatLockfile(lock)));
    expect(roundTrip.units[key]?.sourceHash).toBe(sourceHash);
    expect(roundTrip.units[key]?.polishVersion).toBe("");
    expect(shouldReuse(roundTrip.units[key]!, sourceHash)).toBe(true);
    expect(shouldReuse(roundTrip.units[key]!, hashSource({ method: "get", path: "/changed" }))).toBe(false);
    expect(lookupUnit(roundTrip, key, sourceHash)?.method).toBe("get");
    expect(lookupUnit(roundTrip, key, "nope")).toBeUndefined();
  });

  it("refuses a unit that drops the polish identity fields", () => {
    expect(() =>
      parseLockfile({
        format: 1,
        polishVersion: "",
        modelId: "",
        promptHash: "",
        units: {
          "op:GET /x x": { kind: "operation", sourceHash: "abc" },
        },
      }),
    ).toThrow(/polishVersion/);
  });
});
