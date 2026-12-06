// The docs judges' shared types (design PR 9 section 3.7). Stages E1, E2 and E3 write the judges; stage F
// assembles them into the JUDGES list (judge/index.ts), which is not declared here so this file imports no
// judge body.
import type { Blame, Evidence, Severity } from "../../findings/types.js";
import type { ApiGraph, GraphIndex } from "../../graph/types.js";
import type { LanguageId } from "../../lang.js";
import type { OperationKey } from "../../match/key.js";
import type { ReadResult } from "../../read/index.js";
import type { SpecView } from "../../read/spec-view.js";
import type { RuntimeContext } from "../../runtime/context.js";
import type { SourceDocument } from "../../source/document.js";
import type { SurfaceInventory } from "../../surface-audit/types.js";
import type { ArtifactClaim } from "../../triangulate/claims.js";
import type { DocsModel } from "../types.js";
import type { DocsTarget } from "./target.js";

export type JudgeId = "tabs" | "spec" | "sdk" | "sdk-ts" | "sdk-py" | "cli" | "run" | "live" | "agent-docs";

export type NotJudgedReason =
  | "not-api" // install, app-code, other: outside the denominator
  | "host-localhost"
  | "host-third-party"
  | "language-out-of-scope" // a language with no LanguageId (Rust, Swift, Kotlin, Elixir): counted apart
  | "not-lowered" // an API block no lowering could read: counts against the judged share
  | "no-reference" // no spec, no SDK and no CLI source to compare with
  | "no-method-graph" // an SDK call in a language whose SdkModel.methods is empty
  | "unbound" // a response sample with no operation
  | "skipped-by-contract"
  | "extraction-incomplete" // the page failed the count check
  | "egress-refused"
  | "toolchain-missing"
  | "sdk-not-runnable"
  | "not-executed";

/** The v1 kinds (MEASURED v1 docs-check types.ts:86-104), kept so frozen labels keyed by kind keep matching. */
export type DocsKindV1 =
  | "unknown-endpoint"
  | "wrong-method"
  | "unknown-param"
  | "missing-required"
  | "unknown-field"
  | "invalid-enum"
  | "invalid-type"
  | "unknown-response-field"
  | "required-mismatch"
  | "unknown-sdk-method"
  | "unknown-sdk-argument"
  | "missing-sdk-argument"
  | "invalid-sdk-value"
  | "unknown-cli-command"
  | "unknown-cli-flag"
  | "execution-rejected";

export interface DocsIssue {
  /** Stable sub-kind. The v1 kinds (DocsKindV1) keep their names; new kinds are added by the judges. */
  kind: string;
  /** DocBlock.id */
  blocks: string[];
  operation?: OperationKey;
  /** What was found and what was expected, for the sentence and the edit. */
  found?: string;
  expected?: string;
  evidence: Evidence[];
  /** Blame fixed by the rule: "docs" for a page that contradicts itself; otherwise undefined and decided by triangulation. */
  blame?: Blame;
  /** Before capSeverity(). */
  severity: Severity;
  edit?: { block: string; start: number; end: number; text: string };
}

export interface Observation {
  judge: JudgeId;
  /** Blocks this judge fully judged, and blocks it could not, with the reason. */
  judged: string[];
  notJudged: Array<{ block: string; reason: NotJudgedReason; detail?: string }>;
  issues: DocsIssue[];
  claims: ArtifactClaim[];
}

export interface JudgeInput {
  model: DocsModel;
  /** paths: the spec files or URLs the view was loaded from; the spec judge opens the PR 5 contract from them. */
  /** `opened`: the documents the run already parsed, one per path, so a judge does not parse the spec again. */
  spec?: { view: SpecView; graphs: readonly ApiGraph[]; paths?: readonly string[]; opened?: ReadonlyArray<OpenedSpec> };
  sdks: ReadonlyArray<{ artifact: `sdk:${string}`; language: LanguageId; root?: string; read?: ReadResult }>;
  cli?: { artifact: `cli:${string}`; bin: string; inventory?: SurfaceInventory };
  target?: DocsTarget;
  ctx: RuntimeContext;
  /** --set name=value: values for holes. */
  set: Readonly<Record<string, string>>;
}

/** One spec document as graph/lower.ts openApi returns it. */
export interface OpenedSpec {
  doc: SourceDocument;
  graph: ApiGraph;
  index: GraphIndex;
}

export interface Judge {
  id: JudgeId;
  run(input: JudgeInput): Promise<Observation>;
}

/** The strongest way a block was judged (design 4.5). judge/run.ts (stage E2) writes planRuns. */
export type RunTier = "sent" | "ran" | "compiled" | "static";
export interface RunPlan {
  group: string;
  block: string;
  tier: RunTier;
  why: string;
}
