/**
 * The decision on two axes (design-pr8 3.8). The package axis: one required semver level per package,
 * from its own surface ledger, and one kit version that satisfies the highest. The API axis: which wire
 * causes break clients already installed, whatever any package's source says. The two are kept apart:
 * a wire break that leaves a package's source untouched fails the API axis and, by default, leaves that
 * package's level alone.
 *
 * nextVersion is the only semver arithmetic in src (the release train calls it for each target's version).
 * Pure: no clock, no file, no network.
 */
import type { Severity } from "../findings/types.js";
import type { OperationKey } from "../match/key.js";
import { compareVersionsByParts } from "../org/versions.js";
import { compareText } from "./surface/snapshot.js";
import {
  maxLevel,
  TYPED_CALLER_NOTE,
  type ApiVerdict,
  type ChangeSet,
  type FileDelta,
  type Level,
  type PackageKey,
  type PackageRef,
  type ReleasePolicy,
  type SemverDecision,
  type SurfaceChange,
  type SurfaceSnapshot,
  type WireCause,
} from "./model.js";

/* ------------------------------------------------------------------------
 * Versions.
 * --------------------------------------------------------------------- */

const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/;

interface Semver { major: number; minor: number; patch: number; pre?: string }

function parseSemver(version: string): Semver {
  const match = SEMVER.exec(version.trim());
  if (!match) throw new Error(`cannot compute the next version of ${JSON.stringify(version)}: it is not MAJOR.MINOR.PATCH with an optional prerelease`);
  return { major: Number(match[1]), minor: Number(match[2]), patch: Number(match[3]), ...(match[4] ? { pre: match[4] } : {}) };
}

/** Below 1.0.0 (when the policy shifts): major becomes minor and minor becomes patch, as npm and Cargo read 0.x ranges. */
export function shiftedLevel(current: string, level: Level, preOneShift: boolean): Level {
  if (!preOneShift || level === "none" || level === "patch") return level;
  if (parseSemver(current).major !== 0) return level;
  return level === "major" ? "minor" : "patch";
}

/**
 * The smallest version that releases `level` after `current`. A prerelease is released by its own core
 * when the core already moves the right digit (1.0.0-rc.1 major gives 1.0.0, 1.2.0-beta.3 minor gives
 * 1.2.0, 1.2.3-rc.1 patch gives 1.2.3), as `npm version` does. Build metadata is dropped. "none" keeps
 * the version.
 */
export function nextVersion(current: string, level: Level, preOneShift: boolean): string {
  const parsed = parseSemver(current);
  const effective = shiftedLevel(current, level, preOneShift);
  if (effective === "none") return current;
  const { major, minor, patch, pre } = parsed;
  if (effective === "major") return pre && minor === 0 && patch === 0 ? `${major}.0.0` : `${major + 1}.0.0`;
  if (effective === "minor") return pre && patch === 0 ? `${major}.${minor}.0` : `${major}.${minor + 1}.0`;
  return pre ? `${major}.${minor}.${patch}` : `${major}.${minor}.${patch + 1}`;
}

/* ------------------------------------------------------------------------
 * The package axis.
 * --------------------------------------------------------------------- */

type Reason = SemverDecision["reasons"][number];

type TypedTarget = "ts" | "python" | "go";
type TypedLevels = Readonly<Record<TypedTarget, Level>>;
const ALL_MAJOR: TypedLevels = { ts: "major", python: "major", go: "major" };
/** Optional or nullable on an input: a wider type in TypeScript and Python, a pointer in Go. */
const GO_MAJOR: TypedLevels = { ts: "minor", python: "minor", go: "major" };

/**
 * Wire rules oasdiff does not rate as breaking for a client already running, that still stop a typed caller
 * from compiling once its SDK is regenerated (F1 compile mode, the compile-break labels of
 * bench/data/labels/wire/change-impact): the response field it reads is gone or has another type
 * (`me.phone` in TypeScript, a struct field in Go, a model attribute in Python), the argument it passes is
 * gone or has another type, the method it calls lost its operationId name. Until the language lanes build
 * the surface ledger, such a cause asks a typed SDK for at least this level, so bump never writes a patch
 * for a change that breaks the build.
 */
const TYPED_BREAKS: ReadonlyMap<string, TypedLevels> = new Map([
  ["response-optional-property-removed", ALL_MAJOR],
  ["response-required-property-removed", ALL_MAJOR],
  ["response-property-type-changed", ALL_MAJOR],
  ["response-body-type-changed", ALL_MAJOR],
  ["response-property-became-optional", ALL_MAJOR],
  ["response-property-became-nullable", ALL_MAJOR],
  ["request-parameter-removed", ALL_MAJOR],
  ["request-property-removed", ALL_MAJOR],
  ["request-body-removed", ALL_MAJOR],
  ["request-parameter-type-changed", ALL_MAJOR],
  ["request-parameter-type-generalized", ALL_MAJOR],
  ["request-property-type-changed", ALL_MAJOR],
  ["request-property-type-generalized", ALL_MAJOR],
  ["request-body-type-changed", ALL_MAJOR],
  ["request-body-type-generalized", ALL_MAJOR],
  ["api-operation-id-removed", ALL_MAJOR],
  ["request-parameter-became-optional", GO_MAJOR],
  ["request-parameter-became-nullable", GO_MAJOR],
  ["request-property-became-optional", GO_MAJOR],
  ["request-property-became-nullable", GO_MAJOR],
  ["request-body-became-optional", GO_MAJOR],
  ["request-body-became-nullable", GO_MAJOR],
]);

/** The level a typed SDK needs for a cause, by its rule (a native twin carries the oasdiff id after its family). */
function typedLevel(rule: string, target: PackageRef["target"]): Level | undefined {
  if (target !== "ts" && target !== "python" && target !== "go") return undefined;
  return TYPED_BREAKS.get(rule.replace(/^lockstep\/[^.]*\./, ""))?.[target];
}

/**
 * The level one wire cause asks of a package that has no surface ledger yet (design-pr8 4.3 interim):
 * high is a major, medium a minor, info a minor when the engine's rule names an addition and a patch
 * otherwise. A policy rule override wins. Rule-only, so the decision is marked unproven.
 */
function wireOnlyLevel(cause: WireCause, policy: ReleasePolicy, target: PackageRef["target"]): Level {
  const override = policy.rules[cause.rule]?.requires;
  if (override) return override;
  if (cause.severity === "high" || cause.severity === "critical") return "major";
  const wire: Level = cause.severity === "medium" ? "minor" : /(^|-)added$/.test(cause.rule) ? "minor" : "patch";
  const typed = typedLevel(cause.rule, target);
  return typed ? maxLevel(wire, typed) : wire;
}

function isHighCause(id: string, byId: ReadonlyMap<string, WireCause>): boolean {
  const severity = byId.get(id)?.severity;
  return severity === "high" || severity === "critical";
}

function approved(id: string, byId: ReadonlyMap<string, WireCause>): boolean {
  return byId.get(id)?.approval !== undefined;
}

/** The module path a Go major needs: the path without any /vN suffix, then /v<major>. */
function goPathFor(module: string, major: number): string {
  return `${module.replace(/\/v\d+$/, "")}/v${major}`;
}

/**
 * One package's decision. `changes` is the package's surface ledger, already joined to causes; `silent`
 * the high causes that reach the package while its surface did not change; `causes` every cause of the
 * set, with approvals applied. `facts.surfaceLedger: "missing"` marks a package whose surface ledger is
 * not built yet: its level then comes from the wire axis alone and is marked unproven.
 */
export function decidePackage(
  pkg: PackageRef,
  changes: readonly SurfaceChange[],
  silent: readonly string[],
  files: readonly FileDelta[],
  causes: readonly WireCause[],
  policy: ReleasePolicy,
  facts: { goModule?: string; toolchainMissing?: string; surfaceLedger?: "built" | "missing" },
): SemverDecision {
  const byId = new Map(causes.map((cause) => [cause.id, cause]));
  const reasons: Reason[] = [];
  let level: Level = "none";
  let needsApproval = false;
  let generatorRegression = false;
  const noLedger = facts.surfaceLedger === "missing";

  if (noLedger) {
    for (const cause of causes) {
      const wanted = wireOnlyLevel(cause, policy, pkg.target);
      if (wanted === "none") continue;
      level = maxLevel(level, wanted);
      const typed = !isHighCause(cause.id, byId) && typedLevel(cause.rule, pkg.target) === wanted;
      reasons.push({ level: wanted, source: "wire", refs: [cause.id], note: typed ? `${cause.rule} (${cause.severity}): ${TYPED_CALLER_NOTE}, rule only` : `${cause.rule} (${cause.severity}), rule only` });
      // Approval is asked of wire breaks; a major only the typed client needs asks a version, not an approval.
      if (wanted === "major" && !typed && !cause.approval) needsApproval = true;
    }
  } else {
    for (const change of changes) {
      if (change.requires === "none") continue;
      level = maxLevel(level, change.requires);
      reasons.push({ level: change.requires, source: "surface", refs: [change.finding, ...change.causes], note: `${change.rule}: ${change.symbol} ${change.change} (${change.evidence})` });
      if (change.compat !== "breaking") continue;
      if (!change.causes.length) generatorRegression = true;
      // Approval is asked of breaking wire causes (approvals.ts approves those); a non-breaking cause joined to the same symbol asks nothing.
      else if (change.causes.some((id) => isHighCause(id, byId) && !approved(id, byId))) needsApproval = true;
    }
    if (silent.length && policy.wireOnlyBreak === "major") {
      level = "major";
      reasons.push({ level: "major", source: "policy", refs: [...silent], note: "a wire break reaches this package while its surface did not change, and the policy makes that a major" });
      if (!silent.every((id) => approved(id, byId))) needsApproval = true;
    }
  }
  if (files.length && level === "none") {
    level = "patch";
    reasons.push({ level: "patch", source: "generated-text", refs: files.map((file) => file.path), note: `${files.length} generated file${files.length === 1 ? "" : "s"} change with no surface change` });
  }

  const required = level;
  const shifted = shiftedLevel(pkg.version, required, policy.preOneShift);
  const to = nextVersion(pkg.version, required, policy.preOneShift);
  let goModulePath: SemverDecision["goModulePath"];
  if (pkg.target === "go" && required === "major" && facts.goModule && parseSemver(pkg.version).major >= 1) {
    const nextMajor = parseSemver(to).major;
    if (!facts.goModule.endsWith(`/v${nextMajor}`)) goModulePath = { current: facts.goModule, required: goPathFor(facts.goModule, nextMajor) };
  }
  const gate: SemverDecision["gate"] = generatorRegression || goModulePath ? "fail" : needsApproval ? "needs-approval" : "pass";
  const unproven = noLedger ? "surface ledger not built yet" : facts.toolchainMissing;
  return {
    package: pkg,
    required,
    level: shifted,
    from: pkg.version,
    to,
    reasons,
    gate,
    ...(goModulePath ? { goModulePath } : {}),
    ...(unproven ? { unproven } : {}),
  };
}

/* ------------------------------------------------------------------------
 * The API axis.
 * --------------------------------------------------------------------- */

function isHigh(severity: Severity): boolean {
  return severity === "high" || severity === "critical";
}

/**
 * Which causes break clients already installed (cut X3: a version range per package, not a list of
 * published versions). `snapshots` are the surfaces the released versions expose (the base kit's); a
 * package with no snapshot is taken to expose every operation a breaking cause reaches.
 */
export function decideApi(causes: readonly WireCause[], decisions: readonly SemverDecision[], snapshots: Readonly<Record<PackageKey, SurfaceSnapshot>>): ApiVerdict {
  const breaking = causes.filter((cause) => isHigh(cause.severity) && !cause.approval);
  const approvedIds = causes.filter((cause) => cause.approval).map((cause) => cause.id);
  const warnings = causes.filter((cause) => cause.severity === "medium" && !cause.approval).map((cause) => cause.id);
  const affected: ApiVerdict["affected"][number][] = [];
  for (const decision of [...decisions].sort((a, b) => compareText(a.package.key, b.package.key))) {
    const snapshot = snapshots[decision.package.key];
    const exposed = snapshot ? new Set(snapshot.symbols.flatMap((symbol) => symbol.origin.map((origin) => origin.operation)).filter((key): key is OperationKey => key !== undefined)) : undefined;
    const operations = new Set<OperationKey>();
    const hit: string[] = [];
    for (const cause of breaking) {
      const reached = cause.operations.filter((key) => !exposed || exposed.has(key));
      if (!reached.length) continue;
      hit.push(cause.id);
      for (const key of reached) operations.add(key);
    }
    if (!hit.length) continue;
    affected.push({ package: decision.package.key, versions: `<= ${decision.from}`, operations: [...operations].sort(compareText), causes: hit });
  }
  return { breaking: breaking.map((cause) => cause.id), approved: approvedIds, warnings, affected };
}

/* ------------------------------------------------------------------------
 * The kit.
 * --------------------------------------------------------------------- */

/** The kit ships one version (cut X4): it must satisfy the highest level any package requires. */
export function decideKit(decisions: readonly SemverDecision[], from: string, proposed: string | undefined, policy: ReleasePolicy): ChangeSet["kit"] {
  const required = decisions.reduce<Level>((level, decision) => maxLevel(level, decision.required), "none");
  const level = shiftedLevel(from, required, policy.preOneShift);
  const to = nextVersion(from, required, policy.preOneShift);
  const satisfied = proposed === undefined || (compareVersionsByParts(proposed, to) ?? -1) >= 0;
  return { from, required, level, to, ...(proposed !== undefined ? { proposed } : {}), satisfied };
}

/* ------------------------------------------------------------------------
 * The verdict.
 * --------------------------------------------------------------------- */

function plural(count: number, word: string, many = `${word}s`): string {
  return `${count} ${count === 1 ? word : many}`;
}

/** True when the wire ledger came from the native fallback with reduced coverage. */
export function isReducedCoverage(engine: ChangeSet["engine"]): boolean {
  // --engine native is a choice the user made, not a fallback: no neutral, no exit 3 (design-pr8 3.2).
  return engine.name === "native" && engine.coverage === "reduced" && engine.why !== "requested";
}

/**
 * "No API change" only when the wire ledger, every surface ledger and every file list are empty
 * (decision 7). A run whose success would rest on the reduced native engine is neutral, not success.
 */
export function verdictOf(set: Pick<ChangeSet, "causes" | "surface" | "decisions" | "files" | "api" | "kit" | "engine" | "unread">, policy: ReleasePolicy): ChangeSet["verdict"] {
  const surfaces = Object.values(set.surface) as (readonly SurfaceChange[])[];
  const fileLists = Object.values(set.files) as (readonly FileDelta[])[];
  const decisions = Object.values(set.decisions) as SemverDecision[];
  const surfaceCount = surfaces.reduce((sum, list) => sum + list.length, 0);
  const fileCount = fileLists.reduce((sum, list) => sum + list.length, 0);
  // A $ref that was not read leaves part of the spec unjudged, whichever engine ran.
  const unread = set.unread?.length ?? 0;
  const reducedCoverage = isReducedCoverage(set.engine) || unread > 0;
  // The native fallback models a fraction of the wire rules: an empty ledger from it is not proof of no change.
  const empty = set.causes.length === 0 && surfaceCount === 0 && fileCount === 0;
  const noChange = empty && !reducedCoverage;
  const gateFails = decisions.filter((decision) => decision.gate === "fail");
  const gatePending = decisions.filter((decision) => decision.gate === "needs-approval");

  let title: string;
  if (empty && unread) {
    title = `No wire change found, but ${plural(unread, "$ref was", "$refs were")} not read`;
  } else if (empty && reducedCoverage) {
    title = "No wire change found, but the native differ checked only part of the wire rules";
  } else if (noChange) {
    title = "No API change";
  } else if (set.causes.length === 0 && surfaceCount === 0) {
    title = reducedCoverage
      ? `No wire or signature change found by the native differ, which checked only part of the wire rules. ${plural(fileCount, "generated file")} change`
      : `No API or signature change. ${plural(fileCount, "generated file")} change (docs or comments)`;
  } else {
    const parts: string[] = [];
    if (set.api.breaking.length) parts.push(`${set.api.breaking.length} breaking for existing clients`);
    if (set.api.approved.length) parts.push(`${set.api.approved.length} approved`);
    const majors = decisions.filter((decision) => decision.required === "major").length;
    if (majors) parts.push(`${plural(majors, "package needs", "packages need")} a major`);
    if (gateFails.length) parts.push(`${plural(gateFails.length, "package fails", "packages fail")} the release gate`);
    if (!parts.length) {
      const other = set.causes.length;
      parts.push(other ? `${plural(other, "API change")}, none breaking` : `${plural(surfaceCount, "signature change")}, none breaking`);
    }
    title = parts.join(", ");
  }
  if (!set.kit.satisfied && set.kit.proposed !== undefined) title = `${title}; the proposed version ${set.kit.proposed} is below ${set.kit.to}`;

  const failing = policy.failOn === "breaking" && (set.api.breaking.length > 0 || gateFails.length > 0 || gatePending.length > 0 || !set.kit.satisfied);
  const conclusion: ChangeSet["verdict"]["conclusion"] = failing ? "failure" : reducedCoverage ? "neutral" : "success";
  return { conclusion, title, noChange, reducedCoverage };
}
