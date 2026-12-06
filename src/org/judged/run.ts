// The judged pipeline for one inventory (design PR 10 section 4.1), up to the dispositions: read each surface once,
// choose a reference per family, run the probes, wrap the candidates, apply annotations, the omission prior, the
// cause groups, the evidence check, the ledger, the baseline and the severity floor. buildJudgedReport adds fix
// plans, proofs, checks, the score and the report model on top of the JudgedCore judgeInventory returns.
import { readFileSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import type { Evidence, Finding } from "../../findings/index.js";
import { operationKey, type OperationKey } from "../../match/key.js";
import { routeShape, type HttpVerb } from "../../match/route.js";
import type { AbsenceProof } from "../../read/claims/absence.js";
import { sourceLines } from "../../read/claims/findings.js";
import { inputsOf } from "../../read/inputs.js";
import { readSdkIsolated } from "../../read/isolate.js";
import { isJudged, judgedRequests } from "../../read/model.js";
import { referenceOperations } from "../../read/reference.js";
import { QuotaExceeded, type RuntimeContext } from "../../runtime/index.js";
import { applyBaseline } from "../../suppress/index.js";
import type { NotCompared, OrgFact } from "../facts.js";
import { cloneUrl, localRepoView, type RepoView } from "../repo-view.js";
import type { OrgFactsReport } from "../report/facts.js";
import { planFixes, trainTargets, type FixContext, type FixPlan } from "../fix/plan.js";
import { buildMethod, type Correction } from "../report/method.js";
import { buildReportModel, type JudgedReport, type ReportedReference } from "../report/model.js";
import type { ApiFamily, OrgInventory, OrgSurface } from "../types.js";
import { evaluateChecks } from "./checks.js";
import { annotationActive, applyAnnotations, loadAnnotations, SCOPE_REASONS, type AnnotationFile } from "./annotations.js";
import { groupByCause } from "./cause.js";
import { checkEvidence } from "./evidence-check.js";
import { judgedKindOf, kindRow } from "./kinds.js";
import { splitLabel } from "./labels.js";
import { openLedger, type Ledger } from "./ledger.js";
import { omissionRulingFor } from "./omission.js";
import { byText, compareJudged, compareNotJudged, severityRank, undecided } from "./order.js";
import { score, SCORE_ALGORITHM } from "./score.js";
import { PROBES, runProbes, warmProbes, type ProbeDef } from "./probes.js";
import { chooseReference, loadUserSpec, preloadEmbeddedSpecs, referenceKeyOf, type FamilyReference, type SpecLoads } from "./reference.js";
import { loadDocsReference, type DocsReference } from "./sources/docs.js";
import { staleArtifactOfFact } from "./sources/facts.js";
import { withProbeEvidence } from "./sources/probe.js";
import { claimSetFor, memberFile, referenceSide, type SurfaceRead } from "./sources/reader.js";
import {
  JUDGE_VERSION,
  NOT_JUDGED_SIDE,
  type Candidate,
  type JudgedCore,
  type JudgedFinding,
  type JudgedLedgerSummary,
  type JudgedLimits,
  type JudgedMatrix,
  type JudgedMatrixRow,
  type JudgedOptions,
  type MatrixColumn,
  type NotJudged,
  type ProbeRun,
  type StaleArtifact,
} from "./types.js";

export interface JudgedInputs {
  inventory: OrgInventory;
  facts: { facts: OrgFact[]; notCompared: NotCompared[] };
  factsReport: OrgFactsReport;
  options: JudgedOptions;
  corrections?: Correction[];
  /**
   * Additive (J1): surfaces read in place from a local folder instead of a clone, by OrgSurface.id. The fleet door
   * (explicit.ts explicitInventory) fills it for local sources; the typed label and source are shown as given.
   */
  sources?: ReadonlyMap<string, LocalSource>;
  /**
   * Additive (X): reads the fleet door started before the pipeline loaded, by the folder's absolute path, with the
   * label each was read under. An SDK surface with no siblings takes its read from here when the label is the same.
   */
  prefetched?: ReadonlyMap<string, { label: string; read: Promise<import("../../read/index.js").ReadResult> }>;
}

/** A surface the user typed as a folder: read where it is. */
export interface LocalSource {
  root: string;
  /** The typed label ("node"): the column label and the view id's second part. */
  label: string;
  /** The source as typed, for MatrixColumn.source. */
  shown: string;
}

/** The docs read of one family: sources/docs.ts loadDocsReference unless a test passes its own. */
export type DocsLoader = (family: ApiFamily, inputs: { options: JudgedOptions; runtime: RuntimeContext }) => Promise<DocsReference | undefined>;

/** The share of the wall budget the clone and read phase may use (4.1). */
const READ_SHARE = 0.6;
/** Reads at once; PR 4's worker pool caps the heap besides (G10-12 measures the real value). */
const READ_CONCURRENCY = 2;


function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/* ------------------------------------------------------------------------------------------------ labels */

/** Column labels unique in the family: the typed label, else the language, else the repository name, else the id. */
function labelsOf(family: ApiFamily, sources: ReadonlyMap<string, LocalSource> | undefined): Map<string, string> {
  const out = new Map<string, string>();
  const taken = new Set<string>();
  const surfaces = [...family.surfaces].sort((a, b) => byText(a.id, b.id));
  for (const surface of surfaces) {
    const typed = sources?.get(surface.id)?.label;
    if (typed) {
      out.set(surface.id, typed);
      taken.add(`${surface.kind}:${typed}`);
    }
  }
  const languageCount = new Map<string, number>();
  for (const surface of surfaces) languageCount.set(`${surface.kind}:${surface.language}`, (languageCount.get(`${surface.kind}:${surface.language}`) ?? 0) + 1);
  for (const surface of surfaces) {
    if (out.has(surface.id)) continue;
    const candidates = [
      ...(languageCount.get(`${surface.kind}:${surface.language}`) === 1 && surface.language !== "other" ? [surface.language] : []),
      surface.repo.name,
      `${surface.repo.name}${surface.dir ? `-${surface.dir.replace(/[^A-Za-z0-9._-]+/g, "-")}` : ""}`,
      surface.id,
    ];
    const label = candidates.find((candidate) => !taken.has(`${surface.kind}:${candidate}`)) ?? surface.id;
    out.set(surface.id, label);
    taken.add(`${surface.kind}:${label}`);
  }
  return out;
}

function shownSourceOf(surface: OrgSurface, sources: ReadonlyMap<string, LocalSource> | undefined): string {
  return sources?.get(surface.id)?.shown ?? `github:${surface.repo.owner}/${surface.repo.name}#${surface.repo.sha}${surface.dir ? `/${surface.dir}` : ""}`;
}

/* ------------------------------------------------------------------------------------------------ reads */

interface Checkouts {
  dirs: Map<string, string>;
  clones: number;
}

/** One clone per repo@sha, cached for the run. */
async function checkoutOf(surface: OrgSurface, runtime: RuntimeContext, checkouts: Checkouts): Promise<string> {
  const key = `${surface.repo.owner}/${surface.repo.name}@${surface.repo.sha}`;
  const known = checkouts.dirs.get(key);
  if (known) return known;
  const checkout = await runtime.workspace.clone(cloneUrl(runtime, surface.repo), surface.repo.sha || undefined);
  checkouts.clones += 1;
  checkouts.dirs.set(key, checkout.dir);
  return checkout.dir;
}

/** Runs `work` over `items` with at most `limit` at once; results keep the items' order. */
async function pool<T, R>(items: readonly T[], limit: number, work: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < items.length) {
      const at = next++;
      out[at] = await work(items[at]!);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

function notJudgedRow(family: string, probe: string, code: NotJudged["code"], detail: string, surface?: string): NotJudged {
  return { family, ...(surface !== undefined ? { surface } : {}), probe, code, side: NOT_JUDGED_SIDE[code], detail, evidence: [] };
}

/* ------------------------------------------------------------------------------------------------ dispositions */

/** The text of the line an evidence item points at, read from the source it names: a surface's folder, the spec, the docs. */
function lineReader(
  families: ReadonlyMap<string, { reads: ReadonlyMap<string, SurfaceRead>; reference?: FamilyReference }>,
  runtime: RuntimeContext,
  docsRoots: ReadonlyMap<string, string>,
): (item: Evidence, family: string) => string | undefined {
  const byView = new Map<string, (at: { file: string; line: number }) => string | undefined>();
  // A consensus row names "<label>:<file>": the file is read in that member's folder, in the finding's own family.
  const byMember = new Map<string, (at: { file: string; line: number }) => string | undefined>();
  for (const [family, scope] of families) {
    for (const read of scope.reads.values()) {
      const lines = byView.get(read.viewId) ?? sourceLines(read.root);
      byView.set(read.viewId, lines);
      byMember.set(`${family}\0${read.model.label}`, lines);
    }
  }
  const files = new Map<string, string[] | undefined>();
  const fileLine = (path: string, line: number): string | undefined => {
    if (!files.has(path)) {
      try {
        files.set(path, readFileSync(path, "utf8").split("\n"));
      } catch {
        files.set(path, undefined);
      }
    }
    return files.get(path)?.[line - 1];
  };
  return (item, family) => {
    if (!item.file || !item.line || item.line <= 0 || /^https?:\/\//i.test(item.file)) return undefined;
    const view = byView.get(item.source);
    if (view) return view({ file: item.file, line: item.line });
    if (item.source === "consensus") {
      const place = memberFile(item.file, item.line);
      return place ? byMember.get(`${family}\0${place.label}`)?.(place.at) : undefined;
    }
    if (item.source === "spec") {
      const path = families.get(family)?.reference?.paths?.get(item.file);
      if (path) return fileLine(path, item.line);
    }
    if (item.source === "docs") {
      for (const root of docsRoots.values()) {
        const text = fileLine(join(root, item.file), item.line);
        if (text !== undefined) return text;
      }
    }
    return fileLine(isAbsolute(item.file) ? item.file : resolve(runtime.cwd, item.file), item.line);
  };
}

function decide(finding: JudgedFinding, input: { ledger: Ledger; operations: readonly string[]; lineText: (item: Evidence, family: string) => string | undefined }): JudgedFinding {
  const row = kindRow(finding.kind);
  const { hiddenBecause: _hidden, shownSeverity: _shown, precision: _precision, ...rest } = finding;
  void _hidden;
  void _shown;
  void _precision;
  if (row.basis === "fact") return { ...rest, disposition: "fact" };
  const verdict = checkEvidence(finding.finding, { operations: input.operations, lineText: (item) => input.lineText(item, finding.family) });
  if (!verdict.ok) return { ...rest, disposition: "hidden", hiddenBecause: "evidence-incomplete" };
  const asked = severityRank(finding.finding.severity) > severityRank(row.maxSeverity) ? finding.finding.severity : row.maxSeverity;
  const ruling = input.ledger.rule(finding.kind, finding.finding.evidenceClass, asked);
  if (!ruling.show) return { ...rest, disposition: "hidden", hiddenBecause: "kind-not-reliable", ...(ruling.cell ? { precision: precisionOf(ruling.cell) } : {}) };
  return { ...rest, disposition: "shown", shownSeverity: ruling.severity, precision: precisionOf(ruling.cell) };
}

function precisionOf(cell: { n: number; defect: number; point: number; lowerBound: number; evidenceClass: JudgedFinding["finding"]["evidenceClass"]; pooled: Array<JudgedFinding["finding"]["evidenceClass"]> }): NonNullable<JudgedFinding["precision"]> {
  return { n: cell.n, defect: cell.defect, point: cell.point, lowerBound: cell.lowerBound, evidenceClass: cell.evidenceClass, pooled: [...cell.pooled] };
}

/* ------------------------------------------------------------------------------------------------ stale artifact */

function roleOf(finding: JudgedFinding, surfaceKind: string | undefined): string {
  const row = kindRow(finding.kind);
  if (row.staleArtifact !== "by-blame") return row.staleArtifact;
  const blame = finding.finding.blame;
  return blame === "sdk" || blame === "spec" || blame === "docs" || blame === "cli" || blame === "mcp" ? blame : (surfaceKind ?? "sdk");
}

function staleArtifactOf(finding: JudgedFinding, context: { candidate?: Candidate; reads: ReadonlyMap<string, SurfaceRead>; reference?: FamilyReference; surfaces: ReadonlyMap<string, OrgSurface> }): StaleArtifact | undefined {
  const surface = context.surfaces.get(finding.surface);
  const role = roleOf(finding, surface?.kind);
  if (context.candidate?.detail?.kind === "fact") return staleArtifactOfFact(context.candidate.detail.fact, role);
  const read = context.reads.get(finding.surface);
  const reference = context.reference;
  if (!read || !reference) return undefined;
  const sdk = { what: `${read.label} (${read.shownSource})`, link: read.shownSource };
  const ref = { what: `the ${referenceSide(reference)} (${reference.operations} operations)`, link: reference.from.link };
  const key = finding.finding.operationKey;
  if (role === "spec" || role === "docs") return { role, surface: role, what: `${ref.what}${key ? ` lacks ${key}` : ""}`, link: ref.link, against: sdk };
  return { role, surface: finding.surface, what: `${sdk.what}${key ? `, ${key}` : ""}`, link: sdk.link, against: ref };
}

/* ------------------------------------------------------------------------------------------------ matrix */

/** operationKey, or undefined for a path it refuses (empty, or with a space): such a request has no row. */
function safeKey(verb: string, path: string): OperationKey | undefined {
  try {
    return operationKey(verb, path);
  } catch {
    return undefined;
  }
}

function matrixOf(
  family: ApiFamily,
  context: { reads: ReadonlyMap<string, SurfaceRead>; reference?: FamilyReference; docs?: DocsReference; columns: MatrixColumn[] },
): JudgedMatrixRow[] {
  const rows = new Map<string, JudgedMatrixRow>();
  const reference = context.reference;
  const judgedColumns = context.columns.filter((column) => column.judged && column.kind !== "docs" && column.kind !== "spec").map((column) => column.surface);
  const row = (key: OperationKey, verb: HttpVerb, path: string, inReference: boolean, deprecated: boolean): JudgedMatrixRow => {
    const id = inReference ? key : routeShape(verb, path);
    let found = rows.get(id);
    if (!found) rows.set(id, (found = { family: family.id, key, verb, path, inReference, deprecated, presentIn: [], missingIn: [], notConfirmed: [] }));
    return found;
  };
  const add = (list: string[], value: string): void => {
    if (!list.includes(value)) list.push(value);
  };
  if (reference) {
    for (const operation of referenceOperations(reference.model)) {
      const entry = row(operation.key, operation.method, operation.path, true, reference.deprecated.has(operation.key) || operation.deprecated);
      if (reference.model.kind === "spec") add(entry.presentIn, "spec");
      if (reference.model.kind === "docs-derived") add(entry.presentIn, "docs");
    }
  }
  if (context.docs && reference?.model.kind !== "docs-derived") {
    for (const operation of referenceOperations(context.docs.reference)) {
      const mapped = reference ? referenceKeyOf(reference.model, operation.key) : undefined;
      const entry = mapped ? rows.get(mapped)! : row(operation.key, operation.method, operation.path, false, context.docs.deprecated.has(operation.key));
      add(entry.presentIn, "docs");
    }
  }
  for (const [surface, read] of [...context.reads.entries()].sort(([a], [b]) => byText(a, b))) {
    if (!isJudged(read.model)) continue;
    for (const fact of judgedRequests(read.model)) {
      const key = safeKey(fact.verb, fact.pathTemplate);
      if (!key) continue;
      const mapped = reference ? referenceKeyOf(reference.model, key) : undefined;
      const entry = mapped ? rows.get(mapped)! : row(key, fact.verb, fact.pathTemplate, false, false);
      add(entry.presentIn, surface);
    }
    if (reference) for (const claim of claimSetFor(read, reference.model).claims) if (claim.kind === "absent") add(rows.get(claim.operationKey)?.missingIn ?? [], surface);
  }
  for (const entry of rows.values()) {
    entry.missingIn = entry.missingIn.filter((surface) => !entry.presentIn.includes(surface));
    entry.notConfirmed = judgedColumns.filter((surface) => !entry.presentIn.includes(surface) && !entry.missingIn.includes(surface));
    entry.presentIn.sort(byText);
    entry.missingIn.sort(byText);
    entry.notConfirmed.sort(byText);
  }
  return [...rows.values()];
}

/** Hidden for a reason that is not a doubt about the claim: the head of its cause is shown, or the user's baseline or floor hid it. */
const CONFIRMED_WHEN_HIDDEN: ReadonlySet<string> = new Set(["grouped-under-cause", "baseline", "severity-demoted-below-floor"]);

/**
 * The matrix says "lacks" only where the absence is stated elsewhere in the report: an endpoint-missing-in-sdk finding
 * on that surface and operation that is shown, a fact row, or hidden only because its cause head is shown or the
 * user's baseline or severity floor hid it. Every other absence claim moves to notConfirmed, so the table never states
 * an absence the evidence check or the show rule held back (review T1). Pure; the rows keep their order.
 */
export function confirmAbsences(rows: readonly JudgedMatrixRow[], findings: readonly JudgedFinding[]): JudgedMatrixRow[] {
  const confirmed = new Set<string>();
  for (const finding of findings) {
    if (finding.kind !== "endpoint-missing-in-sdk" || !finding.finding.operationKey) continue;
    const stated = finding.disposition === "shown" || finding.disposition === "fact" || (finding.disposition === "hidden" && CONFIRMED_WHEN_HIDDEN.has(finding.hiddenBecause ?? ""));
    if (stated) confirmed.add(`${finding.family}\0${finding.surface}\0${finding.finding.operationKey}`);
  }
  return rows.map((row) => {
    const keep = row.missingIn.filter((surface) => confirmed.has(`${row.family}\0${surface}\0${row.key}`));
    if (keep.length === row.missingIn.length) return row;
    const moved = row.missingIn.filter((surface) => !keep.includes(surface));
    return { ...row, missingIn: keep, notConfirmed: [...row.notConfirmed, ...moved].sort(byText) };
  });
}

/* ------------------------------------------------------------------------------------------------ pipeline */

/**
 * Never throws for a source that cannot be read. Throws only for a broken precision file or a malformed annotation
 * file. `probes` replaces PROBES (tests inject their own); `docs` replaces the docs read (loadDocsReference).
 */
export async function judgeInventory(inputs: JudgedInputs, runtime: RuntimeContext, options: { probes?: readonly ProbeDef[]; docs?: DocsLoader } = {}): Promise<JudgedCore> {
  const started = Date.now();
  const { inventory, options: judged } = inputs;
  const ledger = openLedger(judged.precision);
  const today = runtime.now().toISOString().slice(0, 10);
  const probes = options.probes ?? PROBES;
  const loadDocs = options.docs ?? loadDocsReference;
  const checkouts: Checkouts = { dirs: new Map(), clones: 0 };
  const limits: JudgedLimits = { wallMs: 0, reads: 0, clones: 0, proofs: 0, complete: true, noKind: 0, passedUnexpectedly: 0 };
  const notJudged: NotJudged[] = [];
  const allReads = new Map<string, SurfaceRead>();
  const references: FamilyReference[] = [];
  const columns: MatrixColumn[] = [];
  const matrixRows: JudgedMatrixRow[] = [];
  const ran: ProbeRun[] = [];
  const candidates: Candidate[] = [];
  const familyOf = new Map<string, { family: ApiFamily; reads: Map<string, SurfaceRead>; reference?: FamilyReference }>();
  const surfaces = new Map<string, OrgSurface>();
  const docsRoots = new Map<string, string>();
  const roots = new Map<string, string>();

  // A partial inventory makes the judged run partial: the report, the view and the exit code then say the same (R5).
  if (!inventory.limits.complete) {
    limits.complete = false;
    if (inventory.limits.stoppedBy) limits.stoppedBy = inventory.limits.stoppedBy;
  }
  // A typed source that could not be resolved (the fleet door) is a not-judged line that names it, never silence.
  if (inputs.sources) {
    for (const row of inventory.skipped) {
      const { label, source } = splitLabel(row.repo);
      notJudged.push(notJudgedRow(inventory.apis[0]?.id ?? "", "read", "reader-failed", `${source} could not be read: ${row.detail ?? row.reason}`, `local/${label ?? source}`));
    }
  }

  // Checkouts first: the annotation files live in the repositories, and a scope annotation keeps a surface from being read.
  const overBudget = (): boolean => Date.now() - started > READ_SHARE * judged.budget.wallMs;
  for (const family of inventory.apis) {
    for (const surface of [...family.surfaces].sort((a, b) => byText(a.id, b.id))) {
      surfaces.set(surface.id, surface);
      if (roots.has(surface.id)) continue;
      const local = inputs.sources?.get(surface.id);
      if (local) {
        roots.set(surface.id, local.root);
        continue;
      }
      if (overBudget()) {
        limits.complete = false;
        limits.stoppedBy = "budget";
        notJudged.push(notJudgedRow(family.id, "read", "budget", `the clone and read phase used its share of the ${judged.budget.wallMs} ms budget before ${surface.id}`, surface.id));
        continue;
      }
      try {
        const dir = await checkoutOf(surface, runtime, checkouts);
        roots.set(surface.id, surface.dir ? join(dir, surface.dir) : dir);
      } catch (error) {
        const budget = error instanceof QuotaExceeded;
        if (budget) {
          limits.complete = false;
          limits.stoppedBy = "budget";
        }
        notJudged.push(notJudgedRow(family.id, "read", budget ? "budget" : "reader-failed", `${surface.id} could not be cloned at ${surface.repo.sha || "its default branch"}: ${message(error)}`, surface.id));
      }
    }
  }

  // Annotations: the user's file, else the org's .github repository and each surface repository (D8: .lockstep/annotations.*).
  const repoRoot = (surface: OrgSurface): string | undefined => {
    const local = inputs.sources?.get(surface.id);
    if (local) return local.root;
    return checkouts.dirs.get(`${surface.repo.owner}/${surface.repo.name}@${surface.repo.sha}`);
  };
  const views = async (id: string): Promise<RepoView | undefined> => {
    const surface = surfaces.get(id);
    if (surface) {
      const root = repoRoot(surface);
      return root ? localRepoView(root, inputs.sources?.has(id) ? undefined : surface.repo) : undefined;
    }
    // "<login>/.github": loadAnnotations never clones for it and J1 holds no remote view of it, so the org's own file
    // counts only when the caller passes it as options.annotations (the X stage can read it with PR 2's remoteRepoView).
    return undefined;
  };
  const annotations: AnnotationFile | undefined = judged.annotations ?? (await loadAnnotations(inventory, views));
  const active: AnnotationFile | undefined = annotations ? { ...annotations, annotations: annotations.annotations.filter((annotation) => annotationActive(annotation, today)) } : undefined;
  const scoped = new Map<string, string>();
  for (const annotation of active?.annotations ?? []) if (SCOPE_REASONS.has(annotation.reason) && annotation.surface !== undefined && !scoped.has(annotation.surface)) scoped.set(annotation.surface, annotation.reason);

  let probesWarmed = false;
  for (const family of inventory.apis) {
    const labels = labelsOf(family, inputs.sources);
    const reads = new Map<string, SurfaceRead>();
    const familySurfaces = [...family.surfaces].sort((a, b) => byText(a.id, b.id));
    const toRead = familySurfaces.filter((surface) => {
      const reason = scoped.get(surface.id);
      if (reason === "generic-client") notJudged.push(notJudgedRow(family.id, "read", "generic-client", `the owner's annotation says ${surface.id} is a generic client`, surface.id));
      return reason === undefined && roots.has(surface.id);
    });
    // SDKs first; CLI and MCP surfaces then read with the judged SDK models as siblings, for delegation (PR 4).
    const readOne = async (surface: OrgSurface, siblings: SurfaceRead[]): Promise<SurfaceRead | undefined> => {
      if (overBudget()) {
        limits.complete = false;
        limits.stoppedBy = "budget";
        notJudged.push(notJudgedRow(family.id, "read", "budget", `the clone and read phase used its share of the ${judged.budget.wallMs} ms budget before ${surface.id}`, surface.id));
        return undefined;
      }
      const root = roots.get(surface.id)!;
      const label = labels.get(surface.id)!;
      const models = siblings.map((read) => read.model).filter(isJudged);
      const early = surface.kind === "sdk" && !models.length ? inputs.prefetched?.get(root) : undefined;
      const reading = early && early.label === label ? early.read : readSdkIsolated(root, { label, kind: surface.kind, deadlineMs: judged.budget.readDeadlineMs, ...(models.length ? { siblings: models } : {}) });
      // The answer keys are found on this thread while the worker reads.
      const keys = inputsOf(root);
      keys.catch(() => undefined);
      const result = await reading;
      const { answerKeys } = await keys;
      limits.reads += 1;
      const read: SurfaceRead = { ...result, surface: surface.id, root, answerKeys, viewId: `${surface.kind}:${label}`, label, shownSource: shownSourceOf(surface, inputs.sources) };
      if (specLoads) preloadEmbeddedSpecs(read, specLoads);
      return read;
    };
    // With no user spec and no org spec to try first, the reference step opens the SDKs' embedded specs: open each one
    // as soon as its read is done, while the other reads run, instead of after the last one.
    const specLoads: SpecLoads | undefined = !judged.spec?.length && !family.specs.some((ref) => ref.operations !== 0) ? new Map() : undefined;
    const concurrency = Math.max(1, judged.budget.readConcurrency ?? READ_CONCURRENCY);
    const sdkReading = pool(
      toRead.filter((surface) => surface.kind === "sdk"),
      concurrency,
      (surface) => readOne(surface, []),
    );
    // The user's spec opens on this thread while the workers read; chooseReference awaits it (and reports its error).
    const userSpec = judged.spec?.length ? new Promise<void>((resolveTurn) => setImmediate(resolveTurn)).then(() => loadUserSpec(judged, runtime)) : undefined;
    userSpec?.catch(() => undefined);
    // The probe adapters load on this thread while the workers read, once per run.
    if (!probesWarmed) {
      probesWarmed = true;
      setImmediate(() => warmProbes(probes, judged));
    }
    const sdkReads = await sdkReading;
    const sdkDone = sdkReads.filter((read): read is SurfaceRead => read !== undefined);
    const otherReads = await pool(
      toRead.filter((surface) => surface.kind !== "sdk"),
      concurrency,
      (surface) => readOne(surface, sdkDone),
    );
    for (const read of [...sdkDone, ...otherReads.filter((read): read is SurfaceRead => read !== undefined)].sort((a, b) => byText(a.surface, b.surface))) {
      reads.set(read.surface, read);
      allReads.set(read.surface, read);
    }

    let docs: DocsReference | undefined;
    try {
      docs = await loadDocs(family, { options: judged, runtime });
    } catch (error) {
      notJudged.push(notJudgedRow(family.id, "reference", "upstream-absent", `the docs could not be read: ${message(error)}`));
    }
    if (docs && docs.pages === 0) notJudged.push(notJudgedRow(family.id, "reference", "upstream-absent", `no page of the docs at ${docs.source} could be read`, "docs"));
    if (docs && !/^https?:\/\//i.test(docs.source)) docsRoots.set(family.id, docs.source);
    const choice = await chooseReference(family, { reads, options: judged, runtime, ...(docs ? { docs } : {}), ...(userSpec ? { userSpec } : {}), ...(specLoads ? { specLoads } : {}) });
    const reference = choice.reference;
    if (reference) references.push(reference);
    else notJudged.push(notJudgedRow(family.id, "reference", "no-reference", choice.tried.map((row) => `${row.kind}: ${row.why}`).join("; ") || "no spec, no docs and fewer than two judged SDKs"));
    familyOf.set(family.id, { family, reads, ...(reference ? { reference } : {}) });

    const output = await runProbes({ runtime, inventory, family, facts: inputs.facts, reads, ...(reference ? { reference } : {}), ...(docs ? { docs } : {}), options: judged }, probes);
    // A route the live probe saw answer 404 is evidence on the undocumented call that sends it (one adapter cannot see another's candidates).
    candidates.push(...withProbeEvidence(output.candidates, judged.probe));
    notJudged.push(...output.notJudged);
    ran.push(...output.ran);

    // Columns: every surface of the family (unread ones as not judged), then the docs and spec sides that were read.
    const familyColumns: MatrixColumn[] = familySurfaces
      .filter((surface) => !scoped.has(surface.id) || scoped.get(surface.id) === "generic-client")
      .map((surface) => {
        const read = reads.get(surface.id);
        const label = labels.get(surface.id)!;
        return { family: family.id, surface: surface.id, viewId: `${surface.kind}:${label}`, label, kind: surface.kind, judged: read ? isJudged(read.model) : false, source: shownSourceOf(surface, inputs.sources) };
      });
    // Docs given but with no page read (refused, unreachable) stay a column, as not judged.
    if (docs) familyColumns.push({ family: family.id, surface: "docs", viewId: "docs", label: "docs", kind: "docs", judged: docs.pages > 0, source: docs.source });
    if (reference?.model.kind === "spec") familyColumns.push({ family: family.id, surface: "spec", viewId: "spec", label: "spec", kind: "spec", judged: true, source: reference.from.link });
    columns.push(...familyColumns);
    matrixRows.push(...matrixOf(family, { reads, ...(reference ? { reference } : {}), ...(docs ? { docs } : {}), columns: familyColumns }));
  }

  // Wrap: one judged finding per fingerprint; a producer kind with no judged kind is dropped and counted.
  const byPrint = new Map<string, Candidate>();
  let findings: JudgedFinding[] = [];
  for (const candidate of candidates) {
    const kind = judgedKindOf(candidate.finding);
    if (!kind) {
      limits.noKind += 1;
      continue;
    }
    if (byPrint.has(candidate.finding.fingerprint) || scoped.has(candidate.surface)) continue;
    byPrint.set(candidate.finding.fingerprint, candidate);
    findings.push({ finding: candidate.finding, kind, family: candidate.family, surface: candidate.surface, basis: kindRow(kind).basis, disposition: "shown" });
  }
  if (active) findings = applyAnnotations(findings, active, today).findings;

  // The omission prior (4.3): a missing endpoint it explains is set apart as a fact row with the reason, out of the
  // cause groups; below, it stays a fact only when its absence clears the evidence check and the show rule.
  findings = findings.map((finding) => {
    if (!undecided(finding) || finding.kind !== "endpoint-missing-in-sdk") return finding;
    const candidate = byPrint.get(finding.finding.fingerprint);
    const scope = familyOf.get(finding.family);
    if (!candidate || !scope?.reference) return finding;
    // Every SDK of the family the owner did not scope out, read or not: an SDK that was not read may send it.
    const familySdks = scope.family.surfaces.filter((surface) => surface.kind === "sdk" && !scoped.has(surface.id)).map((surface) => surface.id);
    const ruling = omissionRulingFor(candidate, { reference: scope.reference, siblings: scope.reads, facts: inputs.facts.facts, familySdks, ...(active ? { annotations: active } : {}) });
    return ruling ? { ...finding, disposition: "fact", omission: ruling } : finding;
  });

  // One cause, one finding (4.4), then the evidence check and the ledger, heads first.
  const absence = new Map<string, AbsenceProof>();
  for (const [print, candidate] of byPrint) if (candidate.detail?.kind === "absence") absence.set(print, candidate.detail.proof);
  const regionRequests = (surface: string, region: string): number => {
    const read = allReads.get(surface);
    return read && isJudged(read.model) ? judgedRequests(read.model).filter((fact) => fact.region === region).length : 0;
  };
  const before = new Map(findings.map((finding) => [finding.finding.fingerprint, finding]));
  const grouped = groupByCause(findings, inputs.facts.facts, { absence, regionRequests });
  const lineText = lineReader(familyOf, runtime, docsRoots);
  const operationsOf = (finding: JudgedFinding): string[] => {
    if (finding.finding.operationKey) return [finding.finding.operationKey];
    return (finding.members ?? []).map((print) => grouped.find((member) => member.finding.fingerprint === print)?.finding.operationKey).filter((key): key is string => key !== undefined);
  };
  const decided = new Map<string, JudgedFinding>();
  const dropped = new Set<string>();
  for (const head of grouped.filter((finding) => finding.members?.length && undecided(finding))) {
    const ruled = decide(head, { ledger, operations: operationsOf(head), lineText });
    if (ruled.disposition === "shown") {
      decided.set(head.finding.fingerprint, ruled);
      continue;
    }
    // A head that is not shown gives its members back; a head this step made is dropped, a lag fact is judged alone.
    const original = before.get(head.finding.fingerprint);
    if (original) decided.set(head.finding.fingerprint, decide(original, { ledger, operations: operationsOf(original), lineText }));
    else dropped.add(head.finding.fingerprint);
    for (const print of head.members ?? []) {
      const member = before.get(print);
      if (member) decided.set(print, decide(member, { ledger, operations: operationsOf(member), lineText }));
    }
  }
  findings = grouped
    .filter((finding) => !dropped.has(finding.finding.fingerprint))
    .map((finding) => decided.get(finding.finding.fingerprint) ?? (undecided(finding) ? decide(finding, { ledger, operations: operationsOf(finding), lineText }) : finding));

  // An omission row states an absence ("<sdk> does not send <op>"), so the absence must clear the same evidence check
  // and show rule as a finding of its kind. One that does not stays hidden with its reason and keeps the ruling: the
  // page never prints an absence the ledger would not show. The owner's own annotation is the owner's word and stays.
  findings = findings.map((finding) => {
    if (finding.disposition !== "fact" || !finding.omission || finding.omission.reason === "owner-annotation" || finding.basis !== "finding") return finding;
    const ruled = decide({ ...finding, disposition: "shown" }, { ledger, operations: operationsOf(finding), lineText });
    return ruled.disposition === "shown" ? finding : ruled;
  });

  // The baseline (src/suppress) on shown findings, then the severity floor.
  if (judged.baseline) {
    const shown = findings.filter((finding) => finding.disposition === "shown").map((finding) => finding.finding);
    const suppressed = new Set(applyBaseline(shown, judged.baseline, today).suppressed.map((finding: Finding) => finding.fingerprint));
    findings = findings.map((finding) => (finding.disposition === "shown" && suppressed.has(finding.finding.fingerprint) ? hide(finding, "baseline") : finding));
  }
  const floor = severityRank(judged.minSeverity ?? "low");
  findings = findings.map((finding) => (finding.disposition === "shown" && severityRank(finding.shownSeverity ?? finding.finding.severity) > floor ? hide(finding, "severity-demoted-below-floor") : finding));

  // What is behind, for shown findings and fact rows.
  findings = findings.map((finding) => {
    if (finding.disposition !== "shown" && finding.disposition !== "fact") return finding;
    const scope = familyOf.get(finding.family);
    const candidate = byPrint.get(finding.finding.fingerprint);
    const stale = staleArtifactOf(finding, { ...(candidate ? { candidate } : {}), reads: scope?.reads ?? new Map(), ...(scope?.reference ? { reference: scope.reference } : {}), surfaces });
    return stale ? { ...finding, staleArtifact: stale } : finding;
  });

  findings.sort(compareJudged);
  notJudged.sort(compareNotJudged);
  const matrix: JudgedMatrix = {
    columns: columns.sort((a, b) => byText(a.family, b.family) || byText(a.surface, b.surface)),
    rows: confirmAbsences(matrixRows, findings).sort((a, b) => byText(a.family, b.family) || byText(a.path, b.path) || byText(a.verb, b.verb)),
  };
  limits.clones = checkouts.clones;
  limits.wallMs = Date.now() - started;
  return { judgeVersion: JUDGE_VERSION, references, reads: allReads, findings, notJudged, matrix, limits, ledger: ledgerSummary(ledger), probes: ran };
}

function hide(finding: JudgedFinding, why: NonNullable<JudgedFinding["hiddenBecause"]>): JudgedFinding {
  const { shownSeverity: _shown, ...rest } = finding;
  void _shown;
  return { ...rest, disposition: "hidden", hiddenBecause: why };
}

/** The ledger as the report prints it. */
export function ledgerSummary(ledger: Ledger): JudgedLedgerSummary {
  const summary = ledger.summary();
  return {
    date: ledger.table.date,
    corpusHash: ledger.table.corpusHash,
    ...(ledger.table.outputs ? { outputs: ledger.table.outputs } : {}),
    reliable: summary.reliable.map(({ kind, best, at }) => ({ kind, at, n: best.n, defect: best.defect, lowerBound: best.lowerBound })),
    notYetReliable: summary.notYetReliable.map(({ kind, have, need }) => ({ kind, n: have?.n ?? 0, need })),
  };
}

/* ------------------------------------------------------------------------------------------------ the report */

/** Seams of buildJudgedReport: tests inject probes and a docs loader; the commands pass the train manifest's targets. */
export interface JudgedReportOptions {
  probes?: readonly ProbeDef[];
  docs?: DocsLoader;
  /** Kits Lockstep generates, from PR 8's train manifest of the working directory (fix/plan.ts trainTargets). Default: none. */
  generatedTarget?: FixContext["generatedTarget"];
  /** Told once, before the first proof on this machine, that published code runs here (--prove-on host). */
  warn?: (message: string) => void;
}

/** Proof run limits (design 4.1): each proof may take this long. */
const PROOF_TIMEOUT_MS = 120_000;

/** The reference as the report keeps it: no in-memory model, no markers, no line map; the deprecation count instead. */
function reported(reference: FamilyReference): ReportedReference {
  const { model: _model, markers: _markers, deprecated, lines: _lines, ...rest } = reference;
  void _model;
  void _markers;
  void _lines;
  return { ...rest, deprecatedCount: deprecated.size };
}

/**
 * Which probes ran, for the method page: a probe ran when it ran for some family. One that ran and only answered
 * upstream-absent says so (the t0 seam note: ProbeRun.ran is true for such a probe).
 */
function probesRan(core: JudgedCore): Map<string, string | true> {
  const out = new Map<string, string | true>();
  for (const run of core.probes) {
    if (out.get(run.probe) === true) continue;
    if (!run.ran) {
      if (!out.has(run.probe) && run.why) out.set(run.probe, run.why);
      continue;
    }
    const absent = core.notJudged.filter((row) => row.probe === run.probe && row.family === run.family && row.code === "upstream-absent");
    out.set(run.probe, run.candidates === 0 && absent.length > 0 && absent.length === run.notJudged ? `ran; the layer it reads answered nothing it could judge (${absent[0]!.detail})` : true);
  }
  return out;
}

/**
 * The whole judged report (design 3.11 and 4.1): judgeInventory, then a fix plan per shown finding, proofs with
 * --prove only, the checks, the score and the report model with the corrections. Never throws for a source that
 * cannot be read. Throws only for a broken precision file or a malformed annotation file.
 */
export async function buildJudgedReport(inputs: JudgedInputs, runtime: RuntimeContext, options: JudgedReportOptions = {}): Promise<JudgedReport> {
  const judged = inputs.options;
  const core = await judgeInventory(inputs, runtime, { ...(options.probes ? { probes: options.probes } : {}), ...(options.docs ? { docs: options.docs } : {}) });
  const ledger = openLedger(judged.precision);
  const limits: JudgedLimits = { ...core.limits };

  // One plan per shown finding, each family with its own reference.
  const generatedTarget = options.generatedTarget ?? trainTargets(undefined);
  let plans = new Map<string, FixPlan>();
  for (const family of inputs.inventory.apis) {
    const reference = core.references.find((row) => row.family === family.id);
    const ctx: FixContext = { inventory: inputs.inventory, reads: core.reads, ...(reference ? { reference } : {}), generatedTarget };
    for (const [print, plan] of planFixes(core.findings.filter((finding) => finding.family === family.id), ctx)) plans.set(print, plan);
  }
  if (judged.prove) {
    const { proveTests, DEFAULT_PROVE_IMAGE } = await import("../fix/prove.js");
    plans = await proveTests(plans, runtime, { where: judged.proveWhere ?? "container", image: DEFAULT_PROVE_IMAGE, timeoutMs: PROOF_TIMEOUT_MS, maxProofs: judged.budget.maxProofs, ...(options.warn ? { warn: options.warn } : {}) });
  }
  const findings: JudgedFinding[] = core.findings.map((finding) => {
    const fix = plans.get(finding.finding.fingerprint);
    if (!fix) return finding;
    if (fix.kind === "failingTest" && fix.proof.state !== "not-run") limits.proofs += 1;
    // A proof test that passed on the published SDK is a measured false positive: the finding is hidden (4.1).
    if (fix.kind === "failingTest" && fix.proof.state === "passed-unexpectedly") {
      limits.passedUnexpectedly += 1;
      return { ...hide(finding, "contradicted-by-execution"), fix };
    }
    return { ...finding, fix };
  });

  const checks = evaluateChecks({ inventory: inputs.inventory, findings, notJudged: core.notJudged, ledger, facts: inputs.facts.facts, probes: core.probes });
  return buildReportModel(
    {
      tool: { name: "lockstep", version: runtime.version, judgeVersion: core.judgeVersion, scoreAlgorithm: SCORE_ALGORITHM },
      generatedAt: runtime.now().toISOString(),
      facts: inputs.factsReport,
      references: core.references.map(reported),
      findings,
      notJudged: core.notJudged,
      // A proof that passed hides its finding, so its absence is no longer stated either.
      matrix: { columns: core.matrix.columns, rows: confirmAbsences(core.matrix.rows, findings) },
      checks,
      score: score(checks, SCORE_ALGORITHM),
      ledger: core.ledger,
      method: buildMethod(options.probes ?? PROBES, probesRan(core), ledger),
      limits,
    },
    { corrections: inputs.corrections ?? [] },
  );
}
