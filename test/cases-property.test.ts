import { describe, expect, it } from "vitest";
import { generateCall } from "../src/cases/values.js";
import type { GenMode } from "../src/cases/types.js";
import { contractFor, SPEC_NAMES } from "./fixtures/cases/specs.js";
import { violations } from "./fixtures/cases/verify.js";

/**
 * The invariant of generateCall on real documents, small version: every third operation of the
 * six regrade specs, three seeds, the four valid modes. At least 2,000 calls. The whole run
 * (every operation, six seeds, more than 20,000 calls) is test/cases-specs.test.ts.
 */
const MODES: readonly Exclude<GenMode, "negative">[] = ["examples", "required", "full", "boundary"];

describe("generateCall on the regrade specs, sampled", () => {
  it("every ok call passes every request validator and every refusal has a pointer", async () => {
    let calls = 0;
    let ok = 0;
    const broken: string[] = [];
    const unpointed: string[] = [];
    for (const name of SPEC_NAMES) {
      const contract = await contractFor(name);
      const keys = contract.keys().filter((_key, index) => index % 3 === 0);
      for (const key of keys) {
        const operation = contract.operation(key)!;
        for (const mode of MODES) {
          for (const seed of [1, 2, 3]) {
            const made = generateCall(operation, mode, seed);
            calls += 1;
            if (!made.ok) {
              if (!/^#/.test(made.pointer) || made.reason === "") unpointed.push(`${name} ${key} ${mode} ${seed}`);
              else if (contract.doc.get(made.pointer) === undefined) unpointed.push(`${name} ${key} ${mode} ${seed}: ${made.pointer} is not in the document`);
              continue;
            }
            ok += 1;
            const found = violations(contract, operation, made.value);
            if (found.length > 0) broken.push(`${name} ${key} ${mode} seed ${seed}: ${found[0]}`);
          }
        }
      }
    }
    expect(broken).toEqual([]);
    expect(unpointed).toEqual([]);
    expect(calls).toBeGreaterThanOrEqual(2000);
    expect(ok / calls).toBeGreaterThan(0.98);
  }, 60_000);
});
