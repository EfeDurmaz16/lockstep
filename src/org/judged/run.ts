// The judged pipeline for one inventory (design PR 10 section 4.1), up to the dispositions: read each surface once,
// choose a reference per family, run the probes, wrap the candidates, apply annotations, the omission prior, the
// cause groups, the evidence check, the ledger, the baseline and the severity floor. buildJudgedReport (stage X)
// adds fix plans, proofs, checks, the score and the report model on top of the JudgedCore this returns.
import type { RuntimeContext } from "../../runtime/index.js";
import type { NotCompared, OrgFact } from "../facts.js";
import type { OrgFactsReport } from "../report/facts.js";
import type { Correction } from "../report/method.js";
import type { OrgInventory } from "../types.js";
import type { ProbeDef } from "./probes.js";
import type { JudgedCore, JudgedOptions } from "./types.js";

export interface JudgedInputs {
  inventory: OrgInventory;
  facts: { facts: OrgFact[]; notCompared: NotCompared[] };
  factsReport: OrgFactsReport;
  options: JudgedOptions;
  corrections?: Correction[];
}

/**
 * Never throws for a source that cannot be read. Throws only for a broken precision file or a malformed annotation
 * file. `probes` replaces PROBES (tests inject their own).
 */
export async function judgeInventory(inputs: JudgedInputs, runtime: RuntimeContext, options: { probes?: readonly ProbeDef[] } = {}): Promise<JudgedCore> {
  void inputs;
  void runtime;
  void options;
  throw new Error("PR 10 stage J1 not built: judgeInventory");
}
