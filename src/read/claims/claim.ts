// Claims: what one source does about each operation of a reference. A request fact that matches a
// reference operation exactly (or with a hole standing for a literal) sends it; one that matches
// with another verb or a nearby path differs from it; one that matches nothing is undocumented, but
// only when the reference covers enough of what the sources send. A reference operation no fact
// sends is absent only with a proof (absence.ts); without one it is "not confirmed absent", never
// drift. A fact with a name-guessed field never produces a claim. Section 4.4 of the design.
import type { OperationKey } from "../../match/key.js";
import { asVerb, paramKey, type HttpVerb } from "../../match/route.js";
import { matchTemplate, type TemplateMatch, type TemplateMatchOptions } from "../../match/template.js";
import type { ReadResult } from "../index.js";
import type { AnswerKey } from "../inputs.js";
import { isJudged, judgedRequests, type AbstainReason, type RequestFact, type SdkModel } from "../model.js";
import { referenceBasePaths, referenceOperations, referenceTable, type ReferenceModel, type RefOperation } from "../reference.js";
import { proveAbsence, type AbsenceProof } from "./absence.js";

export type RequestClaim =
  | { kind: "sends"; surface: string; operationKey: OperationKey; facts: RequestFact[]; match: "exact" | "hole-literal" }
  | { kind: "absent"; surface: string; operationKey: OperationKey; proof: AbsenceProof }
  | { kind: "verbDiffers"; surface: string; operationKey: OperationKey; fact: RequestFact; referenceVerbs: HttpVerb[] }
  | { kind: "pathDiffers"; surface: string; operationKey: OperationKey; fact: RequestFact; differs: "prefix" | "one-segment" }
  | { kind: "paramDiffers"; surface: string; operationKey: OperationKey; facts: RequestFact[]; where: "query" | "body"; missing: string[]; extra: string[] }
  | { kind: "undocumented"; surface: string; fact: RequestFact };

export interface UnprovenAbsence {
  surface: string;
  operationKey: OperationKey;
  proof: AbsenceProof;
}

export interface ClaimSet {
  surface: string;
  judged: boolean;
  abstain?: AbstainReason;
  claims: RequestClaim[];
  /** "not confirmed absent"; never drift. */
  unproven: UnprovenAbsence[];
  /** Reference operations skipped on purpose, with the reason ("deprecated in the reference"). */
  skipped: Array<{ operationKey: OperationKey; reason: string }>;
}

export interface ClaimOptions {
  verbSynonyms?: TemplateMatchOptions["verbSynonyms"];
  includeDeprecated?: boolean;
  /** Share of the reference a docs-derived or consensus reference must cover before `undocumented` is allowed. Default 0.8. */
  referenceCoverageMin?: number;
  /** Sibling models of the same API: their judged facts count toward the coverage rule with this one's. */
  siblings?: readonly SdkModel[];
  /** The rows of the answer keys this source ships, for the manifest part of an absence proof. */
  answerKeys?: readonly AnswerKey[];
}

export const REFERENCE_COVERAGE_MIN = 0.8;

/**
 * The coverage rule of section 4.4: a spec always covers; a docs-derived or consensus reference covers
 * when its operations are at least `min` times the distinct request shapes the judged sources send.
 * Below that, a route the reference lacks says more about the reference than about the source.
 */
export function referenceCovers(reference: ReferenceModel, models: readonly SdkModel[], min = REFERENCE_COVERAGE_MIN): boolean {
  if (reference.kind === "spec") return true;
  const shapes = new Set<string>();
  for (const model of models) if (isJudged(model)) for (const fact of judgedRequests(model)) shapes.add(fact.shape);
  return reference.operations.length >= min * shapes.size;
}

function sending(match: TemplateMatch<RefOperation> | undefined): match is Extract<TemplateMatch<RefOperation>, { kind: "exact" | "hole-literal" }> {
  return match?.kind === "exact" || match?.kind === "hole-literal";
}

function bySite(a: RequestFact, b: RequestFact): number {
  return a.site.file.localeCompare(b.site.file) || a.site.line - b.site.line;
}

interface Placed {
  fact: RequestFact;
  best: TemplateMatch<RefOperation> | undefined;
}

/** Names sent by the facts and declared by the reference, compared by paramKey. */
function compareNames(sent: readonly string[], declared: readonly string[]): { missing: string[]; extra: string[] } {
  const declaredKeys = new Set(declared.map(paramKey));
  const sentKeys = new Set(sent.map(paramKey));
  return {
    missing: [...new Set(declared.filter((name) => !sentKeys.has(paramKey(name))))].sort(),
    extra: [...new Set(sent.filter((name) => !declaredKeys.has(paramKey(name))))].sort(),
  };
}

/** Params read as written at the call (or from the generator's own manifest), with nothing spread in. */
function paramsKnown(fact: RequestFact): boolean {
  return !fact.paramsOpen && (fact.provenance.params === "literal" || fact.provenance.params === "manifest");
}

export function claimsFor(read: ReadResult, reference: ReferenceModel, options: ClaimOptions = {}): ClaimSet {
  const model = read.model;
  const surface = model.label;
  if (model.abstain) return { surface, judged: false, abstain: model.abstain, claims: [], unproven: [], skipped: [] };

  const table = referenceTable(reference);
  const basePaths = referenceBasePaths(reference);
  const operations = referenceOperations(reference);
  const matchOptions: TemplateMatchOptions = { basePaths, ...(options.verbSynonyms ? { verbSynonyms: options.verbSynonyms } : {}) };
  const facts = judgedRequests(model).sort(bySite);
  const placed: Placed[] = facts.map((fact) => ({ fact, best: matchTemplate(table, fact.verb, fact.pathTemplate, matchOptions)[0] }));
  const covers = referenceCovers(reference, [model, ...(options.siblings ?? [])], options.referenceCoverageMin);

  // 1. Facts that send a reference operation.
  const sent = new Map<OperationKey, { operation: RefOperation; facts: RequestFact[]; match: "exact" | "hole-literal" }>();
  for (const { fact, best } of placed) {
    if (!sending(best)) continue;
    const entry = sent.get(best.value.key) ?? { operation: best.value, facts: [], match: best.kind };
    entry.facts.push(fact);
    if (best.kind === "exact") entry.match = "exact";
    sent.set(best.value.key, entry);
  }
  const sentTemplates = new Set([...sent.values()].map((entry) => entry.operation.path));

  // 2. Facts that differ from one, and facts the reference does not have.
  const claims: RequestClaim[] = [];
  /** Reference operations a differing fact speaks for: they are sent, differently, so never absent. */
  const spokenFor = new Set<OperationKey>();
  const seen = new Set<string>();
  const once = (key: string): boolean => {
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  };
  const undocumented = (fact: RequestFact): void => {
    if (!covers || fact.prefixUnknown) return;
    if (once(`undocumented|${fact.shape}`)) claims.push({ kind: "undocumented", surface, fact });
  };
  for (const { fact, best: loose } of placed) {
    if (sending(loose)) continue;
    // A drift pairs a fact with one reference operation, so its segments must line up: a hole only against a
    // hole, a literal only against the same literal (one may differ for a near path). Matching a hole for a
    // literal is fine for "sends" but pairs unrelated operations here: POST /v1/voices/collections/{}/voice/{}
    // is not a verb drift of GET /v1/voices/{voice_id}/samples/{sample_id}/audio.
    const best = loose?.kind === "wrong-verb" || loose?.kind === "near" ? matchTemplate(table, fact.verb, fact.pathTemplate, { ...matchOptions, holeForLiteral: false })[0] : loose;
    if (best?.kind === "wrong-verb") {
      const verbs = best.allowed.map((verb) => asVerb(verb)).filter((verb): verb is HttpVerb => verb !== undefined);
      // The same method sends the reference verb on another branch: alternatives, not a disagreement.
      const sameImpl = placed.some((other) => other.fact !== fact && other.fact.impl === fact.impl && sending(other.best) && other.best.value.path === best.template);
      if (sameImpl) continue;
      // Some other method already sends the reference verb there: this verb is an extra route, not drift.
      if (sentTemplates.has(best.template)) {
        undocumented(fact);
        continue;
      }
      for (const operation of operations) if (operation.path === best.template) spokenFor.add(operation.key);
      if (once(`verb|${fact.shape}|${best.value.key}`)) claims.push({ kind: "verbDiffers", surface, operationKey: best.value.key, fact, referenceVerbs: verbs });
      continue;
    }
    if (best?.kind === "near") {
      if (sent.has(best.value.key)) {
        undocumented(fact);
        continue;
      }
      spokenFor.add(best.value.key);
      if (once(`path|${fact.shape}|${best.value.key}`)) claims.push({ kind: "pathDiffers", surface, operationKey: best.value.key, fact, differs: best.differs });
      continue;
    }
    undocumented(fact);
  }

  // 3. Reference operations: sent, skipped, absent with a proof, or not confirmed absent.
  const unproven: UnprovenAbsence[] = [];
  const skipped: ClaimSet["skipped"] = [];
  const sendsClaims: RequestClaim[] = [];
  const absences: RequestClaim[] = [];
  const done = new Set<OperationKey>();
  for (const operation of operations) {
    if (done.has(operation.key)) continue;
    done.add(operation.key);
    const entry = sent.get(operation.key);
    if (entry) {
      sendsClaims.push({ kind: "sends", surface, operationKey: operation.key, facts: entry.facts, match: entry.match });
      continue;
    }
    if (spokenFor.has(operation.key)) continue;
    if (operation.deprecated && !options.includeDeprecated) {
      skipped.push({ operationKey: operation.key, reason: "deprecated in the reference" });
      continue;
    }
    const proof = proveAbsence(read, { method: operation.method, path: operation.path }, { basePaths, others: operations, ...(options.answerKeys ? { answerKeys: options.answerKeys } : {}) });
    if (proof.proven) absences.push({ kind: "absent", surface, operationKey: operation.key, proof });
    else unproven.push({ surface, operationKey: operation.key, proof });
  }

  // 4. Parameter names, only against a spec (a docs sample shows the parameters of one example, not the
  //    operation's set) and only when every fact's lists were read as written with nothing spread in. A
  //    claim needs a name the source sends that the reference does not declare; reference names the
  //    source never sends are listed with it, and alone they are not drift (most are optional).
  const params: RequestClaim[] = [];
  if (reference.kind === "spec") {
    for (const entry of sent.values()) {
      if (!entry.facts.every(paramsKnown)) continue;
      for (const where of ["query", "body"] as const) {
        const declared = where === "query" ? entry.operation.queryParams : entry.operation.bodyFields;
        if (declared === undefined || (where === "body" && declared.length === 0)) continue;
        const names = compareNames(entry.facts.flatMap((fact) => fact[where]), declared);
        if (names.extra.length === 0) continue;
        params.push({ kind: "paramDiffers", surface, operationKey: entry.operation.key, facts: entry.facts, where, missing: names.missing, extra: names.extra });
      }
    }
  }

  return { surface, judged: true, claims: [...sendsClaims, ...absences, ...claims, ...params], unproven, skipped };
}
