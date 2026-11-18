// A criterion turns one rubric row into a verdict for one subject (design-pr1.md 4.2).
import type { LoadSpec, RecordingServer, WorkerClient, WorkerTarget } from "../../src/wirekit/index.js";
import type { FactResult } from "./fact.js";
import type { Mutation } from "./mutation.js";
import type { RoleBinding, RoleName } from "./roles.js";
import type { SpecModel } from "./spec.js";
import { findRow } from "./rubric.js";
import type { ToolRunner } from "./tools.js";
import { isSurfaceArea, type Area, type CriterionId, type EvidenceRef, type OwnerPr, type Subject, type SubjectKind, type SubjectSpec, type VerdictStatus } from "./types.js";

export interface ExemplarRef {
  repo: string;
  sha: string;
  path: string;
  line?: number;
  note?: string;
}
export type Tier = "stage" | "merge" | "nightly";
export const TIERS: readonly Tier[] = ["stage", "merge", "nightly"];
export function tierRank(tier: Tier): number {
  return TIERS.indexOf(tier);
}

export interface ApplyContext {
  subject: Subject;
  /** The surface exists for this subject (its manifest names a package for it). */
  has(target: WorkerTarget): boolean;
  role(name: RoleName): RoleBinding | undefined;
  /** What the spec says (bench's own reading of the spec file), for kits; undefined for exemplars and fixtures. */
  spec(): SpecModel | undefined;
}

export interface RunContext extends ApplyContext {
  /** A fresh dir for this (criterion, subject). */
  scratch: string;
  /** Epoch ms; the runner turns a run still going after it into unknown. */
  deadline: number;
  /** One per (criterion, subject), closed by the runner. */
  server(): Promise<RecordingServer>;
  /** A host for one surface of the subject, loaded with the manifest bindings; closed by the runner. */
  worker(target: WorkerTarget, overrides?: Partial<Pick<LoadSpec, "credentials" | "env" | "client" | "adapter" | "bindings">>): Promise<WorkerClient>;
  tool: ToolRunner;
  /** Another kit from the same Lockstep build (system criteria). */
  kit(specId: string, flags?: string[]): Promise<Subject>;
  /** undefined when no such fact is registered. */
  fact(id: string): Promise<FactResult | undefined>;
  /** undefined when the data set is not committed yet. */
  labels<T = unknown>(datasetId: string): T | undefined;
  /** A path under bench/data. */
  dataPath(relative: string): string;
  /** The bench cache dir (BENCH_CACHE): last runs, perf results, fetched specs. */
  cacheDir: string;
  pass(note: string, evidence?: EvidenceRef[]): VerdictDraft;
  partial(note: string, evidence?: EvidenceRef[]): VerdictDraft;
  fail(note: string, evidence?: EvidenceRef[]): VerdictDraft;
  unknown(note: string, evidence?: EvidenceRef[]): VerdictDraft;
}
export interface VerdictDraft {
  status: Exclude<VerdictStatus, "not-applicable">;
  note: string;
  evidence: EvidenceRef[];
}

export interface FixtureContext {
  base(spec: SubjectSpec): Promise<Subject>;
  scratch: string;
  /** A private copy of the subject's root, re-read (new id, same manifest). */
  copy(subject: Subject): Promise<Subject>;
  /** copy, then apply the mutation; throws MutationNotApplied when nothing changed. */
  mutate(subject: Subject, ...mutations: Mutation[]): Promise<Subject>;
  /** A fixture subject from a dir (tool/<name>.json holds canned tool output). */
  canned(dir: string): Promise<Subject>;
}
export interface RedFixture {
  id: string;
  /** What was broken, one line. */
  describe: string;
  /** Returns a subject on which run() must return "fail". */
  build(ctx: FixtureContext): Promise<Subject>;
}

export interface Criterion {
  id: CriterionId;
  area: Area;
  /** Starts at 1; never edited in place after PR 1 merges (the guard checks it goes up). */
  version: number;
  owner: OwnerPr;
  mode: "machine" | "judged";
  buyerFirst: boolean;
  /** The cheapest tier this criterion runs in. */
  tier: Tier;
  /**
   * Its own deadline, when the rule needs longer than the tier's criterionTimeoutMs (a full check of
   * the 389-operation Whop spec takes about 6 minutes). Without it the tier's deadline applies.
   */
  timeoutMs?: number;
  /** Surface criteria: ["kit", "exemplar"]; system criteria: ["tool"]. */
  subjectKinds: readonly SubjectKind[];
  /** Required non-empty for surface areas; never a Lockstep string. */
  exemplarRefs: ExemplarRef[];
  applies(ctx: ApplyContext): true | { na: string };
  run(ctx: RunContext): Promise<VerdictDraft>;
  /** At least one when mode is "machine". */
  redFixtures: RedFixture[];
}

export class CriterionDefinitionError extends Error {}

/** Checks id, area, owner, buyerFirst and mode against the rubric row and throws on a mismatch. */
export function defineCriterion(criterion: Criterion): Criterion {
  const fail = (message: string): never => {
    throw new CriterionDefinitionError(`criterion ${criterion.id}: ${message}`);
  };
  const row = findRow(criterion.id);
  if (!row) fail("no rubric row with this id");
  if (!criterion.id.startsWith(`${criterion.area}/`)) fail(`area ${criterion.area} does not match the id`);
  if (row!.owner !== criterion.owner) fail(`owner ${criterion.owner} but the rubric row says ${row!.owner}`);
  if (row!.buyerFirst !== criterion.buyerFirst) fail(`buyerFirst ${criterion.buyerFirst} but the rubric row says ${row!.buyerFirst}`);
  if (row!.mode !== criterion.mode) fail(`mode ${criterion.mode} but the rubric row says ${row!.mode}`);
  if (!Number.isInteger(criterion.version) || criterion.version < 1) fail("version must be an integer from 1");
  if (criterion.mode === "machine" && criterion.redFixtures.length === 0) fail("a machine criterion needs at least one red fixture");
  if (criterion.subjectKinds.length === 0) fail("subjectKinds is empty");
  if (isSurfaceArea(criterion.area)) {
    if (criterion.exemplarRefs.length === 0) fail("a surface criterion needs at least one exemplarRef");
    for (const ref of criterion.exemplarRefs) {
      if (/lockstep/i.test(`${ref.repo} ${ref.path}`)) fail(`exemplarRef ${ref.repo}/${ref.path} names Lockstep; an exemplar is never the house`);
    }
  }
  const fixtureIds = new Set<string>();
  for (const fixture of criterion.redFixtures) {
    if (fixtureIds.has(fixture.id)) fail(`red fixture ${fixture.id} appears twice`);
    fixtureIds.add(fixture.id);
  }
  return criterion;
}
