// Build one SdkModel from the facts every producer read (dialect packs, tables, delegation, the
// evaluator, the old extractors): merge facts that are one request, drop unread sites a stronger
// producer resolved, group facts and unread sites into regions, and count the sites the judgment
// weighs (graph share). Section 4.2 of the design fixes regions; section 4.1 fixes graph share.
import { dirname } from "node:path";
import { matchTemplate, staticSegments } from "../match/template.js";
import { answerKeyRecall } from "./answer-key.js";
import { unaccounted, witnessFor, type LiteralIndex } from "./claims/witness.js";
import type { SourceFile } from "./files.js";
import type { AnswerKey } from "./inputs.js";
import { compareProvenance, hasNameGuess, weakestProvenance, type EntryPlan, type Provenance, type MethodNode, type RegionCoverage, type RequestFact, type SdkModel, type SkippedFile, type SourceRef, type UnreadSite, type ViaStep } from "./model.js";
import type { MethodReach } from "./graph/client-graph.js";
import { referenceBasePaths, referenceOperations, referenceTable, type ReferenceModel } from "./reference.js";

export interface ProducerOutput {
  producer: SdkModel["producers"][number];
  requests: RequestFact[];
  unread: UnreadSite[];
  methods?: MethodNode[];
  entry?: EntryPlan;
  /** ClientGraph.reach: per method with no request of this producer's, the impl names it reaches. Not part of the model. */
  reach?: ReadonlyMap<string, MethodReach>;
}

const VERSION_SEGMENT = /^(v\d+(?:\.\d+)?|\d{4}-\d{2}-\d{2})$/i;

/**
 * The resource a path belongs to: the first static segment after a base path and a version segment
 * (v1, v2, 2023-10-16), lower case; "" when the path starts with a hole.
 */
export function resourceOf(pathTemplate: string, basePaths: readonly string[] = []): string {
  const parts = pathTemplate.split(/[?#]/, 1)[0]!.split("/").filter(Boolean);
  let rest = parts;
  for (const base of [...basePaths].map((path) => path.split("/").filter(Boolean)).sort((a, b) => b.length - a.length)) {
    if (base.length && base.length <= rest.length && base.every((segment, index) => segment.toLowerCase() === rest[index]!.toLowerCase())) {
      rest = rest.slice(base.length);
      break;
    }
  }
  if (rest.length > 1 && VERSION_SEGMENT.test(rest[0]!)) rest = rest.slice(1);
  const first = rest[0];
  if (first === undefined || /^\{[^}]*\}$/.test(first) || first.startsWith(":")) return "";
  return staticSegments(`/${first}`)[0] ?? "";
}

/** A fact's or a known prefix's region: its resource, else "file:<rel>" of the site. */
export function regionOf(path: string, site: SourceRef, basePaths: readonly string[] = []): string {
  return resourceOf(path, basePaths) || `file:${site.file}`;
}

function strength(fact: RequestFact): Provenance {
  return weakestProvenance([fact.provenance.verb, fact.provenance.path]);
}

function unionVia(a: readonly ViaStep[], b: readonly ViaStep[]): ViaStep[] {
  const seen = new Set<string>();
  const out: ViaStep[] = [];
  for (const step of [...a, ...b]) {
    const key = `${step.at.file}:${step.at.line}:${step.rule}:${step.symbol ?? ""}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(step);
  }
  return out;
}

interface Placed {
  fact: RequestFact;
  producer: ProducerOutput["producer"];
  /** False only when every fact merged into it is one the client graph reaches from no public method. */
  counted: boolean;
}

/**
 * Merge rule: facts with the same (shape, impl), or the same site and shape, from two producers are one
 * request; the one with the stronger provenance is kept and the via chains are unioned. Facts of one
 * producer at different sites stay apart. A name-guess fact never merges into a read one.
 */
function mergeFacts(outputs: readonly ProducerOutput[], basePaths: readonly string[], unreached: ReadonlySet<string>): Placed[] {
  const placed: Placed[] = [];
  const byImpl = new Map<string, number>();
  const bySite = new Map<string, number>();
  for (const output of outputs) {
    for (const raw of output.requests) {
      const fact: RequestFact = { ...raw, region: regionOf(raw.pathTemplate, raw.site, basePaths) };
      const counted = !(output.producer === "evaluator" && unreached.has(raw.id));
      const implKey = `${fact.shape}|${fact.impl}`;
      const siteKey = `${fact.shape}|${fact.site.file}:${fact.site.line}`;
      const at = byImpl.get(implKey) ?? bySite.get(siteKey);
      const existing = at === undefined ? undefined : placed[at];
      if (existing && at !== undefined && existing.producer !== output.producer && !hasNameGuess(fact) && !hasNameGuess(existing.fact)) {
        const stronger = compareProvenance(strength(fact), strength(existing.fact)) < 0 ? fact : existing.fact;
        placed[at] = {
          fact: { ...stronger, via: unionVia(stronger.via, stronger === fact ? existing.fact.via : fact.via) },
          producer: stronger === fact ? output.producer : existing.producer,
          counted: existing.counted || counted,
        };
        continue;
      }
      if (!byImpl.has(implKey)) byImpl.set(implKey, placed.length);
      if (!bySite.has(siteKey)) bySite.set(siteKey, placed.length);
      placed.push({ fact, producer: output.producer, counted });
    }
  }
  return placed;
}

/**
 * Unread sites, minus those another producer resolved: same file and line, or the same function and no other
 * site of it. A function is its impl, unique in the output, or its impl in its own file: generated code
 * repeats a name in every file (Speakeasy's `$do`), so the name alone never resolves one of those. A fact's
 * function lives where its outermost via step is.
 */
/** Lines after a read call's first line that still hold its arguments (a multi-line record literal). */
const READ_CALL_SPAN = 12;

function keptUnread(outputs: readonly ProducerOutput[], basePaths: readonly string[]): UnreadSite[] {
  const out: UnreadSite[] = [];
  const count = (map: Map<string, number>, key: string): void => {
    map.set(key, (map.get(key) ?? 0) + 1);
  };
  for (const output of outputs) {
    const resolvedLines = new Set<string>();
    const resolvedImpls = new Set<string>();
    const resolvedFileImpls = new Set<string>();
    // Lines of calls another producer read through (its via steps), by file.
    const readCalls = new Map<string, number[]>();
    for (const other of outputs) {
      if (other === output) continue;
      for (const fact of other.requests) {
        if (hasNameGuess(fact)) continue;
        resolvedLines.add(`${fact.site.file}:${fact.site.line}`);
        resolvedImpls.add(fact.impl);
        resolvedFileImpls.add(`${fact.via[0]?.at.file ?? fact.site.file}|${fact.impl}`);
        for (const step of fact.via) {
          const lines = readCalls.get(step.at.file) ?? [];
          lines.push(step.at.line);
          readCalls.set(step.at.file, lines);
        }
      }
    }
    // A table rule's dynamic-path record a few lines into a call another producer read through is that call's
    // own argument, the same request (Fern Go `c.caller.Call(ctx, &core.CallParams{URL: endpointURL, ...})`).
    const insideReadCall = (site: UnreadSite): boolean =>
      output.producer === "table" && site.reason === "dynamic-path" && (readCalls.get(site.site.file) ?? []).some((line) => site.site.line >= line && site.site.line - line <= READ_CALL_SPAN);
    const perImpl = new Map<string, number>();
    const perFileImpl = new Map<string, number>();
    for (const site of output.unread) {
      count(perImpl, site.impl);
      count(perFileImpl, `${site.site.file}|${site.impl}`);
    }
    for (const site of output.unread) {
      if (resolvedLines.has(`${site.site.file}:${site.site.line}`)) continue;
      if (insideReadCall(site)) continue;
      if (resolvedImpls.has(site.impl) && perImpl.get(site.impl) === 1) continue;
      const own = `${site.site.file}|${site.impl}`;
      if (resolvedFileImpls.has(own) && perFileImpl.get(own) === 1) continue;
      out.push({ ...site, region: site.pathPrefix ? regionOf(site.pathPrefix, site.site, basePaths) : `file:${site.site.file}` });
    }
  }
  return out;
}

function regionsOf(judged: readonly RequestFact[], unread: readonly UnreadSite[], skipped: readonly SkippedFile[]): RegionCoverage[] {
  const regions = new Map<string, RegionCoverage>();
  const region = (name: string): RegionCoverage => {
    let entry = regions.get(name);
    if (!entry) {
      entry = { region: name, facts: 0, unread: 0, unknownPathUnread: 0, closed: true };
      regions.set(name, entry);
    }
    return entry;
  };
  const folders = new Map<string, Set<string>>();
  for (const fact of judged) {
    region(fact.region).facts += 1;
    const folder = dirname(fact.site.file);
    const set = folders.get(folder) ?? new Set<string>();
    set.add(fact.region);
    folders.set(folder, set);
  }
  for (const site of unread) {
    const entry = region(site.region);
    entry.unread += 1;
    if (!site.pathPrefix) entry.unknownPathUnread += 1;
  }
  const opened = new Set<string>();
  for (const file of skipped) {
    region(`file:${file.file}`);
    opened.add(`file:${file.file}`);
    for (const name of folders.get(dirname(file.file)) ?? []) opened.add(name);
  }
  for (const entry of regions.values()) entry.closed = entry.unread === 0 && !opened.has(entry.region);
  return [...regions.values()].sort((a, b) => a.region.localeCompare(b.region));
}

/**
 * Sites with a witness and no reading. With a reference: reference operations no fact matches whose
 * static segments a literal names, a literal no fact or unread site accounts for. Without one: path-like
 * literals no fact or unread site accounts for.
 */
function witnessedUnreadOf(judged: readonly RequestFact[], unread: readonly UnreadSite[], witness: LiteralIndex, reference: ReferenceModel | undefined): number {
  if (!reference) return unaccounted(witness.pathLike(), judged, unread).length;
  const table = referenceTable(reference);
  const bases = referenceBasePaths(reference);
  const matched = new Set<string>();
  for (const fact of judged) {
    for (const match of matchTemplate(table, fact.verb, fact.pathTemplate, { basePaths: bases })) {
      if (match.kind !== "exact" && match.kind !== "hole-literal") break;
      matched.add(match.value.key);
    }
  }
  let count = 0;
  for (const operation of referenceOperations(reference)) {
    if (matched.has(operation.key)) continue;
    if (unaccounted(witnessFor(witness, operation.path, bases), judged, unread).length > 0) count += 1;
  }
  return count;
}

export interface AssembleContext {
  files: SourceFile[];
  skipped: SkippedFile[];
  witness: LiteralIndex;
  answerKeys: AnswerKey[];
  reference?: ReferenceModel;
  otherLanguages: Record<string, number>;
  ms: number;
  /**
   * Ids of evaluator facts in a program whose client graph exists that no public method reaches (design
   * 4.1: after the client graph exists, sites.graph counts only facts a public method reaches). Such a fact
   * stays in requests and counts nowhere in the graph share, unless another producer read the same request.
   */
  unreached?: ReadonlySet<string>;
}

/**
 * A method the evaluator linked to no request, linked to the facts another producer read in a function the
 * method reaches through the call graph (Fern's public `retrieve` calls the private `__retrieve` a pack read).
 * Its route keeps the fact's own binding when the fact has one; otherwise its holes are unknown.
 */
function linkReached(method: MethodNode, reach: MethodReach, judged: readonly RequestFact[]): MethodNode {
  const inside = (fact: RequestFact): boolean => fact.site.file === reach.file && fact.site.line >= reach.from && fact.site.line <= reach.to;
  const facts = judged.filter((fact) => reach.impls.has(`${fact.site.file}#${fact.impl}`) || inside(fact));
  if (facts.length === 0) return method;
  return {
    ...method,
    requests: facts.map((fact) => fact.id),
    routes: facts.map((fact) => ({
      request: fact.id,
      site: fact.site,
      shape: fact.shape,
      path: fact.pathTemplate,
      holes: fact.binding?.holes ?? fact.segments.filter((segment) => "hole" in segment).map(() => undefined),
      ...(fact.binding?.query ? { query: fact.binding.query } : {}),
      via: fact.impl !== method.impl ? [fact.impl.split(".").pop() ?? fact.impl] : [],
    })),
  };
}

/** The model of one source from the outputs of its producers, before the judgment. */
export function assemble(
  identity: Pick<SdkModel, "source" | "label" | "kind" | "package" | "commit" | "languages" | "generator">,
  outputs: readonly ProducerOutput[],
  context: AssembleContext,
): SdkModel {
  const bases = context.reference ? referenceBasePaths(context.reference) : [];
  const placed = mergeFacts(outputs, bases, context.unreached ?? new Set());
  const requests = placed.map((entry) => entry.fact);
  const unread = keptUnread(outputs, bases);
  const judged = requests.filter((fact) => !hasNameGuess(fact));
  const witnessedUnread = witnessedUnreadOf(judged, unread, context.witness, context.reference);
  // The graph share weighs the read requests a user of the SDK can reach: a fact only code outside the client
  // graph sends (an example, a script, a helper no public method calls) is neither read nor unread surface.
  const graph = placed.filter((entry) => entry.counted && !hasNameGuess(entry.fact)).length;
  const packageSites = graph + unread.length + witnessedUnread;
  const keys = context.answerKeys.map((key) => answerKeyRecall(judged, key, bases));
  // A key with rows is preferred over a count-only one: only a key with rows can judge the source.
  const best = keys.reduce<(typeof keys)[number] | undefined>((top, key) => (!top || (top.countOnly && !key.countOnly) || (Boolean(key.countOnly) === Boolean(top.countOnly) && key.recall > top.recall) ? key : top), undefined);
  const producers: SdkModel["producers"] = [];
  for (const output of outputs) if (!producers.includes(output.producer)) producers.push(output.producer);
  const methods: MethodNode[] = [];
  // Only a fact no method of the evaluator reaches is linked through reach: a helper (call(verb, id)) holds the sink of its callers' requests.
  const owned = new Set(outputs.flatMap((output) => (output.methods ?? []).flatMap((method) => method.requests)));
  const free = judged.filter((fact) => !owned.has(fact.id));
  for (const output of outputs) for (const method of output.methods ?? []) methods.push(output.reach?.has(method.callPath) && free.length > 0 ? linkReached(method, output.reach.get(method.callPath)!, free) : method);
  const entry = outputs.find((output) => output.entry)?.entry;
  return {
    schema: "lockstep.sdk-model/v1",
    source: identity.source,
    label: identity.label,
    kind: identity.kind,
    ...(identity.package ? { package: identity.package } : {}),
    ...(identity.commit ? { commit: identity.commit } : {}),
    languages: [...identity.languages],
    ...(identity.generator ? { generator: identity.generator } : {}),
    ...(entry ? { entry } : {}),
    requests,
    methods,
    unread,
    skipped: [...context.skipped],
    regions: regionsOf(judged, unread, context.skipped),
    graphShare: packageSites === 0 ? 0 : Number((graph / packageSites).toFixed(4)),
    sites: { graph, package: packageSites, witnessedUnread },
    ...(best ? { answerKey: best, answerKeyRecall: best.recall } : {}),
    producers,
    stats: { files: context.files.length, bytes: context.files.reduce((sum, file) => sum + file.bytes, 0), ms: context.ms },
    notes: [],
  };
}
