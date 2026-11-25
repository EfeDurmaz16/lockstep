// Scorers for the PR 2 org gates (design-pr2.md 8.2): discovery, classification, the regrade orgs,
// registry facts, fact precision, contradicted orgs, known-drift recall, the Jotform probe, the
// security canaries, speed, crashes and install. Labels are read only through a verified
// labels.lock.json. Tool output comes from offline replays of the committed org snapshots
// (bench/data/corpus/org-store) through the CLI under test. Measuring code imports from src only
// the kernel, so the parts of the org report that are read here are restated as local types and
// read defensively: a field the report does not carry counts as not there, never as right.
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { gunzipSync } from "node:zlib";
import { pathShape } from "../../../src/match/route.js";
import { stratifiedSample } from "../../../src/stats/index.js";
import { sha256 } from "../../core/paths.js";
import type { ToolResult } from "../../core/tools.js";
import { envelopeOf } from "../datasets.js";
import { labelsDir, verifyLock } from "../lock.js";
import { LabelsLockError } from "../run.js";

/** A required input is not on disk (a label file, the store index, the probe run): the row cannot run. */
export class CannotScore extends Error {}

// ------------------------------------------------------------------------------------------------
// What the scorers read of `lockstep org --json` (lockstep.org-facts/v1).
// ------------------------------------------------------------------------------------------------

export interface OrgRegistryAnswer {
  ref: { system: string; name: string };
  status: string;
  defaultVersion?: string;
  defaultPublishedAt?: string;
  latestAny?: { version: string; publishedAt?: string };
}
export interface OrgReportSurface {
  id: string;
  kind: string;
  language?: string;
  repo: { owner: string; name: string; sha?: string };
  dir: string;
  provenance: string;
  package?: { system: string; name: string; version?: string };
  registry?: OrgRegistryAnswer;
  release?: { state: string; why?: string };
}
export interface OrgReportFact {
  kind: string;
  shown: boolean;
  detail: Record<string, unknown>;
  finding: { fingerprint: string; claim?: string; subject?: string; operationKey?: string; evidence?: Array<Record<string, unknown>> };
}
export interface OrgReportDoc {
  schema: "lockstep.org-facts/v1";
  inventory: {
    org: string;
    apis: Array<{ id: string; surfaces: OrgReportSurface[]; specs?: Array<{ repo?: { owner: string; name: string }; path?: string }> }>;
    skipped: Array<{ repo: string; reason: string; detail?: string }>;
    limits: { complete: boolean; stoppedBy?: string; wallMs?: number; clones?: number; networkErrors?: number };
  };
  surfaces?: string[];
  facts: OrgReportFact[];
}

/** The report in stdout, or undefined when stdout is not a lockstep.org-facts/v1 document. */
export function orgReportOf(stdout: string): OrgReportDoc | undefined {
  let doc: unknown;
  try {
    doc = JSON.parse(stdout);
  } catch {
    return undefined;
  }
  const record = doc as Partial<OrgReportDoc> | null;
  if (!record || record.schema !== "lockstep.org-facts/v1" || !record.inventory || !Array.isArray(record.inventory.apis)) return undefined;
  return {
    ...(record as OrgReportDoc),
    inventory: { ...record.inventory, skipped: Array.isArray(record.inventory.skipped) ? record.inventory.skipped : [], limits: record.inventory.limits ?? { complete: false } },
    facts: Array.isArray(record.facts) ? record.facts : [],
  };
}

export function reportSurfaces(doc: OrgReportDoc): OrgReportSurface[] {
  return doc.inventory.apis.flatMap((family) => (Array.isArray(family.surfaces) ? family.surfaces : []));
}

/** Surfaces in the report: the inventory's families, else the top-level index of ids. */
export function surfaceCount(doc: OrgReportDoc): number {
  const listed = reportSurfaces(doc).length;
  return listed || (Array.isArray(doc.surfaces) ? doc.surfaces.length : 0);
}

const repoKey = (owner: string, name: string): string => `${owner}/${name}`.toLowerCase();
const cleanDir = (dir: string | undefined): string => (dir ?? "").replace(/^\.?\/+/, "").replace(/\/+$/, "");

/** The surface whose repository (case-insensitive) and folder equal the label's. */
export function findSurface(doc: OrgReportDoc, repo: string, dir: string): OrgReportSurface | undefined {
  const want = repo.toLowerCase();
  return reportSurfaces(doc).find((surface) => surface.repo && repoKey(surface.repo.owner, surface.repo.name) === want && cleanDir(surface.dir) === cleanDir(dir));
}

/** A spec reference of the report in that repository, inside the label's folder. */
function findSpec(doc: OrgReportDoc, repo: string, dir: string): boolean {
  const want = repo.toLowerCase();
  const folder = cleanDir(dir);
  return doc.inventory.apis.some((family) =>
    (family.specs ?? []).some((spec) => spec.repo && repoKey(spec.repo.owner, spec.repo.name) === want && (!folder || cleanDir(spec.path).startsWith(`${folder}/`) || cleanDir(spec.path) === folder)),
  );
}

// ------------------------------------------------------------------------------------------------
// The store index the snapshot stage writes, and offline replays of its snapshots.
// ------------------------------------------------------------------------------------------------

export const STORE_INDEX = "index.json";
export interface OrgStoreEntry {
  org: string;
  /** The snapshot, relative to the store folder. */
  file: string;
  input: string;
  args: string[];
  stratum: "well-known" | "buyer";
  heldOut: boolean;
  recordedAt: string;
  exit: number | null;
  complete: boolean;
  stoppedBy?: string;
  restCalls?: number;
  rawFetches?: number;
  gitFetches?: number;
  registryCalls?: number;
  wallMs: number;
  peakRssMb?: number;
  /** limits.clones of the recording, when the index carries it (the facts tier should make none). */
  clones?: number;
  surfaces?: number;
  facts?: number;
  replay?: { identical: boolean; identicalWithoutGit: boolean; misses: number };
}
export interface OrgStoreIndex {
  schema: "lockstep.org-store-index/v1";
  recordedWith: string;
  recordedAt: string;
  entries: OrgStoreEntry[];
}

/** index.json of a store folder; undefined when there is none. A malformed index throws. */
export function readStoreIndex(storeDir: string): OrgStoreIndex | undefined {
  const path = join(storeDir, STORE_INDEX);
  if (!existsSync(path)) return undefined;
  const raw = JSON.parse(readFileSync(path, "utf8")) as Partial<OrgStoreIndex>;
  if (raw.schema !== "lockstep.org-store-index/v1" || !Array.isArray(raw.entries)) throw new Error(`${path}: not a lockstep.org-store-index/v1 document`);
  const entries = raw.entries.map((entry, at) => {
    if (typeof entry?.org !== "string" || typeof entry.file !== "string" || typeof entry.input !== "string") throw new Error(`${path}: entry ${at} needs org, file and input`);
    return { ...entry, args: Array.isArray(entry.args) ? entry.args.map(String) : [], heldOut: entry.heldOut === true };
  });
  return { schema: raw.schema, recordedWith: String(raw.recordedWith ?? ""), recordedAt: String(raw.recordedAt ?? ""), entries };
}

/** A run from the org name alone: no extra GitHub login. */
export const isNameOnly = (entry: OrgStoreEntry): boolean => !entry.args.includes("--also");

export function snapshotPath(storeDir: string, entry: OrgStoreEntry): string {
  return isAbsolute(entry.file) ? entry.file : join(storeDir, entry.file);
}

/** Flags that belong to the recording, not to what the report says: dropped from a replay. */
const RECORDING_ONLY = new Set(["--record", "--out", "--store", "--cache-dir"]);
const RECORDING_SWITCHES = new Set(["--offline", "--json"]);

/** `org <input> <recorded args> --offline --store <snapshot> --json`. */
export function replayArgs(storeDir: string, entry: OrgStoreEntry): string[] {
  const kept: string[] = [];
  for (let at = 0; at < entry.args.length; at += 1) {
    const arg = entry.args[at]!;
    if (RECORDING_ONLY.has(arg)) {
      at += 1;
      continue;
    }
    if (!RECORDING_SWITCHES.has(arg)) kept.push(arg);
  }
  return [entry.input, ...kept, "--offline", "--store", snapshotPath(storeDir, entry), "--json"];
}

/** Runs `lockstep org <args>` of the build under test (ctx.tool through runOnce, or cliToolRunner). */
export type OrgCommand = (args: string[]) => Promise<ToolResult>;

export interface OrgReplay {
  entry: OrgStoreEntry;
  result?: ToolResult;
  doc?: OrgReportDoc;
  /** Why the replay gave no report, when it gave none. */
  problem?: string;
}

/** Replays each entry's snapshot offline, a few at a time. A missing snapshot file is a problem, not a run. */
export async function replaySnapshots(run: OrgCommand, storeDir: string, entries: readonly OrgStoreEntry[], concurrency = 4): Promise<OrgReplay[]> {
  const out: OrgReplay[] = new Array(entries.length);
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < entries.length) {
      const at = next;
      next += 1;
      const entry = entries[at]!;
      if (!existsSync(snapshotPath(storeDir, entry))) {
        out[at] = { entry, problem: `the snapshot ${entry.file} is not on disk` };
        continue;
      }
      const result = await run(replayArgs(storeDir, entry));
      const doc = orgReportOf(result.stdout);
      const said = (result.stderr.trim().split("\n").find((line) => line.trim()) ?? "").slice(0, 200);
      out[at] = doc ? { entry, result, doc } : { entry, result, problem: `exit ${result.exit} with no report JSON${said ? `: ${said}` : ""}` };
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(concurrency, entries.length)) }, worker));
  return out;
}

export interface OrgReplays {
  /** The run from the org name alone. */
  nameOnly?: OrgReplay;
  /** Runs with --also logins, counted apart. */
  also: OrgReplay[];
}

export function replaysByOrg(replays: readonly OrgReplay[]): Map<string, OrgReplays> {
  const out = new Map<string, OrgReplays>();
  for (const replay of replays) {
    const row = out.get(replay.entry.org) ?? { also: [] };
    if (isNameOnly(replay.entry)) row.nameOnly ??= replay;
    else row.also.push(replay);
    out.set(replay.entry.org, row);
  }
  return out;
}

const STACK_FRAME = /^\s{2,}at \S.*:\d+:\d+\)?\s*$/m;

/** Why a run counts as a crash (G2-12: a stack trace or a signal), or undefined. */
export function crashOf(result: Pick<ToolResult, "exit" | "stderr" | "timedOut">): string | undefined {
  if (result.timedOut) return "timed out and was killed";
  if (result.exit === null) return "ended on a signal";
  if (result.exit >= 128) return `exit ${result.exit} (a signal)`;
  if (STACK_FRAME.test(result.stderr)) return "printed a stack trace";
  return undefined;
}

/** Unauthenticated core REST calls GitHub still allows this address (GET /rate_limit costs none); undefined when it did not answer. */
export async function githubRestRemaining(timeoutMs = 15_000): Promise<{ remaining: number; resetAt?: string } | undefined> {
  try {
    const answer = await fetch("https://api.github.com/rate_limit", { headers: { accept: "application/vnd.github+json", "user-agent": "lockstep-bench" }, signal: AbortSignal.timeout(timeoutMs) });
    if (!answer.ok) return undefined;
    const core = ((await answer.json()) as { resources?: { core?: { remaining?: unknown; reset?: unknown } } }).resources?.core;
    if (typeof core?.remaining !== "number") return undefined;
    return { remaining: core.remaining, ...(typeof core.reset === "number" ? { resetAt: new Date(core.reset * 1000).toISOString() } : {}) };
  } catch {
    return undefined;
  }
}

// ------------------------------------------------------------------------------------------------
// Labels, read through the verified lock.
// ------------------------------------------------------------------------------------------------

export interface InventorySourceLabel {
  labels: string[];
  repo: string;
  sha: string;
  dir: string;
  kind: string;
  language: string;
  provenance: string;
  family: string;
  package?: { system: string; name: string; backPointer?: string; manifest?: string };
  regrade: boolean;
}
export interface InventoryOrgLabel {
  org: string;
  stratum: "well-known" | "buyer";
  heldOut: boolean;
  logins: string[];
  sources: InventorySourceLabel[];
}
export interface RegistryLabel {
  id: string;
  system: string;
  name: string;
  org: string;
  repo: string;
  published: boolean;
  defaultVersion?: string;
  /** UTC day. */
  publishedAt?: string;
  readAt: string;
  case?: string;
}
/** How a hand-check ended. "unverifiable": the links did not settle it either way. */
export type FactRuling = "true" | "false" | "unverifiable";
/**
 * One hand-checked shown fact (wire/org/facts.json, written by the fact-labels stage from a sample-facts file).
 * The ruling is `verdict` or `ruling` (the fact-labels case shape); a label may carry both only when they agree.
 */
export interface FactLabel {
  id: string;
  org: string;
  kind: string;
  fingerprint: string;
  verdict?: FactRuling;
  ruling?: FactRuling;
  settledBy?: string;
  note?: string;
  /** The sentence the labeler judged (the fact's finding.claim when the sample was drawn). */
  sentence?: string;
}

/**
 * A claim with the one scan-relative number taken out: "published on 2025-07-14, 495 days before this scan" and
 * "..., 496 days before this scan" state the same thing a day apart. Anything else that moved (a commit count, a
 * quote, a path) is a different sentence.
 */
export function claimKey(sentence: string): string {
  return sentence.replace(/\b\d+ days? before this scan\b/g, "N days before this scan").trim();
}

/**
 * True when a label judged this fact's sentence. A fingerprint holds when counts and wording change, so a label
 * whose sentence differs from the claim a replay shows now judged another sentence: it is unjudged, never true or
 * false. A label with no sentence matches by fingerprint alone.
 */
export function labelJudges(label: FactLabel, fact: { finding: { claim?: string } }): boolean {
  if (label.sentence === undefined) return true;
  return fact.finding.claim !== undefined && claimKey(fact.finding.claim) === claimKey(label.sentence);
}

/**
 * How much of the label sample must still describe the build for G2-05 to be scored: the share of labels that
 * match a shown fact with the sentence they judged, and the share of shown facts that carry such a label. Below
 * either, the score would rest on a sample the build has moved away from, and a fault that makes new false facts
 * would not move it (review of 2026-11-25: two planted faults moved G2-05 by 0.005 at most).
 */
export const FACT_SAMPLE_FLOOR = { labelsMatched: 0.9, shownJudged: 0.2 } as const;

const FACT_RULINGS: ReadonlySet<string> = new Set<FactRuling>(["true", "false", "unverifiable"]);

/** The label's ruling. Throws on a label with none, with one the scorer does not know, or with two that disagree. */
export function factRuling(label: FactLabel): FactRuling {
  const stated = [label.verdict, label.ruling].filter((value) => value !== undefined);
  const [first] = stated;
  if (first === undefined || !FACT_RULINGS.has(first) || stated.some((value) => value !== first)) {
    throw new Error(`${ORG_LABEL_FILES.facts}: label ${label.id} needs one ruling of true, false or unverifiable (verdict ${String(label.verdict)}, ruling ${String(label.ruling)})`);
  }
  return first;
}
export interface ProbeLabels {
  baseUrl: string;
  answer: { replacement: string };
  routes: Array<{ id: string; operationKey: string; path: string; replacement?: string }>;
}
export interface OrgLabels {
  dir: string;
  corpusHash: string;
  inventory: InventoryOrgLabel[];
  registry: RegistryLabel[];
  probe: ProbeLabels;
  /** Undefined until wire/org/facts.json is committed. */
  facts?: FactLabel[];
}

export const ORG_LABEL_FILES = {
  inventory: "wire/org/inventory.json",
  registry: "wire/org/registry.json",
  probe: "wire/org/jotform-probe.json",
  facts: "wire/org/facts.json",
  knownDrift: "wire/fleet/known-drift.json",
} as const;

/** The org label files, only when labels.lock.json matches every truth file (LabelsLockError otherwise). */
export function loadOrgLabels(dir = labelsDir()): OrgLabels {
  const check = verifyLock(dir);
  if (!check.ok) throw new LabelsLockError(check);
  const inventory = envelopeOf<{ orgs: InventoryOrgLabel[] }>(dir, ORG_LABEL_FILES.inventory);
  const registry = envelopeOf<{ packages: RegistryLabel[] }>(dir, ORG_LABEL_FILES.registry);
  const probe = envelopeOf<ProbeLabels>(dir, ORG_LABEL_FILES.probe);
  const facts = existsSync(join(dir, ORG_LABEL_FILES.facts)) ? envelopeOf<{ facts: FactLabel[] }>(dir, ORG_LABEL_FILES.facts) : undefined;
  return {
    dir,
    corpusHash: check.corpusHash,
    inventory: inventory.orgs.map((org) => ({ ...org, heldOut: org.heldOut === true, sources: org.sources.map((source) => ({ ...source, dir: source.dir ?? "", regrade: source.regrade === true })) })),
    registry: registry.packages,
    probe: { baseUrl: probe.baseUrl, answer: probe.answer, routes: probe.routes },
    ...(facts ? { facts: facts.facts.map((label) => ({ ...label, verdict: factRuling(label) })) } : {}),
  };
}

export interface KnownDriftItem {
  id: string;
  org: string;
  factKind: string;
  alsoAccept?: string[];
  mustName: string[][];
  title?: string;
}
/** known-drift-artifact.json, refused unless its labelsSha256 is the verified known-drift.json it was cut from. */
export function loadKnownDriftArtifact(path: string, labels: OrgLabels): KnownDriftItem[] {
  if (!existsSync(path)) throw new CannotScore(`${path} is not on disk`);
  const file = JSON.parse(readFileSync(path, "utf8")) as { schema?: string; labelsSha256?: string; items?: KnownDriftItem[] };
  if (file.schema !== "bench.known-drift-artifact/v1" || !Array.isArray(file.items)) throw new CannotScore(`${path}: not a bench.known-drift-artifact/v1 document`);
  const truth = join(labels.dir, ORG_LABEL_FILES.knownDrift);
  const hash = existsSync(truth) ? sha256(readFileSync(truth)) : "";
  if (file.labelsSha256 !== hash) throw new CannotScore(`${path} was cut from a known-drift.json with sha256 ${file.labelsSha256}; the locked file has ${hash || "no file"}`);
  return file.items;
}

// ------------------------------------------------------------------------------------------------
// Measures. A line is one count (a stratum, the held-out orgs, a system); `stratum` lines are the
// ones a per-stratum gate compares. Items that could not be run stay in the denominator, never as
// correct, and are named on their own line.
// ------------------------------------------------------------------------------------------------

export interface MeasureLine {
  key: string;
  /** Set on a proportion line: successes of n. */
  successes?: number;
  /** The count of a plain count line, the denominator of a proportion line. */
  n: number;
  /** A number that is not a count (milliseconds). */
  value?: number;
  /** Compared by a gate whose row says per: "stratum". */
  stratum?: true;
  detail?: string;
}
export interface OrgMeasure {
  /** The number the gate compares: a proportion when n is set, else a count or milliseconds. */
  value: number;
  successes?: number;
  n?: number;
  unit?: "proportion" | "count" | "ms";
  lines: MeasureLine[];
  notes: string[];
}

/** buyer, well-known, held-out: the lines every org-level proportion is split into. */
const lineOf = (org: Pick<InventoryOrgLabel, "stratum" | "heldOut">): string => (org.heldOut ? "held-out" : org.stratum);
const STRATUM_KEYS = ["buyer", "well-known", "held-out"] as const;

function proportion(counts: Map<string, { successes: number; n: number }>, notes: string[], extra: MeasureLine[] = []): OrgMeasure {
  let successes = 0;
  let n = 0;
  const lines: MeasureLine[] = [];
  for (const key of STRATUM_KEYS) {
    const row = counts.get(key) ?? { successes: 0, n: 0 };
    successes += row.successes;
    n += row.n;
    lines.push({ key, successes: row.successes, n: row.n, stratum: true });
  }
  return { value: n ? successes / n : 0, successes, n, unit: "proportion", lines: [...lines, ...extra], notes };
}

const bump = (counts: Map<string, { successes: number; n: number }>, key: string, ok: boolean): void => {
  const row = counts.get(key) ?? { successes: 0, n: 0 };
  row.n += 1;
  if (ok) row.successes += 1;
  counts.set(key, row);
};

/** Labeled rows that are things the inventory lists: surfaces, and the spec rows. `other` is not a surface. */
const LISTED_KINDS = new Set(["sdk", "cli", "mcp", "spec"]);

type Located = { found: true; surface?: OrgReportSurface } | { found: false; repoOnly: boolean };

function locate(doc: OrgReportDoc, source: InventorySourceLabel): Located {
  const surface = findSurface(doc, source.repo, source.dir);
  if (surface) return { found: true, surface };
  if (findSpec(doc, source.repo, source.dir)) return { found: true };
  const repo = source.repo.toLowerCase();
  return { found: false, repoOnly: reportSurfaces(doc).some((candidate) => candidate.repo && repoKey(candidate.repo.owner, candidate.repo.name) === repo) };
}

const replayNote = (byOrg: ReadonlyMap<string, OrgReplays>, orgs: readonly InventoryOrgLabel[]): string => {
  const ran = orgs.filter((org) => byOrg.get(org.org)?.nameOnly?.doc).length;
  return `${ran} of ${orgs.length} labeled orgs replayed from a name-only snapshot`;
};

/** G2-01: labeled surfaces (and spec rows) found from the org name alone, per stratum; --also runs apart. */
export function scoreDiscovery(labels: OrgLabels, byOrg: ReadonlyMap<string, OrgReplays>): OrgMeasure {
  const counts = new Map<string, { successes: number; n: number }>();
  let notRun = 0;
  let repoOnly = 0;
  const also = { successes: 0, n: 0 };
  for (const org of labels.inventory) {
    const runs = byOrg.get(org.org);
    for (const source of org.sources.filter((row) => LISTED_KINDS.has(row.kind))) {
      const doc = runs?.nameOnly?.doc;
      const where = doc ? locate(doc, source) : undefined;
      if (!where) notRun += 1;
      else if (!where.found && where.repoOnly) repoOnly += 1;
      bump(counts, lineOf(org), where?.found === true);
      const alsoDocs = (runs?.also ?? []).flatMap((run) => (run.doc ? [run.doc] : []));
      if (alsoDocs.length) {
        also.n += 1;
        if (where?.found || alsoDocs.some((alsoDoc) => locate(alsoDoc, source).found)) also.successes += 1;
      }
    }
  }
  return proportion(counts, [replayNote(byOrg, labels.inventory), "a source is found when a surface (or, for a spec row, a spec) has the same repository, case ignored, and the same folder; rows of kind other are not surfaces and are not counted"], [
    { key: "not run (no name-only report for the org)", n: notRun },
    { key: "repository listed, folder differs", n: repoOnly },
    { key: "with --also logins (orgs that have such a snapshot)", successes: also.successes, n: also.n },
  ]);
}

/** G2-02: of the sources found from the name alone, those with the labeled kind and provenance. */
export function scoreClassification(labels: OrgLabels, byOrg: ReadonlyMap<string, OrgReplays>): OrgMeasure {
  const counts = new Map<string, { successes: number; n: number }>();
  let kindWrong = 0;
  let provenanceWrong = 0;
  let otherListed = 0;
  for (const org of labels.inventory) {
    const doc = byOrg.get(org.org)?.nameOnly?.doc;
    if (!doc) continue;
    for (const source of org.sources) {
      if (!LISTED_KINDS.has(source.kind)) {
        if (findSurface(doc, source.repo, source.dir)) otherListed += 1;
        continue;
      }
      const where = locate(doc, source);
      if (!where.found) continue;
      const kindOk = where.surface ? where.surface.kind === source.kind : source.kind === "spec";
      const provenanceOk = where.surface ? where.surface.provenance === source.provenance : true;
      if (!kindOk) kindWrong += 1;
      if (!provenanceOk) provenanceWrong += 1;
      bump(counts, lineOf(org), kindOk && provenanceOk);
    }
  }
  return proportion(counts, [replayNote(byOrg, labels.inventory), "the denominator is the found sources (G2-01); a spec row found as a spec has the right kind and no provenance"], [
    { key: "kind differs", n: kindWrong },
    { key: "provenance differs", n: provenanceWrong },
    { key: "labeled other but listed as a surface (not counted above)", n: otherListed },
  ]);
}

/** The reasons that say a repository was looked at and left out, not skipped for the budget. */
const LOOKED_AT = new Set(["empty-repo", "not-a-surface"]);

/** G2-03: the 44 regrade sources, from the name alone; a labeled `other` row counts when the report lists it as left out. */
export function scoreRegrade(labels: OrgLabels, byOrg: ReadonlyMap<string, OrgReplays>): OrgMeasure {
  const lines: MeasureLine[] = [];
  let found = 0;
  let total = 0;
  let alsoFound = 0;
  const foundIn = (doc: OrgReportDoc | undefined, source: InventorySourceLabel): boolean => {
    if (!doc) return false;
    if (LISTED_KINDS.has(source.kind)) return locate(doc, source).found;
    return Boolean(findSurface(doc, source.repo, source.dir)) || doc.inventory.skipped.some((row) => row.repo.toLowerCase() === source.repo.toLowerCase() && LOOKED_AT.has(row.reason));
  };
  for (const org of labels.inventory) {
    const sources = org.sources.filter((row) => row.regrade);
    if (!sources.length) continue;
    const runs = byOrg.get(org.org);
    const here = sources.filter((source) => foundIn(runs?.nameOnly?.doc, source)).length;
    const withAlso = sources.filter((source) => foundIn(runs?.nameOnly?.doc, source) || (runs?.also ?? []).some((run) => foundIn(run.doc, source))).length;
    found += here;
    alsoFound += withAlso;
    total += sources.length;
    lines.push({ key: org.org, successes: here, n: sources.length, ...(runs?.nameOnly?.doc ? {} : { detail: "no name-only report" }) });
  }
  lines.push({ key: "with --also logins", successes: alsoFound, n: total });
  return { value: found, successes: found, n: total, unit: "count", lines, notes: ["measured on the name-only replays; the --also line is counted apart"] };
}

// ---- registry (G2-04) ----------------------------------------------------------------------------

/** The registry's own name rules: NuGet and Packagist names are case-insensitive, PyPI names normalize per PEP 503. */
export function packageKey(system: string, name: string): string {
  const folded = system === "nuget" || system === "packagist" ? name.toLowerCase() : system === "pypi" ? name.toLowerCase().replace(/[-_.]+/g, "-") : name;
  return `${system}:${folded}`;
}

interface StoreEntryLike {
  key?: { kind?: string; system?: string; name?: string };
  value?: unknown;
}

/** The pkg answers a snapshot holds: what lookupPackage returned when the run was recorded (and what a replay returns). */
export function snapshotRegistryAnswers(file: string): OrgRegistryAnswer[] {
  const snapshot = JSON.parse(gunzipSync(readFileSync(file)).toString("utf8")) as { schema?: string; entries?: StoreEntryLike[] };
  if (snapshot.schema !== "lockstep.fact-store/v1" || !Array.isArray(snapshot.entries)) throw new Error(`${file}: not a lockstep.fact-store/v1 snapshot`);
  return snapshot.entries.flatMap((entry) => {
    const value = entry.value as Partial<OrgRegistryAnswer> | null | undefined;
    if (entry.key?.kind !== "pkg" || !value || typeof value.status !== "string") return [];
    return [{ ...(value as OrgRegistryAnswer), ref: { system: String(entry.key.system), name: String(value.ref?.name ?? entry.key.name) } }];
  });
}

export interface SeenAnswer {
  answer: OrgRegistryAnswer;
  from: "report" | "snapshot";
  org: string;
}

/** Every registry answer of every replay: the report's surface.registry first, then the snapshot's other lookups. */
export function registryAnswers(replays: readonly OrgReplay[], storeDir: string): Map<string, SeenAnswer> {
  const out = new Map<string, SeenAnswer>();
  for (const replay of replays) {
    for (const surface of replay.doc ? reportSurfaces(replay.doc) : []) {
      if (surface.registry?.ref) out.set(packageKey(surface.registry.ref.system, surface.registry.ref.name), { answer: surface.registry, from: "report", org: replay.entry.org });
    }
  }
  for (const replay of replays) {
    const file = snapshotPath(storeDir, replay.entry);
    if (!replay.doc || !existsSync(file)) continue;
    for (const answer of snapshotRegistryAnswers(file)) {
      const key = packageKey(answer.ref.system, answer.ref.name);
      if (!out.has(key)) out.set(key, { answer, from: "snapshot", org: replay.entry.org });
    }
  }
  return out;
}

const dayOf = (iso: string | undefined): string | undefined => (iso && /^\d{4}-\d{2}-\d{2}/.test(iso) ? iso.slice(0, 10) : undefined);

/** The answer names a release published after the label was read: the package moved, the label did not lie. */
function movedSince(answer: OrgRegistryAnswer, readAt: string): boolean {
  const labeled = Date.parse(readAt);
  return [answer.defaultPublishedAt, answer.latestAny?.publishedAt].some((at) => at !== undefined && Number.isFinite(Date.parse(at)) && Date.parse(at) > labeled);
}

export function registryRight(label: RegistryLabel, answer: OrgRegistryAnswer): boolean {
  if (!label.published) return answer.status === "not-found";
  return answer.status === "published" && answer.defaultVersion === label.defaultVersion && dayOf(answer.defaultPublishedAt) === label.publishedAt;
}

/** G2-04: status, default version and publish day of every labeled package; one no replay looked up is not run, never correct. */
export function scoreRegistry(labels: OrgLabels, answers: ReadonlyMap<string, SeenAnswer>): OrgMeasure {
  const bySystem = new Map<string, { successes: number; n: number }>();
  let correct = 0;
  let notRun = 0;
  let moved = 0;
  let fromSnapshot = 0;
  const wrong: string[] = [];
  for (const label of labels.registry) {
    const seen = answers.get(packageKey(label.system, label.name));
    let ok = false;
    if (!seen) notRun += 1;
    else {
      if (seen.from === "snapshot") fromSnapshot += 1;
      ok = registryRight(label, seen.answer);
      if (!ok && movedSince(seen.answer, label.readAt)) moved += 1;
      else if (!ok) wrong.push(`${label.id}: label ${label.published ? `${label.defaultVersion} on ${label.publishedAt}` : "not published"}, tool ${seen.answer.status}${seen.answer.defaultVersion ? ` ${seen.answer.defaultVersion} on ${dayOf(seen.answer.defaultPublishedAt) ?? "?"}` : ""}`);
    }
    if (ok) correct += 1;
    bump(bySystem, label.system, ok);
  }
  const lines: MeasureLine[] = [...bySystem].sort(([a], [b]) => a.localeCompare(b)).map(([key, row]) => ({ key, ...row }));
  lines.push({ key: "not run (no replay looked the package up)", n: notRun });
  lines.push({ key: "moved since labeling (a release after readAt; not counted as correct)", n: moved });
  lines.push({ key: "looked up: correct of looked up", successes: correct, n: labels.registry.length - notRun });
  return {
    value: labels.registry.length ? correct / labels.registry.length : 0,
    successes: correct,
    n: labels.registry.length,
    unit: "proportion",
    lines,
    notes: [
      `${fromSnapshot} answers come from a snapshot's stored lookups (packages no surface picked); a replay returns stored answers, so registry parsing is measured as of the build that recorded the snapshot`,
      ...wrong.slice(0, 8).map((line) => `wrong: ${line}`),
    ],
  };
}

// ---- facts (G2-05, G2-06, G2-07, G2-08) ----------------------------------------------------------

export interface ShownFact {
  org: string;
  entry: OrgStoreEntry;
  /** The report the fact was shown in. */
  doc: OrgReportDoc;
  fact: OrgReportFact;
}

/** Shown facts of every replay, one per org and fingerprint (the name-only run first). */
export function shownFacts(replays: readonly OrgReplay[]): ShownFact[] {
  const seen = new Set<string>();
  const out: ShownFact[] = [];
  const ordered = [...replays].sort((a, b) => Number(!isNameOnly(a.entry)) - Number(!isNameOnly(b.entry)));
  for (const replay of ordered) {
    if (!replay.doc) continue;
    for (const fact of replay.doc.facts) {
      const key = `${replay.entry.org}\0${fact.finding?.fingerprint}`;
      if (!fact.shown || !fact.finding?.fingerprint || seen.has(key)) continue;
      seen.add(key);
      out.push({ org: replay.entry.org, entry: replay.entry, doc: replay.doc, fact });
    }
  }
  return out;
}

/** G2-05: of the hand-checked facts the replays still show, the share that is true. */
export function scoreFactPrecision(labels: OrgLabels, replays: readonly OrgReplay[]): OrgMeasure {
  if (!labels.facts) throw new CannotScore(`${ORG_LABEL_FILES.facts} is not committed yet (the fact-labels stage writes it from a sample-facts file)`);
  const shown = new Map(shownFacts(replays).map((row) => [`${row.org}\0${row.fact.finding.fingerprint}`, row]));
  const heldOut = new Set(labels.inventory.filter((org) => org.heldOut).map((org) => org.org));
  const counts = { all: { successes: 0, n: 0 }, held: { successes: 0, n: 0 } };
  let notShown = 0;
  let unverifiable = 0;
  let changed = 0;
  const judged = new Set<string>();
  for (const label of labels.facts) {
    const key = `${label.org}\0${label.fingerprint}`;
    const row = shown.get(key);
    if (!row) {
      notShown += 1;
      continue;
    }
    if (!labelJudges(label, row.fact)) {
      changed += 1;
      continue;
    }
    judged.add(key);
    const target = heldOut.has(label.org) ? counts.held : counts.all;
    target.n += 1;
    const ruling = factRuling(label);
    if (ruling === "true") target.successes += 1;
    if (ruling === "unverifiable") unverifiable += 1;
  }
  const successes = counts.all.successes + counts.held.successes;
  const n = counts.all.n + counts.held.n;
  const labelsMatched = labels.facts.length ? judged.size / labels.facts.length : 0;
  const shownJudged = shown.size ? judged.size / shown.size : 0;
  if (labelsMatched < FACT_SAMPLE_FLOOR.labelsMatched || shownJudged < FACT_SAMPLE_FLOOR.shownJudged) {
    throw new CannotScore(
      `the label sample no longer describes this build: ${judged.size} of ${labels.facts.length} labels match a shown fact with the sentence they judged (needs ${FACT_SAMPLE_FLOOR.labelsMatched}), ` +
        `and ${judged.size} of ${shown.size} shown facts carry one (needs ${FACT_SAMPLE_FLOOR.shownJudged}); ${changed} labels judged a sentence that changed, ${notShown} judged a fact no replay shows now. ` +
        `Draw a new sample with sample-facts and label it as a new file (on this build: ${n ? `${successes} of ${n} still-matching labels are true` : "no label matches"})`,
    );
  }
  return {
    value: n ? successes / n : 0,
    successes,
    n,
    unit: "proportion",
    lines: [
      { key: "tuning orgs", ...counts.all, stratum: true },
      { key: "held-out", ...counts.held, stratum: true },
      { key: "unverifiable (counted, never as true)", n: unverifiable },
      { key: "labeled facts whose sentence changed since labeling (unjudged, not counted)", n: changed },
      { key: "labeled facts no replay shows now (not counted)", n: notShown },
      { key: "shown facts with no label (unjudged, never counted as true)", n: shown.size - judged.size },
    ],
    notes: ["a label matches a shown fact by org, finding fingerprint and the sentence it judged (the scan-relative day count aside)"],
  };
}

const registryKinds = new Set(["release-lag", "registry-vs-repo-mismatch", "deprecated-or-archived-still-installable"]);

function factPackage(detail: Record<string, unknown>): { system: string; name: string } | undefined {
  const ref = detail.package as { system?: unknown; name?: unknown } | undefined;
  return typeof ref?.system === "string" && typeof ref.name === "string" ? { system: ref.system, name: ref.name } : undefined;
}

function sourceOfSurface(labels: OrgLabels, org: string, surfaceId: string): InventorySourceLabel | undefined {
  const [repo, dir = ""] = surfaceId.split("#");
  return labels.inventory.find((row) => row.org === org)?.sources.find((source) => source.repo.toLowerCase() === (repo ?? "").toLowerCase() && cleanDir(source.dir) === cleanDir(dir));
}

/** What the truth sheets say against one shown fact, or undefined. */
function contradiction(labels: OrgLabels, row: ShownFact, registry: ReadonlyMap<string, RegistryLabel>): string | undefined {
  const { fact, org, doc } = row;
  const detail = fact.detail ?? {};
  const label = labels.facts?.find((candidate) => candidate.org === org && candidate.fingerprint === fact.finding.fingerprint && labelJudges(candidate, fact));
  if (label && factRuling(label) === "false") return `${fact.kind} ${fact.finding.fingerprint} is labeled false${label.settledBy ? ` (${label.settledBy})` : ""}`;
  const ref = factPackage(detail);
  const key = ref ? packageKey(ref.system, ref.name) : undefined;
  const truth = key ? registry.get(key) : undefined;
  if (registryKinds.has(fact.kind) && truth) {
    const version = typeof detail.version === "string" ? detail.version : typeof detail.published === "string" ? detail.published : undefined;
    const publishedAt = typeof detail.publishedAt === "string" ? detail.publishedAt : undefined;
    if (!truth.published) return `${fact.kind} states ${truth.id} is installable; the registry label says not published`;
    // The same report's answer for the package says whether a release came out after the label was read.
    const answer = reportSurfaces(doc).find((surface) => surface.registry?.ref && packageKey(surface.registry.ref.system, surface.registry.ref.name) === key)?.registry;
    const moved = (publishedAt !== undefined && Date.parse(publishedAt) > Date.parse(truth.readAt)) || (answer !== undefined && movedSince(answer, truth.readAt));
    if (version !== undefined && version !== truth.defaultVersion && !moved) return `${fact.kind} states ${truth.id} ${version}; the registry label says ${truth.defaultVersion}`;
  }
  if (fact.kind === "deprecated-or-archived-still-installable" && typeof detail.surface === "string") {
    const source = sourceOfSurface(labels, org, detail.surface);
    const state = detail.state;
    if (source && state === "archived" && source.provenance !== "archived") return `${detail.surface} is stated archived; the inventory label says ${source.provenance}`;
    if (source && state === "deprecated" && source.provenance !== "deprecated" && source.provenance !== "archived") return `${detail.surface} is stated deprecated; the inventory label says ${source.provenance}`;
  }
  return undefined;
}

/** G2-06: orgs where a shown fact, or a shown not-published release state, is contradicted by a truth sheet. */
export function scoreContradictedOrgs(labels: OrgLabels, replays: readonly OrgReplay[]): OrgMeasure {
  const registry = new Map(labels.registry.map((row) => [packageKey(row.system, row.name), row]));
  const reasons = new Map<string, string[]>();
  const add = (org: string, why: string): void => void reasons.set(org, [...(reasons.get(org) ?? []), why]);
  for (const row of shownFacts(replays)) {
    const why = contradiction(labels, row, registry);
    if (why) add(row.org, why);
  }
  let notPublished = 0;
  let judgedNotPublished = 0;
  for (const replay of replays) {
    for (const surface of replay.doc ? reportSurfaces(replay.doc) : []) {
      if (surface.release?.state !== "not-published") continue;
      notPublished += 1;
      const source = sourceOfSurface(labels, replay.entry.org, `${surface.repo.owner}/${surface.repo.name}#${surface.dir}`);
      if (source) judgedNotPublished += 1;
      if (source?.package) add(replay.entry.org, `${surface.id} is shown not-published; the inventory label has ${source.package.system}:${source.package.name}`);
    }
  }
  const orgs = [...reasons].sort(([a], [b]) => a.localeCompare(b));
  if (!orgs.length && !labels.facts) throw new CannotScore(`no contradiction from inventory.json or registry.json, but ${ORG_LABEL_FILES.facts} is not committed, so a false fact cannot be seen yet`);
  return {
    value: orgs.length,
    n: new Set(replays.filter((replay) => replay.doc).map((replay) => replay.entry.org)).size,
    unit: "count",
    lines: orgs.map(([org, why]) => ({ key: org, n: why.length, detail: why.slice(0, 3).join("; ") })),
    notes: [
      ...(labels.facts ? [] : [`${ORG_LABEL_FILES.facts} is not committed: only inventory and registry contradictions were checked`]),
      // Review of 2026-11-25: six false not-published SDKs sat on sources no label lists, so the gate could not see them.
      `${judgedNotPublished} of ${notPublished} shown not-published states sit on a labeled source; a false one on the other ${notPublished - judgedNotPublished} is not seen by this row`,
    ],
  };
}

/** The fact's file and link fields (evidence file, and detail keys named file, link, *File, *Link), as written. */
export function factNames(fact: OrgReportFact): string[] {
  const out: string[] = [];
  const walk = (value: unknown, key: string): void => {
    if (typeof value === "string") {
      if (/^(file|link)$|(File|Link)$/.test(key)) out.push(value);
      return;
    }
    if (Array.isArray(value)) for (const item of value) walk(item, key);
    else if (value && typeof value === "object") for (const [inner, item] of Object.entries(value)) walk(item, inner);
  };
  walk(fact.detail, "");
  for (const item of fact.finding?.evidence ?? []) walk(item.file, "file");
  if (fact.kind === "endpoint-deprecated-live") {
    for (const key of [fact.detail?.operationKey, fact.finding?.operationKey]) if (typeof key === "string") out.push(key);
  }
  return out;
}

/** The match rule of known-drift-artifact.json: every inner list of mustName has a string inside one of the fact's names. */
export function recalls(item: KnownDriftItem, fact: OrgReportFact): boolean {
  if (!fact.shown || (fact.kind !== item.factKind && !(item.alsoAccept ?? []).includes(fact.kind))) return false;
  const names = factNames(fact).map((name) => name.toLowerCase());
  return item.mustName.every((group) => group.some((want) => names.some((name) => name.includes(want.toLowerCase()))));
}

/** G2-07: known-drift items shown with the right artifact named, from the name-only replay of the item's org. */
export function scoreKnownDrift(items: readonly KnownDriftItem[], byOrg: ReadonlyMap<string, OrgReplays>): OrgMeasure {
  let recalled = 0;
  let notRun = 0;
  let alsoRecalled = 0;
  const missed: string[] = [];
  for (const item of items) {
    const runs = byOrg.get(item.org);
    const doc = runs?.nameOnly?.doc;
    if (!doc) notRun += 1;
    const here = (doc?.facts ?? []).some((fact) => recalls(item, fact));
    if (here) recalled += 1;
    else if (doc) missed.push(`${item.id} (${item.factKind})`);
    if (here || (runs?.also ?? []).some((run) => (run.doc?.facts ?? []).some((fact) => recalls(item, fact)))) alsoRecalled += 1;
  }
  return {
    value: items.length ? recalled / items.length : 0,
    successes: recalled,
    n: items.length,
    unit: "proportion",
    lines: [
      { key: "not run (no name-only report for the org)", n: notRun },
      { key: "with --also logins", successes: alsoRecalled, n: items.length },
    ],
    notes: missed.length ? [`missed: ${missed.slice(0, 10).join(", ")}${missed.length > 10 ? `, and ${missed.length - 10} more` : ""}`] : [],
  };
}

/** G2-08: labeled Jotform folder routes reported as endpoint-deprecated-live with the labeled replacement, from the live probe report. */
export function scoreProbe(labels: OrgLabels, probeReport: string): OrgMeasure {
  if (!existsSync(probeReport)) throw new CannotScore(`${probeReport} is not on disk (the live-gates stage writes the probe run there)`);
  const doc = orgReportOf(readFileSync(probeReport, "utf8"));
  if (!doc) throw new CannotScore(`${probeReport} is not a lockstep.org-facts/v1 report`);
  const lines: MeasureLine[] = [];
  let found = 0;
  for (const route of labels.probe.routes) {
    const shape = pathShape(route.path);
    const replacement = (route.replacement ?? labels.probe.answer.replacement).toLowerCase();
    const hit = doc.facts.find((fact) => {
      if (!fact.shown || fact.kind !== "endpoint-deprecated-live") return false;
      const [verb, path] = String(fact.detail.operationKey ?? fact.finding.operationKey ?? "").split(" ");
      return verb === "GET" && path !== undefined && pathShape(path) === shape && String(fact.detail.replacement ?? "").toLowerCase().includes(replacement);
    });
    if (hit) found += 1;
    lines.push({ key: route.operationKey, successes: hit ? 1 : 0, n: 1, ...(hit ? { detail: String(hit.detail.replacement) } : {}) });
  }
  return { value: found, successes: found, n: labels.probe.routes.length, unit: "count", lines, notes: [`read ${probeReport}`] };
}

// ---- canaries, speed, crashes, install (G2-09 to G2-13) ------------------------------------------

interface VitestAssertion {
  title?: string;
  fullName?: string;
  ancestorTitles?: string[];
  status?: string;
}

/** G2-09: of canaries C1 to C6, those whose every test passed (vitest --reporter json). N2 is not counted. */
export function scoreCanaries(report: unknown): OrgMeasure {
  const results = (report as { testResults?: Array<{ assertionResults?: VitestAssertion[] }> } | undefined)?.testResults;
  if (!Array.isArray(results)) throw new CannotScore("the vitest report has no testResults");
  const tests = results.flatMap((file) => file.assertionResults ?? []);
  const lines: MeasureLine[] = [];
  for (let at = 1; at <= 6; at += 1) {
    const id = new RegExp(`(^|\\s)C${at}\\b`);
    const mine = tests.filter((test) => id.test(test.title ?? "") || (test.ancestorTitles ?? []).some((title) => id.test(title)));
    lines.push({ key: `C${at}`, successes: mine.length > 0 && mine.every((test) => test.status === "passed") ? 1 : 0, n: 1, detail: `${mine.filter((test) => test.status === "passed").length} of ${mine.length} tests passed` });
  }
  const closed = lines.reduce((sum, line) => sum + (line.successes ?? 0), 0);
  return { value: closed, successes: closed, n: 6, unit: "count", lines, notes: [] };
}

export interface SpeedRow {
  org: string;
  stratum?: string;
  wallMs: number;
  peakRssMb?: number;
  exit?: number | null;
  complete?: boolean;
  restCalls?: number;
  clones?: number;
}

/** Nearest-rank percentile. */
export function percentile(values: readonly number[], p: number): number {
  if (!values.length) return Number.NaN;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))]!;
}

/** The newest lockstep.org-speed/v1 file of that depth under <dataDir>/corpus/org-speed, by file name. */
function speedFile(dataDir: string, depth: "facts" | "artifacts"): { path: string; rows: SpeedRow[]; token?: unknown } | undefined {
  const dir = join(dataDir, "corpus", "org-speed");
  if (!existsSync(dir)) return undefined;
  for (const name of readdirSync(dir).filter((file) => file.endsWith(".json")).sort().reverse()) {
    const doc = JSON.parse(readFileSync(join(dir, name), "utf8")) as { schema?: string; depth?: string; token?: unknown; rows?: SpeedRow[] };
    if (doc.schema === "lockstep.org-speed/v1" && doc.depth === depth && Array.isArray(doc.rows)) return { path: join(dir, name), rows: doc.rows, token: doc.token };
  }
  return undefined;
}

/** G2-10 and G2-11: p95 wall time per org. With no org-speed file the facts tier falls back to the recordings in index.json. */
export function scoreSpeed(dataDir: string, depth: "facts" | "artifacts", index: OrgStoreIndex | undefined): OrgMeasure {
  const file = speedFile(dataDir, depth);
  let rows: SpeedRow[];
  const notes: string[] = [];
  if (file) {
    rows = file.rows;
    notes.push(`from ${file.path}${file.token === false ? " (runs without a GitHub token)" : ""}`);
  } else if (depth === "facts" && index) {
    rows = index.entries.filter(isNameOnly).map((entry) => ({ org: entry.org, stratum: entry.stratum, wallMs: entry.wallMs, exit: entry.exit, complete: entry.complete, ...(typeof entry.clones === "number" ? { clones: entry.clones } : {}) }));
    notes.push("no corpus/org-speed file for the facts tier: measured on the wall time of the snapshot recordings in index.json (no token, one machine)");
  } else throw new CannotScore(`no corpus/org-speed file with depth ${depth} (the live-gates stage writes it)`);
  const walls = rows.map((row) => row.wallMs).filter((ms) => Number.isFinite(ms));
  if (!walls.length) throw new CannotScore("no row with a wall time");
  const counted = rows.filter((row) => typeof row.clones === "number");
  if (counted.length < rows.length) notes.push(`${rows.length - counted.length} of ${rows.length} rows carry no clone count, so runs that made a clone are counted on ${counted.length} rows only`);
  return {
    value: percentile(walls, 95),
    n: walls.length,
    unit: "ms",
    lines: [
      { key: "median ms", value: percentile(walls, 50), n: walls.length },
      { key: "slowest ms", value: Math.max(...walls), n: walls.length },
      { key: `runs that made a clone (of ${counted.length} with a count)`, n: counted.filter((row) => (row.clones ?? 0) > 0).length },
      { key: "runs that did not complete", n: rows.filter((row) => row.complete === false).length },
    ],
    notes,
  };
}

/** G2-12: recordings and replays that ended on a signal or a stack trace. Recordings are read from index.json (exit only). */
export function scoreCrashes(index: OrgStoreIndex, replays: readonly OrgReplay[]): OrgMeasure {
  const lines: MeasureLine[] = [];
  for (const entry of index.entries) {
    if (entry.exit === null || ![0, 2].includes(entry.exit)) lines.push({ key: `record ${entry.file}`, n: 1, detail: `exit ${entry.exit}` });
  }
  for (const replay of replays) {
    const why = replay.result ? crashOf(replay.result) : undefined;
    if (why) lines.push({ key: `replay ${replay.entry.file}`, n: 1, detail: why });
  }
  const ran = replays.filter((replay) => replay.result).length;
  return { value: lines.length, n: index.entries.length + ran, unit: "count", lines, notes: [`${index.entries.length} recordings and ${ran} replays`] };
}

/** G2-13: the tarball and the image each print the tag-derived version in a clean container (release/smoke.sh --json). */
/** Paths whose change since the smoke run changes what the smoke run measured: the install lines, the packing, the version. */
export const SMOKE_INPUTS = ["release", "package.json", "docs/install.md", "bin"] as const;

/**
 * Why a smoke record does not describe the build at `repoRoot`'s HEAD, or undefined when it does: its commit is
 * HEAD, or an ancestor of HEAD with no change to SMOKE_INPUTS since (review of 2026-11-25: a record of an earlier
 * build, in /tmp, met G2-13).
 */
export function smokeStale(commit: unknown, repoRoot: string): string | undefined {
  if (typeof commit !== "string" || !/^[0-9a-f]{40}$/.test(commit)) return "the record names no source commit (release/smoke.sh --commit, or run it from a checkout)";
  const git = (args: string[]): number | null => spawnSync("git", ["-C", repoRoot, ...args], { stdio: "ignore" }).status;
  if (git(["cat-file", "-e", `${commit}^{commit}`]) !== 0) return `commit ${commit} is not in ${repoRoot}`;
  if (git(["merge-base", "--is-ancestor", commit, "HEAD"]) !== 0) return `commit ${commit} is not an ancestor of HEAD`;
  if (git(["diff", "--quiet", commit, "HEAD", "--", ...SMOKE_INPUTS]) !== 0) return `${SMOKE_INPUTS.join(", ")} changed between ${commit.slice(0, 12)} and HEAD`;
  return undefined;
}

export function scoreInstall(smokeFile: string | undefined, repoRoot: string): OrgMeasure {
  if (!smokeFile) throw new CannotScore("no --smoke <file> (release/smoke.sh --json writes it)");
  if (!existsSync(smokeFile)) throw new CannotScore(`${smokeFile} is not on disk`);
  const doc = JSON.parse(readFileSync(smokeFile, "utf8")) as { schema?: string; tag?: string; commit?: unknown; expected?: string; tarball?: { exit?: number; version?: string | null }; image?: { exit?: number; version?: string | null } };
  if (doc.schema !== "lockstep.release-smoke/v1") throw new CannotScore(`${smokeFile}: not a lockstep.release-smoke/v1 record`);
  const stale = smokeStale(doc.commit, repoRoot);
  if (stale) throw new CannotScore(`${smokeFile} does not describe this build: ${stale}`);
  const fromTag = typeof doc.expected === "string" && doc.tag === `v${doc.expected}`;
  const lines = (["tarball", "image"] as const).map((part) => {
    const row = doc[part];
    const ok = fromTag && row?.exit === 0 && row.version === doc.expected;
    return { key: part, successes: ok ? 1 : 0, n: 1, detail: `exit ${row?.exit ?? "?"}, printed ${row?.version ?? "nothing"}, expected ${doc.expected ?? "?"} from tag ${doc.tag ?? "?"}` };
  });
  const passed = lines.reduce((sum, line) => sum + (line.successes ?? 0), 0);
  return { value: passed, successes: passed, n: 2, unit: "count", lines, notes: [`read ${smokeFile}, packed from ${String(doc.commit).slice(0, 12)}`] };
}

// ---- the fact sample for hand checking (G2-05 input) ---------------------------------------------

export interface FactSampleRow {
  id: string;
  org: string;
  snapshot: string;
  stratum: string;
  heldOut: boolean;
  kind: string;
  fingerprint: string;
  subject?: string;
  claim?: string;
  links: string[];
}
export interface FactSample {
  schema: "bench.org-fact-sample/v1";
  seed: string;
  total: number;
  index: { recordedAt: string; recordedWith: string; sha256: string };
  population: number;
  strata: Array<{ key: string; population: number; sampled: number }>;
  facts: FactSampleRow[];
}

/** stratifiedSample of the shown facts of every replay, by fact kind and stratum. The same seed and replays give the same file. */
export function sampleShownFacts(replays: readonly OrgReplay[], index: OrgStoreIndex, indexSha256: string, seed: string, total: number): FactSample {
  const facts = shownFacts(replays);
  const strata = stratifiedSample(facts, (row) => `${row.fact.kind}/${row.entry.stratum}`, { seed, total });
  const rows = strata.flatMap((stratum) =>
    stratum.sample.map((row) => ({
      id: `${row.org}:${row.fact.finding.fingerprint}`,
      org: row.org,
      snapshot: row.entry.file,
      stratum: row.entry.stratum,
      heldOut: row.entry.heldOut,
      kind: row.fact.kind,
      fingerprint: row.fact.finding.fingerprint,
      ...(row.fact.finding.subject ? { subject: row.fact.finding.subject } : {}),
      ...(row.fact.finding.claim ? { claim: row.fact.finding.claim } : {}),
      links: [...new Set(factNames(row.fact).filter((name) => /^https?:\/\//.test(name)))],
    })),
  );
  return {
    schema: "bench.org-fact-sample/v1",
    seed,
    total,
    index: { recordedAt: index.recordedAt, recordedWith: index.recordedWith, sha256: indexSha256 },
    population: facts.length,
    strata: strata.map((stratum) => ({ key: stratum.key, population: stratum.population, sampled: stratum.sample.length })),
    facts: rows,
  };
}
