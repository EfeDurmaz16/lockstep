/**
 * The change engine's contract (design-pr8 2.1, 2.3, 2.5): the wire ledger, the surface ledger, the
 * decision, and the one ChangeSet every renderer reads. Types only, plus LEVEL_ORDER, maxLevel and
 * DEFAULT_POLICY. The stages that compute these (change/wire, change/surface, change/witness,
 * change/{join,decide,changeset}) import from here and never redefine a shape.
 *
 * Words. Wire: what goes over HTTP. Surface: what a user of one package types. Cause: one root wire
 * change, however many operations it reaches. Snapshot: the public surface of one package as data.
 * Witness: a generated caller program, one statement per line, that compiles against the old kit.
 */
import type { TargetId } from "../client/targets/registry.js";
import type { Finding, Severity } from "../findings/types.js";
import type { TypeId } from "../graph/types.js";
import type { OperationKey } from "../match/key.js";
import type { ReleaseLevel, ReleaseRuleOverride, ReleaseSettings } from "../project.js";
import type { Digest } from "../source/document.js";
import type { JsonPointer } from "../source/pointers.js";

export const CHANGESET_FORMAT = "lockstep.changeset/1" as const;

/* ------------------------------------------------------------------------
 * Levels.
 * --------------------------------------------------------------------- */

/** A semver level. Defined once, in src/project.ts, because the project file's `release:` block and
 *  release.json (src/kit/release.ts) carry it and both sit below this module. */
export type Level = ReleaseLevel;

export const LEVEL_ORDER: Readonly<Record<Level, number>> = Object.freeze({ none: 0, patch: 1, minor: 2, major: 3 });

/** The higher of two levels. */
export function maxLevel(a: Level, b: Level): Level {
  return LEVEL_ORDER[b] > LEVEL_ORDER[a] ? b : a;
}

/* ------------------------------------------------------------------------
 * 2.1 The wire ledger.
 * --------------------------------------------------------------------- */

/** The model has 52 rows with no direction (document and operation level rules). */
export type Direction = "request" | "response" | "none";
export type WireLevel = "error" | "warning" | "info";
export type WireEffect = "narrows" | "widens" | "incomparable" | "violation" | "unknown" | "none";

export type WireLocation =
  | { in: "operation" }
  | { in: "param"; where: "path" | "query" | "header" | "cookie"; name: string }
  | { in: "body"; path: readonly string[]; media?: string }
  | { in: "response"; status: string; path: readonly string[]; media?: string }
  | { in: "response-header"; status: string; name: string }
  | { in: "security"; scheme?: string }
  | { in: "event"; name: string }
  | { in: "document" };

/** One side of the comparison. `label` is what the user typed (a path, "main:openapi.yaml"). */
export interface SpecSide {
  label: string;
  digest: Digest;
  graph: Digest;
  commit?: string;
}

export interface WireChange {
  /** oasdiff rule id ("new-required-request-parameter"), or "lockstep/<id>" for a native row. */
  rule: string;
  level: WireLevel;
  direction: Direction;
  effect: WireEffect;
  /** Absent only for document-level rows. Joined by routeShape(), so a renamed path hole still joins. */
  operationKey?: OperationKey;
  operationId?: { before?: string; after?: string };
  location: WireLocation;
  /** Recovered from the message text with the pinned model template. [] with argsRecovered false when the parse failed. */
  args: readonly string[];
  argsRecovered: boolean;
  /** The engine's own sentence. Direction-correct by construction for oasdiff rows. */
  text: string;
  /** The declaration the change sits in, when the walk through the graph found it. */
  owner?: { type: TypeId; path: readonly string[] };
  /** Where to point an annotation. Resolved through the SourceDocument, not taken from the engine. */
  /**
   * Where the row was written. `file` and `line` are on the row's own side. A base-side row (a removal) also
   * carries `headLine`: the line, in the head entry file, of the nearest enclosing node the head still holds,
   * so an annotation on the head file points next to what was removed rather than at a base-only line.
   */
  at?: { side: "base" | "head"; pointer: JsonPointer; file?: string; line?: number; headLine?: number };
  /** oasdiff's own 12 hex fingerprint, carried unchanged. Native rows use the same formula. */
  fingerprint: string;
  source: "oasdiff" | "native";
}

export interface WireCause {
  /** "wc_" + 12 hex of sha256 over [rule, owner type or "", owner path, the args that are not operation-specific]. */
  id: string;
  rule: string;
  level: WireLevel;
  direction: Direction;
  /** The kernel severity shown to the user: high, medium or info (design-pr8 3.4). */
  severity: Severity;
  owner?: WireChange["owner"];
  args: readonly string[];
  /** Indexes into ChangeSet.wire. */
  rows: readonly number[];
  /** Operations the cause reaches: its rows' operations, checked against the request or response closure when it has an owner. */
  operations: readonly OperationKey[];
  /** Fingerprint of the kernel Finding made from this cause. Approvals are keyed by it. */
  finding: string;
  approval?: { by: "baseline" | "label" | "flag"; reason: string; expires?: string };
}

export type EngineInfo =
  | { name: "oasdiff"; version: string; sha256: string; from: "cache" | "download" | "env"; /** model-table version */ table: string }
  | { name: "native"; why: "no-binary" | "dialect" | "external-refs" | "requested"; coverage: "reduced"; detail: string };

/* ------------------------------------------------------------------------
 * 2.3 The surface ledger.
 * --------------------------------------------------------------------- */

/** "ts" | "python" | "go" | "cli" | "mcp". */
export type SurfaceTarget = Exclude<TargetId, "docs">;
/** "ts:@acme/sdk", "python:acme", "go:github.com/acme/acme-go", "cli:acme", "mcp:acme-mcp". */
export type PackageKey = `${SurfaceTarget}:${string}`;
export interface PackageRef {
  key: PackageKey;
  target: SurfaceTarget;
  name: string;
  version: string;
}

/** Structured, never a string. */
export type TypeRef =
  | { t: "prim"; name: "string" | "number" | "integer" | "boolean" | "bytes" | "null" | "any" | "unknown" | "void" }
  /** A SurfaceSymbol id of kind "type". */
  | { t: "named"; ref: string }
  | { t: "array"; of: TypeRef }
  | { t: "map"; of: TypeRef }
  | { t: "tuple"; of: readonly TypeRef[] }
  | { t: "union"; of: readonly TypeRef[]; open: boolean }
  | { t: "literal"; values: readonly (string | number | boolean)[]; open: boolean }
  /** May be left out. */
  | { t: "optional"; of: TypeRef }
  /** May be null. */
  | { t: "nullable"; of: TypeRef }
  /** Go. */
  | { t: "pointer"; of: TypeRef }
  /** Could not be structured; never equal to anything but the same text. */
  | { t: "opaque"; text: string };

export type ParamKind = "positional" | "keyword" | "keyword-only" | "options-member" | "struct-field" | "flag" | "argument" | "tool-property";
/** in: the caller writes it. out: the caller reads it. */
export type Variance = "in" | "out" | "inout";
export type SymbolKind =
  | "accessor"
  | "method"
  | "param"
  | "type"
  | "field"
  | "enum-member"
  | "union-variant"
  | "error"
  | "constant"
  | "command"
  | "flag"
  | "positional"
  | "tool"
  | "tool-property"
  | "env"
  | "exit-code";

export interface SymbolOrigin {
  operation?: OperationKey;
  /** WireField.id of the model ("query:region", "body:amount"). */
  field?: string;
  type?: TypeId;
  /** Wire name of a field of `type`. */
  wire?: string;
}

export interface SurfaceSymbol {
  /**
   * Stable inside one package. "ts:client.widgets.list", "ts:client.widgets.list(region)", "ts:Widget.created_at",
   * "ts:WidgetStatus=archived", "go:(*WidgetsService).List", "go:Widget.CreatedAt", "python:Acme.widgets.list(region)",
   * "cli:widgets list --region", "mcp:widgets_list.region".
   */
  id: string;
  /** Exactly what the user types. */
  name: string;
  kind: SymbolKind;
  parent?: string;
  type?: TypeRef;
  param?: { kind: ParamKind; required: boolean; position?: number; hasDefault?: boolean };
  variance: Variance;
  /** Empty when the labeler could not tie the symbol to the model. Counted in SurfaceSnapshot.unlabeled. */
  origin: readonly SymbolOrigin[];
  deprecated?: boolean;
  aliasOf?: string;
}

export interface SurfaceSnapshot {
  format: "lockstep.surface-snapshot/1";
  package: PackageRef;
  /** compiled: read with a compiler front end from the code. static: read without one (toolchain absent). model: built from the ClientModel. */
  basis: "compiled" | "static" | "model";
  /** Sorted by id. */
  symbols: readonly SurfaceSymbol[];
  unlabeled: number;
  /** sha256 over the canonical JSON of `symbols`. */
  digest: Digest;
  notes: readonly string[];
}

export type ChangeKind =
  | "removed"
  | "added"
  | "renamed"
  | "now-required"
  | "now-optional"
  | "type-narrowed"
  | "type-widened"
  | "type-changed"
  | "kind-changed"
  | "position-changed"
  | "member-removed"
  | "member-added"
  | "deprecated"
  | "origin-changed";
export type Compat = "breaking" | "behavioral" | "additive" | "cosmetic";
export type SurfaceEvidence = "witness-confirmed" | "witness-refuted" | "witness-unavailable" | "apidiff" | "rule-only" | "model";

/** One witness line that failed on the head kit. */
export interface WitnessFailure {
  id: string;
  symbols: readonly string[];
  line: number;
  message: string;
  code: string;
}

export interface SurfaceChange {
  package: PackageKey;
  /** SurfaceSymbol.id (the base id for a removal or rename). */
  symbol: string;
  symbolKind: SymbolKind;
  change: ChangeKind;
  variance: Variance;
  /** Rule id, for example "go.field.type-changed", "py.param.added-required", "cli.flag.became-required", "ts.witness.unexplained". */
  rule: string;
  /** The level after confirmation and policy. */
  requires: Level;
  compat: Compat;
  evidence: SurfaceEvidence;
  before?: SurfaceSymbol;
  after?: SurfaceSymbol;
  operation?: OperationKey;
  /** WireCause ids that reach the symbol's origin. Empty means unexplained. */
  causes: readonly string[];
  witness?: readonly Omit<WitnessFailure, "symbols">[];
  /** One sentence in user words: "Go: (*WidgetsService).List now takes ListWidgetsParams by value". */
  sentence: string;
  hint?: string;
  /** Kernel Finding fingerprint of this change. */
  finding: string;
}

/**
 * One witness run (design-pr8 2.4, `witness/run.ts` computes it). Here so the ChangeSet can name its
 * summary and later stages need not invent the shape.
 */
export interface WitnessRun {
  target: "ts" | "python" | "go";
  package: PackageKey;
  ran: boolean;
  /** "go toolchain not found". */
  skipped?: string;
  /** Lines that failed against the base kit. They are dropped from the comparison and counted. */
  invalid: readonly string[];
  failures: readonly WitnessFailure[];
  lines: number;
  ms: number;
  toolchain: string;
}

/* ------------------------------------------------------------------------
 * 2.5 Decision and the one contract.
 * --------------------------------------------------------------------- */

/**
 * How a spec change becomes a version. The project file's `release:` block (ReleaseSettings in
 * src/project.ts, parsed and checked there) sets any of these; DEFAULT_POLICY fills the rest.
 */
export interface ReleasePolicy {
  /** compile: a confirmed source break is a major. pragmatic: the rules that carry a `pragmatic` level use it. */
  mode: NonNullable<ReleaseSettings["mode"]>;
  /** A wire error that reaches a package whose surface did not change. none: the package level is untouched and the API axis fails. */
  wireOnlyBreak: NonNullable<ReleaseSettings["wireOnlyBreak"]>;
  behavioral: NonNullable<ReleaseSettings["behavioral"]>;
  /** Below 1.0, major becomes minor and minor becomes patch. */
  preOneShift: boolean;
  /** Per rule id (surface) or oasdiff rule id (wire). An override without a reason is refused at load. */
  rules: Readonly<Record<string, ReleaseRuleOverride>>;
  failOn: NonNullable<ReleaseSettings["failOn"]>;
}

/**
 * The note a SemverDecision reason carries when a wire rule alone sets a typed SDK's level (the interim rule while
 * the surface ledger is not built): renderers name the field a typed caller reads or sends.
 */
export const TYPED_CALLER_NOTE = "a typed caller of this field or argument stops compiling";

export const DEFAULT_POLICY: ReleasePolicy = Object.freeze({
  mode: "compile",
  wireOnlyBreak: "none",
  behavioral: "minor",
  preOneShift: true,
  rules: Object.freeze({}),
  failOn: "breaking",
});

export interface FileDelta {
  path: string;
  status: "added" | "removed" | "changed";
  added: number;
  removed: number;
}

export interface SemverDecision {
  package: PackageRef;
  /** Before the pre-1.0 shift. */
  required: Level;
  level: Level;
  from: string;
  to: string;
  reasons: readonly { level: Level; source: "surface" | "wire" | "generated-text" | "generator" | "policy"; refs: readonly string[]; note: string }[];
  /**
   * pass: nothing to approve. needs-approval: a breaking change without an approval. fail: a generator regression
   * (a breaking surface change with no wire cause) or a Go major without the /vN module path.
   */
  gate: "pass" | "needs-approval" | "fail";
  goModulePath?: { current: string; required: string };
  /** Set when the level rests on rules alone because a toolchain was missing. */
  unproven?: string;
}

export interface ApiVerdict {
  /** WireCause ids, severity high, not approved. */
  breaking: readonly string[];
  approved: readonly string[];
  warnings: readonly string[];
  /** Per package: the released versions that send or read what broke. A range, not a list: "<= 1.4.2". */
  affected: readonly { package: PackageKey; versions: string; operations: readonly OperationKey[]; causes: readonly string[] }[];
}

export interface ChangeSet {
  format: typeof CHANGESET_FORMAT;
  base: SpecSide;
  head: SpecSide;
  engine: EngineInfo;
  wire: readonly WireChange[];
  causes: readonly WireCause[];
  surface: Readonly<Record<PackageKey, readonly SurfaceChange[]>>;
  decisions: Readonly<Record<PackageKey, SemverDecision>>;
  /** Per package: cause ids of severity high that reach an operation the package exposes while its surface did not change. */
  silentWire: Readonly<Record<PackageKey, readonly string[]>>;
  /** Per package: SurfaceChange.finding of changes with no cause. */
  unexplained: Readonly<Record<PackageKey, readonly string[]>>;
  files: Readonly<Record<PackageKey | "docs" | "release", readonly FileDelta[]>>;
  snapshots: Readonly<Record<PackageKey, { base: Digest; head: Digest; basis: SurfaceSnapshot["basis"]; unlabeled: number }>>;
  witness: Readonly<Record<PackageKey, Pick<WitnessRun, "ran" | "skipped" | "lines" | "ms" | "toolchain"> & { invalid: number; failed: number }>>;
  api: ApiVerdict;
  kit: { from: string; required: Level; level: Level; to: string; proposed?: string; satisfied: boolean };
  verdict: { conclusion: "success" | "failure" | "neutral"; title: string; noChange: boolean; reducedCoverage: boolean };
  /** Every cause and every surface change as a kernel Finding. `diff --json`, `pr-check --json` and `bump --json` print this object. */
  findings: readonly Finding[];
  notes: readonly string[];
  /**
   * $refs the loader did not read on either side: a remote document without --fetch-refs, or a file outside the
   * spec's folder. What hangs on them is not judged, so the run is reduced coverage. Absent when every ref was read.
   */
  unread?: readonly string[];
}
