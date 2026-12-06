// PR 9's docs judges to candidates (docs-sample-wrong), and the docs reference read once per family (design PR 10
// section 1, stage J2). loadDocsReference reads the docs once: the site and its pages (kept, so the probe never reads a
// page twice), PR 9's model, PR 4's docs-derived reference, and the operations the docs say are deprecated (PR 9 reads
// none; this file does). The adapter runs PR 9's static judges over that model, built again with the family's SDK
// models when there are any (a sample's SDK call resolves only against them), keeps the compiler's issue over the
// method graph's (compilerFirst), drops the issues of a block whose fence says it fails, takes blame from the same
// triangulation checkDocs runs, and turns each issue into PR 9's kernel finding (issueToFinding). No sample runs and no
// request is sent: the run and live judges need a target the org door does not give. PR 9's capSeverity holds every
// issue the compiler did not judge at medium (X10).
import { existsSync, rmSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import type { FetchedPage } from "../../../docs/adapters/types.js";
import type { DocsIssue, JudgeInput, Observation, OpenedSpec } from "../../../docs/judge/types.js";
import type { DocBlock, DocsModel, SiteManifest } from "../../../docs/types.js";
import type { Finding } from "../../../findings/index.js";
import type { LanguageId } from "../../../lang.js";
import { operationKey, type OperationKey } from "../../../match/key.js";
import { asVerb, cleanPath, routeShape } from "../../../match/route.js";
import type { ReadResult } from "../../../read/index.js";
import type { ReferenceModel } from "../../../read/reference.js";
import type { SpecView } from "../../../read/spec-view.js";
import type { RuntimeContext } from "../../../runtime/index.js";
import type { Disagreement } from "../../../triangulate/blame.js";
import type { ArtifactClaim, ClaimKey, LineageFacts } from "../../../triangulate/claims.js";
import type { ApiFamily } from "../../types.js";
import { upstreamAbsent, type ProbeContext, type ProbeDef, type SourceAdapter } from "../probes.js";
import { NOT_JUDGED_SIDE, type Candidate, type JudgedOptions, type NotJudged } from "../types.js";
import { checkoutOf } from "./surface-audit.js";

/** The docs of one family, read once and shared by the reference choice and the docs probe. */
export interface DocsReference {
  /** Where the docs were read from: a URL or a folder, as typed or found. */
  source: string;
  /** PR 9's docs model. */
  model: DocsModel;
  /** PR 4's docs-derived reference (referenceFromDocsModel). */
  reference: ReferenceModel;
  /** Operations the docs say are deprecated, by key, with the line that says so (PR 9 does not read this; J2 does). */
  deprecated: ReadonlyMap<string, { file: string; line: number; text: string }>;
  /** Pages read. */
  pages: number;
  /**
   * Added by J2: what the model was built from, so the docs probe can build it again with the family's SDK models
   * without reading a page twice. Absent on a DocsReference built elsewhere; the probe then judges `model` as it is.
   */
  read?: { site: SiteManifest; pages: readonly FetchedPage[]; spec?: LocalSpec };
}

/** The --spec files that are local paths, opened the way PR 9's loadSpecs opens them. */
export interface LocalSpec {
  view: SpecView;
  paths: string[];
  opened: OpenedSpec[];
}

const URL_SOURCE = /^https?:\/\//i;

async function openLocalSpec(refs: readonly string[] | undefined, cwd: string): Promise<LocalSpec | undefined> {
  const paths = (refs ?? []).filter((ref) => !URL_SOURCE.test(ref)).map((ref) => resolve(cwd, ref)).filter((path) => existsSync(path) && statSync(path).isFile());
  if (!paths.length) return undefined;
  const { openApi } = await import("../../../graph/lower.js");
  const { specView } = await import("../../../read/spec-view.js");
  const opened: OpenedSpec[] = [];
  const kept: string[] = [];
  for (const path of paths) {
    try {
      const { doc, graph, index } = openApi(path);
      opened.push({ doc, graph, index });
      kept.push(path);
    } catch {
      // A spec that does not parse is the reference step's to report; the docs are read without it.
    }
  }
  if (!opened.length) return undefined;
  return { view: specView(opened.map((item, index) => ({ graph: item.graph, doc: item.doc, file: kept[index]! }))), paths: kept, opened };
}

async function* replay(pages: readonly FetchedPage[]): AsyncIterable<FetchedPage> {
  for (const page of pages) yield page;
}

type ModelSdk = { name: string; language: LanguageId; model: ReadResult["model"] };

async function modelOf(site: SiteManifest, pages: readonly FetchedPage[], spec: LocalSpec | undefined, sdks: readonly ModelSdk[], runtime: RuntimeContext): Promise<DocsModel> {
  const { buildDocsModel } = await import("../../../docs/model.js");
  const scratch = runtime.workspace.scratch("org-docs-model");
  try {
    return await buildDocsModel({ site, pages: replay(pages), ...(spec ? { spec: spec.view } : {}), hosts: [], sdks, cliBins: [], scratch: join(scratch, "model") });
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

/** "deprecated" as a word, not "not deprecated" or "undeprecated". */
const DEPRECATED_WORD = /(?<!\bnot\s)(?<![a-z])deprecated\b/i;
/** The removal phrases a docs page uses for an endpoint on its way out. */
const REMOVAL_PHRASE = /\b(will be removed|no longer supported|sunset)\b/i;
/** Where a deprecation line starts naming the replacement: an endpoint after it is the new one, not a deprecated one. */
const REPLACEMENT = /\b(replaced by|in favou?r of|superseded by|migrate to|instead use|use instead)\b/i;

type DeprecationNote = { file: string; line: number; text: string };

/**
 * The one docs deprecation rule. A page says an operation is deprecated in one of two ways:
 * 1. a prose line names the endpoint and says it is deprecated (or sits under a heading that says so), before any
 *    words that name its replacement;
 * 2. the operation's own section (from the nearest heading at or above the line the docs-derived reference read it
 *    from, to the next heading) holds a prose line that says so and names no endpoint, as in "This endpoint is
 *    deprecated and will be removed".
 * Fenced code is skipped, so the quoted line is the docs' own prose. Keys follow the docs-derived reference: an
 * endpoint whose verb and path shape match a reference operation takes that operation's key.
 */
export async function docsDeprecations(pages: readonly FetchedPage[], reference: ReferenceModel): Promise<Map<string, DeprecationNote>> {
  const { proseEndpoints } = await import("../../../docs/adapters/markdown.js");
  const { deprecationPhrase } = await import("../../classify.js");
  const says = (text: string): boolean => DEPRECATED_WORD.test(text) || REMOVAL_PHRASE.test(text) || deprecationPhrase(text) !== undefined;
  const keyOfShape = new Map<string, OperationKey>();
  const operationsOn = new Map<string, Array<{ key: OperationKey; line: number }>>();
  if (reference.kind === "docs-derived") {
    for (const operation of reference.operations) {
      const verb = asVerb(operation.method);
      if (verb) keyOfShape.set(routeShape(verb, operation.path), operation.key);
      if ("file" in operation.source && operation.source.line > 0) operationsOn.set(operation.source.file, [...(operationsOn.get(operation.source.file) ?? []), { key: operation.key, line: operation.source.line }]);
    }
  }
  const out = new Map<string, DeprecationNote>();
  for (const page of pages) {
    // A Markdown rendition when there is one; an HTML page is read as its text, where a prose line still names the endpoint.
    const rendition = page.renditions.find((item) => item.rendition !== "html") ?? page.renditions[0];
    if (!rendition) continue;
    let fenced = false;
    let heading = "";
    // Per section (lines from a heading to the next): where it starts, and its first deprecation line that names no endpoint.
    const sections: Array<{ start: number; note?: DeprecationNote }> = [{ start: 1 }];
    for (const [index, raw] of rendition.text.split(/\r?\n/).entries()) {
      const line = raw.trim();
      if (/^(```|~~~)/.test(line)) {
        fenced = !fenced;
        continue;
      }
      if (fenced || !line) continue;
      const section = (): { start: number; note?: DeprecationNote } => sections[sections.length - 1]!;
      if (/^#{1,6}\s/.test(line) || /^<h[1-6][\s>]/i.test(line)) {
        heading = line;
        sections.push({ start: index + 1 });
        if (says(line) && !proseEndpoints(line, page.ref.url, index + 1, "prose").length) section().note = { file: page.ref.url, line: index + 1, text: line.slice(0, 240) };
        continue;
      }
      const own = says(line);
      const cut = REPLACEMENT.exec(line);
      const named = proseEndpoints(cut ? line.slice(0, cut.index) : line, page.ref.url, index + 1, "prose");
      if (own && !named.length && !section().note) section().note = { file: page.ref.url, line: index + 1, text: line.slice(0, 240) };
      if (!own && !says(heading)) continue;
      for (const endpoint of named) {
        const verb = asVerb(endpoint.method);
        const cleaned = cleanPath(endpoint.path);
        if (!verb || !cleaned || cleaned.kind !== "absolute") continue;
        const key = keyOfShape.get(routeShape(verb, cleaned.path)) ?? operationKey(verb, cleaned.path);
        if (!out.has(key)) out.set(key, { file: page.ref.url, line: index + 1, text: (own ? line : `${heading} / ${line}`).slice(0, 240) });
      }
    }
    // Rule 2: each operation read from this page takes its section's note.
    for (const operation of operationsOn.get(page.ref.url) ?? []) {
      if (out.has(operation.key)) continue;
      const section = [...sections].reverse().find((row) => row.start <= operation.line);
      if (section?.note) out.set(operation.key, section.note);
    }
  }
  return out;
}

/**
 * Reads the docs given by --docs or found in the inventory. undefined when there are none. Never throws for a page
 * that cannot be read (PR 9's crawl lists it as skipped). Docs the user typed that cannot be opened at all throw, as
 * docs-check does; docs the inventory found that cannot be opened give undefined, so the run goes on without them.
 */
export async function loadDocsReference(family: ApiFamily, inputs: { options: JudgedOptions; runtime: RuntimeContext }): Promise<DocsReference | undefined> {
  const typed = inputs.options.docs;
  const source = typed ?? family.docsUrl;
  if (!source) return undefined;
  const { readDocsSite } = await import("../../../docs/index.js");
  let site: SiteManifest;
  const pages: FetchedPage[] = [];
  try {
    const opened = await readDocsSite(URL_SOURCE.test(source) ? source : resolve(inputs.runtime.cwd, source), inputs.runtime);
    site = opened.site;
    for await (const page of opened.pages) pages.push(page);
  } catch (error) {
    if (typed !== undefined) throw new Error(`--docs ${typed}: ${error instanceof Error ? error.message : String(error)}`);
    return undefined;
  }
  const spec = await openLocalSpec(inputs.options.spec, inputs.runtime.cwd);
  const model = await modelOf(site, pages, spec, [], inputs.runtime);
  const { referenceFromDocsModel } = await import("../../../triangulate/consensus.js");
  const reference = referenceFromDocsModel(model);
  return { source, model, reference, deprecated: await docsDeprecations(pages, reference), pages: pages.length, read: { site, pages, ...(spec ? { spec } : {}) } };
}

/* ------------------------------------------------------------------------------------------------ the probe */

const LANGUAGE_OF: Readonly<Record<string, LanguageId>> = { typescript: "ts", javascript: "js", python: "python", go: "go", java: "java", php: "php", ruby: "ruby", csharp: "csharp" };

interface SdkSide {
  artifact: `sdk:${string}`;
  language: LanguageId;
  root?: string;
  read: ReadResult;
  names: string[];
}

/** The family's SDKs that were read and judged, as PR 9's judges take them. */
function sdkSides(ctx: ProbeContext): SdkSide[] {
  const out: SdkSide[] = [];
  for (const surface of ctx.family.surfaces) {
    if (surface.kind !== "sdk") continue;
    const read = ctx.reads.get(surface.id);
    if (!read || read.model.abstain) continue;
    const language = read.model.languages[0] ?? LANGUAGE_OF[surface.language];
    if (!language) continue;
    const root = checkoutOf(read);
    const names = [read.model.package?.name, surface.package?.name, surface.repo.name, read.model.label].filter((name): name is string => Boolean(name));
    out.push({ artifact: `sdk:${read.model.label}`, language, ...(root ? { root } : {}), read, names: [...new Set(names)] });
  }
  return out;
}

/**
 * PR 9's triangulateClaims (src/docs/index.ts), which is not exported: the judges' claims, the spec's and each SDK's
 * on the same keys, triangulated. Only the blame of an issue no rule blamed reads it. Remove when PR 9 exports it.
 */
async function disagreementsOf(observations: readonly Observation[], spec: LocalSpec | undefined, sdks: readonly SdkSide[]): Promise<Disagreement[]> {
  const claims: ArtifactClaim[] = observations.flatMap((observation) => observation.claims);
  if (!claims.length) return [];
  const { claimKeyOf, claimsFromSpec, claimsFromSurface } = await import("../../../triangulate/claims.js");
  const { triangulate } = await import("../../../triangulate/blame.js");
  const facts: LineageFacts = { built: {} };
  const keys = new Map<string, ClaimKey>();
  for (const claim of claims) keys.set(claimKeyOf(claim), { operation: claim.operation, aspect: claim.aspect, ...(claim.name !== undefined ? { name: claim.name } : {}) });
  const all = [...claims];
  if (spec) {
    const { claimsFor } = await import("../../../read/claims/claim.js");
    const { referenceFromSpec } = await import("../../../read/reference.js");
    all.push(...claimsFromSpec(spec.view, spec.opened.map((item) => item.graph), [...keys.values()], facts));
    const reference = referenceFromSpec(spec.view);
    for (const sdk of sdks) all.push(...claimsFromSurface(sdk.artifact, sdk.read, claimsFor(sdk.read, reference), facts).filter((claim) => keys.has(claimKeyOf(claim))));
  }
  const deprecated = new Set(spec?.view.operations.filter((operation) => operation.deprecated).map((operation) => operation.key) ?? []);
  return triangulate(all, { deprecated, facts }).disagreements;
}

const EXECUTED = new Set(["executed-wire", "executed-result"]);

function candidateOf(finding: Finding, block: DocBlock | undefined, family: string): Candidate {
  const heading = block?.anchor.headingPath.join(" > ");
  return {
    finding,
    family,
    surface: "docs",
    ...(finding.operationKey ? { operationKey: finding.operationKey as OperationKey } : {}),
    detail: {
      kind: "docs",
      page: block?.anchor.page ?? finding.evidence[0]?.file ?? "",
      ...(heading ? { anchor: heading } : {}),
      ...(block ? { language: block.language ?? block.lang } : {}),
      executed: finding.evidence.some((row) => EXECUTED.has(row.class)),
    },
  };
}

/** The docs judged against the family's spec and SDKs: one candidate per PR 9 issue, never a run or a request. */
export async function judgeDocs(ctx: ProbeContext, probe: Pick<ProbeDef, "id">): Promise<{ candidates: Candidate[]; notJudged: NotJudged[] }> {
  const docs = ctx.docs;
  if (!docs) return upstreamAbsent(ctx, probe, "no docs were given (--docs) or found for this API");
  // A DocsReference read elsewhere keeps no spec: the --spec files on disk are opened here then.
  const spec = docs.read ? docs.read.spec : await openLocalSpec(ctx.options.spec, ctx.runtime.cwd);
  const sdks = sdkSides(ctx);
  const model =
    sdks.length && docs.read
      ? await modelOf(docs.read.site, docs.read.pages, spec, sdks.flatMap((sdk) => sdk.names.map((name) => ({ name, language: sdk.language, model: sdk.read.model }))), ctx.runtime)
      : docs.model;
  if (!model.blocks.length) {
    // A page the crawl could not fetch (a refused redirect, a 404) is named, so "no code sample" is not taken for "no docs".
    const skipped = docs.read?.site.skipped[0];
    // PR 9's fetcher writes a NetRefused as "<code>: <detail>" (src/docs/site/fetcher.ts); a code that is a policy
    // refusal is said as one, so a redirect to a private address reads as refused, not as an empty page.
    const refused = skipped?.detail !== undefined && /(?:^|: )(?:scheme|address|host|method|redirect|too-large|credential): /.test(skipped.detail);
    const why = skipped ? `; ${docs.read!.site.skipped.length} page(s) not read, first ${skipped.url}${refused ? " was refused by the network policy" : ""}: ${skipped.reason}${skipped.detail ? ` (${skipped.detail})` : ""}` : "";
    return upstreamAbsent(ctx, probe, `the ${docs.pages} docs pages read from ${docs.source} hold no code sample${why}`);
  }

  const { JUDGES, compilerFirst } = await import("../../../docs/index.js");
  const input: JudgeInput = {
    model,
    ...(spec ? { spec: { view: spec.view, graphs: spec.opened.map((item) => item.graph), paths: spec.paths, opened: spec.opened } } : {}),
    sdks: sdks.map(({ artifact, language, root, read }) => ({ artifact, language, ...(root ? { root } : {}), read })),
    ctx: ctx.runtime,
    set: {},
  };
  const notJudged: NotJudged[] = [];
  const observations: Observation[] = [];
  for (const judge of JUDGES) {
    if (judge.id === "cli") continue;
    if ((judge.id === "sdk" || judge.id === "sdk-ts" || judge.id === "sdk-py") && !input.sdks.length) continue;
    if (Date.now() > ctx.deadline) {
      notJudged.push({ family: ctx.family.id, surface: "docs", probe: probe.id, code: "budget", side: NOT_JUDGED_SIDE.budget, detail: `the read deadline passed before the ${judge.id} judge ran`, evidence: [] });
      break;
    }
    observations.push(await judge.run(input));
  }

  // PR 9's applyExpectedFailures, first half: a block whose fence says it fails is meant to fail.
  const failing = new Set(model.blocks.filter((block) => block.contract.expect?.fails).map((block) => block.id));
  const issues: DocsIssue[] = compilerFirst(observations)
    .flatMap((observation) => observation.issues)
    .filter((issue) => !issue.blocks.some((id) => failing.has(id)));
  const { issueToFinding } = await import("../../../docs/findings.js");
  const disagreements = await disagreementsOf(observations, spec, sdks);
  const blocks = new Map(model.blocks.map((block) => [block.id, block]));
  const seen = new Set<string>();
  const candidates: Candidate[] = [];
  for (const issue of issues) {
    const finding = issueToFinding(issue, { model, disagreements });
    if (seen.has(finding.fingerprint)) continue;
    seen.add(finding.fingerprint);
    candidates.push(candidateOf(finding, blocks.get(issue.blocks[0] ?? ""), ctx.family.id));
  }
  candidates.sort((a, b) => (a.finding.fingerprint < b.finding.fingerprint ? -1 : a.finding.fingerprint > b.finding.fingerprint ? 1 : 0));
  // No finding because nothing was judged is not "the samples hold". The tabs judge compares a block with its siblings
  // only, against no reference, so alone it judges nothing (as in checkDocs).
  const judged = observations.some((observation) => observation.judge !== "tabs" && observation.judged.length > 0);
  if (!judged && !candidates.length && !notJudged.length) {
    const against = spec || sdks.length ? "" : ": no spec file was given and no SDK of this API was read, so there is nothing to judge them against";
    const code = spec || sdks.length ? "upstream-absent" : "no-reference";
    notJudged.push({ family: ctx.family.id, probe: probe.id, code, side: NOT_JUDGED_SIDE[code], detail: `none of the ${model.blocks.length} docs samples could be judged${against}`, evidence: [] });
  }
  return { candidates, notJudged };
}

export const adapter: SourceAdapter = (ctx, probe) => judgeDocs(ctx, probe);
