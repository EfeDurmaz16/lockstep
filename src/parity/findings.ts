/**
 * The parity findings (design-pr7 4.11), all tool "parity". A wire or result difference is the surface's: the http
 * column is built from the spec alone. An example that fails, and a docs fence that is not a tested example, are
 * the docs' own.
 */
import { makeFinding } from "../findings/fingerprint.js";
import type { Finding } from "../findings/types.js";
import type { SubjectSpec } from "../subjects/types.js";
import type { ParityCase } from "./evidence.js";
import type { ParitySurface } from "./types.js";

export const PARITY_CODES = Object.freeze({
  wireDiff: "LS-PARITY-WIRE-DIFF",
  resultDiff: "LS-PARITY-RESULT-DIFF",
  exampleFailed: "LS-PARITY-EXAMPLE-FAILED",
  fence: "LS-PARITY-FENCE",
} as const);

function repro(kitDir: string, surface: ParitySurface, snippet: string | undefined): Finding["repro"] {
  return { command: `lockstep parity ${kitDir} --surfaces http,${surface}`, ...(snippet !== undefined ? { snippet } : {}) };
}

export interface CellFacts {
  kitDir: string;
  surface: ParitySurface;
  subject: SubjectSpec;
  example: ParityCase;
  /** The example's text in the surface's language. */
  snippet?: string;
  detail: string;
  /** Exchange.seq of the surface's first request. */
  seq?: number;
}

function evidenceOf(facts: CellFacts, cls: "executed-wire" | "executed-result"): Finding["evidence"] {
  const file = facts.example.entry.files[facts.surface === "http" ? "curl" : facts.surface];
  return [{ class: cls, source: facts.subject.findingSubject, ...(file ? { file: file.path, anchor: file.tag } : {}), ...(facts.seq !== undefined ? { exchange: facts.seq } : {}), excerpt: facts.detail }];
}

export function wireDiffFinding(facts: CellFacts): Finding {
  return makeFinding({
    code: PARITY_CODES.wireDiff,
    tool: "parity",
    kind: "wire-diff",
    claim: `${facts.subject.findingSubject} sends another request than the spec's for example ${facts.example.entry.id} (${facts.detail})`,
    blame: facts.subject.blame,
    subject: facts.subject.findingSubject,
    operationKey: facts.example.operation.key,
    evidence: evidenceOf(facts, "executed-wire"),
    severity: "high",
    confidence: "certain",
    repro: repro(facts.kitDir, facts.surface, facts.snippet),
    anchors: [facts.example.entry.id, facts.detail.split(":")[0]!],
  });
}

export function resultDiffFinding(facts: CellFacts): Finding {
  return makeFinding({
    code: PARITY_CODES.resultDiff,
    tool: "parity",
    kind: "result-diff",
    claim: `${facts.subject.findingSubject} returns another result than the http answer for example ${facts.example.entry.id} (${facts.detail})`,
    blame: facts.subject.blame,
    subject: facts.subject.findingSubject,
    operationKey: facts.example.operation.key,
    evidence: evidenceOf(facts, "executed-result"),
    severity: "medium",
    confidence: "certain",
    repro: repro(facts.kitDir, facts.surface, facts.snippet),
    anchors: [facts.example.entry.id, facts.detail.split(":")[0]!],
  });
}

export function exampleFailedFinding(facts: CellFacts): Finding {
  return makeFinding({
    code: PARITY_CODES.exampleFailed,
    tool: "parity",
    kind: "example-failed",
    claim: `the ${facts.surface} example ${facts.example.entry.id} does not run: ${facts.detail}`,
    blame: "docs",
    subject: "docs",
    operationKey: facts.example.operation.key,
    evidence: evidenceOf(facts, "executed-result"),
    severity: "high",
    confidence: "certain",
    repro: repro(facts.kitDir, facts.surface, facts.snippet),
    anchors: [facts.example.entry.id, facts.surface],
  });
}

/** A docs fence that is not a tested example, or whose text is not the example's. */
export function fenceFinding(facts: { file: string; line: number; detail: string; excerpt?: string }): Finding {
  return makeFinding({
    code: PARITY_CODES.fence,
    tool: "parity",
    kind: "fence",
    claim: `${facts.file}:${facts.line} ${facts.detail}`,
    blame: "docs",
    subject: "docs",
    evidence: [{ class: "artifact-diff", source: "docs", file: facts.file, line: facts.line, ...(facts.excerpt !== undefined ? { excerpt: facts.excerpt } : {}) }],
    severity: "medium",
    confidence: "certain",
    anchors: [`${facts.file}:${facts.line}`],
  });
}
