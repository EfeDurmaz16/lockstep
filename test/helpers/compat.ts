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
import { declaredRegistries, kitSourceName, type GenerateOptions, type GenerateResult, type SurfacePlan } from "../../src/legacy-emit/plan.js";
import { versionOf } from "../../src/client/identity.js";
import { generationClientConfig } from "../../src/client/plan.js";
import { generatorIdentity } from "../../src/generator-identity.js";
import { readHeldLock, type GenerationInputs } from "../../src/kit/inputs.js";
import { resolveStyle } from "../../src/kit/options.js";
import { parseChangelog, RELEASE_SCHEMA } from "../../src/kit/release.js";
import { DEFAULT_PYTHON_FLOOR } from "../../src/python-floor.js";
import { contentDigest } from "../../src/source/document.js";
import type { NamingOverlay } from "../../src/client/names/overlay.js";
import { generateKit, kitFiles } from "../../src/kit/generate.js";
import { loadRuntimePacks } from "../../src/emit/vendor.js";
import { packageRoot } from "../../src/package-root.js";
import { startReferenceServer as startStandIn, type ServeHandle } from "../../src/serve.js";

export type { GenerateOptions, GenerateResult } from "../../src/legacy-emit/plan.js";
export { REFERENCE_TOKEN, type ServeHandle } from "../../src/serve.js";

/**
 * The compat inputs: GenerateOptions as generation inputs with no file read, under the planner defaults every
 * kit shipped before the client model (flat names unless `naming.names` sets a nesting, owner hints off).
 * Test only, and an explicit opt-in: no product path generates with these. `lockstep generate` resolves its
 * inputs with resolveInputs (src/kit/inputs.ts), whose defaults are nested names and owner hints read;
 * test/kit-nested.test.ts and test/kit-generate.test.ts cover that path. The lock rules are readHeldLock's.
 */
export function compatInputsOf(api: ApiIR, options: GenerateOptions = {}, graph = graphOfView(api)): GenerationInputs {
  const { client, lock } = readHeldLock(generationClientConfig(options), options.lockfile, () => graph);
  const text = options.specText ?? "";
  const history = options.changelogHistory ?? options.changelog;
  const parsed = history?.trim() ? parseChangelog(history) : { entries: [] };
  const errors = options.naming?.errors;
  return {
    spec: { input: kitSourceName(api), text, digest: contentDigest(text) },
    ...(options.previous ? { previousSpec: { input: "previous", text: options.previous.specText ?? "", ...(options.previous.version ? { version: options.previous.version } : {}) } } : {}),
    project: undefined,
    client,
    lock,
    lockNotes: [],
    release: { schema: RELEASE_SCHEMA, version: versionOf(api.version, options.publish?.version), ...parsed },
    pins: options.lockstepAction ? { lockstepAction: options.lockstepAction } : {},
    options: {
      sanitizeIds: options.sanitizeIds !== false,
      pythonFloor: options.pythonFloor ?? DEFAULT_PYTHON_FLOOR,
      pythonLie: Boolean(options.pythonLie),
      style: resolveStyle(options.style),
      ...(options.mcpServer ? { mcpServer: options.mcpServer } : {}),
      registries: declaredRegistries(options),
      strict: false,
      writeProjectFile: true,
      ...(errors && Object.keys(errors).length ? { errorNames: { ...errors } } : {}),
    },
    generator: generatorIdentity(options.lockstepAction),
    runtimes: loadRuntimePacks(packageRoot()),
  };
}

/**
 * v1's generateSurfaces over generateKit (design-pr3 3.16, M2.5): the graph behind the view (a hand-built IR is
 * up-converted), the compat inputs (compatInputsOf), and the kit back in memory. Nothing is read or written.
 */
export function generateSurfaces(api: ApiIR, options: GenerateOptions = {}): GenerateResult {
  const graph = graphOfView(api);
  const kit = generateKit(graph, compatInputsOf(api, options, graph), {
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

/**
 * A copy of `api` with the graph it was built from left behind (the non-enumerable origin), so a test that edits
 * the IR generates every kit from the edit: the native packs read the graph, which graphOfView then up-converts
 * from this IR as it does for an ir.json. Without it an IR edit reaches only the reference server and the HTTP
 * baseline, and the kit stays honest.
 */
export function detachedIr(api: ApiIR): ApiIR {
  return structuredClone(api);
}

/**
 * The reference server for a compat ApiIR: the contract behind the view (its graph and the document
 * that graph was lowered from, contractOfApi) and the stand-in on the kernel recording server. The
 * handle is the one `lockstep serve` uses. An IR with no OpenAPI document behind it (built by hand,
 * or from GraphQL SDL) has no stand-in and throws.
 */
export function startReferenceServer(api: ApiIR, port = 0, options?: Parameters<typeof startStandIn>[2]): Promise<ServeHandle> {
  return startStandIn(api, port, options);
}
