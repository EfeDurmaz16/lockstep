// What each API family is judged against (design PR 10 sections 3.4 and 4.2): a spec typed by the user or found in
// the org, a spec an SDK embeds, the docs, or the agreement of the family's judged SDKs. PR 4 builds every reference
// shape and PR 9's chooseReference (src/triangulate/consensus.ts) picks among spec, docs and consensus; this file
// adds where the reference came from, its coverage, its deprecations, the omission markers and the operation lines.
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { openApi } from "../../graph/lower.js";
import { operationKey, parseOperationKey, type OperationKey } from "../../match/key.js";
import { matchTemplate } from "../../match/template.js";
import type { ReadResult } from "../../read/index.js";
import type { AnswerKey } from "../../read/inputs.js";
import { isJudged, judgedRequests, type SdkModel } from "../../read/model.js";
import { referenceBasePaths, referenceOperations, referenceTable, type ReferenceModel } from "../../read/reference.js";
import { specView, type SpecView } from "../../read/spec-view.js";
import type { RuntimeContext } from "../../runtime/index.js";
import { specLines } from "../../source/lines.js";
import { pointerOf, pointerTokens } from "../../source/pointers.js";
import { chooseReference as choosePr9 } from "../../triangulate/consensus.js";
import { cloneUrl } from "../repo-view.js";
import type { ApiFamily, SpecRef } from "../types.js";
import { specMarkers, type SpecMarkers } from "./omission.js";
import type { DocsReference } from "./sources/docs.js";
import type { JudgedOptions } from "./types.js";

export interface FamilyReference {
  family: string;
  /** PR 4: spec | docs-derived | sdk-consensus. */
  model: ReferenceModel;
  /** Where it came from, for the header and the method page. */
  from: { kind: "user-spec" | "org-spec" | "embedded-spec" | "user-docs" | "org-docs" | "consensus"; link: string; sha?: string };
  operations: number;
  /** For docs and consensus: the share of the family's widest judged SDK the reference covers. 1 for a spec. */
  coverage: number;
  /** Operations the reference marks deprecated, by key. */
  deprecated: ReadonlySet<string>;
  /** Raw markers per operation for the omission prior. Only for a spec reference. */
  markers?: ReadonlyMap<string, SpecMarkers>;
  /**
   * Where each reference operation is written, by key, for the evidence check (4.5): a spec operation's line through
   * OperationNode.pointer and specLines; a docs operation's page and line. PR 4's spec rows carry line 0, so the
   * reference side of a finding takes its line from here. Absent for a consensus reference (its rows name SDK lines).
   */
  lines?: ReadonlyMap<string, { file: string; line: number }>;
  /**
   * The file on disk each spec file named in `lines` is read from, by the name shown: the path as typed, a link at a
   * pinned sha, or a path inside an SDK folder for an embedded spec. The evidence check opens the line here, never in
   * the folder the run was started from. In memory only; never written to a report.
   */
  paths?: ReadonlyMap<string, string>;
}

export interface ReferenceChoice {
  reference?: FamilyReference;
  tried: Array<{ kind: FamilyReference["from"]["kind"]; why: string }>;
}

/** A spec reference under this share of the widest judged SDK's requests is a stub, as in an empty swagger repository (4.2). */
export const STUB_SPEC_SHARE = 0.3;

/* ------------------------------------------------------------------------------------------------ keys */

/**
 * The key `reference` gives an operation another reference names (a docs page's "GET /v1/orders/{order_id}"), by
 * PR 1's template match: exact or a hole standing for a literal. undefined when the reference has no such operation.
 */
export function referenceKeyOf(reference: ReferenceModel, key: string): string | undefined {
  let known = REFERENCE_KEYS.get(reference);
  if (!known) REFERENCE_KEYS.set(reference, (known = new Map()));
  if (known.has(key)) return known.get(key);
  const parsed = parseOperationKey(key);
  const best = parsed ? matchTemplate(referenceTable(reference), parsed.method, parsed.path, { basePaths: referenceBasePaths(reference) })[0] : undefined;
  const mapped = best && (best.kind === "exact" || best.kind === "hole-literal") ? best.value.key : undefined;
  known.set(key, mapped);
  return mapped;
}

/** referenceKeyOf's answers per reference: the matrix and the evidence ask it the same keys once per SDK. */
const REFERENCE_KEYS = new WeakMap<ReferenceModel, Map<string, string | undefined>>();

/** operationKey, or undefined for a path it refuses (empty, or with a space): such a request has no key. */
export function safeKey(verb: string, path: string): OperationKey | undefined {
  try {
    return operationKey(verb, path);
  } catch {
    return undefined;
  }
}

/**
 * Answers referenceKeyOf would give, learned from a match already made: PR 4's claimsFor runs the same template match
 * (this reference's table and base paths, no verb synonyms) on every judged request of a model, so a request in one
 * of its sends claims maps to that claim's operation and every other judged request maps to none. The matrix then
 * matches no request a second time. An answer already known is kept.
 */
export function rememberReferenceKeys(reference: ReferenceModel, answers: Iterable<readonly [string, string | undefined]>): void {
  let known = REFERENCE_KEYS.get(reference);
  if (!known) REFERENCE_KEYS.set(reference, (known = new Map()));
  for (const [key, mapped] of answers) if (!known.has(key)) known.set(key, mapped);
}

/** Distinct request shapes a model sends, judged facts only. */
function shapesOf(model: SdkModel): Map<string, { verb: string; path: string }> {
  const out = new Map<string, { verb: string; path: string }>();
  for (const fact of judgedRequests(model)) if (!out.has(fact.shape)) out.set(fact.shape, { verb: fact.verb, path: fact.pathTemplate });
  return out;
}

/** The judged model that sends the most distinct requests (the first by label on a tie). */
function widestOf(models: readonly SdkModel[]): SdkModel | undefined {
  let best: { model: SdkModel; size: number } | undefined;
  for (const model of [...models].filter(isJudged).sort((a, b) => (a.label < b.label ? -1 : a.label > b.label ? 1 : 0))) {
    const size = shapesOf(model).size;
    if (!best || size > best.size) best = { model, size };
  }
  return best?.model;
}

/** Share of the widest judged SDK's distinct requests the reference holds (exact or hole-literal), to three decimals. */
export function coverageOf(reference: ReferenceModel, models: readonly SdkModel[]): number {
  const widest = widestOf(models);
  if (!widest) return 0;
  const shapes = [...shapesOf(widest).values()];
  if (!shapes.length) return 0;
  const held = shapes.filter((shape) => {
    // referenceKeyOf matches the key's own verb and path; its answer stands for the shape's only when the key spells them unchanged.
    const key = safeKey(shape.verb, shape.path);
    if (key === `${shape.verb} ${shape.path}`) return referenceKeyOf(reference, key) !== undefined;
    const best = matchTemplate(referenceTable(reference), shape.verb, shape.path, { basePaths: referenceBasePaths(reference) })[0];
    return best?.kind === "exact" || best?.kind === "hole-literal";
  }).length;
  return Math.round((held / shapes.length) * 1000) / 1000;
}

/**
 * A docs or consensus reference whose coverage is counted when it is first read (the report), not when it is chosen:
 * by then claimSetFor has matched every judged request against it (rememberReferenceKeys), so coverageOf matches
 * nothing a second time. The count is the same whenever it is made.
 */
function withCoverage(reference: Omit<FamilyReference, "coverage">, models: readonly SdkModel[]): FamilyReference {
  let coverage: number | undefined;
  return Object.defineProperty(reference, "coverage", { enumerable: true, get: () => (coverage ??= coverageOf(reference.model, models)) }) as FamilyReference;
}

/* ------------------------------------------------------------------------------------------------ spec */

export interface LoadedSpec {
  view: SpecView;
  lines: Map<string, { file: string; line: number }>;
  /** The file on disk behind each file name in `lines`. */
  paths: Map<string, string>;
  markers: Map<string, SpecMarkers>;
  /** Operations with deprecated: true. */
  deprecated: Set<string>;
}

/** A spec file on disk and the name it is shown under (the path as typed, or a link at a pinned sha). */
export interface SpecInput {
  path: string;
  label: string;
}

function localPath(uri: string): string {
  return uri.startsWith("file:") ? fileURLToPath(uri) : uri;
}

/**
 * Loads spec files into PR 4's spec view and reads, per operation, the line its path item is written on (the line that
 * holds the route, for the evidence check) and the raw markers of the omission prior. The first file that declares an
 * operation wins, as in specView. Throws when a file is not a spec PR 3 can lower.
 */
export function loadSpec(inputs: readonly SpecInput[]): LoadedSpec {
  const opened = inputs.map((input) => ({ input, ...openApi(resolve(input.path)) }));
  const view = specView(opened.map(({ graph, doc, input }) => ({ graph, doc, file: input.label })));
  const known = new Set(view.operations.map((operation) => operation.key));
  const lines = new Map<string, { file: string; line: number }>();
  const paths = new Map<string, string>();
  const markers = new Map<string, SpecMarkers>();
  const texts = new Map<string, ReturnType<typeof specLines> | undefined>();
  const linesOf = (path: string): ReturnType<typeof specLines> | undefined => {
    if (!texts.has(path)) {
      try {
        texts.set(path, specLines(readFileSync(path, "utf8")));
      } catch {
        texts.set(path, undefined);
      }
    }
    return texts.get(path);
  };
  for (const { input, doc, graph } of opened) {
    const own = resolve(input.path);
    for (const operation of graph.operations.values()) {
      let key: OperationKey;
      try {
        key = operationKey(operation.route.method, operation.route.path);
      } catch {
        continue;
      }
      if (!known.has(key) || markers.has(key)) continue;
      const tokens = pointerTokens(operation.pointer) ?? [];
      const itemPointer = pointerOf(...tokens.slice(0, -1));
      markers.set(key, specMarkers(doc.get(operation.pointer), tokens.length > 1 ? doc.get(itemPointer) : undefined, operation.route.path, operation.grouping.tags));
      // The path item's key line holds the route ("  /v1/orders/{id}:"); the bundled pointer is read in the file it came from.
      const origin = doc.origin(itemPointer);
      // origin uris are relative to the entry file's folder ("harbor.yaml", "paths/orders.yaml").
      const file = origin ? resolve(dirname(own), localPath(origin.uri)) : own;
      const located = linesOf(file)?.locate(pointerTokens(origin?.pointer ?? itemPointer) ?? tokens.slice(0, -1));
      if (located && located.line > 0) {
        const shown = file === own ? input.label : file;
        lines.set(key, { file: shown, line: located.line });
        if (!paths.has(shown)) paths.set(shown, file);
      }
    }
  }
  const deprecated = new Set(view.operations.filter((operation) => operation.deprecated || markers.get(operation.key)?.deprecated).map((operation) => operation.key));
  return { view, lines, paths, markers, deprecated };
}

/** A typed spec: a local path as given, or a URL fetched once through the workspace. */
async function userSpecInputs(specs: readonly string[], runtime: RuntimeContext): Promise<SpecInput[]> {
  const out: SpecInput[] = [];
  for (const spec of specs) {
    if (/^https?:\/\//i.test(spec)) {
      const file = await runtime.workspace.download(spec, new URL(spec).host);
      out.push({ path: file.path, label: spec });
    } else out.push({ path: resolve(runtime.cwd, spec), label: spec });
  }
  return out;
}

/** An org spec PR 2 found: read from its repository at the pinned sha, or downloaded from its URL. */
async function orgSpecInput(ref: SpecRef, runtime: RuntimeContext): Promise<{ input: SpecInput; link: string; sha?: string }> {
  if (ref.repo && ref.path) {
    const checkout = await runtime.workspace.clone(cloneUrl(runtime, ref.repo), ref.repo.sha);
    const link = `https://github.com/${ref.repo.owner}/${ref.repo.name}/blob/${ref.repo.sha}/${ref.path}`;
    return { input: { path: join(checkout.dir, ref.path), label: link }, link, sha: ref.repo.sha };
  }
  if (ref.url) {
    const file = await runtime.workspace.download(ref.url, new URL(ref.url).host);
    return { input: { path: file.path, label: ref.url }, link: ref.url };
  }
  throw new Error("the spec reference names neither a repository path nor a URL");
}

/* ------------------------------------------------------------------------------------------------ choice */

interface SpecCandidate {
  loaded: LoadedSpec;
  from: FamilyReference["from"];
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** The read's folder and answer keys, when the pipeline kept them (sources/reader.ts SurfaceRead). */
function embeddedKeys(read: ReadResult): { root: string; keys: readonly AnswerKey[] } | undefined {
  const value = read as ReadResult & { root?: unknown; answerKeys?: unknown };
  return typeof value.root === "string" && Array.isArray(value.answerKeys) ? { root: value.root, keys: value.answerKeys as AnswerKey[] } : undefined;
}

/** Refuses a spec that names too few operations for what the SDKs send; the user's own spec is never refused. */
function stubWhy(loaded: LoadedSpec, models: readonly SdkModel[]): string | undefined {
  const widest = widestOf(models);
  const sent = widest ? shapesOf(widest).size : 0;
  if (!sent || loaded.view.operations.length >= STUB_SPEC_SHARE * sent) return undefined;
  return `the spec names ${loaded.view.operations.length} operations, under ${STUB_SPEC_SHARE * 100} percent of the ${sent} requests ${widest!.label} sends (a stub)`;
}

/** Specs opened ahead of chooseReference, by the absolute path of the file: the pipeline opens a read's embedded specs while other reads run. */
export type SpecLoads = Map<string, Promise<LoadedSpec>>;

/**
 * Opens the embedded specs of one finished read into `loads`, one turn of the event loop later each, so the main
 * thread does it while the reader's workers still read. A spec that fails to open rejects its promise; specCandidate
 * awaits it inside its own try and lists the error, as it would have when opening the file itself.
 */
export function preloadEmbeddedSpecs(read: ReadResult, loads: SpecLoads): void {
  if (!isJudged(read.model)) return;
  const kept = embeddedKeys(read);
  for (const key of kept?.keys ?? []) {
    if (key.kind !== "embedded-spec" || /^https?:\/\//i.test(key.source)) continue;
    const path = join(kept!.root, key.source);
    if (loads.has(path)) continue;
    const load = new Promise<void>((resolveTurn) => setImmediate(resolveTurn)).then(() => loadSpec([{ path, label: key.source }]));
    load.catch(() => undefined);
    loads.set(path, load);
  }
}

/** The user's --spec files, opened. The pipeline starts this while the reader's workers read, then passes the promise to chooseReference. */
export async function loadUserSpec(options: Pick<JudgedOptions, "spec">, runtime: RuntimeContext): Promise<LoadedSpec> {
  return loadSpec(await userSpecInputs(options.spec ?? [], runtime));
}

async function specCandidate(family: ApiFamily, inputs: { reads: ReadonlyMap<string, ReadResult>; options: JudgedOptions; runtime: RuntimeContext; userSpec?: Promise<LoadedSpec>; specLoads?: SpecLoads }, models: readonly SdkModel[], tried: ReferenceChoice["tried"]): Promise<SpecCandidate | undefined> {
  // 1. The user's spec.
  if (inputs.options.spec?.length) {
    try {
      const loaded = await (inputs.userSpec ?? loadUserSpec(inputs.options, inputs.runtime));
      return { loaded, from: { kind: "user-spec", link: inputs.options.spec.join(" ") } };
    } catch (error) {
      tried.push({ kind: "user-spec", why: `the spec could not be read: ${message(error)}` });
    }
  }
  // 2. A spec PR 2 found in the org, at its pinned sha.
  for (const ref of family.specs) {
    if (ref.operations === 0) continue;
    try {
      const { input, link, sha } = await orgSpecInput(ref, inputs.runtime);
      const loaded = loadSpec([input]);
      const why = stubWhy(loaded, models);
      if (why) {
        tried.push({ kind: "org-spec", why: `${link}: ${why}` });
        continue;
      }
      return { loaded, from: { kind: "org-spec", link, ...(sha ? { sha } : {}) } };
    } catch (error) {
      tried.push({ kind: "org-spec", why: `${ref.url ?? ref.path ?? "a spec"} could not be read: ${message(error)}` });
    }
  }
  // 3. A spec a judged surface ships as its answer key; the one with the most operations wins.
  let best: SpecCandidate | undefined;
  for (const [surface, read] of [...inputs.reads.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    if (!isJudged(read.model)) continue;
    const kept = embeddedKeys(read);
    for (const key of kept?.keys ?? []) {
      if (key.kind !== "embedded-spec" || /^https?:\/\//i.test(key.source)) continue;
      try {
        const path = join(kept!.root, key.source);
        const loaded = await (inputs.specLoads?.get(path) ?? Promise.resolve().then(() => loadSpec([{ path, label: key.source }])));
        const why = stubWhy(loaded, models);
        if (why) {
          tried.push({ kind: "embedded-spec", why: `${surface} ${key.source}: ${why}` });
          continue;
        }
        if (!best || loaded.view.operations.length > best.loaded.view.operations.length) best = { loaded, from: { kind: "embedded-spec", link: `${surface}/${key.source}` } };
      } catch (error) {
        tried.push({ kind: "embedded-spec", why: `${surface} ${key.source} could not be read: ${message(error)}` });
      }
    }
  }
  return best;
}

/** Docs deprecations as keys of `model`; docs operations `model` does not hold are dropped. */
function docsDeprecatedIn(model: ReferenceModel, docs: DocsReference | undefined): Set<string> {
  const out = new Set<string>();
  for (const key of docs?.deprecated.keys() ?? []) {
    const mapped = model.kind === "docs-derived" && referenceOperations(model).some((operation) => operation.key === key) ? key : referenceKeyOf(model, key);
    if (mapped) out.add(mapped);
  }
  return out;
}

function docsLines(model: ReferenceModel): Map<string, { file: string; line: number }> {
  const out = new Map<string, { file: string; line: number }>();
  for (const operation of referenceOperations(model)) if ("file" in operation.source && operation.source.line > 0 && !out.has(operation.key)) out.set(operation.key, { file: operation.source.file, line: operation.source.line });
  return out;
}

/**
 * The family's reference, in the order of design 4.2: the user's spec, an org spec, an embedded spec, then PR 9's
 * choice among that spec, the docs (at least 20 operations that cover what the SDKs send) and the judged SDKs'
 * consensus. A spec that cannot be read or is a stub is listed in `tried` and the next one is taken. Never throws.
 */
export async function chooseReference(
  family: ApiFamily,
  inputs: { reads: ReadonlyMap<string, ReadResult>; options: JudgedOptions; runtime: RuntimeContext; docs?: DocsReference; userSpec?: Promise<LoadedSpec>; specLoads?: SpecLoads },
): Promise<ReferenceChoice> {
  const tried: ReferenceChoice["tried"] = [];
  const models = [...inputs.reads.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([, read]) => read.model);
  const spec = await specCandidate(family, inputs, models, tried);
  const docsKind: FamilyReference["from"]["kind"] = inputs.options.docs ? "user-docs" : "org-docs";
  const choice = choosePr9({ ...(spec ? { spec: spec.loaded.view } : {}), ...(inputs.docs ? { docs: inputs.docs.model } : {}), models });
  const model = choice.reference;
  if (!model) {
    if (inputs.docs) tried.push({ kind: docsKind, why: choice.why });
    tried.push({ kind: "consensus", why: choice.why });
    return { tried };
  }
  const operations = referenceOperations(model).length;
  if (model.kind === "spec" && spec) {
    const deprecated = new Set([...spec.loaded.deprecated, ...docsDeprecatedIn(model, inputs.docs)]);
    return { reference: { family: family.id, model, from: spec.from, operations, coverage: 1, deprecated, markers: spec.loaded.markers, lines: spec.loaded.lines, paths: spec.loaded.paths }, tried };
  }
  if (inputs.docs) {
    if (model.kind === "docs-derived") {
      return { reference: withCoverage({ family: family.id, model, from: { kind: docsKind, link: inputs.docs.source }, operations, deprecated: docsDeprecatedIn(model, inputs.docs), lines: docsLines(model) }, models), tried };
    }
    tried.push({ kind: docsKind, why: choice.why });
  }
  const members = model.kind === "sdk-consensus" ? model.members : [];
  return { reference: withCoverage({ family: family.id, model, from: { kind: "consensus", link: members.join(", ") }, operations, deprecated: docsDeprecatedIn(model, inputs.docs) }, models), tried };
}
