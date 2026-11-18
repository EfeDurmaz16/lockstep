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

function callSiteOf(fact: RequestFact): CallSite {
  const sink = fact.via[fact.via.length - 1];
  return {
    verb: fact.verb,
    verbFrom: fact.provenance.verb === "summary" ? "wrapper" : "literal",
    path: fact.pathTemplate,
    shape: fact.shape,
    pathParams: pathParams(fact.pathTemplate),
    query: [...fact.query],
    body: [...fact.body],
    paramsEvidence: paramsEvidenceOf(fact.provenance.params),
    paramsOpen: fact.paramsOpen,
    ...(fact.encoding ? { encoding: fact.encoding } : {}),
    file: fact.site.file,
    line: fact.site.line,
    method: fact.impl,
    callee: sink?.symbol ?? sink?.rule ?? "",
    confidence: siteConfidence(fact),
    language: fact.language,
  };
}

/**
 * callSites: judgedRequests(model) only. unparsed: model.unread (name-guess-only maps to "verb-unknown",
 * unresolved-callee and budget to "dynamic-path"). confidence.level: "high" when judged and (graphShare >= 0.95
 * or answerKeyRecall >= 0.95), "medium" when judged otherwise, "low" when not judged; confidence.basis: the
 * judgment basis or the abstain detail; methodRatio is never set. coverage: publicMethods and reached from
 * model.methods when the graph exists, else zeros.
 */
export function toRouteExtraction(model: SdkModel): RouteExtraction {
  const callSites = judgedRequests(model)
    .map(callSiteOf)
    .sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line);
  const unparsed: UnparsedSite[] = model.unread
    .map((site) => ({ file: site.site.file, line: site.site.line, callee: site.callee, method: site.impl, reason: UNPARSED[site.reason], snippet: site.snippet, language: site.language }))
    .sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line);
  const judged = model.abstain === undefined;
  const level: Confidence = !judged ? "low" : model.graphShare >= 0.95 || (model.answerKeyRecall ?? 0) >= 0.95 ? "high" : "medium";
  const total = callSites.length + unparsed.length;
  const readRatio = total === 0 ? 0 : Number((callSites.length / total).toFixed(4));
  // A method reaches a site through the client graph's own links, or through a fact another producer read in it
  // (the old extractors name the method a fact sits in, not a fact id).
  const impls = new Set([...callSites.map((site) => site.method), ...unparsed.map((site) => site.method)]);
  const reached = model.methods.filter((method) => method.requests.length > 0 || method.unread > 0 || impls.has(method.impl)).length;
  const publicMethods = model.methods.length;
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
    wrappers: [],
    coverage: { publicMethods, reached, ratio: publicMethods === 0 ? 0 : Number((reached / publicMethods).toFixed(4)), unreached: [], silentFiles: [] },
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
