// The method page (design PR 10 section 3.10): which probes ran and why the others did not, the show rule, the
// omission rule, the score rule, what was not read, and the limits. Corrections are a file kept next to one org's reports.
import type { Ledger } from "../judged/ledger.js";
import type { ProbeDef } from "../judged/probes.js";

export interface MethodPage {
  probes: Array<{ id: string; question: string; needs: string; ran: boolean; why?: string }>;
  showRule: string[];
  omissionRule: string[];
  scoreRule: string[];
  notRead: string[];
  limits: string[];
}

export interface Correction {
  date: string;
  fingerprint?: string;
  was: string;
  now: string;
  why: string;
  by?: string;
}

/** `ran`: probe id to true, or to why it did not run. */
export function buildMethod(probes: readonly ProbeDef[], ran: ReadonlyMap<string, string | true>, ledger: Ledger): MethodPage {
  void probes;
  void ran;
  void ledger;
  throw new Error("PR 10 stage R not built: buildMethod");
}

/** A JSON file the founder keeps next to the reports of one org: { schema: "lockstep.corrections/v1", corrections: [...] }. */
export function loadCorrections(path: string | undefined): Correction[] {
  void path;
  throw new Error("PR 10 stage R not built: loadCorrections");
}
