/**
 * The six regrade specs the cases tests read: the five pins of test/support/pinned-specs.ts and
 * Harbor. A spec that can be neither read nor fetched throws by name.
 */
import { openContract } from "../../../src/contract/doc.js";
import type { Contract } from "../../../src/contract/types.js";
import { PINS, pinNamed, pinned } from "../../support/pinned-specs.js";

export const SPEC_NAMES: readonly string[] = [...PINS.map((pin) => pin.name), "Harbor"];

const opened = new Map<string, Promise<Contract>>();

/** One contract per spec per test file. */
export function contractFor(name: string): Promise<Contract> {
  let known = opened.get(name);
  if (!known) {
    known = (async () => {
      if (name === "Harbor") return openContract("examples/harbor/openapi.yaml");
      return openContract(await pinned(pinNamed(name)));
    })();
    opened.set(name, known);
  }
  return known;
}
