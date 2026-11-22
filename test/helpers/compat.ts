// The old test entry points with today's signatures (design-pr3 3.16), so a test that called
// src/parse.ts or src/generate.ts changes one import line and keeps its assertions. Removed when
// PR 7 lands. Test only: nothing under src imports this file.
import { legacyFileMeta } from "../../src/graph/from-legacy.js";
import { graphOfView, legacyApi } from "../../src/graph/legacy.js";
import type { ApiGraph } from "../../src/graph/types.js";
import { parseGraphql } from "../../src/graphql.js";
import type { ApiIR, WebhookSignature } from "../../src/ir.js";
import type { SpecOverlay } from "../../src/overlay.js";
import { sniffDialect } from "../../src/source/document.js";
import { legacyNames } from "../../src/legacy-emit/adapter.js";
import { generationInputsOf, type GenerateOptions, type GenerateResult, type SurfacePlan } from "../../src/legacy-emit/plan.js";
import type { NamingOverlay } from "../../src/client/names/overlay.js";
import { generateKit, kitFiles } from "../../src/kit/generate.js";

export type { GenerateOptions, GenerateResult } from "../../src/legacy-emit/plan.js";

/**
 * v1's generateSurfaces over generateKit (design-pr3 3.16, M2.5): the graph behind the view (a hand-built IR is
 * up-converted), the options as generation inputs with the compat defaults (flat names unless `naming.names`
 * sets a nesting, owner hints off), and the kit back in memory. Nothing is read or written.
 */
export function generateSurfaces(api: ApiIR, options: GenerateOptions = {}): GenerateResult {
  const graph = graphOfView(api);
  const kit = generateKit(graph, generationInputsOf(api, options, graph), {
    view: api,
    ...(options.previous ? { previous: options.previous.api } : {}),
  });
  const files = kitFiles(kit);
  const notices = kit.notices;
  return { files, ...(notices.length ? { notices: [...notices] } : {}), ledger: kit.ledger };
}

/** What the caller of `parseOpenApi` already holds that the parser cannot get itself (v1's ParseOptions). */
export interface ParseOptions {
  /** Remote documents keyed by absolute URL without fragment, fetched ahead of time by `fetchRemoteRefs`. */
  remoteDocs?: Record<string, unknown>;
  /** Requested URL -> the URL it was served from (`fetchRemoteRefs().redirects`). */
  remoteRedirects?: Record<string, string>;
}

/**
 * v1's parseOpenApi: the document loaded, lowered into the graph and read back as the legacy view, the
 * way every command reads it (legacyApi). Lowering is strict here: a keyword the graph says it carries
 * and the lowerer left unread throws instead of writing `lockstep.keywordNotConsumed`.
 */
export function parseOpenApi(
  source: string,
  text: string,
  overlay?: SpecOverlay,
  webhookSignature?: WebhookSignature,
  options?: ParseOptions,
): ApiIR {
  return legacyApi(source, {
    text,
    ...(overlay ? { overlay } : {}),
    ...(options?.remoteDocs ? { remoteDocs: options.remoteDocs } : {}),
    ...(options?.remoteRedirects ? { remoteRedirects: options.remoteRedirects } : {}),
    ...(webhookSignature ? { webhookSignature } : {}),
    strictKeywords: true,
  });
}

/** The commands' parseApiSource without the CLI's source registry: GraphQL SDL through parseGraphql, OpenAPI and Swagger through parseOpenApi. */
export function parseApiSource(
  file: string,
  text: string,
  options?: { overlay?: SpecOverlay; webhookSignature?: WebhookSignature; graphqlName?: string },
): ApiIR {
  return sniffDialect(file, text) === "graphql"
    ? parseGraphql(file, text, options?.graphqlName ? { name: options.graphqlName } : undefined)
    : parseOpenApi(file, text, options?.overlay, options?.webhookSignature);
}

/**
 * The graph a compat ApiIR came from, for tests that move to the new entry points one at a time. An IR
 * built by hand or by parseGraphql has no graph behind it and is up-converted (graphOfView), with the
 * IR's own JSON as its source.
 */
export function graphOf(api: ApiIR): ApiGraph {
  return graphOfView(api, () => legacyFileMeta(api, JSON.stringify(api)));
}

/**
 * The SurfacePlan buildSurfacePlan gave (deleted in m1-switch): the adapter's projection of the model planned for
 * the view with the compat config. `sanitize` and `naming` are generate's sanitizeIds and naming options.
 */
export function buildSurfacePlan(api: ApiIR, sanitize = true, naming?: NamingOverlay): SurfacePlan {
  return legacyNames(api, { sanitizeIds: sanitize, ...(naming ? { naming } : {}) }).surface;
}
