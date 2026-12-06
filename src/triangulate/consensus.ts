// Which reference a surface is judged against (design PR 9 section 3.2). PR 4 builds every reference shape
// (src/read/reference.ts); this file only chooses one and turns the docs model into PR 4's docs input, so there
// is no second docs-derived shape.
import type { DocsModel, EndpointRef } from "../docs/types.js";
import { asVerb, cleanPath, routeShape, type HttpVerb } from "../match/route.js";
import { parseOperationKey } from "../match/key.js";
import { REFERENCE_COVERAGE_MIN, referenceCovers } from "../read/claims/claim.js";
import { isJudged, type SdkModel } from "../read/model.js";
import { referenceFromConsensus, referenceFromDocs, referenceFromSpec, type ReferenceModel } from "../read/reference.js";
import type { SpecView } from "../read/spec-view.js";
import type { DocContext, DocsExtraction, DocumentedEndpoint } from "../routes/docs.js";

export interface ReferenceChoice {
  reference?: ReferenceModel;
  why: string;
}

/** The docs must name at least this many operations before they can stand in for a spec. */
export const DOCS_REFERENCE_MIN_OPERATIONS = 20;
/** Judged SDKs that must send an operation before the consensus holds it (PR 4 quorum). */
export const CONSENSUS_QUORUM = 2;

/** A spec when one is given. Else docs-derived when the docs name at least 20 operations and cover at least
 *  ClaimOptions.referenceCoverageMin of what the judged surfaces send. Else sdk-consensus (PR 4 referenceFromConsensus,
 *  quorum 2). Else no reference: surfaces are inventoried and nothing is judged. */
export function chooseReference(inputs: { spec?: SpecView; docs?: DocsModel; models: readonly SdkModel[] }): ReferenceChoice {
  if (inputs.spec) return { reference: referenceFromSpec(inputs.spec), why: `the spec "${inputs.spec.title}" was given (${inputs.spec.operations.length} operations)` };
  let docsNote = "no docs were given";
  if (inputs.docs) {
    const reference = referenceFromDocsModel(inputs.docs);
    const count = reference.kind === "docs-derived" ? reference.operations.length : 0;
    if (count < DOCS_REFERENCE_MIN_OPERATIONS) docsNote = `the docs name ${count} operations, fewer than ${DOCS_REFERENCE_MIN_OPERATIONS}`;
    else if (!referenceCovers(reference, inputs.models, REFERENCE_COVERAGE_MIN)) docsNote = `the docs name ${count} operations, under ${REFERENCE_COVERAGE_MIN} of what the judged surfaces send`;
    else return { reference, why: `no spec was given; the docs name ${count} operations and cover what the judged surfaces send` };
  }
  const judged = inputs.models.filter(isJudged);
  if (judged.length >= CONSENSUS_QUORUM) {
    const reference = referenceFromConsensus(inputs.models, CONSENSUS_QUORUM);
    if (reference.kind === "sdk-consensus" && reference.operations.length > 0) {
      return { reference, why: `no spec was given and ${docsNote}; ${reference.operations.length} operations are sent by at least ${CONSENSUS_QUORUM} of ${judged.length} judged surfaces` };
    }
  }
  return { why: `no spec was given, ${docsNote}, and fewer than ${CONSENSUS_QUORUM} judged surfaces agree on any operation; surfaces are listed and nothing is judged` };
}

const CONTEXT: Record<EndpointRef["source"], DocContext> = { frontmatter: "block", "page-data": "block", heading: "heading", prose: "prose" };

function endpoint(verb: HttpVerb, rawPath: string, at: { file: string; line: number }, extra: Pick<DocumentedEndpoint, "notation" | "context" | "snippet"> & { query?: string[]; body?: string[]; host?: string; anchor?: string }): DocumentedEndpoint | undefined {
  const cleaned = cleanPath(rawPath);
  if (!cleaned || cleaned.kind !== "absolute") return undefined;
  return {
    verb,
    path: cleaned.path,
    shape: routeShape(verb, cleaned.path),
    query: [...new Set([...(extra.query ?? []), ...cleaned.query])],
    body: [...(extra.body ?? [])],
    file: at.file,
    line: at.line,
    snippet: extra.snippet,
    notation: extra.notation,
    context: extra.context,
    ...(extra.anchor ? { anchor: extra.anchor } : {}),
    ...(extra.host ? { host: extra.host } : {}),
  };
}

/**
 * PR 4's referenceFromDocs over the legacy view; no second docs-derived shape. The model is written as the
 * legacy DocsExtraction: each endpoint mention outside code (prose ones kept and marked, as the legacy reader
 * does), each operation an example group is bound to, and each lowered wire call with its query and body names.
 */
export function referenceFromDocsModel(model: DocsModel): ReferenceModel {
  const endpoints: DocumentedEndpoint[] = [];
  const add = (row: DocumentedEndpoint | undefined): void => {
    if (row) endpoints.push(row);
  };
  for (const ref of model.endpoints) {
    const verb = asVerb(ref.method);
    if (verb) add(endpoint(verb, ref.path, ref, { notation: "verb-path", context: CONTEXT[ref.source], snippet: `${ref.method} ${ref.path}` }));
  }
  for (const group of model.groups) {
    const block = group.requests[0] ?? group.responses[0];
    if (group.operation && block) {
      const parsed = parseOperationKey(group.operation);
      const verb = asVerb(parsed?.method);
      if (parsed && verb) add(endpoint(verb, parsed.path, { file: block.anchor.page, line: block.anchor.line ?? 0 }, { notation: "verb-path", context: "heading", snippet: group.operation }));
    }
  }
  for (const block of model.blocks) {
    for (const lowered of block.lowered) {
      if (lowered.kind !== "wire") continue;
      const verb = asVerb(lowered.method);
      if (!verb) continue;
      add(
        endpoint(verb, lowered.path, { file: block.anchor.page, line: block.anchor.line ?? 0 }, {
          notation: "curl",
          context: "code",
          snippet: `${verb} ${lowered.path}`,
          query: lowered.query.map(([name]) => name),
          body: lowered.body?.fields ?? [],
          anchor: block.anchor.headingPath.join(" > "),
          ...(lowered.host ? { host: lowered.host } : {}),
        }),
      );
    }
  }
  const extraction: DocsExtraction = {
    source: model.site.origin,
    filesRead: model.stats.pages,
    endpoints,
    hosts: [...model.apiHosts],
    notes: [],
  };
  return referenceFromDocs(extraction);
}
