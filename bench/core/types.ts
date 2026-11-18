// Shared bench types (design-pr1.md 4.1). Bench measuring code imports from src only the kernel.
import type { SurfaceManifestV2 } from "../../src/surface/manifest.js";
import type { ClientSpec, LoadSpec, WorkerTarget } from "../../src/wirekit/index.js";

export type SurfaceArea = "ts-sdk" | "py-sdk" | "go-sdk" | "cli" | "mcp" | "docs";
export type SystemArea =
  | "check-engine"
  | "change-impact"
  | "published-audit"
  | "fleet-report"
  | "drift-matrix"
  | "ci-github"
  | "cold-start"
  | "security"
  | "architecture";
export type Area = SurfaceArea | SystemArea;
export const SURFACE_AREAS: readonly SurfaceArea[] = ["ts-sdk", "py-sdk", "go-sdk", "cli", "mcp", "docs"];
export const SYSTEM_AREAS: readonly SystemArea[] = [
  "check-engine",
  "change-impact",
  "published-audit",
  "fleet-report",
  "drift-matrix",
  "ci-github",
  "cold-start",
  "security",
  "architecture",
];
export const AREAS: readonly Area[] = [...SURFACE_AREAS, ...SYSTEM_AREAS];
export function isArea(value: string): value is Area {
  return (AREAS as readonly string[]).includes(value);
}
export function isSurfaceArea(area: Area): area is SurfaceArea {
  return (SURFACE_AREAS as readonly string[]).includes(area);
}

export type OwnerPr = 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10;
export type CriterionId = `${Area}/${string}`;
export type VerdictStatus = "pass" | "partial" | "fail" | "not-applicable" | "unknown";
export const VERDICT_STATUSES: readonly VerdictStatus[] = ["pass", "partial", "fail", "not-applicable", "unknown"];

export interface RubricRow {
  id: CriterionId;
  title: string;
  /** The testable rule, one or two sentences. */
  rule: string;
  section: string;
  buyerFirst: boolean;
  owner: OwnerPr;
  mode: "machine" | "judged";
  tags: Array<"wire" | "security">;
  /** 1: the criterion must exist when PR 1 merges. "owner": it is written before the owner PR starts. */
  requiredBy: 1 | "owner";
  /** "internal/rubric-cli.md:71" or "design-pr1.md:1243". */
  source: string;
}
export interface Rubric {
  schema: "bench.rubric/v1";
  area: Area;
  rows: RubricRow[];
}

export interface EvidenceRef {
  kind: "wire" | "result" | "typecheck" | "exit" | "text" | "file" | "timing" | "finding" | "label";
  /** One line, no secrets. */
  summary: string;
  /** A file under the run's scratch dir. */
  path?: string;
  data?: unknown;
}
export interface Verdict {
  criterion: CriterionId;
  version: number;
  /** Subject.id (opaque). */
  subject: string;
  status: VerdictStatus;
  /** Why, one line. */
  note: string;
  evidence: EvidenceRef[];
  ms: number;
}

export type Producer =
  | { kind: "lockstep"; cli: string; commit: string; dirty: boolean }
  | { kind: "exemplar"; exemplar: string; version: string }
  | { kind: "fixture"; fixture: string };
export type SubjectKind = "kit" | "exemplar" | "tool" | "fixture";

/** Per-target host settings that are not in the manifest: the SDK's own credential option names, an adapter. */
export interface HostHints {
  credentials?: Record<string, string>;
  client?: ClientSpec;
  entry?: string;
  adapter?: string;
  hostCommand?: LoadSpec["hostCommand"];
  /** The env name this SDK reads its base URL from (an exemplar whose constructor option is not `baseUrl`):
   *  every load then carries it set to the recording server's URL. */
  baseUrlEnv?: string;
}

export interface Subject {
  /** "s-" + 8 hex; criteria never see the producer. */
  id: string;
  kind: SubjectKind;
  /** Kit dir, exemplar dir, repo root (tool), or fixture dir. */
  root: string;
  specId?: string;
  /** The spec file the subject was generated from (kits): bench's own reading of it is the truth. */
  specFile?: string;
  /** Set when generate failed for this kit: every criterion of its area fails on it, unrun. */
  generateFailed?: string;
  /** Built from a real public spec or a published exemplar; false for house fixtures and traps. */
  real: boolean;
  manifest?: SurfaceManifestV2;
  /** Path to the dist/src/cli.js under test. Present for kit and tool subjects. */
  lockstepCli?: string;
  /** Host settings per target that the manifest does not carry (exemplars declare their own). */
  hosts?: Partial<Record<WorkerTarget, HostHints>>;
}
export type SubjectSpec =
  | { kind: "kit"; specId: string; lockstepCli?: string; flags?: string[] }
  | { kind: "exemplar"; exemplar: string }
  | { kind: "tool"; lockstepCli?: string; repoRoot?: string }
  | { kind: "fixture"; dir: string };

export interface BenchEnv {
  repoRoot: string;
  cacheDir: string;
  lockstepCli: string;
  commit: string;
  dirty: boolean;
  jobs: number;
}
