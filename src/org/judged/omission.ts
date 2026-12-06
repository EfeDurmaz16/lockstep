// The intentional-omission prior (design PR 10 sections 3.5 and 4.3): deterministic, applied to every
// endpoint-missing-in-sdk candidate. A candidate it catches is never counted as drift and never reaches the score; it
// becomes a fact row with the reason only when its absence clears the evidence check and the show rule (run.ts), and
// otherwise stays hidden with the ruling kept, so no unmeasured absence is printed as a fact.
import type { Evidence } from "../../findings/index.js";
import type { ReadResult } from "../../read/index.js";
import { isJudged } from "../../read/model.js";
import { isRecord } from "../../source/json.js";
import type { OrgFact } from "../facts.js";
import { annotationMatches, OMISSION_ANNOTATION_REASONS, type AnnotationFile } from "./annotations.js";
import { judgedKindOf } from "./kinds.js";
import type { FamilyReference } from "./reference.js";
import { attemptsOperation } from "./sources/reader.js";
import type { Candidate } from "./types.js";

export type OmissionReason =
  | "absent-in-all-siblings" // every SDK of the family was read and judged (at least 2), and none sends it
  | "marked-internal" // x-internal: true, x-hidden, x-private, x-visibility other than "public"
  | "marked-beta-or-preview" // x-beta, x-preview, x-stability beta|preview|alpha|experimental, a tag or path segment named so
  | "deprecated-in-reference" // deprecated: true, or the docs say deprecated
  | "absent-from-answer-key" // the SDK's own generator input or endpoint list omits it and no input lag is known
  | "owner-annotation"; // an annotation with reason intentional | internal-endpoint | deprecated-endpoint

export interface SpecMarkers {
  internal: boolean;
  stability?: "beta" | "preview" | "alpha" | "experimental";
  deprecated: boolean;
  /** The extension keys or tag names that set the flags, for evidence. */
  because: string[];
}

export interface OmissionRuling {
  reason: OmissionReason;
  detail: string;
  evidence: Evidence[];
}

type Stability = NonNullable<SpecMarkers["stability"]>;

const INTERNAL_FLAGS = ["x-internal", "x-hidden", "x-private"] as const;
const AUDIENCE_KEYS = ["x-visibility", "x-audience"] as const;
const STABILITY_FLAGS: ReadonlyArray<readonly [string, Stability]> = [
  ["x-beta", "beta"],
  ["x-preview", "preview"],
  ["x-alpha", "alpha"],
  ["x-experimental", "experimental"],
];
const STABILITY_KEYS = ["x-stability", "x-stability-level", "x-lifecycle", "x-maturity"] as const;
const STABILITY_WORDS: ReadonlySet<string> = new Set<Stability>(["beta", "preview", "alpha", "experimental"]);
/** Tag names that mark an operation; "internal" sets the internal flag, the others the stability. */
const MARKER_TAGS: ReadonlySet<string> = new Set(["beta", "preview", "internal", "experimental", "alpha"]);
/** Path segments that mark an operation (design 4.3 lists four words, plus the v1beta form below). */
const MARKER_SEGMENTS: ReadonlySet<string> = new Set(["beta", "preview", "internal", "experimental"]);
const VERSION_STABILITY = /^v\d+(alpha|beta)\d*$/i;

/** An answer key read at least this well may say what the SDK leaves out on purpose. */
const ANSWER_KEY_RECALL_MIN = 0.9;
/** The PR 2 fact kinds that say a surface was built from an older input (the lag exception of 4.3). */
const LAG_FACTS: ReadonlySet<string> = new Set(["generator-input-lag", "api-version-lag"]);


/** true, or the string "true": both are how a vendor writes a flag. */
function flagSet(value: unknown): boolean {
  return value === true || (typeof value === "string" && value.trim().toLowerCase() === "true");
}

function word(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim().toLowerCase() : undefined;
}

/** Reads the markers from the raw operation object and its path item. Pure. */
export function specMarkers(operation: unknown, pathItem: unknown, path: string, tags: readonly string[]): SpecMarkers {
  const because: string[] = [];
  let internal = false;
  let stability: Stability | undefined;
  let deprecated = false;
  const setStability = (value: Stability, why: string): void => {
    stability ??= value;
    because.push(why);
  };
  // The operation object first, then its path item: the first value found for a flag wins, every match is listed.
  for (const [where, node] of [
    ["operation", operation],
    ["path item", pathItem],
  ] as const) {
    if (!isRecord(node)) continue;
    const at = where === "operation" ? "" : " (path item)";
    for (const key of INTERNAL_FLAGS) {
      if (!flagSet(node[key])) continue;
      internal = true;
      because.push(`${key}${at}`);
    }
    for (const key of AUDIENCE_KEYS) {
      const value = word(node[key]);
      if (value === undefined || value === "public") continue;
      internal = true;
      because.push(`${key}=${value}${at}`);
    }
    for (const [key, value] of STABILITY_FLAGS) if (flagSet(node[key])) setStability(value, `${key}${at}`);
    for (const key of STABILITY_KEYS) {
      const value = word(node[key]);
      if (value !== undefined && STABILITY_WORDS.has(value)) setStability(value as Stability, `${key}=${value}${at}`);
    }
    if (flagSet(node.deprecated)) {
      deprecated = true;
      because.push(`deprecated${at}`);
    }
  }
  for (const tag of tags) {
    const name = tag.trim().toLowerCase();
    if (!MARKER_TAGS.has(name)) continue;
    if (name === "internal") {
      internal = true;
      because.push(`tag:${tag}`);
    } else setStability(name as Stability, `tag:${tag}`);
  }
  for (const segment of path.split("/")) {
    const name = segment.toLowerCase();
    if (MARKER_SEGMENTS.has(name)) {
      if (name === "internal") {
        internal = true;
        because.push(`path:${segment}`);
      } else setStability(name as Stability, `path:${segment}`);
      continue;
    }
    const version = VERSION_STABILITY.exec(segment);
    if (version) setStability(version[1]!.toLowerCase() as Stability, `path:${segment}`);
  }
  return { internal, ...(stability ? { stability } : {}), deprecated, because };
}

/** Where the reference writes an operation, as an evidence item of the declared class. */
function referenceLine(reference: FamilyReference, key: string, excerpt: string): Evidence {
  const at = reference.lines?.get(key);
  const source = reference.model.kind === "spec" ? "spec" : reference.model.kind === "docs-derived" ? "docs" : "consensus";
  return { class: "declared", source, ...(at ? { file: at.file, ...(at.line > 0 ? { line: at.line } : {}) } : {}), excerpt };
}

/** A fact of a lag kind that names the surface: the surface was built from an older input. */
export function lagFactFor(facts: readonly OrgFact[], surface: string): OrgFact | undefined {
  return facts.find((fact) => {
    if (!LAG_FACTS.has(fact.kind)) return false;
    const detail = fact.detail;
    if ("surface" in detail && detail.surface === surface) return true;
    return "values" in detail && detail.values.some((value) => value.surface === surface);
  });
}

/**
 * Applies only to candidates of kind endpoint-missing-in-sdk. Returns a ruling, or undefined when none of the conditions
 * holds. `familySdks` lists every SDK surface of the family by id, read or not (run.ts passes it): case 6 needs each of
 * them read and judged, so an SDK that could not be read never counts as one that does not send the operation.
 * The ruling says why an absence is not one SDK's gap; run.ts turns it into a fact row only when the absence itself
 * clears the evidence check and the show rule.
 */
export function omissionRulingFor(
  candidate: Candidate,
  ctx: { reference: FamilyReference; siblings: ReadonlyMap<string, ReadResult>; facts: readonly OrgFact[]; annotations?: AnnotationFile; familySdks?: readonly string[] },
): OmissionRuling | undefined {
  if (judgedKindOf(candidate.finding) !== "endpoint-missing-in-sdk") return undefined;
  const key = candidate.operationKey ?? candidate.finding.operationKey;
  if (!key) return undefined;
  const { reference } = ctx;

  // 1. The owner says so. The caller passes only annotations that have not expired.
  if (ctx.annotations) {
    const target = { surface: candidate.surface, operationKey: key, fingerprint: candidate.finding.fingerprint };
    const hit = ctx.annotations.annotations.find((annotation) => OMISSION_ANNOTATION_REASONS.has(annotation.reason) && annotationMatches(annotation, target));
    if (hit) {
      return {
        reason: "owner-annotation",
        detail: `the owner's annotation says ${key} is left out on purpose (${hit.reason})${hit.note ? `: ${hit.note}` : ""}`,
        evidence: [{ class: "declared", source: "annotation", ...(ctx.annotations.from ? { file: ctx.annotations.from } : {}), excerpt: `${hit.reason}${hit.operation ? ` ${hit.operation}` : ""}${hit.note ? `: ${hit.note}` : ""}` }],
      };
    }
  }

  // 2. The reference itself deprecates it (spec deprecated: true, or a deprecation note in the docs).
  if (reference.deprecated.has(key)) {
    return { reason: "deprecated-in-reference", detail: `the reference marks ${key} deprecated`, evidence: [referenceLine(reference, key, `${key} is deprecated`)] };
  }

  // 3 and 4. Raw spec markers.
  const markers = reference.markers?.get(key);
  if (markers?.internal) {
    return { reason: "marked-internal", detail: `the spec marks ${key} internal (${markers.because.join(", ")})`, evidence: [referenceLine(reference, key, `${key}: ${markers.because.join(", ")}`)] };
  }
  if (markers?.stability) {
    return { reason: "marked-beta-or-preview", detail: `the spec marks ${key} ${markers.stability} (${markers.because.join(", ")})`, evidence: [referenceLine(reference, key, `${key}: ${markers.because.join(", ")}`)] };
  }

  // 5. The SDK's own answer key omits it, unless the surface is known to be built from an older input: then the gap
  //    is a consequence of the lag, not an omission, and groupByCause puts it under the lag finding (the lag exception).
  //    A judged sibling SDK that sends it says the same: the key is older than the reference, and a generation lag is
  //    a defect by the label class rule, so the key's silence is not taken as intent.
  const proof = candidate.detail?.kind === "absence" ? candidate.detail.proof : undefined;
  const keyOmits = proof?.manifest === "omits-it";
  if (keyOmits && lagFactFor(ctx.facts, candidate.surface)) return undefined;
  const sdkReads = [...ctx.siblings.entries()].filter(([, read]) => read.model.kind === "sdk");
  const judgedSdks = sdkReads.filter(([, read]) => isJudged(read.model));
  const sentBySibling = judgedSdks.some(([surface, read]) => surface !== candidate.surface && attemptsOperation(read, reference.model, key));
  const own = ctx.siblings.get(candidate.surface)?.model;
  const key5 = own?.answerKey;
  if (keyOmits && !sentBySibling && key5 && !key5.countOnly && (own?.answerKeyRecall ?? key5.recall) >= ANSWER_KEY_RECALL_MIN) {
    return {
      reason: "absent-from-answer-key",
      detail: `the SDK's own ${key5.kind} (${key5.source}) omits ${key}, and no input lag is known for it`,
      evidence: [{ class: "registry-fact", source: candidate.finding.subject, file: key5.source, excerpt: `${key5.kind} lists ${key5.operations} operations, read at recall ${key5.recall.toFixed(2)}; ${key} is not among them` }],
    };
  }

  // 6. No SDK of the family sends it (or tries to, with another verb or path): at least two, and every SDK of the
  //    family read and judged. An SDK that was not read, or read and not judged, may send it, so then no ruling.
  const judgedIds = new Set(judgedSdks.map(([surface]) => surface));
  const everyJudged = sdkReads.length === judgedSdks.length && (ctx.familySdks ?? []).every((surface) => judgedIds.has(surface));
  if (judgedSdks.length >= 2 && everyJudged && !judgedSdks.some(([, read]) => attemptsOperation(read, reference.model, key))) {
    const names = judgedSdks.map(([surface]) => surface).sort();
    return {
      reason: "absent-in-all-siblings",
      detail: `none of the ${names.length} SDKs of the family sends ${key}, and all ${names.length} were read`,
      evidence: [referenceLine(reference, key, `${key} is in the reference and in none of ${names.join(", ")}`)],
    };
  }
  return undefined;
}
