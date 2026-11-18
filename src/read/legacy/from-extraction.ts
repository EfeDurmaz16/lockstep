// The old extractors' output as request facts, so the reader can judge and claim on today's
// extractors while their replacements are built. A verb read from the words of a longer callee name
// (finalize.ts verbFrom "name") becomes a fact with provenance name-guess, kept in the model and
// marked, and is counted as an unread site with reason name-guess-only: it never reaches a call
// site, a match or a finding. Deleted with the last language that still runs on the old extractors.
import type { LegacyExtraction } from "../../routes/extract.js";
import type { CallSite, ParamEvidence, RouteExtraction, UnparsedSite } from "../../routes/types.js";
import { regionOf } from "../assemble.js";
import type { ProducerOutput } from "../assemble.js";
import { prefixOfSnippet } from "../claims/witness.js";
import { requestId, type Provenance, type RequestFact, type Segment, type UnreadSite } from "../model.js";

/** The ViaStep rule of a legacy fact: the extractor and the site confidence finalize.ts gave it. */
export const LEGACY_RULE = "legacy-extractor";

const PARAMS_PROVENANCE: Record<Exclude<ParamEvidence, "none">, Provenance> = { literal: "literal", type: "constant", helper: "summary", scope: "local" };

/** The reverse of PARAMS_PROVENANCE, for the routes view. */
export function paramsEvidenceOf(provenance: Provenance | undefined): ParamEvidence {
  for (const [evidence, value] of Object.entries(PARAMS_PROVENANCE)) if (value === provenance) return evidence as ParamEvidence;
  return "none";
}

/** "/v1/customers/{id}" as literal and hole segments. */
export function segmentsOf(template: string): Segment[] {
  return template
    .split("/")
    .filter(Boolean)
    .map((part): Segment => {
      const hole = /^\{([^}]*)\}$/.exec(part);
      return hole ? { hole: hole[1] ?? "" } : { lit: part };
    });
}

function factOf(site: CallSite): RequestFact {
  // A verb read one level down, in the body of the package's own pass-through wrapper, is a summary.
  const verb: Provenance = site.verbFrom === "name" ? "name-guess" : site.verbFrom === "wrapper" ? "summary" : "literal";
  // The path was read at the call, or through a helper or the enclosing function's assignments.
  const path: Provenance = site.paramsEvidence === "helper" || site.paramsEvidence === "scope" ? "local" : "literal";
  const params = site.paramsEvidence === "none" ? undefined : PARAMS_PROVENANCE[site.paramsEvidence];
  const at = { file: site.file, line: site.line };
  const fact: RequestFact = {
    id: requestId({ site: at, verb: site.verb, shape: site.shape, impl: site.method }),
    verb: site.verb,
    pathTemplate: site.path,
    shape: site.shape,
    segments: segmentsOf(site.path),
    prefixUnknown: false,
    query: [...site.query],
    body: [...site.body],
    paramsOpen: site.paramsOpen,
    ...(site.encoding ? { encoding: site.encoding } : {}),
    impl: site.method,
    site: at,
    via: [{ at, symbol: site.callee, rule: `${LEGACY_RULE}:${site.confidence}` }],
    provenance: { verb, path, ...(params ? { params } : {}) },
    alternatives: 1,
    language: site.language,
    region: regionOf(site.path, at),
  };
  return fact;
}

function unreadOf(site: UnparsedSite): UnreadSite {
  const pathPrefix = prefixOfSnippet(site.snippet);
  return {
    site: { file: site.file, line: site.line },
    callee: site.callee,
    impl: site.method,
    reason: site.reason,
    snippet: site.snippet.slice(0, 160),
    language: site.language,
    region: pathPrefix ? regionOf(pathPrefix, { file: site.file, line: site.line }) : `file:${site.file}`,
    ...(pathPrefix ? { pathPrefix } : {}),
  };
}

/** A name-guessed call site as the unread site it counts as: its path is known, its verb is not. */
function guessedOf(site: CallSite): UnreadSite {
  const prefix = site.path.split("/{", 1)[0] || undefined;
  return {
    site: { file: site.file, line: site.line },
    callee: site.callee,
    impl: site.method,
    reason: "name-guess-only",
    snippet: `${site.verb} ${site.path} from the name ${site.callee.split(".").pop() ?? site.callee}`.slice(0, 160),
    language: site.language,
    region: regionOf(site.path, { file: site.file, line: site.line }),
    ...(prefix && prefix !== "/" ? { pathPrefix: prefix } : {}),
  };
}

/** Request facts and unread sites of one legacy extraction. */
export function fromExtraction(extraction: RouteExtraction | LegacyExtraction): ProducerOutput {
  const requests: RequestFact[] = [];
  const unread: UnreadSite[] = [];
  for (const site of extraction.callSites) {
    requests.push(factOf(site));
    if (site.verbFrom === "name") unread.push(guessedOf(site));
  }
  for (const site of extraction.unparsed) unread.push(unreadOf(site));
  return { producer: "legacy-extractor", requests, unread };
}
