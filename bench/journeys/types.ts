// Journeys: what a stranger does with Lockstep, as an executable script of CLI steps (design 4.6).
// A journey runs against the build under test (or an old commit's build for `bench replay`) in a
// fresh work dir, and is red at the first step whose exit, output or effect is not what the user
// was told to expect.

export type JourneyCwd = "work" | "kit";

/**
 * Placeholders in `run` arguments: `{base}` is the journey's pinned spec copied to work/base.yaml,
 * `{work}` the work dir, `{kit}` work/kit. Paths are absolute.
 */
export type JourneyStep =
  | {
      /** Arguments to the Lockstep CLI: `node <cli> ...run`. */
      run: string[];
      cwd?: JourneyCwd;
      /** Default 0. */
      expectExit?: number;
      /** A RegExp source the combined stdout and stderr must match. */
      expectOut?: string;
      /** A RegExp source the combined stdout and stderr must not match. */
      rejectOut?: string;
      /** A prerequisite outside Lockstep. Missing, the journey is unknown, never red. */
      needs?: "python-build";
      why: string;
    }
  | { editSpec: { find: string; replace: string; file?: string }; why: string }
  | { copy: { from: string; to: string }; why: string }
  /** Run the `lockstep ...` command the previous step printed as the fix, in the same dir. */
  | { followPrintedFix: true; expectExit: 0; why: string }
  /** The dir (relative to work) is byte-identical to before the previous step. */
  | { expectNoDiff: string; why: string }
  /** A registered fact read on the kit must hold. */
  | { fact: string; why: string };

export interface Journey {
  /** "J01" */
  id: string;
  title: string;
  /** A spec id as kits.ts resolves it (harbor, a gate id, trap:<name>). */
  specId: string;
  steps: JourneyStep[];
}

export type JourneyStatus = "pass" | "fail" | "unknown";

export interface JourneyStepResult {
  index: number;
  what: string;
  ok: boolean;
  exit?: number | null;
  ms: number;
  note: string;
}

export interface JourneyResult {
  journey: string;
  ok: boolean;
  status: JourneyStatus;
  /** 1-based index of the first step that did not hold. */
  failedStep?: number;
  note: string;
  ms: number;
  steps: JourneyStepResult[];
}
