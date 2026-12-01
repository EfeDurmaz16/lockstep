// Blame truth (design-pr9.md 7.2 G9-04, G9-05): the 40 three-way disagreements of
// bench/data/labels/wire/blame/cases.json. Each case is one claim key with the claims of every
// artifact; a run hands the claims to the triangulator under test and reads back the artifacts it
// blames. This file only shapes the claims and scores the answers: the triangulator is passed in, so
// bench imports nothing from src/triangulate at run time and the label set stays the oracle.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Evidence, EvidenceClass } from "../../../src/findings/index.js";

// The claim shape of design 3.1 (src/triangulate/claims.ts), restated here because measuring bench code
// imports only the kernel from src (bench lint "imports"). It is structural: a triangulator that takes
// ArtifactClaim[] accepts these objects; a drift between the two shows up as a type error in the runner.
export type ArtifactId = "spec" | "docs" | "api" | `sdk:${string}` | `cli:${string}` | `mcp:${string}`;
export type ClaimAspect = "operation" | "method" | "path" | "query-param" | "body-field" | "response-field" | "required" | "enum-value" | "type" | "auth" | "status" | "deprecated";
export type ClaimValue = string | number | boolean | null;
export interface LineageFacts {
  built: Partial<Record<ArtifactId, { fromSpec?: string; generator?: string; apiVersion?: string; releasedAt?: string }>>;
  spec?: { digest?: string; url?: string; apiVersion?: string; changedAt?: string };
}
export interface CaseClaim {
  artifact: ArtifactId;
  operation: string;
  aspect: ClaimAspect;
  name?: string;
  value: ClaimValue;
  evidenceClass: EvidenceClass;
  evidence: Evidence;
  lineage: string;
}

export const BLAME_CASES = "wire/blame/cases.json";

export interface BlameCaseClaim {
  artifact: ArtifactId;
  pin: string;
  value: ClaimValue;
  evidenceClass: EvidenceClass;
  at: string;
  /** The lineage design 4.6 should give this claim (lineageOf is checked against it, not fed from it). */
  expectedLineage: string;
}

export interface BlameCase {
  id: string;
  split: "tune" | "heldout";
  control: boolean;
  title: string;
  key: { operation: string; aspect: ClaimAspect; name?: string };
  claims: BlameCaseClaim[];
  lineageFacts: LineageFacts;
  expected: { blamed: ArtifactId[]; blame: string; rule: string };
  link: string;
  hard?: boolean;
  synthetic?: boolean;
}

export interface BlameCaseFile {
  schema: "bench.labels/v1";
  id: string;
  cases: BlameCase[];
}

/** The committed case file, or undefined when it is absent (the caller reports unknown). */
export function readBlameCases(labelsDir: string): BlameCaseFile | undefined {
  const path = join(labelsDir, BLAME_CASES);
  if (!existsSync(path)) return undefined;
  const file = JSON.parse(readFileSync(path, "utf8")) as BlameCaseFile;
  if (file.schema !== "bench.labels/v1" || !Array.isArray(file.cases)) throw new Error(`${path}: not a bench.labels/v1 case file`);
  return file;
}

/**
 * The claims of one case in the triangulator's input shape. lineage is left empty: the runner fills it
 * with its own lineageOf over case.lineageFacts, so a wrong lineage shows up as a wrong blame.
 */
export function claimsOfCase(item: BlameCase): CaseClaim[] {
  return item.claims.map((claim) => ({
    artifact: claim.artifact,
    operation: item.key.operation,
    aspect: item.key.aspect,
    ...(item.key.name !== undefined ? { name: item.key.name } : {}),
    value: claim.value,
    evidenceClass: claim.evidenceClass,
    evidence: { class: claim.evidenceClass, source: claim.artifact, file: claim.at, excerpt: claim.pin.slice(0, 240) },
    lineage: "",
  }));
}

/** What the triangulator under test blames for one case: the artifacts, empty for no blame. undefined: it gave no verdict. */
export type BlameRunner = (claims: CaseClaim[], facts: LineageFacts, item: BlameCase) => readonly ArtifactId[] | undefined;

export interface BlameScore {
  cases: number;
  correct: number;
  bySplit: Record<"tune" | "heldout", { cases: number; correct: number }>;
  /** G9-05: controls that name a blamed artifact. */
  controls: number;
  controlsBlamed: number;
  /** Cases with no verdict count as wrong. */
  noVerdict: string[];
  wrong: Array<{ id: string; expected: ArtifactId[]; got: ArtifactId[] | undefined }>;
}

const same = (a: readonly string[], b: readonly string[]): boolean => {
  const left = [...new Set(a)].sort();
  const right = [...new Set(b)].sort();
  return left.length === right.length && left.every((value, index) => value === right[index]);
};

export function scoreBlame(cases: readonly BlameCase[], run: BlameRunner): BlameScore {
  const score: BlameScore = { cases: cases.length, correct: 0, bySplit: { tune: { cases: 0, correct: 0 }, heldout: { cases: 0, correct: 0 } }, controls: 0, controlsBlamed: 0, noVerdict: [], wrong: [] };
  for (const item of cases) {
    const got = run(claimsOfCase(item), item.lineageFacts, item);
    const split = score.bySplit[item.split];
    split.cases += 1;
    if (item.control) score.controls += 1;
    if (got === undefined) score.noVerdict.push(item.id);
    else if (item.control && got.length > 0) score.controlsBlamed += 1;
    if (got !== undefined && same(got, item.expected.blamed)) {
      score.correct += 1;
      split.correct += 1;
    } else {
      score.wrong.push({ id: item.id, expected: item.expected.blamed, got: got === undefined ? undefined : [...got] });
    }
  }
  return score;
}
