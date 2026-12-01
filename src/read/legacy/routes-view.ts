// The SdkModel as the RouteExtraction `lockstep routes`, `fleet` and `recover` already consume.
// Call sites are the judged requests only (no name-guessed field); every unread site is listed;
// the confidence level and its sentence come from the judgment, never from a method ratio.
import { pathParams } from "../../match/route.js";
import { groupOperations } from "../../routes/finalize.js";
import type { CallSite, Confidence, RouteExtraction, UnparsedReason, UnparsedSite } from "../../routes/types.js";
import { judgedBasis } from "../judge.js";
import { judgedRequests, type RequestFact, type SdkModel, type UnreadReason } from "../model.js";
import { LEGACY_RULE, paramsEvidenceOf } from "./from-extraction.js";

const UNPARSED: Record<UnreadReason, UnparsedReason> = {
  "dynamic-path": "dynamic-path",
  "verb-unknown": "verb-unknown",
  "name-guess-only": "verb-unknown",
  "request-object": "request-object",
  "unresolved-callee": "dynamic-path",
  budget: "dynamic-path",
  "parse-error": "parse-error",
};

/** The site confidence a legacy fact carried, else high: every other producer's facts are read, not guessed. */
function siteConfidence(fact: RequestFact): Confidence {
  const legacy = fact.via.find((step) => step.rule.startsWith(`${LEGACY_RULE}:`));
  const level = legacy?.rule.slice(LEGACY_RULE.length + 1);
  return level === "medium" || level === "low" ? level : "high";
}

/**
 * The names of the query and body lists, by how they were read. A fact whose names an evaluator summary
 * carried down to the sink, with no params provenance of its own, read them through a helper.
 */
function paramsEvidence(fact: RequestFact): CallSite["paramsEvidence"] {
  const evidence = paramsEvidenceOf(fact.provenance.params);
  return evidence === "none" && fact.provenance.params === undefined && fact.query.length + fact.body.length > 0 && !fact.via[0]?.rule.startsWith(`${LEGACY_RULE}:`) ? "helper" : evidence;
}

/**
 * A call site is where the SDK method calls the request (CallSite.file, line and callee): the outermost
 * step of the fact's via chain, which sits in the public method, not the sink a shared transport holds
 * (lib/user.ts:20 `this.client.postForm(...)`, not the axios call in lib/client.ts every method reaches).
 * A fact read where it is sent has one step, the site itself.
 */
function callSiteOf(fact: RequestFact): CallSite {
  const sink = fact.via[fact.via.length - 1];
  const call = fact.via[0];
  const at = call?.at ?? fact.site;
  return {
    verb: fact.verb,
    verbFrom: fact.provenance.verb === "summary" ? "wrapper" : "literal",
    path: fact.pathTemplate,
    shape: fact.shape,
    pathParams: pathParams(fact.pathTemplate),
    query: [...fact.query],
    body: [...fact.body],
    paramsEvidence: paramsEvidence(fact),
    paramsOpen: fact.paramsOpen,
    ...(fact.encoding ? { encoding: fact.encoding } : {}),
    file: at.file,
    line: at.line,
    method: fact.impl,
    callee: call?.symbol ?? sink?.symbol ?? sink?.rule ?? "",
    confidence: siteConfidence(fact),
    language: fact.language,
  };
}

/**
 * callSites: judgedRequests(model) only. unparsed: model.unread (name-guess-only maps to "verb-unknown",
 * unresolved-callee and budget to "dynamic-path"). confidence.level: "high" when judged and (graphShare >= 0.95
 * or a key with rows read at 0.95 or more), "medium" when judged otherwise, "low" when not judged; confidence.basis: the
 * judgment basis or the abstain detail; methodRatio is never set. coverage: publicMethods and reached from
 * model.methods when the graph exists, else the old extractors' coverage (model.legacyView), else zeros; wrappers:
 * the old extractors' transport wrappers whenever they read a language.
 */
export function toRouteExtraction(model: SdkModel): RouteExtraction {
  const callSites = judgedRequests(model)
    .map(callSiteOf)
    .sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line);
  const unparsed: UnparsedSite[] = model.unread
    .map((site) => ({ file: site.site.file, line: site.site.line, callee: site.callee, method: site.impl, reason: UNPARSED[site.reason], snippet: site.snippet, language: site.language }))
    .sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line);
  const judged = model.abstain === undefined;
  const level: Confidence = !judged ? "low" : model.graphShare >= 0.95 || (model.answerKey?.countOnly ? 0 : (model.answerKeyRecall ?? 0)) >= 0.95 ? "high" : "medium";
  const total = callSites.length + unparsed.length;
  const readRatio = total === 0 ? 0 : Number((callSites.length / total).toFixed(4));
  // A method reaches a site through the client graph's own links, or through a fact another producer read in it
  // (the old extractors name the method a fact sits in, not a fact id).
  const impls = new Set([...callSites.map((site) => site.method), ...unparsed.map((site) => site.method)]);
  const graphReached = model.methods.filter((method) => method.requests.length > 0 || method.unread > 0 || impls.has(method.impl)).length;
  // With no client graph (Java, PHP, Ruby) the old extractors' own coverage and wrappers stand, as before.
  const legacy = model.methods.length === 0 ? model.legacyView : undefined;
  const publicMethods = legacy ? legacy.coverage.publicMethods : model.methods.length;
  const reached = legacy ? legacy.coverage.reached : graphReached;
  return {
    schema: "lockstep.routes/v1",
    source: model.source,
    label: model.label,
    languages: [...new Set(callSites.map((site) => site.language))].sort(),
    filesScanned: model.stats.files,
    ...(model.package ? { package: model.package } : {}),
    callSites,
    operations: groupOperations(callSites),
    unparsed,
    // The old extractors' transport wrappers, while they read a language (next to its frontend or alone).
    wrappers: model.legacyView ? [...model.legacyView.wrappers] : [],
    coverage: { publicMethods, reached, ratio: publicMethods === 0 ? 0 : Number((reached / publicMethods).toFixed(4)), unreached: legacy ? [...legacy.coverage.unreached] : [], silentFiles: legacy ? [...legacy.coverage.silentFiles] : [] },
    confidence: {
      ratio: model.graphShare,
      level,
      extracted: callSites.length,
      unparsed: unparsed.length,
      readRatio,
      basis: judged ? `Judged: ${judgedBasis(model)}.` : `Not judged (${model.abstain!.code}): ${model.abstain!.detail}.`,
    },
    notes: [...model.notes],
  };
}
