// Voices, disagreements and who is stale (design PR 9 sections 3.2 and 4.6). Types and blameKind are
// written by stage T0; stage B1 (b1-triangulate) writes triangulate() and the sentences (WHY).
//
// The hard part is saying nothing when nothing decides. Two voices that differ, with no version to order them,
// are a disagreement with no stale side (decision 6): the text names both and blames neither. A blame needs a
// majority of independent voices, the live API with a second voice, or a strictly older declared version, and
// both sides must reach minEvidence. Artifacts with one lineage are one voice, so a generator's five SDKs cannot
// outvote the spec they were all built from.
import { EVIDENCE_CLASSES } from "../findings/evidence.js";
import type { Blame, Confidence, EvidenceClass } from "../findings/types.js";
import type { OperationKey } from "../match/key.js";
import { claimKeyOf, type ArtifactClaim, type ArtifactId, type ClaimAspect, type ClaimKey, type ClaimValue, type LineageFacts } from "./claims.js";

export type BlameRule =
  | "agree" // one value; not a disagreement
  | "minority-of-three" // at least 3 voices, exactly one voice differs from at least 2 that agree
  | "api-corroborated" // the live API and at least one other voice agree; every voice that differs is blamed
  | "documents-against-api" // at least 2 independent voices agree and the live API differs; the API is blamed
  | "version-precedence" // 2 voices; both declare an API version or a release date and one is older
  | "self-contradiction" // one artifact says two things (two tabs of one docs example)
  | "two-voices" // 2 voices, nothing decides
  | "tie" // more than 2 voices, no single minority
  | "low-evidence"; // a blame would rest on evidence weaker than static-resolved

export interface Voice {
  lineage: string;
  artifacts: ArtifactId[];
  value: ClaimValue;
  strongest: EvidenceClass;
  claims: ArtifactClaim[];
}

export interface BlameVerdict {
  rule: BlameRule;
  /** Artifacts named as stale. Empty for two-voices, tie and low-evidence. */
  blamed: ArtifactId[];
  /** Kernel blame for the finding: the kind of the blamed artifact, or "ambiguous". */
  blame: Blame;
  /** The value the artifacts that are not blamed hold. Absent when nothing is blamed. */
  consensus?: ClaimValue;
  confidence: Confidence;
  /** One sentence, built from wording.ts. */
  why: string;
}

export interface Disagreement {
  key: ClaimKey;
  voices: Voice[];
  verdict: BlameVerdict;
}

export interface TriangulateOptions {
  /** Reference operations marked deprecated: an absent operation claim on these is dropped, not counted. */
  deprecated?: ReadonlySet<OperationKey>;
  /** Evidence a blamed side and its opposing side must both reach. Default "static-resolved". */
  minEvidence?: EvidenceClass;
  /** API versions and release dates per artifact, for version-precedence. Added by B1: claims carry no version. */
  facts?: LineageFacts;
}

/** Aspects the live API shows on the wire. Whether an operation is deprecated is a document's statement only. */
const WIRE_OBSERVABLE: ReadonlySet<ClaimAspect> = new Set<ClaimAspect>(["operation", "method", "path", "query-param", "body-field", "response-field", "required", "enum-value", "type", "auth", "status"]);

function rank(evidenceClass: EvidenceClass): number {
  const index = EVIDENCE_CLASSES.indexOf(evidenceClass);
  return index === -1 ? EVIDENCE_CLASSES.length : index;
}

function strongestOf(classes: readonly EvidenceClass[]): EvidenceClass {
  let best: EvidenceClass = "inferred";
  for (const value of classes) if (rank(value) < rank(best)) best = value;
  return best;
}

function valueId(value: ClaimValue): string {
  return JSON.stringify(value);
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** A total order on claims, so the output never depends on the input order. */
function compareClaims(a: ArtifactClaim, b: ArtifactClaim): number {
  return compareText(a.artifact, b.artifact) || rank(a.evidenceClass) - rank(b.evidenceClass) || compareText(JSON.stringify(a), JSON.stringify(b));
}

function sortedUnique<T extends string>(values: Iterable<T>): T[] {
  return [...new Set(values)].sort(compareText);
}

function voiceOf(lineage: string, claims: ArtifactClaim[]): Voice {
  const sorted = [...claims].sort(compareClaims);
  const first = sorted[0] as ArtifactClaim;
  return {
    lineage,
    artifacts: sortedUnique(sorted.map((claim) => claim.artifact)),
    value: first.value,
    strongest: strongestOf(sorted.map((claim) => claim.evidenceClass)),
    claims: sorted,
  };
}

/**
 * Claims grouped by lineage into voices. A lineage whose artifacts hold different values (a generated SDK that no
 * longer matches the spec it names) no longer speaks as one: it is split by value, and each part is a voice.
 */
function voicesOf(claims: readonly ArtifactClaim[]): Voice[] {
  const byLineage = new Map<string, ArtifactClaim[]>();
  for (const claim of claims) {
    const list = byLineage.get(claim.lineage) ?? [];
    list.push(claim);
    byLineage.set(claim.lineage, list);
  }
  const voices: Voice[] = [];
  for (const [lineage, list] of byLineage) {
    const byValue = new Map<string, ArtifactClaim[]>();
    for (const claim of list) {
      const id = valueId(claim.value);
      byValue.set(id, [...(byValue.get(id) ?? []), claim]);
    }
    if (byValue.size === 1) voices.push(voiceOf(lineage, list));
    else for (const [id, part] of byValue) voices.push(voiceOf(`${lineage}|${id}`, part));
  }
  return voices.sort((a, b) => compareText(a.lineage, b.lineage) || compareText(valueId(a.value), valueId(b.value)));
}

/* ------------------------------------------------------------------------------------------------------------
 * Versions, for version-precedence.
 * ---------------------------------------------------------------------------------------------------------- */

interface Declared {
  apiVersion?: string;
  date?: string;
}

/** Negative when a is older, positive when newer, 0 when equal, undefined when the two cannot be compared. */
export function compareVersions(a: string, b: string): number | undefined {
  const left = a.trim().replace(/^v/i, "");
  const right = b.trim().replace(/^v/i, "");
  const date = /^\d{4}-\d{2}-\d{2}/;
  if (date.test(left) && date.test(right)) return compareText(left.slice(0, 10), right.slice(0, 10));
  const parts = (text: string): number[] | undefined => {
    const split = text.split(/[.-]/);
    return split.every((part) => /^\d+$/.test(part)) ? split.map(Number) : undefined;
  };
  const x = parts(left);
  const y = parts(right);
  if (!x || !y) return undefined;
  for (let index = 0; index < Math.max(x.length, y.length); index += 1) {
    const difference = (x[index] ?? 0) - (y[index] ?? 0);
    if (difference !== 0) return difference;
  }
  return 0;
}

function compareDates(a: string, b: string): number | undefined {
  const x = Date.parse(a);
  const y = Date.parse(b);
  return Number.isFinite(x) && Number.isFinite(y) ? x - y : undefined;
}

/** The newest version and date any artifact of the voice declares. */
function declaredBy(voice: Voice, facts: LineageFacts | undefined): Declared {
  const out: Declared = {};
  for (const artifact of voice.artifacts) {
    const own = artifact === "spec" ? { apiVersion: facts?.spec?.apiVersion, date: facts?.spec?.changedAt } : artifact === "api" ? {} : { apiVersion: facts?.built[artifact]?.apiVersion, date: facts?.built[artifact]?.releasedAt };
    if (own.apiVersion && (!out.apiVersion || (compareVersions(own.apiVersion, out.apiVersion) ?? 0) > 0)) out.apiVersion = own.apiVersion;
    if (own.date && (!out.date || (compareDates(own.date, out.date) ?? 0) > 0)) out.date = own.date;
  }
  return out;
}

/** The older of two voices with what each declares, or undefined when both do not declare comparable values. */
function olderOf(a: Voice, b: Voice, facts: LineageFacts | undefined): { older: Voice; newer: Voice; olderSays: string; newerSays: string } | undefined {
  const x = declaredBy(a, facts);
  const y = declaredBy(b, facts);
  let order: number | undefined;
  let says: [string, string] | undefined;
  if (x.apiVersion && y.apiVersion) {
    order = compareVersions(x.apiVersion, y.apiVersion);
    says = [`version ${x.apiVersion}`, `version ${y.apiVersion}`];
  } else if (x.date && y.date) {
    order = compareDates(x.date, y.date);
    says = [`released ${x.date}`, `released ${y.date}`];
  }
  if (order === undefined || order === 0 || !says) return undefined;
  return order < 0 ? { older: a, newer: b, olderSays: says[0], newerSays: says[1] } : { older: b, newer: a, olderSays: says[1], newerSays: says[0] };
}

/* ------------------------------------------------------------------------------------------------------------
 * Sentences. Every BlameVerdict.why comes from WHY; src/docs/wording.ts (stage F1) imports this table so all
 * wording a company may read is reviewed together. When nothing is blamed the sentence names every side and
 * calls none of them out of date.
 * ---------------------------------------------------------------------------------------------------------- */

/** How an artifact is named in a sentence. */
export function artifactName(artifact: ArtifactId): string {
  if (artifact === "spec") return "the spec";
  if (artifact === "docs") return "the docs";
  if (artifact === "api") return "the live API";
  const colon = artifact.indexOf(":");
  const kind = artifact.slice(0, colon);
  const label = artifact.slice(colon + 1);
  return kind === "sdk" ? `SDK ${label}` : kind === "cli" ? `CLI ${label}` : kind === "mcp" ? `MCP server ${label}` : artifact;
}

function joinNames(names: readonly string[]): string {
  if (names.length <= 1) return names[0] ?? "";
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

/** "the docs and SDK resend-node", with the verb that agrees with it. */
function side(artifacts: readonly ArtifactId[]): { who: string; say: string; is: string } {
  const plural = artifacts.length > 1 || artifacts[0] === "docs";
  return { who: joinNames(artifacts.map(artifactName)), say: plural ? "say" : "says", is: plural ? "are" : "is" };
}

function capital(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function yes(value: ClaimValue, then: string, otherwise: string): string {
  return value === true ? then : value === false ? otherwise : `${then.split(" ")[0]} ${String(value)}`;
}

/** What a value says about a key, as a clause: "GET /emails/{email_id} response has field scheduled_at". */
export function describeClaim(key: ClaimKey, value: ClaimValue): string {
  const op = key.operation;
  const name = key.name ?? "";
  switch (key.aspect) {
    case "operation":
      return `${op} ${yes(value, "exists", "does not exist")}`;
    case "method":
      return `the verb for ${op} is ${String(value)}`;
    case "path":
      return `the path for ${op} is ${String(value)}`;
    case "query-param":
      return `${op} ${yes(value, "accepts", "does not accept")} query parameter ${name}`;
    case "body-field":
      return `the ${op} request body ${yes(value, "has", "has no")} field ${name}`;
    case "response-field":
      return `the ${op} response ${yes(value, "has", "has no")} field ${name}`;
    case "required":
      return `${name} on ${op} is ${value === true ? "required" : value === false ? "optional" : String(value)}`;
    case "enum-value": {
      const split = name.indexOf("=");
      const field = split > 0 ? name.slice(0, split) : name;
      const literal = split > 0 ? name.slice(split + 1) : "";
      return `${field} on ${op} ${yes(value, "accepts", "does not accept")} ${JSON.stringify(literal)}`;
    }
    case "type":
      return `${name} on ${op} is of type ${String(value)}`;
    case "auth":
      return `${op} ${value === "none" ? "needs no credential" : value === "required" ? "needs a credential" : `has auth ${String(value)}`}`;
    case "status":
      return `${op} answers ${String(value)} on success`;
    case "deprecated":
      return `${op} is ${value === true ? "deprecated" : value === false ? "not deprecated" : String(value)}`;
  }
}

export interface WhyInput {
  key: ClaimKey;
  voices: readonly Voice[];
  blamed: readonly ArtifactId[];
  consensus?: ClaimValue;
  minEvidence: EvidenceClass;
  /** version-precedence only. */
  versions?: { older: string; newer: string };
}

/** Every side by value, in voice order: [artifacts, value]. */
function sidesOf(voices: readonly Voice[]): Array<{ artifacts: ArtifactId[]; value: ClaimValue }> {
  const byValue = new Map<string, { artifacts: ArtifactId[]; value: ClaimValue }>();
  for (const voice of voices) {
    const id = valueId(voice.value);
    const entry = byValue.get(id) ?? { artifacts: [], value: voice.value };
    entry.artifacts = sortedUnique([...entry.artifacts, ...voice.artifacts]);
    byValue.set(id, entry);
  }
  return [...byValue.values()];
}

function sideSays(input: WhyInput, artifacts: readonly ArtifactId[], value: ClaimValue): string {
  const named = side(artifacts);
  return `${named.who} ${named.say} ${describeClaim(input.key, value)}`;
}

/** Clauses joined: "a, and b" for two, "a; b; and c" for more. */
function joinClauses(clauses: readonly string[]): string {
  if (clauses.length <= 1) return clauses[0] ?? "";
  if (clauses.length === 2) return `${clauses[0]}, and ${clauses[1]}`;
  return `${clauses.slice(0, -1).join("; ")}; and ${clauses[clauses.length - 1]}`;
}

/** Each side's statement, joined: "the docs say X, and the spec says Y". Names every side. */
function everySide(input: WhyInput): string {
  return joinClauses(sidesOf(input.voices).map((entry) => sideSays(input, entry.artifacts, entry.value)));
}

function blamedSide(input: WhyInput): { artifacts: ArtifactId[]; value: ClaimValue } | undefined {
  const blamed = new Set(input.blamed);
  return sidesOf(input.voices.filter((voice) => voice.artifacts.some((artifact) => blamed.has(artifact)))).map((entry) => ({ ...entry, artifacts: entry.artifacts.filter((artifact) => blamed.has(artifact)) }))[0];
}

function holdingSide(input: WhyInput): ArtifactId[] {
  const blamed = new Set(input.blamed);
  return sortedUnique(input.voices.flatMap((voice) => (voice.artifacts.some((artifact) => blamed.has(artifact)) ? [] : voice.artifacts)));
}

export const WHY: Readonly<Record<BlameRule, (input: WhyInput) => string>> = {
  agree: (input) => `${capital(joinNames(sortedUnique(input.voices.flatMap((voice) => voice.artifacts)).map(artifactName)))} agree that ${describeClaim(input.key, input.voices[0]?.value ?? null)}.`,
  "minority-of-three": (input) => {
    const minority = blamedSide(input);
    const out = side(input.blamed);
    return `${capital(sideSays(input, holdingSide(input), input.consensus ?? null))}, and only ${sideSays(input, input.blamed, minority?.value ?? null)}, so ${out.who} ${out.is} out of date.`;
  },
  "api-corroborated": (input) => {
    const others = holdingSide(input).filter((artifact) => artifact !== "api");
    const out = side(input.blamed);
    const differing = sidesOf(input.voices.filter((voice) => voice.artifacts.some((artifact) => input.blamed.includes(artifact)))).map((entry) => sideSays(input, entry.artifacts, entry.value));
    return `The live API and ${joinNames(others.map(artifactName))} agree that ${describeClaim(input.key, input.consensus ?? null)}, but ${joinClauses(differing)}, so ${out.who} ${out.is} out of date.`;
  },
  "documents-against-api": (input) => {
    const api = input.voices.find((voice) => voice.artifacts.includes("api"));
    return `${capital(sideSays(input, holdingSide(input), input.consensus ?? null))}, but the live API answers that ${describeClaim(input.key, api?.value ?? null)}, so the live API differs from what is documented.`;
  },
  "version-precedence": (input) => {
    const older = blamedSide(input);
    const newer = holdingSide(input);
    const out = side(input.blamed);
    return `${capital(side(newer).who)} (${input.versions?.newer ?? "newer"}) ${side(newer).say} ${describeClaim(input.key, input.consensus ?? null)}, and ${out.who} (${input.versions?.older ?? "older"}) ${out.say} ${describeClaim(input.key, older?.value ?? null)}; ${out.who} ${out.is} the older, so out of date.`;
  },
  "self-contradiction": (input) => {
    const out = side(input.blamed);
    const values = sidesOf(input.voices.filter((voice) => voice.artifacts.some((artifact) => input.blamed.includes(artifact)))).map((entry) => describeClaim(input.key, entry.value));
    return `${capital(out.who)} ${out.say} both that ${joinNames(values)}.`;
  },
  "two-voices": (input) => `${capital(everySide(input))}; nothing decides which one is out of date.`,
  tie: (input) => `${capital(everySide(input))}; no single side is outnumbered, so none is named out of date.`,
  "low-evidence": (input) => `${capital(everySide(input))}; one side rests on evidence weaker than ${input.minEvidence}, so none is named out of date.`,
};

/* ------------------------------------------------------------------------------------------------------------
 * The verdict.
 * ---------------------------------------------------------------------------------------------------------- */

interface Decision {
  rule: BlameRule;
  blamed: ArtifactId[];
  consensus?: ClaimValue;
  versions?: { older: string; newer: string };
}

function artifactsOf(voices: readonly Voice[]): ArtifactId[] {
  return sortedUnique(voices.flatMap((voice) => voice.artifacts));
}

function decide(aspect: ClaimAspect, voices: readonly Voice[], facts: LineageFacts | undefined): Decision {
  const groups = new Map<string, Voice[]>();
  for (const voice of voices) groups.set(valueId(voice.value), [...(groups.get(valueId(voice.value)) ?? []), voice]);
  const api = voices.find((voice) => voice.lineage === "api");
  const undecided = (): Decision => ({ rule: voices.length > 2 ? "tie" : "two-voices", blamed: [] });

  if (api && WIRE_OBSERVABLE.has(aspect)) {
    const same = voices.filter((voice) => voice !== api && valueId(voice.value) === valueId(api.value));
    const other = voices.filter((voice) => valueId(voice.value) !== valueId(api.value));
    if (same.length > 0) return { rule: "api-corroborated", blamed: artifactsOf(other), consensus: api.value };
    const otherValues = new Set(other.map((voice) => valueId(voice.value)));
    if (other.length >= 2 && otherValues.size === 1) return { rule: "documents-against-api", blamed: ["api"], consensus: (other[0] as Voice).value };
    return undecided();
  }
  if (voices.length >= 3 && groups.size === 2) {
    const [first, second] = [...groups.values()] as [Voice[], Voice[]];
    const minority = first.length === 1 && second.length >= 2 ? first : second.length === 1 && first.length >= 2 ? second : undefined;
    const majority = minority === first ? second : first;
    if (minority) return { rule: "minority-of-three", blamed: artifactsOf(minority), consensus: (majority[0] as Voice).value };
  }
  if (voices.length === 2) {
    const [a, b] = voices as [Voice, Voice];
    const order = olderOf(a, b, facts);
    if (order) return { rule: "version-precedence", blamed: [...order.older.artifacts], consensus: order.newer.value, versions: { older: order.olderSays, newer: order.newerSays } };
    return { rule: "two-voices", blamed: [] };
  }
  return undecided();
}

function confidenceOf(rule: BlameRule, voices: readonly Voice[], blamedVoices: readonly Voice[]): Confidence {
  const api = voices.find((voice) => voice.lineage === "api");
  switch (rule) {
    case "api-corroborated":
    case "documents-against-api":
      return api?.strongest === "executed-wire" ? "certain" : "high";
    case "minority-of-three":
      return voices.every((voice) => rank(voice.strongest) <= rank("static-resolved")) ? "high" : "medium";
    case "version-precedence":
      return "medium";
    case "self-contradiction":
      return blamedVoices.every((voice) => rank(voice.strongest) <= rank("static-resolved")) ? "high" : "medium";
    default:
      return "low";
  }
}

function verdictOf(key: ClaimKey, voices: readonly Voice[], decision: Decision, minEvidence: EvidenceClass): BlameVerdict {
  let { rule, blamed, consensus } = decision;
  const blamedSet = new Set(blamed);
  const blamedVoices = voices.filter((voice) => voice.artifacts.some((artifact) => blamedSet.has(artifact)));
  if (blamed.length > 0 && rule !== "self-contradiction") {
    const opposing = voices.filter((voice) => !blamedVoices.includes(voice));
    const blamedWeakest = blamedVoices.reduce((worst, voice) => Math.max(worst, rank(voice.strongest)), -1);
    const opposingBest = rank(strongestOf(opposing.map((voice) => voice.strongest)));
    if (blamedWeakest > rank(minEvidence) || opposing.length === 0 || opposingBest > rank(minEvidence)) {
      rule = "low-evidence";
      blamed = [];
      consensus = undefined;
    }
  }
  const kinds = new Set(blamed.map(blameKind));
  const blame: Blame = kinds.size === 1 ? (blameKind(blamed[0] as ArtifactId)) : "ambiguous";
  const input: WhyInput = { key, voices, blamed, minEvidence, ...(consensus !== undefined ? { consensus } : {}), ...(decision.versions && rule === "version-precedence" ? { versions: decision.versions } : {}) };
  return {
    rule,
    blamed,
    blame,
    ...(blamed.length > 0 && consensus !== undefined ? { consensus } : {}),
    confidence: confidenceOf(rule, voices, blamedVoices),
    why: WHY[rule](input),
  };
}

function keyOf(claim: ArtifactClaim): ClaimKey {
  return { operation: claim.operation, aspect: claim.aspect, ...(claim.name ? { name: claim.name } : {}) };
}

/**
 * The verdict for every key the claims raise (section 4.6). Claims are grouped by claimKeyOf; on each key:
 * absent-operation claims on a deprecated operation are dropped; an artifact that holds two values contradicts
 * itself and is blamed for that (self-contradiction); otherwise one voice is counted in `singleVoice`, voices
 * that agree in `agreed`, and every key with two or more values is a Disagreement. Output is sorted by key, so
 * the same claims in any order give the same result.
 */
export function triangulate(claims: readonly ArtifactClaim[], options: TriangulateOptions = {}): { disagreements: Disagreement[]; agreed: number; singleVoice: number } {
  const minEvidence = options.minEvidence ?? "static-resolved";
  const byKey = new Map<string, ArtifactClaim[]>();
  for (const claim of claims) {
    if (claim.aspect === "operation" && claim.value === false && options.deprecated?.has(claim.operation)) continue;
    const id = claimKeyOf(claim);
    const list = byKey.get(id) ?? [];
    list.push(claim);
    byKey.set(id, list);
  }
  const disagreements: Disagreement[] = [];
  let agreed = 0;
  let singleVoice = 0;
  for (const id of [...byKey.keys()].sort(compareText)) {
    const list = byKey.get(id) as ArtifactClaim[];
    const key = keyOf(list[0] as ArtifactClaim);
    const voices = voicesOf(list);
    const perArtifact = new Map<ArtifactId, Set<string>>();
    for (const claim of list) perArtifact.set(claim.artifact, (perArtifact.get(claim.artifact) ?? new Set()).add(valueId(claim.value)));
    const contradicting = sortedUnique([...perArtifact].filter(([, values]) => values.size > 1).map(([artifact]) => artifact));
    if (contradicting.length > 0) {
      disagreements.push({ key, voices, verdict: verdictOf(key, voices, { rule: "self-contradiction", blamed: contradicting }, minEvidence) });
      continue;
    }
    if (voices.length === 1) {
      singleVoice += 1;
      continue;
    }
    if (new Set(voices.map((voice) => valueId(voice.value))).size === 1) {
      agreed += 1;
      continue;
    }
    disagreements.push({ key, voices, verdict: verdictOf(key, voices, decide(key.aspect, voices, options.facts), minEvidence) });
  }
  return { disagreements, agreed, singleVoice };
}

/** The kernel blame of an artifact: "spec" -> spec, "docs" -> docs, "api" -> api, "sdk:*" -> sdk, "cli:*" -> cli, "mcp:*" -> mcp. */
export function blameKind(artifact: ArtifactId): Blame {
  if (artifact === "spec" || artifact === "docs" || artifact === "api") return artifact;
  const kind = artifact.slice(0, artifact.indexOf(":"));
  if (kind === "sdk" || kind === "cli" || kind === "mcp") return kind;
  // ArtifactId admits nothing else; a value cast past the type names no stale side.
  return "ambiguous";
}
