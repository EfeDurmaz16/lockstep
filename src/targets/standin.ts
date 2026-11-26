/**
 * The stand-in target: a fixture shaped by the contract. It answers from the contract's own
 * examples and schemas, keeps what subjects create, and never votes against a live API: its
 * `responseBlame` is "standin", and an answer that fails its own response schema is counted and
 * marked (STANDIN_INVALID_HEADER) so it is quarantined, never a finding against an API or an SDK.
 *
 * Deterministic: the same seed and the same request sequence give the same answers. No clock, no
 * random source, no network.
 */
import { REFUSED_HEADER, REFUSED_STATUS } from "../contract/marks.js";
import type { Contract } from "../contract/types.js";
import { stepMatchOf } from "../cases/serialize.js";
import type { OperationKey } from "../match/key.js";
import { faultScript } from "./standin/faults.js";
import { createResponder } from "./standin/respond.js";
import { createState } from "./standin/state.js";
import type { StandInOptions, StandInTarget } from "./types.js";

export { STANDIN_INVALID_HEADER } from "../contract/marks.js";
export type { StandInFailure, StandInStats, StandInTarget } from "./types.js";
export { faultScript, faultSteps } from "./standin/faults.js";

export function standInTarget(contract: Contract, options: StandInOptions = {}): StandInTarget {
  const seed = options.seed ?? 1;
  const state = createState(contract, seed);
  const responder = createResponder(contract, state, options.pageSize === undefined ? {} : { pageSize: options.pageSize });
  const basePath = contract.basePaths[0];
  return {
    spec: { kind: "stand-in", ...(options.faults ? { faults: options.faults } : {}) },
    deterministic: true,
    writable: true,
    responseBlame: "standin",
    async respond(request) {
      try {
        return responder.respond(request);
      } catch (error) {
        // Never a 500 and never a throw: a fault of the stand-in is the stand-in's, said in its own words.
        return { status: REFUSED_STATUS, headers: { [REFUSED_HEADER]: "fault" }, body: { text: `the stand-in failed: ${error instanceof Error ? error.message : String(error)}` } };
      }
    },
    async health() {
      const records = [...state.stores.values()].reduce((sum, store) => sum + store.records.length, 0);
      return { ok: true, detail: `stand-in for ${contract.keys().length} operations: ${state.stores.size} resources, ${records} records, seed ${seed}` };
    },
    async close() {},
    stats: () => responder.stats(),
    failures: () => responder.failures(),
    faultScript(operationKey) {
      if (!options.faults || options.faults.length === 0) return undefined;
      const operation = operationKey === undefined ? undefined : contract.operation(operationKey as OperationKey);
      return faultScript(options.faults, operation ? { match: stepMatchOf(operation, basePath) } : {});
    },
  };
}
