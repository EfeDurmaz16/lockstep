// One fix plan per shown finding (design PR 10 sections 3.9 and 4.7): regenerate a kit Lockstep owns, a failing test
// against the published SDK, a wire repro, or the docs edit PR 9 already computed. Pure: no network, no child process.
import type { Evidence } from "../../findings/index.js";
import type { ReadResult } from "../../read/index.js";
import type { FamilyReference } from "../judged/reference.js";
import type { JudgedFinding } from "../judged/types.js";
import type { OrgInventory } from "../types.js";

export type FixLanguage = "ts" | "python" | "go";

export interface WireExpectation {
  method: string;
  /** "/v1/customers/{id}" */
  pathTemplate: string;
  /** "/v1/customers/cus_123": holes filled with stable sample values. */
  pathExample: string;
  /** Names that must be present. */
  query?: string[];
  /** Top-level names that must be present. */
  bodyFields?: string[];
  /** Where the expectation comes from: the reference operation, with a link. */
  source: Evidence;
}

export interface TestProof {
  state: "failed-as-expected" | "passed-unexpectedly" | "errored" | "not-run";
  /** The published version the test ran against. */
  package?: { system: string; name: string; version: string };
  where?: "container" | "host";
  ranAt?: string;
  /** Last 20 lines of the test output, secrets redacted, at most 2,000 characters. */
  log?: string;
  /** For "errored": why the test could not run (install failed, client could not be constructed). */
  error?: string;
}

export type FixPlan =
  | { kind: "regeneratePr"; target: string; command: string; note: string }
  | {
      kind: "failingTest";
      language: FixLanguage;
      shape: "call" | "presence";
      file: string;
      text: string;
      runsWith: string;
      expectation: WireExpectation;
      proof: TestProof;
      prompt: string;
    }
  | {
      kind: "wireRepro";
      expectation: WireExpectation;
      curl: string;
      /** Runs with no key and exits 1 while the finding stands (design 4.7). */
      check: string;
      /** The exit of `check` on the published version when --prove ran it (gate G10-10); absent when it was not run. */
      checkExit?: number | null;
      prompt: string;
    }
  | { kind: "edit"; file: string; start: number; end: number; text: string; prompt: string }
  | { kind: "none"; why: string };

export interface FixContext {
  inventory: OrgInventory;
  reads: ReadonlyMap<string, ReadResult>;
  reference?: FamilyReference;
  /** Set when the surface is a kit Lockstep generates (found in PR 8's train manifest of the working directory). */
  generatedTarget(surface: string): { target: string; command: string } | undefined;
}

/** Chooses the plan for one shown finding. Pure: no network, no child process. Rules in design section 4.7. */
export function planFix(finding: JudgedFinding, ctx: FixContext): FixPlan {
  void finding;
  void ctx;
  throw new Error("PR 10 stage F not built: planFix");
}

/** By fingerprint. */
export function planFixes(findings: readonly JudgedFinding[], ctx: FixContext): Map<string, FixPlan> {
  void findings;
  void ctx;
  throw new Error("PR 10 stage F not built: planFixes");
}
