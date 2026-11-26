import { describe, expect, it } from "vitest";
import { createValuePool, generateCall } from "../src/cases/values.js";
import { openContract } from "../src/contract/doc.js";
import { STANDIN_INVALID_HEADER, standInTarget } from "../src/targets/standin.js";
import { header } from "../src/wirekit/exchange.js";
import { rig, sendInput } from "./fixtures/standin/support.js";
import { PINS, pinned } from "./support/pinned-specs.js";

// Gate G5-11 (stand-in honesty): on the six regrade specs, one generated required-mode call per
// operation goes through the real proxy to the stand-in, and every answer either passes its own
// response schema or is counted and marked. The gate is at most 1 percent; the target is 0.
// Two runs per spec: "raw" sends the generator's invented ids (so most item reads are 404s), and
// "pooled" feeds every answer into the value pool first, so later calls address records the
// stand-in holds. Set STANDIN_REPORT=1 to print the counts.

const GATE = 0.01;
const SPECS: Array<{ name: string; path: () => Promise<string> }> = [
  { name: "Harbor", path: async () => "examples/harbor/openapi.yaml" },
  ...PINS.map((pin) => ({ name: pin.name, path: () => pinned(pin) })),
];

interface Run { answers: number; invalid: number; marked: number; refusedInputs: number; statuses: Map<number, number>; partial: number; undeclaredStatus: number; failures: string[] }

async function sweep(path: string, pooled: boolean): Promise<Run> {
  const contract = openContract(path);
  const target = standInTarget(contract, { seed: 1 });
  const made = await rig(contract, target);
  const pool = pooled ? createValuePool(contract) : undefined;
  const run: Run = { answers: 0, invalid: 0, marked: 0, refusedInputs: 0, statuses: new Map(), partial: 0, undeclaredStatus: 0, failures: [] };
  try {
    const keys = contract.keys();
    // Pooled: collections first (no path value needed), then everything in document order.
    const order = pooled ? [...keys.filter((key) => !key.includes("{")), ...keys] : keys;
    const counted = new Set<string>();
    for (const key of order) {
      const operation = contract.operation(key)!;
      const call = generateCall(operation, "required", 1, pool);
      if (!call.ok) {
        if (!counted.has(key)) run.refusedInputs += 1;
        counted.add(key);
        continue;
      }
      const { reply, records } = await sendInput(made, contract, key, call.value);
      expect(records).toHaveLength(1);
      const exchange = records[0]!.exchange;
      pool?.offer(key, exchange);
      // Never the kernel's 500 or 501, never a 599 of the proxy: the stand-in answered in its own words.
      expect(reply.status, `${key} answered ${reply.status}: ${reply.text.slice(0, 200)}`).toBeLessThan(500);
      if (exchange.response && header(exchange.response, STANDIN_INVALID_HEADER) !== undefined) run.marked += 1;
      run.statuses.set(reply.status, (run.statuses.get(reply.status) ?? 0) + 1);
    }
    const stats = target.stats();
    run.answers = stats.answers;
    run.invalid = stats.invalid;
    run.partial = stats.partial;
    run.undeclaredStatus = stats.undeclaredStatus;
    run.failures = target.failures().map((failure) => `${failure.operationKey} ${failure.status} ${failure.keyword} ${failure.schemaPointer}`);
  } finally {
    await made.close();
  }
  return run;
}

describe("stand-in answers on the six regrade specs", () => {
  for (const spec of SPECS) {
    for (const pooled of [false, true]) {
      it(`${spec.name}, ${pooled ? "pooled ids" : "raw generated calls"}: answers that fail their own schema stay within the gate`, async () => {
        const run = await sweep(await spec.path(), pooled);
        const share = run.answers === 0 ? 0 : run.invalid / run.answers;
        if (process.env.STANDIN_REPORT) {
          const ok = [...run.statuses].filter(([status]) => status < 400).reduce((sum, [, count]) => sum + count, 0);
          console.log(`${spec.name} ${pooled ? "pooled" : "raw"}: answers ${run.answers}, invalid ${run.invalid} (${(share * 100).toFixed(2)}%), under 400: ${ok}, partial ${run.partial}, undeclared status ${run.undeclaredStatus}, inputs refused ${run.refusedInputs}, statuses ${JSON.stringify([...run.statuses].sort((a, b) => a[0] - b[0]))}`);
          for (const failure of run.failures.slice(0, 10)) console.log(`  ${failure}`);
        }
        expect(run.answers).toBeGreaterThan(0);
        // Every counted answer was also marked on the wire, and nothing else was.
        expect(run.marked).toBe(run.invalid);
        expect(share, run.failures.slice(0, 5).join("\n")).toBeLessThanOrEqual(GATE);
      }, 120_000);
    }
  }
});
