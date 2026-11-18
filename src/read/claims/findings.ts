// Claims as kernel findings. Codes and kinds are the ones the fleet adapter (src/findings/legacy/
// fleet.ts) already emits, so frozen labels keyed by kind keep matching: missing-in-sdk, verb-drift,
// prefix-drift, param-drift, sdk-only, undocumented, not-judged; path-drift is new (one path segment
// differs). The evidence class and the confidence follow how the claim was read (design 2.8): the
// weakest provenance of the fact's fields, or absence-proof for an absence. `sends` is no finding.
import { readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { operationKey } from "../../match/key.js";
import { staticSegments } from "../../match/template.js";
import { makeFinding } from "../../findings/fingerprint.js";
import type { Blame, Confidence, Evidence, EvidenceClass, Finding } from "../../findings/types.js";
import { ANSWER_KEY_HIGH } from "../judge.js";
import { weakestProvenance, type Provenance, type RequestFact, type SdkModel, type SourceRef } from "../model.js";
import { referenceOperations, type ReferenceModel, type RefOperation } from "../reference.js";
import type { RequestClaim } from "./claim.js";

export interface FindingContext {
  tool: "routes" | "fleet" | "adapt";
  /** The artifact the finding is about: "sdk:stripe-go". */
  subject: string;
  reference: ReferenceModel;
  /** The source's model: its label names the source in the claim, its file count and answer key are evidence. */
  model?: SdkModel;
  /** The source line at a site, for the evidence excerpt (sourceLines below reads them from the source root). */
  excerpt?: (at: SourceRef) => string | undefined;
}

type Claimed = Exclude<RequestClaim, { kind: "sends" }>;

/** How a provenance reads as evidence: the class of 2.8's second table, and its confidence. */
function classOf(provenance: Provenance): EvidenceClass {
  switch (provenance) {
    case "observed":
      return "executed-wire";
    case "manifest":
      return "registry-fact";
    case "literal":
    case "constant":
    case "local":
    case "summary":
      return "static-resolved";
    case "dialect":
      return "static-lexical";
    case "name-guess":
      throw new Error("a name-guessed field never reaches a finding");
  }
}

function confidenceOf(provenance: Provenance, model: SdkModel | undefined): Confidence {
  if (provenance === "observed") return "certain";
  if (provenance === "dialect") return model?.answerKeyRecall !== undefined && model.answerKeyRecall >= ANSWER_KEY_HIGH ? "high" : "medium";
  return "high";
}

/** The weakest field over the facts: verb and path always, params when the claim is about them. */
function weakestOf(facts: readonly RequestFact[], withParams: boolean): Provenance {
  const fields: Provenance[] = [];
  for (const fact of facts) {
    fields.push(fact.provenance.verb, fact.provenance.path);
    if (withParams && fact.provenance.params) fields.push(fact.provenance.params);
  }
  return weakestProvenance(fields);
}

function referenceName(reference: ReferenceModel): string {
  return reference.kind === "spec" ? "spec" : reference.kind === "docs-derived" ? "docs" : "other SDKs";
}

function referenceSource(reference: ReferenceModel): string {
  return reference.kind === "spec" ? "spec" : reference.kind === "docs-derived" ? "docs" : "consensus";
}

/** The fleet adapter's code for a kind: LS-FLEET-MISSING-IN-SDK, LS-ADAPT-VERB-DRIFT. */
function codeOf(tool: FindingContext["tool"], kind: string): Finding["code"] {
  return `LS-${tool.toUpperCase()}-${kind.toUpperCase()}`;
}

function factEvidence(fact: RequestFact, evidenceClass: EvidenceClass, context: FindingContext): Evidence {
  const line = context.excerpt?.(fact.site)?.trim();
  return {
    class: evidenceClass,
    source: context.subject,
    file: fact.site.file,
    line: fact.site.line,
    anchor: fact.impl,
    excerpt: line || `${fact.impl} sends ${fact.verb} ${fact.pathTemplate}`,
  };
}

/** One row of the reference. Its class is the claim's: the class names how the claim was established. */
function referenceEvidence(operation: RefOperation | undefined, evidenceClass: EvidenceClass, context: FindingContext, missing?: string): Evidence {
  const source = referenceSource(context.reference);
  if (!operation) return { class: evidenceClass, source, excerpt: missing ?? "no operation of the reference matches" };
  const where = "url" in operation.source ? { file: operation.source.url } : { file: operation.source.file, ...(operation.source.line > 0 ? { line: operation.source.line } : {}) };
  return { class: evidenceClass, source, ...where, ...(operation.operationId ? { anchor: operation.operationId } : {}), excerpt: `${operation.key}${operation.operationId ? ` (${operation.operationId})` : ""}` };
}

function operationOf(context: FindingContext, key: string): RefOperation | undefined {
  return referenceOperations(context.reference).find((operation) => operation.key === key);
}

function plural(count: number, word: string): string {
  return `${count} ${word}${count === 1 ? "" : "s"}`;
}

/** One claim as one kernel finding, with one evidence row per fact site and one per reference row. */
export function claimToFinding(claim: Claimed, context: FindingContext): Finding {
  const label = context.model?.label ?? context.subject;
  const refName = referenceName(context.reference);
  const spec = context.reference.kind === "spec";
  const driftBlame: Blame = spec ? "sdk" : "ambiguous";
  const base = { tool: context.tool, subject: context.subject } as const;

  if (claim.kind === "absent") {
    const proof = claim.proof;
    const files = context.model?.stats.files;
    const segments = staticSegments(claim.operationKey.slice(claim.operationKey.indexOf(" ") + 1)).join("/");
    const region = context.model?.regions.find((row) => row.region === proof.region);
    const regionText = region ? `the ${proof.region} region is fully read (${plural(region.facts, "request")}, 0 unread)` : `nothing in the ${proof.region} region was read or left unread`;
    const filesText = files !== undefined ? plural(files, "file") : "the source";
    const keyText = proof.manifest === "omits-it" ? "; its own answer key omits it" : "";
    return makeFinding({
      ...base,
      code: codeOf(context.tool, "missing-in-sdk"),
      kind: "missing-in-sdk",
      claim: `${label} sends no request for ${claim.operationKey}: ${regionText}, and no string in ${filesText} names these segments${keyText}.`,
      blame: "sdk",
      operationKey: claim.operationKey,
      evidence: [
        { class: "absence-proof", source: context.subject, excerpt: `${regionText}; no literal in ${filesText} names ${segments || "these segments"}; graph share ${proof.graphShare}` },
        referenceEvidence(operationOf(context, claim.operationKey), "absence-proof", context),
      ],
      severity: proof.manifest === "omits-it" || spec ? "high" : "medium",
      confidence: "high",
    });
  }

  if (claim.kind === "undocumented") {
    const fact = claim.fact;
    const provenance = weakestOf([fact], false);
    const evidenceClass = classOf(provenance);
    const kind = context.reference.kind === "docs-derived" ? "undocumented" : "sdk-only";
    const blame: Blame = context.reference.kind === "spec" ? "spec" : context.reference.kind === "docs-derived" ? "docs" : "ambiguous";
    const key = operationKey(fact.verb, fact.pathTemplate);
    return makeFinding({
      ...base,
      code: codeOf(context.tool, kind),
      kind,
      claim: `${label} sends ${fact.verb} ${fact.pathTemplate}, which the ${refName} does not declare.`,
      blame,
      // An undocumented route is the reference's gap, whatever source it was seen in (as the fleet adapter does).
      ...(blame === "docs" ? { subject: "docs", anchors: [`seen-in:${context.subject}`] } : {}),
      operationKey: key,
      evidence: [factEvidence(fact, evidenceClass, context), referenceEvidence(undefined, evidenceClass, context, `no operation of the ${refName} matches ${key}`)],
      severity: "low",
      confidence: confidenceOf(provenance, context.model),
    });
  }

  const facts = claim.kind === "paramDiffers" ? claim.facts : [claim.fact];
  const provenance = weakestOf(facts, claim.kind === "paramDiffers");
  const evidenceClass = classOf(provenance);
  const evidence = [...facts.map((fact) => factEvidence(fact, evidenceClass, context)), referenceEvidence(operationOf(context, claim.operationKey), evidenceClass, context)];
  const confidence = confidenceOf(provenance, context.model);

  if (claim.kind === "verbDiffers") {
    return makeFinding({
      ...base,
      code: codeOf(context.tool, "verb-drift"),
      kind: "verb-drift",
      claim: `${label} sends ${claim.fact.verb} ${claim.fact.pathTemplate} where the ${refName} declares ${claim.referenceVerbs.join(" or ")} (${claim.operationKey}).`,
      blame: driftBlame,
      operationKey: claim.operationKey,
      evidence,
      severity: "high",
      confidence,
      anchors: [`verb:${claim.fact.verb}`],
    });
  }

  if (claim.kind === "pathDiffers") {
    const kind = claim.differs === "prefix" ? "prefix-drift" : "path-drift";
    return makeFinding({
      ...base,
      code: codeOf(context.tool, kind),
      kind,
      claim: `${label} sends ${claim.fact.verb} ${claim.fact.pathTemplate} where the ${refName} declares ${claim.operationKey} (${claim.differs === "prefix" ? "the prefix differs" : "one path segment differs"}).`,
      blame: driftBlame,
      operationKey: claim.operationKey,
      evidence,
      severity: "medium",
      confidence,
      anchors: [`path:${claim.fact.shape}`],
    });
  }

  const extra = claim.extra.join(", ");
  const never = claim.missing.length ? `; it never sends ${claim.missing.join(", ")}` : "";
  return makeFinding({
    ...base,
    code: codeOf(context.tool, "param-drift"),
    kind: "param-drift",
    claim: `${label} sends ${claim.where} ${claim.extra.length === 1 ? "parameter" : "parameters"} ${extra} on ${claim.operationKey}, which the ${refName} does not declare${never}.`,
    blame: driftBlame,
    operationKey: claim.operationKey,
    evidence,
    severity: facts.some((fact) => fact.paramsOpen) ? "low" : "medium",
    confidence,
    anchors: [...claim.extra, ...claim.missing].map((name) => `${claim.where}:${name}`),
  });
}

/** A source that is not judged, as the one finding it gives: what it is and why, never a drift. */
export function notJudgedFinding(model: SdkModel, context: { tool: "routes" | "fleet" | "adapt"; subject: string }): Finding {
  const abstain = model.abstain;
  const detail = abstain ? `${abstain.detail} (${abstain.code})` : "no judgment was made";
  const evidence: Evidence[] = abstain?.evidence.length
    ? abstain.evidence.slice(0, 10).map((at) => ({ class: "inferred" as const, source: context.subject, file: at.file, line: at.line, excerpt: abstain.detail }))
    : [{ class: "inferred", source: context.subject, excerpt: detail }];
  return makeFinding({
    tool: context.tool,
    subject: context.subject,
    code: codeOf(context.tool, "not-judged"),
    kind: "not-judged",
    claim: `${model.label} is not judged: ${detail}.`,
    blame: "input",
    evidence,
    severity: "info",
    confidence: "certain",
    ...(abstain ? { anchors: [`reason:${abstain.code}`] } : {}),
  });
}

/** Reads source lines under a root (a folder, or the one file read) for evidence excerpts, each file once. Lines are cut to 160 characters. */
export function sourceLines(root: string): (at: SourceRef) => string | undefined {
  let folder = root;
  try {
    if (statSync(root).isFile()) folder = dirname(root);
  } catch {
    // A root that is gone gives no excerpts; the evidence falls back to the fact itself.
  }
  const files = new Map<string, string[] | undefined>();
  return (at) => {
    let lines = files.get(at.file);
    if (!files.has(at.file)) {
      try {
        lines = readFileSync(join(folder, at.file), "utf8").split("\n");
      } catch {
        lines = undefined;
      }
      files.set(at.file, lines);
    }
    const line = lines?.[at.line - 1];
    return line === undefined ? undefined : line.trim().slice(0, 160);
  };
}
