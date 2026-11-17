/**
 * Data shapes for the corpus acceptance gate.
 *
 * The gate treats the compiler as a black box: it drives a built `lockstep` CLI
 * through parse, generate, an independent strict typecheck, a Python import and a
 * sampled `check`, then compares the resulting table with the last committed green
 * table. Nothing here imports the compiler, so the same gate can replay any commit.
 */

/** Size bands drive per-stage timeouts and how many pool slots a spec occupies. */
export type SizeBand = "small" | "medium" | "large" | "huge";

/**
 * How a manifest entry is frozen. "commit": a raw URL that embeds a repository commit.
 * "archive": a Wayback Machine capture URL with a 14-digit timestamp, for vendor URLs
 * with no repository behind them; a capture never changes. "content": only the hash of
 * a live vendor URL, which drifts when the vendor republishes.
 */
export type PinKind = "commit" | "archive" | "content";

export interface GateSpec {
  /** Stable kebab-case id. Results are compared by id. */
  id: string;
  name: string;
  /** Fetch URL. For a commit pin the URL embeds the commit, so it never moves. */
  url: string;
  pin: PinKind;
  /** 40 hex characters; present exactly when pin is "commit". */
  commit?: string;
  /** The live vendor URL an archive capture was taken of; present exactly when pin is "archive". */
  source?: string;
  /** sha256 of the fetched bytes. A fetch that disagrees is an input failure, never a pass. */
  sha256: string;
  bytes: number;
  band: SizeBand;
  format: "json" | "yaml";
  /** The declared `openapi` or `swagger` version string. */
  openapi: string;
  category: string;
  /** Where the license was read from and what it says. Specs are fetched by hash, not redistributed. */
  license: string;
  /** Member of the pull request smoke subset. */
  smoke?: true;
  why?: string;
}

export interface GateManifest {
  format: 1;
  /** Corpus version. Bump it whenever an entry is added, removed or re-pinned. */
  version: string;
  pinnedAt: string;
  specs: GateSpec[];
}

/** A source before pinning: a branch URL or any public URL. */
export interface GateCandidate {
  id: string;
  name: string;
  url: string;
  category: string;
  why?: string;
  smoke?: true;
}

export const STAGES = ["input", "parse", "generate", "typecheck", "python", "check"] as const;
export type StageName = (typeof STAGES)[number];

/** "skipped" covers both a blocked stage (an earlier stage failed) and a spec the time budget never reached. */
export type StageStatus = "pass" | "fail" | "timeout" | "skipped";

export interface StageResult {
  status: StageStatus;
  seconds?: number;
  /** Failure class, set whenever status is not "pass". */
  class?: string;
  /** One trimmed line that names the cause. */
  detail?: string;
}

export interface SpecMetrics {
  /** Operations the compiler kept, read from `inspect`. */
  operations?: number;
  resources?: number;
  /** Operations the compiler declared omitted, read from `inspect`. */
  omitted?: number;
  omittedByClass?: Record<string, number>;
  /** Findings under the first failed `check` claim, when a claim failed. */
  checkFindings?: number;
  /** Strict TypeScript errors in the generated kit. */
  typeErrors?: number;
  typeErrorCodes?: Record<string, number>;
}

export interface SpecResult {
  id: string;
  sha256: string;
  band: SizeBand;
  stages: Record<StageName, StageResult>;
  metrics: SpecMetrics;
  /** The first stage that did not pass, with its class. Absent when every stage passed. */
  failure?: { stage: StageName; class: string };
  seconds: number;
}

export type SelectionMode = "full" | "smoke" | "only" | "shard";

export interface Selection {
  mode: SelectionMode;
  ids: string[];
  shard?: { index: number; total: number };
}

export interface GateSummary {
  specs: number;
  /** How many specs passed each stage. */
  passed: Record<StageName, number>;
  /** Specs that passed every stage. */
  green: number;
  /** First-failure classes and how many specs stopped there. */
  failureClasses: Record<string, number>;
  operations: number;
  omitted: number;
  /** Specs the time budget never reached. */
  unmeasured: number;
}

/**
 * "stage": a stage that passed no longer does. "class": a stage that already failed now
 * crashes or times out. "findings": the same check claim fails with more findings.
 * "removed": a spec the baseline measured is no longer in this selection.
 */
export type ChangeKind = "stage" | "class" | "findings" | "operations" | "omitted" | "type-errors" | "unmeasured" | "removed";

export interface GateChange {
  id: string;
  kind: ChangeKind;
  stage?: StageName;
  before: string | number;
  after: string | number;
  detail: string;
}

export interface GateVerdict {
  verdict: "green" | "red" | "baseline";
  /** Repository-relative path of the table this one was compared with. */
  against?: string;
  againstCommit?: string;
  regressions: GateChange[];
  improvements: GateChange[];
  /** A failed stage that failed differently at the same severity. Listed for a reviewer, never counted. */
  changed?: GateChange[];
  /** Regressions named with --accept: recorded with the table, not counted. */
  accepted?: GateChange[];
  notCompared: { id: string; kind?: NotComparedKind; reason: string }[];
  /** Specs whose pinned bytes could not be materialized in this run. */
  inputUnavailable?: string[];
  /**
   * Baseline specs this selection holds but could not compare (re-pinned or input
   * unavailable), and how many are allowed. Over the allowance is red on its own.
   */
  uncompared?: { ids: string[]; allowed: number };
}

/** Why a spec in this table was not compared with the baseline. Only re-pinned and input-unavailable cost coverage. */
export type NotComparedKind = "new" | "re-pinned" | "baseline-unmeasured" | "input-unavailable";

export interface GateTable {
  format: 1;
  kind: "lockstep.corpus-gate.table";
  /** UTC date the run started, YYYY-MM-DD. */
  date: string;
  corpus: {
    version: string;
    manifestSha256: string;
    size: number;
    /** Every id in the manifest the run used, so a later comparison can tell a removed spec from an unselected one. */
    ids?: string[];
    /** The manifest's smoke subset, so a smoke run can tell when that subset shrank. */
    smoke?: string[];
  };
  selection: Selection;
  /** `asserted` means gitCommit came from --subject-commit, so no dirty check was possible. */
  subject: { cli: string; gitCommit?: string; dirty?: boolean; asserted?: true };
  runner: {
    node: string;
    platform: string;
    arch: string;
    jobs: number;
    budgetSeconds: number;
    checkLimit: number;
    /** Multiplier applied to every per-stage timeout. */
    timeoutScale: number;
    ci: boolean;
    startedAt: string;
    wallSeconds: number;
  };
  results: SpecResult[];
  summary: GateSummary;
  gate?: GateVerdict;
}
