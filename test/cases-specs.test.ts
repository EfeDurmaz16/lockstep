import { describe, expect, it } from "vitest";
import { deriveCases, formatCaseFile, parseCaseFile } from "../src/cases/derive.js";
import { generateCall } from "../src/cases/values.js";
import type { GenMode } from "../src/cases/types.js";
import { validateScript } from "../src/wirekit/script.js";
import { contractFor, SPEC_NAMES } from "./fixtures/cases/specs.js";
import { violations } from "./fixtures/cases/verify.js";

/**
 * The whole run on the six regrade specs (Clerk, Intercom 2.16, Whop, Adyen Checkout, PayPal
 * Orders, Harbor): every operation, six seeds, the four valid modes, more than 20,000 calls, and
 * the case derivation with its coverage floor. Reads the pinned specs from BENCH_CACHE and
 * fetches a missing one.
 */
const MODES: readonly Exclude<GenMode, "negative">[] = ["examples", "required", "full", "boundary"];
const SEEDS = [1, 2, 3, 4, 5, 6];

describe("generateCall on the regrade specs, whole", () => {
  const totals = { calls: 0, ok: 0, refused: 0 };

  for (const name of SPEC_NAMES) {
    it(`${name}: every ok call passes every request validator; every refusal has a pointer into the document`, async () => {
      const contract = await contractFor(name);
      const broken: string[] = [];
      const unpointed: string[] = [];
      let calls = 0;
      let ok = 0;
      for (const key of contract.keys()) {
        const operation = contract.operation(key)!;
        for (const mode of MODES) {
          for (const seed of SEEDS) {
            const made = generateCall(operation, mode, seed);
            calls += 1;
            if (!made.ok) {
              if (made.reason === "" || contract.doc.get(made.pointer) === undefined) unpointed.push(`${key} ${mode} ${seed}: ${made.pointer}`);
              continue;
            }
            ok += 1;
            const found = violations(contract, operation, made.value);
            if (found.length > 0) broken.push(`${key} ${mode} seed ${seed}: ${found[0]}`);
          }
        }
      }
      totals.calls += calls;
      totals.ok += ok;
      totals.refused += calls - ok;
      expect(broken).toEqual([]);
      expect(unpointed).toEqual([]);
      expect(calls).toBe(contract.keys().length * MODES.length * SEEDS.length);
    }, 120_000);
  }

  it("the six specs together are at least 20,000 calls with 0 failures", () => {
    expect(totals.calls).toBeGreaterThanOrEqual(20_000);
    expect(totals.ok + totals.refused).toBe(totals.calls);
    expect(totals.ok / totals.calls).toBeGreaterThan(0.98);
  });

  it("a negative call breaks the contract in exactly one place, the one its tag names", async () => {
    let planted = 0;
    const wrong: string[] = [];
    const kinds = new Set<string>();
    for (const name of SPEC_NAMES) {
      const contract = await contractFor(name);
      for (const key of contract.keys()) {
        const operation = contract.operation(key)!;
        for (const seed of [1, 2, 3]) {
          const made = generateCall(operation, "negative", seed);
          if (!made.ok) continue;
          planted += 1;
          const where = made.tags?.find((entry) => entry.startsWith("negative:"))?.slice("negative:".length);
          kinds.add(made.tags?.find((entry) => entry.startsWith("negative-kind:")) ?? "");
          if (where === undefined) wrong.push(`${name} ${key} ${seed}: no negative tag`);
          const found = violations(contract, operation, made.value);
          if (found.length !== 1) wrong.push(`${name} ${key} ${seed}: ${found.length} violations for one plant at ${where}`);
        }
      }
    }
    expect(wrong).toEqual([]);
    expect([...kinds].sort()).toEqual(["negative-kind:drop-required", "negative-kind:unknown-field", "negative-kind:wrong-type"]);
    expect(planted).toBeGreaterThan(1000);
  }, 120_000);
});

describe("deriveCases on the regrade specs", () => {
  for (const name of SPEC_NAMES) {
    it(`${name}: at least 95 percent of operations have a case, every skip has a reason, every case holds`, async () => {
      const contract = await contractFor(name);
      const file = deriveCases(contract, { evolve: true });
      const keys = contract.keys();
      const withCase = new Set(file.cases.map((entry) => entry.operationKey));
      const skipped = new Set(file.skipped.map((entry) => entry.operationKey));
      // Never dropped in silence: an operation is in exactly one of the two lists.
      expect(keys.filter((key) => !withCase.has(key) && !skipped.has(key))).toEqual([]);
      expect(keys.filter((key) => withCase.has(key) && skipped.has(key))).toEqual([]);
      for (const entry of file.skipped) expect(entry.reason).toMatch(/^(no contract-valid (input|response): #\/|unsupported media type)/);
      expect(withCase.size / keys.length).toBeGreaterThanOrEqual(0.95);

      const wrong: string[] = [];
      const ids = new Set<string>();
      for (const entry of file.cases) {
        if (ids.has(entry.id)) wrong.push(`${entry.id}: used twice`);
        ids.add(entry.id);
        const operation = contract.operation(entry.operationKey as never)!;
        const found = violations(contract, operation, entry.input);
        if (found.length > 0) wrong.push(`${entry.id}: ${found[0]}`);
        if (!validateScript(entry.respond).ok) wrong.push(`${entry.id}: respond is not a script`);
        // At least one step answers the expected request.
        const hit = entry.respond.steps.some((step) => (step.match.method === undefined || step.match.method === entry.expect.request.method) && new RegExp(step.match.pathPattern ?? "").test(entry.expect.request.path));
        if (!hit) wrong.push(`${entry.id}: no step matches ${entry.expect.request.method} ${entry.expect.request.path}`);
        // No invented idempotency key: the header is expected only when the input carries it.
        const expectsKey = Object.keys(entry.expect.request.headers).some((header) => /idempotency/i.test(header));
        const carriesKey = Object.keys(entry.input.headers).some((header) => /idempotency/i.test(header));
        if (expectsKey && !carriesKey) wrong.push(`${entry.id}: an idempotency key is expected that the input does not carry`);
      }
      expect(wrong).toEqual([]);

      const text = formatCaseFile(file);
      expect(formatCaseFile(parseCaseFile(text))).toBe(text);
      expect(formatCaseFile(deriveCases(contract, { evolve: true }))).toBe(text);
    }, 120_000);
  }
});
