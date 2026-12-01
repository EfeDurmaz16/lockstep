// The finding rules of the surface audit (design PR 9 section 4.7, the rules table). Each rule reads one prepared
// RuleContext and returns kernel Findings (makeFinding, tool "audit-surface"); sentences come from wording.ts and
// blame from triangulation, never from a default. A rule that cannot be decided says nothing.
import { makeFinding } from "../findings/fingerprint.js";
import type { Blame, Evidence, EvidenceClass, Finding, Severity } from "../findings/types.js";
import { operationKey, type OperationKey } from "../match/key.js";
import type { OrgFact } from "../org/facts.js";
import type { ClaimSet, RequestClaim } from "../read/claims/claim.js";
import { hasNameGuess, type RequestFact } from "../read/model.js";
import { matchRoute } from "../match/route.js";
import { referenceOperations, referenceTable, type ReferenceModel } from "../read/reference.js";
import type { JsonObject } from "../source/json.js";
import { factClass as claimFactClass, type ClaimAspect } from "../triangulate/claims.js";
import type { Disagreement } from "../triangulate/blame.js";
import { outputSchemaProblems } from "./blackbox.js";
import type { SurfaceEntry, SurfaceInventory } from "./types.js";
import { SURFACE_WORDING, surfaceSentence, type SurfaceCode, type SurfaceWordingFacts } from "./wording.js";

/** One GET / to a default host (decision D7), twice 10 seconds apart when the first answer looks dead. */
export interface HostProbe {
  url: string;
  host: string;
  /** Both tries gave no answer, a refused connection or a 5xx. */
  dead: boolean;
  /** "HTTP 522", "no DNS answer", "a refused connection". */
  outcome: string;
}

export interface RuleContext {
  inventory: SurfaceInventory;
  reference?: ReferenceModel;
  /** PR 4 claims over the facts the entries reach, against the reference. */
  claims?: ClaimSet;
  /** Triangulated disagreements on keys the surface's claims raised. */
  disagreements: readonly Disagreement[];
  probes: readonly HostProbe[];
  /** Structured results of read-only tools called in black box call mode, by entry name. */
  results: ReadonlyMap<string, unknown>;
  orgFacts?: readonly OrgFact[];
  /** Reference operations some entry reaches, and the reference operations. */
  operationsWithEntry: ReadonlySet<OperationKey>;
  /** The inventory is complete enough that an unreached operation is absent from it (design 4.7: absence proof). */
  entriesComplete: boolean;
  /** Request facts by id as the rules show them (an API URL PR 4 joined after a base, read back as its path). Default: the inventory's. */
  facts?: ReadonlyMap<string, RequestFact>;
}

export interface SurfaceRule {
  code: SurfaceCode | "LS-ORG-PINS-OLD-SDK";
  /** "finding" rows go to SurfaceAuditReport.findings, "fact" rows (severity info) to facts. */
  output: "finding" | "fact";
  apply(context: RuleContext): Finding[];
}

const WRITE_VERBS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

/** The evidence class of a request fact: observed on a socket, read from a dialect pattern, or resolved from source. */
/** claims.ts factClass; a name-guessed fact, which makes no claim, still shows as static-resolved evidence here. */
export function factClass(fact: RequestFact): EvidenceClass {
  return claimFactClass(fact) ?? "static-resolved";
}

function factEvidence(context: RuleContext, fact: RequestFact): Evidence {
  return { class: factClass(fact), source: context.inventory.surface, file: fact.site.file, line: fact.site.line, anchor: fact.impl };
}

/** "the spec", "the docs", "the SDK consensus (a, b)". */
export function referenceName(reference: ReferenceModel | undefined): string {
  if (!reference) return "the reference";
  if (reference.kind === "spec") return "the spec";
  if (reference.kind === "docs-derived") return "the docs";
  return reference.members.length === 1 ? `the SDK ${reference.members[0]}` : `the SDK consensus (${reference.members.join(", ")})`;
}

function referenceEvidence(reference: ReferenceModel | undefined, key: string): Evidence {
  if (reference?.kind === "docs-derived") return { class: "declared", source: "docs", anchor: key };
  return { class: "static-resolved", source: reference?.kind === "sdk-consensus" ? "sdk-consensus" : "spec", anchor: key };
}

function request(fact: Pick<RequestFact, "verb" | "pathTemplate">): string {
  return `${fact.verb} ${fact.pathTemplate}`;
}

function entryKind(context: RuleContext): "tool" | "command" {
  return context.inventory.kind === "mcp" ? "tool" : "command";
}

/** Entries that reach this fact: by id, else by the same route shape (one claim stands for every fact of a shape). */
function entriesOf(context: RuleContext, fact: RequestFact): SurfaceEntry[] {
  const byId = context.inventory.entries.filter((entry) => entry.requests.includes(fact.id));
  if (byId.length) return byId;
  const shapes = new Map(context.inventory.model.requests.map((item) => [item.id, item.shape]));
  return context.inventory.entries.filter((entry) => entry.requests.some((id) => shapes.get(id) === fact.shape));
}

/** The facts of the claim; one entry may reach several facts of one shape, its first one stands for it. */
function claimFacts(claim: RequestClaim): RequestFact[] {
  if (claim.kind === "sends" || claim.kind === "paramDiffers") return claim.facts;
  if (claim.kind === "absent") return [];
  return [claim.fact];
}

/** The verdict of triangulation on this key, when the key had more than one voice. */
function verdictOf(context: RuleContext, operation: OperationKey, aspect: ClaimAspect): Disagreement | undefined {
  return context.disagreements.find((item) => item.key.operation === operation && item.key.aspect === aspect && !item.key.name);
}

function surfaceFinding(context: RuleContext, code: SurfaceCode, input: { entry?: string; claim: string; blame: Blame; operationKey?: string; evidence: Evidence[]; severity: Severity; anchors?: string[] }): Finding {
  return makeFinding({
    code,
    tool: "audit-surface",
    kind: SURFACE_WORDING[code].kind,
    claim: input.claim,
    blame: input.blame,
    subject: context.inventory.kind,
    ...(input.operationKey ? { operationKey: input.operationKey } : {}),
    evidence: input.evidence,
    severity: input.severity,
    confidence: input.blame === "ambiguous" ? "medium" : "high",
    anchors: [context.inventory.surface, ...(input.entry ? [input.entry] : []), ...(input.anchors ?? [])],
  });
}

/** One finding per entry for each claim of `kind`. */
function perEntry<K extends RequestClaim["kind"]>(
  context: RuleContext,
  kind: K,
  build: (claim: Extract<RequestClaim, { kind: K }>, fact: RequestFact, entry: SurfaceEntry) => Finding | undefined,
): Finding[] {
  const out: Finding[] = [];
  const seen = new Set<string>();
  for (const claim of context.claims?.claims ?? []) {
    if (claim.kind !== kind) continue;
    for (const fact of claimFacts(claim)) {
      if (hasNameGuess(fact)) continue;
      for (const entry of entriesOf(context, fact)) {
        const once = `${entry.name}|${fact.shape}`;
        if (seen.has(once)) continue;
        seen.add(once);
        const finding = build(claim as Extract<RequestClaim, { kind: K }>, fact, entry);
        if (finding) out.push(finding);
      }
    }
  }
  return out;
}

const callsDeprecated: SurfaceRule = {
  code: "LS-SURF-CALLS-DEPRECATED",
  output: "finding",
  apply(context) {
    if (!context.reference) return [];
    const deprecated = new Set(referenceOperations(context.reference).filter((operation) => operation.deprecated).map((operation) => operation.key));
    return perEntry(context, "sends", (claim, fact, entry) => {
      if (!deprecated.has(claim.operationKey)) return undefined;
      const facts: SurfaceWordingFacts["LS-SURF-CALLS-DEPRECATED"] = { kind: entryKind(context), entry: entry.name, request: request(fact), reference: referenceName(context.reference) };
      return surfaceFinding(context, "LS-SURF-CALLS-DEPRECATED", {
        entry: entry.name,
        claim: surfaceSentence("LS-SURF-CALLS-DEPRECATED", facts),
        blame: context.inventory.kind,
        operationKey: claim.operationKey,
        evidence: [factEvidence(context, fact), referenceEvidence(context.reference, claim.operationKey)],
        severity: "medium",
      });
    });
  },
};

const callsUnknown: SurfaceRule = {
  code: "LS-SURF-CALLS-UNKNOWN",
  output: "finding",
  apply(context) {
    return perEntry(context, "undocumented", (_claim, fact, entry) => {
      // PR 4 reads a second verb on a template another entry already sends as an extra route. When the reference
      // has that path with other verbs, it is a verb difference (netlify-mcp PUT /sites/{site_id}: the spec has
      // GET, PATCH and DELETE), not an unknown operation.
      const otherVerbs = context.reference ? matchRoute(referenceTable(context.reference), fact.verb, fact.pathTemplate) : undefined;
      if (otherVerbs?.kind === "wrong-method") return verbFinding(context, fact, entry, operationKey(fact.verb, fact.pathTemplate), otherVerbs.allowed);
      const key = operationKey(fact.verb, fact.pathTemplate);
      const verdict = verdictOf(context, key, "operation")?.verdict;
      // Blamed on the surface only when triangulation says so; a lone surface against a lone reference is ambiguous.
      const blame: Blame = verdict && verdict.blamed.length ? verdict.blame : "ambiguous";
      return surfaceFinding(context, "LS-SURF-CALLS-UNKNOWN", {
        entry: entry.name,
        claim: surfaceSentence("LS-SURF-CALLS-UNKNOWN", { kind: entryKind(context), entry: entry.name, request: request(fact), reference: referenceName(context.reference) }),
        blame,
        operationKey: key,
        evidence: [factEvidence(context, fact)],
        severity: blame === "ambiguous" ? "low" : "medium",
      });
    });
  },
};

function verbFinding(context: RuleContext, fact: RequestFact, entry: SurfaceEntry, key: OperationKey, referenceVerbs: readonly string[]): Finding {
  const verdict = verdictOf(context, key, "method")?.verdict ?? verdictOf(context, key, "operation")?.verdict;
  const blame: Blame = verdict && verdict.blamed.length ? verdict.blame : "ambiguous";
  const observed = factClass(fact) === "executed-wire";
  return surfaceFinding(context, "LS-SURF-VERB-DIFFERS", {
    entry: entry.name,
    claim: surfaceSentence("LS-SURF-VERB-DIFFERS", { kind: entryKind(context), entry: entry.name, request: request(fact), referenceVerb: referenceVerbs.join(" or "), reference: referenceName(context.reference) }),
    blame,
    operationKey: key,
    evidence: [factEvidence(context, fact), referenceEvidence(context.reference, key)],
    severity: observed ? "high" : "medium",
  });
}

const verbDiffers: SurfaceRule = {
  code: "LS-SURF-VERB-DIFFERS",
  output: "finding",
  apply(context) {
    return perEntry(context, "verbDiffers", (claim, fact, entry) => verbFinding(context, fact, entry, claim.operationKey, claim.referenceVerbs));
  },
};

const pathDiffers: SurfaceRule = {
  code: "LS-SURF-PATH-DIFFERS",
  output: "finding",
  apply(context) {
    return perEntry(context, "pathDiffers", (claim, fact, entry) => {
      const verdict = verdictOf(context, claim.operationKey, "path")?.verdict;
      const blame: Blame = verdict && verdict.blamed.length ? verdict.blame : "ambiguous";
      return surfaceFinding(context, "LS-SURF-PATH-DIFFERS", {
        entry: entry.name,
        claim: surfaceSentence("LS-SURF-PATH-DIFFERS", { kind: entryKind(context), entry: entry.name, request: request(fact), referenceRequest: claim.operationKey, reference: referenceName(context.reference) }),
        blame,
        operationKey: claim.operationKey,
        evidence: [factEvidence(context, fact), referenceEvidence(context.reference, claim.operationKey)],
        severity: "medium",
      });
    });
  },
};

/** The first fact of the entry that contradicts one of its hints, with the hint. */
export function hintContradiction(entry: SurfaceEntry, facts: readonly RequestFact[]): { hint: "readOnlyHint" | "destructiveHint" | "idempotentHint"; value: boolean; fact: RequestFact } | undefined {
  const hints = entry.hints;
  if (!hints) return undefined;
  const sent = facts.filter((fact) => !hasNameGuess(fact));
  if (hints.readOnly === true) {
    const fact = sent.find((item) => WRITE_VERBS.has(item.verb));
    if (fact) return { hint: "readOnlyHint", value: true, fact };
  }
  if (hints.destructive === false) {
    const fact = sent.find((item) => item.verb === "DELETE");
    if (fact) return { hint: "destructiveHint", value: false, fact };
  }
  if (hints.idempotent === true && !entry.inputs.some((input) => /idempot/i.test(input.name))) {
    const fact = sent.find((item) => item.verb === "POST");
    if (fact) return { hint: "idempotentHint", value: true, fact };
  }
  return undefined;
}

/** A path segment that names a read sent with POST: query, search, count, lookup, filter, graphql and the like. */
const QUERY_PATH = /\/(?:[\w-]*[_-])?(?:query|queries|search|count|counts|lookup|find|filter|graphql|batch[_-]?get|aggregate|timeseries|topk|logs)(?:[_-][\w-]*)?(?:\/|$)/i;

const hintContradicts: SurfaceRule = {
  code: "LS-SURF-HINT-CONTRADICTS",
  output: "finding",
  apply(context) {
    if (context.inventory.kind !== "mcp") return [];
    const byId = context.facts ?? new Map(context.inventory.model.requests.map((fact) => [fact.id, fact]));
    const out: Finding[] = [];
    for (const entry of context.inventory.entries) {
      const facts = entry.requests.map((id) => byId.get(id)).filter((fact): fact is RequestFact => fact !== undefined);
      const found = hintContradiction(entry, facts);
      if (!found) continue;
      const observed = factClass(found.fact) === "executed-wire";
      // A POST to a query or search endpoint is a read sent with POST (netlify-mcp observability/query/*): the verb
      // alone does not prove the readOnly hint wrong, so nobody is blamed and it stays low.
      const readByPost = found.hint === "readOnlyHint" && found.fact.verb === "POST" && QUERY_PATH.test(found.fact.pathTemplate);
      out.push(
        surfaceFinding(context, "LS-SURF-HINT-CONTRADICTS", {
          entry: entry.name,
          claim: surfaceSentence("LS-SURF-HINT-CONTRADICTS", { entry: entry.name, hint: found.hint, value: found.value, request: request(found.fact) }),
          blame: readByPost ? "ambiguous" : "mcp",
          operationKey: operationKey(found.fact.verb, found.fact.pathTemplate),
          evidence: [factEvidence(context, found.fact)],
          // Decision 7: static evidence stays at medium; the readOnly case is high once a socket saw it.
          severity: readByPost ? "low" : found.hint === "readOnlyHint" && observed ? "high" : "medium",
          anchors: [found.hint],
        }),
      );
    }
    return out;
  },
};

const deadDefaultHost: SurfaceRule = {
  code: "LS-SURF-DEAD-DEFAULT-HOST",
  output: "finding",
  apply(context) {
    return context.probes
      .filter((probe) => probe.dead)
      .map((probe) => {
        const at = context.inventory.defaultHosts.find((host) => host.host === probe.host)?.at;
        return surfaceFinding(context, "LS-SURF-DEAD-DEFAULT-HOST", {
          claim: surfaceSentence("LS-SURF-DEAD-DEFAULT-HOST", { url: probe.url, outcome: probe.outcome }),
          blame: context.inventory.kind,
          evidence: [
            { class: "executed-wire", source: `${probe.url}`, excerpt: probe.outcome },
            ...(at ? [{ class: "executed-wire" as const, source: context.inventory.surface, file: at.file, line: at.line, anchor: probe.host }] : []),
          ],
          severity: "high",
          anchors: [probe.host],
        });
      });
  },
};

const outputSchema: SurfaceRule = {
  code: "LS-SURF-OUTPUT-SCHEMA",
  output: "finding",
  apply(context) {
    if (context.inventory.kind !== "mcp" || context.inventory.mode.blackbox !== "call") return [];
    const out: Finding[] = [];
    for (const entry of context.inventory.entries) {
      if (!entry.outputSchema || !context.results.has(entry.name)) continue;
      let problems: string[];
      try {
        problems = outputSchemaProblems(entry.outputSchema as JsonObject, context.results.get(entry.name));
      } catch {
        continue;
      }
      if (!problems.length) continue;
      const detail = problems.slice(0, 3).join("; ");
      out.push(
        surfaceFinding(context, "LS-SURF-OUTPUT-SCHEMA", {
          entry: entry.name,
          claim: surfaceSentence("LS-SURF-OUTPUT-SCHEMA", { entry: entry.name, detail }),
          blame: "mcp",
          evidence: [{ class: "executed-result", source: context.inventory.surface, anchor: entry.name, excerpt: detail }],
          severity: "medium",
        }),
      );
    }
    return out;
  },
};

const opsWithoutEntry: SurfaceRule = {
  code: "LS-SURF-OPS-WITHOUT-ENTRY",
  output: "fact",
  apply(context) {
    if (!context.reference || !context.entriesComplete) return [];
    const operations = referenceOperations(context.reference);
    const keys = [...new Set(operations.map((operation) => operation.key))];
    const missing = keys.filter((key) => !context.operationsWithEntry.has(key)).sort();
    if (!missing.length) return [];
    const reached = keys.length - missing.length;
    const list = missing.join(", ");
    return [
      surfaceFinding(context, "LS-SURF-OPS-WITHOUT-ENTRY", {
        claim: surfaceSentence("LS-SURF-OPS-WITHOUT-ENTRY", { reached, total: keys.length, reference: referenceName(context.reference) }),
        blame: "ambiguous",
        evidence: [{ class: "absence-proof", source: context.inventory.surface, anchor: `${context.inventory.entries.length} entries`, excerpt: `not reached: ${list}` }],
        severity: "info",
        anchors: [`${reached}/${keys.length}`],
      }),
    ];
  },
};

/** PR 2 pin facts about this surface, embedded as they are (design 4.7: never recomputed here). */
const pinsOldSdk: SurfaceRule = {
  code: "LS-ORG-PINS-OLD-SDK",
  output: "fact",
  apply(context) {
    const label = context.inventory.label;
    return (context.orgFacts ?? [])
      .filter((fact) => fact.kind === "surface-pins-old-sdk")
      .filter((fact) => {
        const detail = fact.detail as { surface?: string };
        const surface = detail.surface ?? "";
        return surface === label || surface.split("#")[0]!.endsWith(`/${label}`) || label.endsWith(surface);
      })
      .map((fact) => fact.finding);
  },
};

/** Every rule, in the order of the design's table. */
export const SURFACE_RULES: readonly SurfaceRule[] = [callsDeprecated, callsUnknown, verbDiffers, pathDiffers, hintContradicts, deadDefaultHost, outputSchema, opsWithoutEntry, pinsOldSdk];

/**
 * Rules whose facts do not depend on entry linkage: a dead default host and an old pinned SDK. They also run on a
 * surface that is not audited (entries unlinked, source not judged), so --probe still reports a dead host there.
 */
export const LINKAGE_FREE_RULES: readonly SurfaceRule[] = [deadDefaultHost, pinsOldSdk];

/** All rules over one context: findings (severity low and above) and facts (info). */
export function applySurfaceRules(context: RuleContext, rules: readonly SurfaceRule[] = SURFACE_RULES): { findings: Finding[]; facts: Finding[] } {
  const findings: Finding[] = [];
  const facts: Finding[] = [];
  for (const rule of rules) {
    for (const finding of rule.apply(context)) (rule.output === "fact" || finding.severity === "info" ? facts : findings).push(finding);
  }
  return { findings, facts };
}
