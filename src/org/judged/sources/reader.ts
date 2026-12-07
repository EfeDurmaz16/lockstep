// PR 4's claims to candidates, reader abstains to not-judged rows, and deprecated-still-shipped (design PR 10
// sections 0.3 and 3.2, stage J1). Every route finding is PR 4's claimToFinding with tool "fleet" and the view id as
// subject, so producer kinds, codes (LS-FLEET-*) and frozen label keys stay. This file adds evidence items only: the
// line a person opens to see the route on each side (design 4.5, bench FR-10). Evidence is not part of a fingerprint,
// and every added item takes the finding's own evidence class, so the ledger cell a finding is judged in never moves.
import { makeFinding, type Evidence, type EvidenceClass, type Finding } from "../../../findings/index.js";
import type { OperationKey } from "../../../match/key.js";
import { pathShape } from "../../../match/route.js";
import { staticSegments } from "../../../match/template.js";
import type { ReadResult } from "../../../read/index.js";
import type { AnswerKey } from "../../../read/inputs.js";
import { claimsFor, type ClaimSet, type RequestClaim } from "../../../read/claims/claim.js";
import { claimToFinding, notJudgedFinding, sourceLines } from "../../../read/claims/findings.js";
import { isJudged, judgedRequests, type RequestFact, type SdkModel, type SourceRef } from "../../../read/model.js";
import { referenceOperations, type ReferenceModel, type RefOperation } from "../../../read/reference.js";
import { firstSegment } from "../evidence-check.js";
import type { ProbeContext, SourceAdapter } from "../probes.js";
import { referenceKeyOf, rememberReferenceKeys, safeKey, type FamilyReference } from "../reference.js";
import { NOT_JUDGED_SIDE, type Candidate, type NotJudged } from "../types.js";

/**
 * One surface read once, as the pipeline keeps it: PR 4's result plus what claims and evidence need and the
 * report must not hold (the folder read, the answer-key rows). The reads map of a ProbeContext holds these; an
 * adapter given a plain ReadResult falls back to the model's own source, label and kind.
 */
export interface SurfaceRead extends ReadResult {
  /** OrgSurface.id. */
  surface: string;
  /** The folder that was read: evidence files are relative to it. In memory only; never written to a report. */
  root: string;
  /** The rows of the answer keys the source ships, for the manifest part of an absence proof. */
  answerKeys: readonly AnswerKey[];
  /** "sdk:<label>", "cli:<label>", "mcp:<label>": the kernel subject and the view's column id. */
  viewId: string;
  label: string;
  /** As typed in the fleet door, else github:<owner>/<repo>#<sha>[/<dir>]. */
  shownSource: string;
}

export function isSurfaceRead(read: ReadResult): read is SurfaceRead {
  return typeof (read as Partial<SurfaceRead>).root === "string" && typeof (read as Partial<SurfaceRead>).viewId === "string";
}

function viewIdOf(read: ReadResult): string {
  return isSurfaceRead(read) ? read.viewId : `${read.model.kind}:${read.model.label}`;
}

function rootOf(read: ReadResult): string {
  return isSurfaceRead(read) ? read.root : read.model.source;
}

const CLAIMS = new WeakMap<ReadResult, WeakMap<ReferenceModel, ClaimSet>>();

/**
 * PR 4's claims for one read against one reference, computed once per pair. Deprecated reference operations are
 * included (the omission prior rules on them, and a sends claim on one is deprecated-still-shipped). The first
 * caller's siblings win; they change only whether an unmatched request may be called undocumented.
 */
export function claimSetFor(read: ReadResult, reference: ReferenceModel, siblings: readonly SdkModel[] = []): ClaimSet {
  let byReference = CLAIMS.get(read);
  if (!byReference) CLAIMS.set(read, (byReference = new WeakMap()));
  const cached = byReference.get(reference);
  if (cached) return cached;
  const answerKeys = isSurfaceRead(read) ? read.answerKeys : [];
  // No verb synonyms: the match claimsFor makes is then the one referenceKeyOf makes, so its answers can be kept.
  const set = claimsFor(read, reference, { includeDeprecated: true, ...(siblings.length ? { siblings } : {}), ...(answerKeys.length ? { answerKeys } : {}) });
  byReference.set(reference, set);
  if (set.judged) rememberReferenceKeys(reference, sentKeysOf(read.model, set));
  return set;
}

/**
 * Each judged request's key with the operation the claim set says it sends, or none when it is in no sends claim. Only
 * a key that spells the request's verb and path unchanged: referenceKeyOf matches the key's own verb and path.
 */
function* sentKeysOf(model: SdkModel, set: ClaimSet): Generator<readonly [string, string | undefined]> {
  const sent = new Map<RequestFact, string>();
  for (const claim of set.claims) if (claim.kind === "sends") for (const fact of claim.facts) sent.set(fact, claim.operationKey);
  for (const fact of judgedRequests(model)) {
    const key = safeKey(fact.verb, fact.pathTemplate);
    if (key === `${fact.verb} ${fact.pathTemplate}`) yield [key, sent.get(fact)];
  }
}

/** Whether the read sends the reference operation, or tries to with another verb, path or parameters. */
export function attemptsOperation(read: ReadResult, reference: ReferenceModel, key: string): boolean {
  if (!isJudged(read.model)) return false;
  return claimSetFor(read, reference).claims.some((claim) => claim.kind !== "absent" && claim.kind !== "undocumented" && claim.operationKey === key);
}

/** Which side the reference is: the spec, the docs, or the other SDKs' consensus. */
export function referenceSide(reference: FamilyReference): "spec" | "docs" | "consensus" {
  return reference.model.kind === "spec" ? "spec" : reference.model.kind === "docs-derived" ? "docs" : "consensus";
}

function referenceName(reference: FamilyReference): string {
  return reference.model.kind === "spec" ? "spec" : reference.model.kind === "docs-derived" ? "docs" : "other SDKs";
}

/** staticSegments per path, kept for the run: nearestFact and the reference side compare one path with every other. */
const SEGMENTS = new Map<string, readonly string[]>();

function segmentsOf(path: string): readonly string[] {
  let found = SEGMENTS.get(path);
  if (!found) {
    if (SEGMENTS.size >= 50_000) SEGMENTS.clear();
    SEGMENTS.set(path, (found = staticSegments(path)));
  }
  return found;
}

/** Static segments a path shares with another from the start, holes ignored. */
function sharedPrefix(a: string, b: string): number {
  const left = segmentsOf(a);
  const right = segmentsOf(b);
  let count = 0;
  while (count < left.length && count < right.length && left[count] === right[count]) count += 1;
  return count;
}

const pathOf = (key: string): string => key.slice(key.indexOf(" ") + 1);

export interface Lines {
  text(at: SourceRef): string | undefined;
}

/**
 * How many lines from a call the line that writes its path may be. Generated SDKs write the call on one line and the
 * path a few lines below it (`req = self._build_request(` then `path="/v1/...",`), or build the URL near the top of the
 * method and send it 40 lines later (`url = Utils.generate_url(..., '/v1/...')` ... `connection.delete(url)`). The
 * scan down stops when the call's parentheses close, the scan up at the line that starts the function.
 */
const SPAN_DOWN = 40;
const SPAN_UP = 60;

/** A line that starts a function or method: the scan up from a call stops there, so it never leaves the function. */
const FUNCTION_START = /^\s*(?:(?:export|public|private|protected|internal|static|final|async|override|open|suspend|abstract|virtual|synchronized|pub)\s+)*(?:def|func|function|fn|fun)\b|\)\s*(?:->\s*[^{:]+)?(?:throws\s+[\w.,\s<>]+)?[{:]\s*$/;

/** A comment or docstring line: a route written there is not the request. */
const COMMENT = /^\s*(?:#|\/\/|\/\*|\*|--|"""|''')/;

const OPENS_STRING = new Set(['"', "'", "`"]);

/**
 * Whether the line writes the segment where a path string starts: right after a quote (`"addresses"`, `'/v1/x'` read
 * from the slash), or after a slash that follows a quote or an interpolation (`"/v1/..."`, `f"{base}/v1/..."`). A
 * name that holds the segment, a URL in prose (`https://host/v1`) and a comment line are not taken.
 */
function writesSegment(text: string, segment: string): boolean {
  if (COMMENT.test(text)) return false;
  for (let at = text.indexOf(segment); at >= 0; at = text.indexOf(segment, at + 1)) {
    const before = at > 0 ? text[at - 1]! : "";
    if (OPENS_STRING.has(before)) return true;
    const twoBefore = at > 1 ? text[at - 2]! : "";
    if (before === "/" && (OPENS_STRING.has(twoBefore) || twoBefore === "}")) return true;
  }
  return false;
}

function parenDepth(text: string): number {
  let depth = 0;
  for (const char of text) {
    if (char === "(") depth += 1;
    else if (char === ")") depth -= 1;
  }
  return depth;
}

/**
 * The line near `at` that writes the segment: first down through the rest of the call (while its parentheses are
 * open, at most SPAN_DOWN lines), then up to the start of the enclosing function (at most SPAN_UP lines). A line is
 * taken only when a path string starts with the segment there, so a name or a comment that holds it is not cited.
 */
export function spanLine(at: SourceRef, segment: string, lines: Lines): { at: SourceRef; text: string } | undefined {
  const first = lines.text(at);
  if (first === undefined) return undefined;
  let depth = parenDepth(first);
  for (let step = 1; step <= SPAN_DOWN && depth > 0; step += 1) {
    const next = { file: at.file, line: at.line + step };
    const text = lines.text(next);
    if (text === undefined) break;
    if (writesSegment(text, segment)) return { at: next, text };
    depth += parenDepth(text);
  }
  for (let step = 1; step <= SPAN_UP && at.line - step > 0; step += 1) {
    const previous = { file: at.file, line: at.line - step };
    const text = lines.text(previous);
    if (text === undefined || FUNCTION_START.test(text)) break;
    if (writesSegment(text, segment)) return { at: previous, text };
  }
  return undefined;
}

/**
 * The line that shows the fact's route: the sink, then the via chain, whose own line holds the segment; else the line
 * near one of them that writes it (the rest of the call, or the lines above it in the same function).
 */
function routeLine(fact: RequestFact, segment: string, lines: Lines): { at: SourceRef; text: string; symbol?: string } | undefined {
  const places: Array<{ at: SourceRef; symbol?: string }> = [{ at: fact.site }, ...fact.via.map((step) => ({ at: step.at, ...(step.symbol ? { symbol: step.symbol } : {}) }))];
  for (const place of places) {
    const text = lines.text(place.at);
    if (text !== undefined && text.includes(segment)) return { at: place.at, text, ...(place.symbol ? { symbol: place.symbol } : {}) };
  }
  const seen = new Set<string>();
  for (const place of places) {
    const key = `${place.at.file}:${place.at.line}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const near = spanLine(place.at, segment, lines);
    if (near) return { ...near, ...(place.symbol ? { symbol: place.symbol } : {}) };
  }
  return undefined;
}

function hasRoute(items: readonly Evidence[], side: string, segment: string, lines: Lines | undefined): boolean {
  return items.some((item) => item.source === side && item.file && item.line && item.line > 0 && (lines?.text({ file: item.file, line: item.line }) ?? item.excerpt ?? "").includes(segment));
}

/** The fact that sends the request nearest to `key`: the most leading static segments in common, then the same region. */
function nearestFact(model: SdkModel, key: string, region: string | undefined): RequestFact | undefined {
  const path = pathOf(key);
  let best: { fact: RequestFact; score: number } | undefined;
  for (const fact of judgedRequests(model)) {
    const score = sharedPrefix(path, fact.pathTemplate) * 2 + (region !== undefined && fact.region === region ? 1 : 0);
    if (!best || score > best.score) best = { fact, score };
  }
  return best?.fact;
}

/** SDK side: one item whose line carries the route, from the facts of the claim or, for an absence, the nearest request. */
function sdkRouteEvidence(claim: Exclude<RequestClaim, { kind: "sends" }>, finding: Finding, viewId: string, model: SdkModel, lines: Lines): Evidence | undefined {
  const key = finding.operationKey;
  if (!key) return undefined;
  const segment = firstSegment(key);
  if (!segment || hasRoute(finding.evidence, viewId, segment, lines)) return undefined;
  if (claim.kind === "absent") {
    const fact = nearestFact(model, key, claim.proof.region);
    const segmentOfFact = fact ? firstSegment(`${fact.verb} ${fact.pathTemplate}`) : undefined;
    const place = fact && segmentOfFact ? routeLine(fact, segmentOfFact, lines) : undefined;
    if (!fact || !place || !place.text.includes(segment)) return undefined;
    return { class: finding.evidenceClass, source: viewId, file: place.at.file, line: place.at.line, anchor: place.symbol ?? fact.impl, excerpt: `nearest request the source sends: ${fact.verb} ${fact.pathTemplate} (${fact.impl}); ${key} is not among them` };
  }
  const facts = claim.kind === "paramDiffers" ? claim.facts : [claim.fact];
  for (const fact of facts) {
    const place = routeLine(fact, segment, lines);
    if (place) return { class: finding.evidenceClass, source: viewId, file: place.at.file, line: place.at.line, anchor: place.symbol ?? fact.impl, excerpt: place.text };
  }
  return undefined;
}

/** The judged reads of a family by model label, with their lines: a consensus row names `<label>:<file>`. */
type Members = ReadonlyMap<string, { model: SdkModel; lines: Lines }>;

/** nearestOperation's answers per reference model: every finding of a family asks it, often the same key. */
const NEAREST = new WeakMap<ReferenceModel, Map<string, RefOperation | undefined>>();

/** The nearest operation of the reference to `key`: the most leading static segments in common, the same template first. */
export function nearestOperation(reference: FamilyReference, key: string): RefOperation | undefined {
  let known = NEAREST.get(reference.model);
  if (!known) NEAREST.set(reference.model, (known = new Map()));
  if (known.has(key)) return known.get(key);
  let best: { operation: RefOperation; score: number } | undefined;
  const holes = (path: string): string => path.replace(/\{[^}]*\}/g, "{}").toLowerCase();
  for (const operation of referenceOperations(reference.model)) {
    // The same template written with another verb first (the PATCH a PUT should have been), then the longest shared prefix.
    const score = sharedPrefix(pathOf(key), operation.path) * 2 + (holes(operation.path) === holes(pathOf(key)) ? 1 : 0);
    if (score > 0 && (!best || score > best.score)) best = { operation, score };
  }
  known.set(key, best?.operation);
  return best?.operation;
}

/** The first reference operation per key, per reference model: a finding's operation looked up without a scan. */
const BY_KEY = new WeakMap<ReferenceModel, Map<string, RefOperation>>();

function operationOf(reference: ReferenceModel, key: string): RefOperation | undefined {
  let byKey = BY_KEY.get(reference);
  if (!byKey) {
    byKey = new Map();
    for (const operation of referenceOperations(reference)) if (!byKey.has(operation.key)) byKey.set(operation.key, operation);
    BY_KEY.set(reference, byKey);
  }
  return byKey.get(key);
}

/** The first judged fact per "VERB shape" (the shape lowercased), per model: the consensus side asks every member for every finding. */
const FIRST_BY_SHAPE = new WeakMap<SdkModel, Map<string, RequestFact>>();

/** The first judged fact of `model` whose verb and lowercased pathShape make `shape`, as a scan of judgedRequests finds it. */
export function firstFactOfShape(model: SdkModel, shape: string): RequestFact | undefined {
  let byShape = FIRST_BY_SHAPE.get(model);
  if (!byShape) {
    byShape = new Map();
    for (const row of judgedRequests(model)) {
      const at = `${row.verb} ${pathShape(row.pathTemplate).toLowerCase()}`;
      if (!byShape.has(at)) byShape.set(at, row);
    }
    FIRST_BY_SHAPE.set(model, byShape);
  }
  return byShape.get(shape);
}

/**
 * A consensus file name, `<label>:<file>` as PR 4 writes a consensus row (src/read/reference.ts): the member label and
 * the place inside that member's folder. Undefined for any other name or a line below 1.
 */
export function memberFile(file: string | undefined, line: number | undefined): { label: string; at: SourceRef } | undefined {
  const split = file?.indexOf(":") ?? -1;
  if (!file || split <= 0 || !line || line <= 0) return undefined;
  return { label: file.slice(0, split), at: { file: file.slice(split + 1), line } };
}

/** A consensus row's place: the member label and the file inside its folder. */
function memberPlace(operation: RefOperation): { label: string; at: SourceRef } | undefined {
  return "file" in operation.source ? memberFile(operation.source.file, operation.source.line) : undefined;
}

/**
 * Consensus side: the line of the other SDK that sends the operation (or, for a route the other SDKs do not send, the
 * nearest one they do), found the same way as the SDK side. The file is written `<label>:<file>`, as PR 4 writes a
 * consensus row, so the line can be opened in that member's folder.
 */
function consensusRouteEvidence(claim: Exclude<RequestClaim, { kind: "sends" }>, finding: Finding, reference: FamilyReference, members: Members, own: string): Evidence | undefined {
  const key = finding.operationKey;
  const segment = key ? firstSegment(key) : undefined;
  if (!key || !segment) return undefined;
  const memberText = (item: Evidence): string | undefined => {
    const place = memberFile(item.file, item.line);
    return place ? members.get(place.label)?.lines.text(place.at) : undefined;
  };
  if (finding.evidence.some((item) => item.source === "consensus" && (memberText(item) ?? "").includes(segment))) return undefined;
  const operation = claim.kind === "undocumented" ? nearestOperation(reference, key) : operationOf(reference.model, claim.operationKey);
  if (!operation) return undefined;
  // Another member that sends the operation first (the row names only its first voter, which may be this surface).
  const shape = `${operation.method} ${pathShape(operation.path).toLowerCase()}`;
  for (const [label, member] of [...members].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    if (label === own) continue;
    const fact = firstFactOfShape(member.model, shape);
    const found = fact ? routeLine(fact, segment, member.lines) : undefined;
    if (found) return consensusItem(finding, claim, operation, key, label, found);
  }
  const place = memberPlace(operation);
  const member = place ? members.get(place.label) : undefined;
  if (!place || !member) return undefined;
  const fact = judgedRequests(member.model).find((row) => row.site.file === place.at.file && row.site.line === place.at.line && row.verb === operation.method);
  const text = member.lines.text(place.at);
  const found = fact ? routeLine(fact, segment, member.lines) : text !== undefined && text.includes(segment) ? { at: place.at, text } : spanLine(place.at, segment, member.lines);
  return found ? consensusItem(finding, claim, operation, key, place.label, found) : undefined;
}

function consensusItem(finding: Finding, claim: Exclude<RequestClaim, { kind: "sends" }>, operation: RefOperation, key: string, label: string, found: { at: SourceRef; text: string }): Evidence {
  const excerpt = claim.kind === "undocumented" ? `nearest operation the other SDKs send: ${operation.key} (${label}); ${key} is not among them` : found.text;
  return { class: finding.evidenceClass, source: "consensus", file: `${label}:${found.at.file}`, line: found.at.line, excerpt };
}

/** Reference side: the line the reference writes the operation on or, for a route it lacks, its nearest operation. */
function referenceRouteEvidence(claim: Exclude<RequestClaim, { kind: "sends" }>, finding: Finding, reference: FamilyReference, members: Members, own: string): Evidence | undefined {
  if (reference.model.kind === "sdk-consensus") return consensusRouteEvidence(claim, finding, reference, members, own);
  if (!reference.lines) return undefined;
  const side = referenceSide(reference);
  const key = finding.operationKey;
  const segment = key ? firstSegment(key) : undefined;
  if (!key || !segment) return undefined;
  if (claim.kind !== "undocumented") {
    const at = reference.lines.get(claim.operationKey);
    if (!at || at.line <= 0) return undefined;
    return { class: finding.evidenceClass, source: side, file: at.file, line: at.line, excerpt: claim.operationKey };
  }
  const best = nearestOperation(reference, key);
  const at = best ? reference.lines.get(best.key) : undefined;
  if (!best || !at || at.line <= 0) return undefined;
  return { class: finding.evidenceClass, source: side, file: at.file, line: at.line, excerpt: `nearest operation the ${referenceName(reference)} declares: ${best.key}; ${key} is not declared` };
}

/** The finding with the route items added. Same fingerprint, same evidence class. */
function withRouteEvidence(finding: Finding, added: ReadonlyArray<Evidence | undefined>): Finding {
  const extra = added.filter((item): item is Evidence => item !== undefined);
  if (!extra.length) return finding;
  const { fingerprint: _print, evidenceClass: _class, ...rest } = finding;
  void _print;
  void _class;
  return makeFinding({ ...rest, evidence: [...finding.evidence, ...extra] });
}

/** Where the reference says an operation is deprecated: the spec's line, or the docs page's endpoint line and its note. */
function deprecationEvidence(reference: FamilyReference, ctx: ProbeContext, key: string, evidenceClass: EvidenceClass): Evidence[] {
  const out: Evidence[] = [];
  if (reference.model.kind === "spec" && referenceOperations(reference.model).some((operation) => operation.key === key && operation.deprecated)) {
    const at = reference.lines?.get(key);
    out.push({ class: evidenceClass, source: "spec", ...(at ? { file: at.file, ...(at.line > 0 ? { line: at.line } : {}) } : {}), excerpt: `${key} is marked deprecated: true` });
  }
  if (ctx.docs) {
    for (const operation of referenceOperations(ctx.docs.reference)) {
      if (referenceKeyOf(reference.model, operation.key) !== key) continue;
      const note = ctx.docs.deprecated.get(operation.key);
      if (!note) continue;
      const at = "file" in operation.source ? operation.source : undefined;
      if (at && at.line > 0) out.push({ class: evidenceClass, source: "docs", file: at.file, line: at.line, excerpt: note.text });
      out.push({ class: evidenceClass, source: "docs", file: note.file, line: note.line, excerpt: note.text });
    }
  }
  if (!out.length) {
    const at = reference.lines?.get(key);
    out.push({ class: evidenceClass, source: referenceSide(reference), ...(at ? { file: at.file, ...(at.line > 0 ? { line: at.line } : {}) } : {}), excerpt: `${key} is deprecated in the ${referenceName(reference)}` });
  }
  return out;
}

function provenanceClass(finding: Finding | undefined): EvidenceClass {
  return finding?.evidenceClass ?? "static-resolved";
}

/** A sends claim on a deprecated reference operation: the one finding kind this adapter makes itself (tool org). */
function deprecatedStillShipped(claim: Extract<RequestClaim, { kind: "sends" }>, ctx: ProbeContext, reference: FamilyReference, read: ReadResult, lines: Lines): Finding {
  const viewId = viewIdOf(read);
  const model = read.model;
  const segment = firstSegment(claim.operationKey) ?? "";
  // The class the reader established the request with: the same rule claimToFinding uses (the weakest field).
  const probe = claimToFinding({ kind: "undocumented", surface: claim.surface, fact: claim.facts[0]! }, { tool: "fleet", subject: viewId, reference: reference.model, model });
  const evidenceClass = provenanceClass(probe);
  const sdk: Evidence[] = claim.facts.slice(0, 5).map((fact) => {
    const place = routeLine(fact, segment, lines);
    const at = place?.at ?? fact.site;
    return { class: evidenceClass, source: viewId, file: at.file, line: at.line, anchor: place?.symbol ?? fact.impl, excerpt: place?.text ?? lines.text(fact.site) ?? `${fact.impl} sends ${fact.verb} ${fact.pathTemplate}` };
  });
  return makeFinding({
    tool: "org",
    code: "LS-ORG-DEPRECATED-STILL-SHIPPED",
    kind: "deprecated-still-shipped",
    claim: `${model.label} still sends ${claim.operationKey}, which the ${referenceName(reference)} marks deprecated.`,
    blame: "sdk",
    subject: viewId,
    operationKey: claim.operationKey,
    evidence: [...sdk, ...deprecationEvidence(reference, ctx, claim.operationKey, evidenceClass)],
    severity: "medium",
    confidence: probe.confidence,
  });
}

/** The not-judged row of a read the reader abstained on. Its evidence is PR 4's not-judged finding's. */
export function abstainRow(family: string, surface: string, probe: string, read: ReadResult): NotJudged | undefined {
  const abstain = read.model.abstain;
  if (!abstain) return undefined;
  const finding = notJudgedFinding(read.model, { tool: "fleet", subject: viewIdOf(read) });
  return { family, surface, probe, code: abstain.code, side: NOT_JUDGED_SIDE[abstain.code], detail: abstain.detail, evidence: finding.evidence };
}

function candidateOf(claim: Exclude<RequestClaim, { kind: "sends" }>, finding: Finding, family: string, surface: string, reference: FamilyReference): Candidate {
  const base = { finding, family, surface: finding.subject === "docs" ? "docs" : surface, ...(finding.operationKey ? { operationKey: finding.operationKey as OperationKey } : {}) };
  switch (claim.kind) {
    case "absent":
      return { ...base, detail: { kind: "absence", proof: claim.proof } };
    case "verbDiffers": {
      const operation = operationOf(reference.model, claim.operationKey);
      return { ...base, detail: { kind: "request", fact: claim.fact, referenceVerbs: [...claim.referenceVerbs], ...(operation ? { referencePath: operation.path } : {}) } };
    }
    case "pathDiffers": {
      const operation = operationOf(reference.model, claim.operationKey);
      return { ...base, detail: { kind: "request", fact: claim.fact, ...(operation ? { referencePath: operation.path } : {}) } };
    }
    case "paramDiffers":
      return { ...base, detail: { kind: "request", fact: claim.facts[0]! } };
    case "undocumented":
      return { ...base, detail: { kind: "request", fact: claim.fact } };
  }
}

/**
 * The sdk-sends-reference probe: for each read surface of the family, its abstain as a not-judged row, or its claims
 * against the family's reference as candidates. Without a reference it adds nothing (the pipeline writes the
 * no-reference row once for the family). Surfaces are taken in id order.
 */
export const adapter: SourceAdapter = async (ctx, probe) => {
  const candidates: Candidate[] = [];
  const notJudged: NotJudged[] = [];
  const reference = ctx.reference;
  const entries = [...ctx.reads.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const judgedModels = entries.map(([, read]) => read.model).filter(isJudged);
  const readers = new Map(entries.map(([surface, read]) => [surface, sourceLines(rootOf(read))]));
  const members: Members = new Map(entries.filter(([, read]) => isJudged(read.model)).map(([surface, read]) => [read.model.label, { model: read.model, lines: { text: readers.get(surface)! } }]));
  for (const [surface, read] of entries) {
    const row = abstainRow(ctx.family.id, surface, probe.id, read);
    if (row) {
      notJudged.push(row);
      continue;
    }
    if (!reference) continue;
    const model = read.model;
    const viewId = viewIdOf(read);
    const reader = readers.get(surface)!;
    const lines: Lines = { text: reader };
    const claims = claimSetFor(read, reference.model, judgedModels.filter((other) => other !== model));
    for (const claim of claims.claims) {
      if (claim.kind === "sends") {
        if (reference.deprecated.has(claim.operationKey)) {
          const finding = deprecatedStillShipped(claim, ctx, reference, read, lines);
          candidates.push({ finding, family: ctx.family.id, surface, operationKey: claim.operationKey, detail: { kind: "request", fact: claim.facts[0]! } });
        }
        continue;
      }
      const raw = claimToFinding(claim, { tool: "fleet", subject: viewId, reference: reference.model, model, excerpt: reader });
      const finding = withRouteEvidence(raw, [sdkRouteEvidence(claim, raw, viewId, model, lines), referenceRouteEvidence(claim, raw, reference, members, model.label)]);
      candidates.push(candidateOf(claim, finding, ctx.family.id, surface, reference));
    }
  }
  return { candidates, notJudged };
};
