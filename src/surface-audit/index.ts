// auditSurface: the audit of one hand-built CLI or MCP server (design PR 9 sections 3.3 and 4.7).
//
// Static first (stage A1's inventory over the PR 4 read), then the black box when asked (list, and with a
// base-URL variable a call of each read-only entry against a recording server), then PR 4 claims over the
// requests the entries reach, triangulated against the spec and sibling SDKs, then the rules of rules.ts.
// The surface is judged on its entries: a source PR 4 does not judge as a whole (unread code outside the tool
// handlers) is still audited when 80 percent of its entries reach a request or are local-only.
import type { Contract } from "../contract/types.js";
import { parseOperationKey, type OperationKey } from "../match/key.js";
import { cleanPath, routeShape } from "../match/route.js";
import { matchTemplate } from "../match/template.js";
import { claimsFor, type ClaimSet } from "../read/claims/claim.js";
import { indexWitness } from "../read/claims/witness.js";
import type { ReadResult } from "../read/index.js";
import { hasNameGuess, isJudged, segmentsOf, type RequestFact, type SdkModel } from "../read/model.js";
import { referenceBasePaths, referenceOperations, referenceTable } from "../read/reference.js";
import type { RuntimeContext } from "../runtime/context.js";
import { triangulate, type Disagreement } from "../triangulate/blame.js";
import { claimKeyOf, claimsFromSpec, claimsFromSurface, type ArtifactClaim, type ArtifactId, type ClaimKey, type LineageFacts } from "../triangulate/claims.js";
import { crawlHelp, listMcp, mergeListed, observeEntries, type Listed, type ListOutcome } from "./blackbox.js";
import { applySurfaceRules, LINKAGE_FREE_RULES, type HostProbe } from "./rules.js";
import type { Finding } from "../findings/types.js";
import { foreignBases, foreignHostOf, type ForeignBases } from "./foreign.js";
import { buildInventory } from "./static.js";
import type { NotAuditedCode, SurfaceAuditInput, SurfaceAuditReport, SurfaceEntry, SurfaceInventory } from "./types.js";

export type * from "./types.js";

/** Linked plus local-only entries over all entries, at or above this, and the surface is audited (design 4.7). */
export const AUDITED_SHARE = 0.8;
/** Milliseconds between the two tries of a default host probe (design 4.7). */
export const PROBE_INTERVAL_MS = 10_000;

/** What the command passes beyond SurfaceAuditInput. Added by A2; all optional. */
export interface SurfaceAuditRun extends SurfaceAuditInput {
  /** The reference contract, for black box call mode: the recording server answers with its success examples. */
  contract?: Contract;
  /** Sibling SDKs as reads (the command has them), so their claims join triangulation. */
  siblingReads?: readonly ReadResult[];
  /** Lineage facts for triangulation (spec digest, generators). */
  lineage?: LineageFacts;
  /** Test seam: the wait between the two tries of a probe. */
  probeIntervalMs?: number;
}

function sourceOf(input: SurfaceAuditInput): string {
  const spec = input.blackbox;
  if (!spec) return input.root ?? input.label;
  return spec.kind === "mcp-http" ? spec.url : spec.kind === "cli" ? spec.bin : [spec.command, ...spec.args].join(" ");
}

function emptyModel(input: SurfaceAuditInput): SdkModel {
  return {
    schema: "lockstep.sdk-model/v1",
    source: sourceOf(input),
    label: input.label,
    kind: input.kind,
    languages: [],
    requests: [],
    methods: [],
    unread: [],
    skipped: [],
    regions: [],
    graphShare: 1,
    sites: { graph: 0, package: 0, witnessedUnread: 0 },
    producers: [],
    stats: { files: 0, bytes: 0, ms: 0 },
    notes: [],
  };
}

function emptyInventory(input: SurfaceAuditInput, model: SdkModel): SurfaceInventory {
  return {
    schema: "lockstep.surface-inventory/v1",
    surface: input.kind === "mcp" ? `mcp:${input.label}` : `cli:${input.label}`,
    kind: input.kind,
    label: input.label,
    entries: [],
    defaultHosts: [],
    model,
    mode: { static: false, blackbox: "none" },
  };
}

function referenceCount(input: SurfaceAuditInput): number {
  return input.reference ? new Set(referenceOperations(input.reference).map((operation) => operation.key)).size : 0;
}

function coverageOf(inventory: SurfaceInventory): Pick<SurfaceAuditReport["coverage"], "entries" | "linked" | "localOnly" | "unlinked"> {
  const linked = inventory.entries.filter((entry) => entry.requests.length > 0).length;
  const localOnly = inventory.entries.filter((entry) => !entry.requests.length && entry.unlinked === "local-only").length;
  return { entries: inventory.entries.length, linked, localOnly, unlinked: inventory.entries.length - linked - localOnly };
}

function notAudited(input: SurfaceAuditInput, inventory: SurfaceInventory, code: NotAuditedCode, detail: string, operationsWithEntry = 0, ruled: { findings: Finding[]; facts: Finding[] } = { findings: [], facts: [] }): SurfaceAuditReport {
  return {
    schema: "lockstep.surface-audit/v1",
    inventory,
    audited: false,
    notAudited: { code, detail },
    findings: ruled.findings,
    facts: ruled.facts,
    disagreements: [],
    coverage: { ...coverageOf(inventory), referenceOperations: referenceCount(input), operationsWithEntry },
  };
}

/** "/https:/api.example.com/v1/x": a URL PR 4 joined after a base without cleaning it (a PR 4 core change request). */
const JOINED_URL = /^\/https?:\/+([^/]+)(\/.*)?$/;

/**
 * Hosts that are the API: the reference's base URL host, else the default hosts of the source. A fact whose path holds
 * one of them is read as the path after it; a fact that holds another host is a request to someone else (an
 * extension service, a docs site) and is left out of the claims, so it never becomes an "unknown operation".
 */
function apiHosts(input: SurfaceAuditInput, inventory: SurfaceInventory): Set<string> {
  const baseUrl = input.reference?.kind === "spec" ? input.reference.view.baseUrl : undefined;
  if (baseUrl) {
    try {
      return new Set([new URL(baseUrl).host]);
    } catch {
      // a templated server URL: fall back to the source's default hosts
    }
  }
  return new Set(inventory.defaultHosts.map((host) => host.host));
}

/** The fact with a joined API URL turned back into its path; undefined for a fact sent to another host. */
// TODO(core change request, PR 4: cleanPath on absolute URLs joined after a base): delete once PR 4 fixes it.
export function apiFact(fact: RequestFact, hosts: ReadonlySet<string>): RequestFact | undefined {
  const joined = JOINED_URL.exec(fact.pathTemplate);
  if (!joined) return fact;
  if (!hosts.has(joined[1]!)) return undefined;
  const cleaned = cleanPath(joined[2] ?? "/");
  if (!cleaned) return undefined;
  return { ...fact, pathTemplate: cleaned.path, shape: routeShape(fact.verb, cleaned.path), segments: segmentsOf(cleaned.path) };
}

/** A fact sent to another host, shown with its URL written out ("https://app.example.com/x"), for a rule sentence. */
function shownFact(fact: RequestFact): RequestFact {
  const joined = JOINED_URL.exec(fact.pathTemplate);
  if (!joined) return fact;
  const scheme = fact.pathTemplate.startsWith("/https:") ? "https" : "http";
  return { ...fact, pathTemplate: `${scheme}://${joined[1]}${joined[2] ?? "/"}` };
}

/** The facts the entries reach, once each, as a read PR 4's claims take: these facts only, and judged. */
function entryRead(read: ReadResult, inventory: SurfaceInventory, hosts: ReadonlySet<string>, bases: ForeignBases): ReadResult {
  const byId = new Map(inventory.model.requests.map((fact) => [fact.id, fact]));
  const facts = new Map<string, RequestFact>();
  for (const entry of inventory.entries) {
    for (const id of entry.requests) {
      const fact = byId.get(id);
      const kept = fact && !foreignHostOf(fact, bases) ? apiFact(fact, hosts) : undefined;
      if (kept) facts.set(id, kept);
    }
  }
  const model: SdkModel = { ...inventory.model, requests: [...facts.values()] };
  delete model.abstain;
  return { ...read, model };
}

/**
 * A base path the surface's requests carry and a docs or SDK reference leaves out: an SDK whose base URL is
 * "https://api.notion.com/v1" writes "/users", the MCP server that builds its own URLs writes "/v1/users", and a
 * consensus or docs reference has no server to say so. The leading literal segments most "prefix" path claims
 * add, when at least two claims and half of them agree; undefined otherwise. A spec states its base paths itself.
 */
// TODO(core change request, PR 4: base paths in referenceFromConsensus and docs references): delete once they carry them.
export function sharedPrefix(claims: ClaimSet): string | undefined {
  const counts = new Map<string, number>();
  let total = 0;
  for (const claim of claims.claims) {
    if (claim.kind !== "pathDiffers" || claim.differs !== "prefix") continue;
    total += 1;
    const operation = parseOperationKey(claim.operationKey);
    if (!operation) continue;
    const sent = claim.fact.pathTemplate.split("/").filter(Boolean);
    const declared = operation.path.split("/").filter(Boolean);
    const extra = sent.slice(0, sent.length - declared.length);
    if (!extra.length || extra.some((segment) => segment.includes("{"))) continue;
    const prefix = `/${extra.join("/")}`;
    counts.set(prefix, (counts.get(prefix) ?? 0) + 1);
  }
  const [best] = [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  return best && best[1] >= 2 && best[1] * 2 >= total ? best[0] : undefined;
}

/**
 * An SDK model without the requests that repeat another request with a version segment in front: notion-sdk-js
 * builds most paths after its "/v1" base and two in Client.ts with "/v1" written out, so its consensus held
 * GET /v1/ai/plugins/{id} next to GET /ai/plugins/{id} and counted 81 operations where it has 79.
 */
// TODO(core change request, PR 4: one base path per read, applied to every request): delete once the read does it.
export function withoutVersionedTwins(model: SdkModel): SdkModel {
  const plain = new Set(model.requests.map((fact) => `${fact.verb} ${fact.pathTemplate.replace(/\{[^}]*\}/g, "{}")}`));
  const requests = model.requests.filter((fact) => {
    const rest = /^\/v\d+(\/.+)$/.exec(fact.pathTemplate)?.[1];
    return rest === undefined || !plain.has(`${fact.verb} ${rest.replace(/\{[^}]*\}/g, "{}")}`);
  });
  return requests.length === model.requests.length ? model : { ...model, requests };
}

/** The read with `prefix` taken off the front of every request path that starts with it. */
function withoutPrefix(read: ReadResult, prefix: string): ReadResult {
  const requests = read.model.requests.map((fact) => {
    if (!fact.pathTemplate.startsWith(`${prefix}/`)) return fact;
    const path = fact.pathTemplate.slice(prefix.length);
    return { ...fact, pathTemplate: path, shape: routeShape(fact.verb, path), segments: segmentsOf(path) };
  });
  return { ...read, model: { ...read.model, requests } };
}

/** One GET / to each default host; a dead-looking answer is tried again after `intervalMs` (decision D7). */
export async function probeDefaultHosts(inventory: SurfaceInventory, ctx: RuntimeContext, intervalMs = PROBE_INTERVAL_MS): Promise<HostProbe[]> {
  const origins = new Map<string, string>();
  for (const host of inventory.defaultHosts) {
    try {
      const url = new URL(host.url);
      if (!origins.has(url.host)) origins.set(url.host, `${url.origin}/`);
    } catch {
      // not a URL
    }
  }
  const tryOnce = async (url: string): Promise<{ dead: boolean; outcome: string }> => {
    try {
      const answer = await ctx.http(url, { method: "GET", policy: { redirects: "none", timeoutMs: 10_000, maxBodyBytes: 64 * 1024 } });
      return { dead: answer.status >= 500, outcome: `HTTP ${answer.status}` };
    } catch (error) {
      const code = (error as { cause?: { code?: string } }).cause?.code ?? (error as { code?: string }).code;
      if (code === "ENOTFOUND" || code === "EAI_AGAIN") return { dead: true, outcome: "no DNS answer" };
      if (code === "ECONNREFUSED" || code === "ECONNRESET") return { dead: true, outcome: "a refused connection" };
      // A policy refusal (a private address, a scheme) or a timeout says nothing about the host.
      return { dead: false, outcome: ctx.creds.redact(error instanceof Error ? error.message : String(error)) };
    }
  };
  const out: HostProbe[] = [];
  for (const [host, url] of [...origins].sort(([a], [b]) => a.localeCompare(b))) {
    const first = await tryOnce(url);
    if (!first.dead) {
      out.push({ url, host, dead: false, outcome: first.outcome });
      continue;
    }
    await new Promise((done) => setTimeout(done, intervalMs));
    const second = await tryOnce(url);
    out.push({ url, host, dead: second.dead, outcome: second.dead && second.outcome !== first.outcome ? `${first.outcome}, then ${second.outcome}` : second.outcome });
  }
  return out;
}

async function listing(input: SurfaceAuditInput, ctx: RuntimeContext): Promise<ListOutcome | undefined> {
  const spec = input.blackbox;
  if (!spec) return undefined;
  return spec.kind === "cli" ? crawlHelp(spec, ctx) : listMcp(spec, ctx);
}

/** Keys the surface's own claims raise, for the other artifacts to answer. */
function keysOf(claims: readonly ArtifactClaim[]): ClaimKey[] {
  const keys = new Map<string, ClaimKey>();
  for (const claim of claims) keys.set(claimKeyOf(claim), { operation: claim.operation, aspect: claim.aspect, ...(claim.name ? { name: claim.name } : {}) });
  return [...keys.values()];
}

/** The surface's claims against the spec's and the sibling SDKs' answers to the same keys. */
function triangulated(input: SurfaceAuditRun, surfaceRead: ReadResult, claims: ClaimSet, artifact: ArtifactId): Disagreement[] {
  const lineage: LineageFacts = input.lineage ?? { built: {} };
  const surfaceClaims = claimsFromSurface(artifact, surfaceRead, claims, lineage);
  if (!surfaceClaims.length) return [];
  const keys = keysOf(surfaceClaims);
  const wanted = new Set(keys.map(claimKeyOf));
  const others: ArtifactClaim[] = [];
  const reference = input.reference;
  if (reference?.kind === "spec") others.push(...claimsFromSpec(reference.view, input.graphs ?? [], keys, lineage));
  for (const sibling of input.siblingReads ?? []) {
    if (!reference || !isJudged(sibling.model)) continue;
    const id: ArtifactId = `sdk:${sibling.model.label}`;
    others.push(...claimsFromSurface(id, sibling, claimsFor(sibling, reference), lineage).filter((claim) => wanted.has(claimKeyOf(claim))));
  }
  const deprecated = new Set(reference ? referenceOperations(reference).filter((operation) => operation.deprecated).map((operation) => operation.key) : []);
  return triangulate([...surfaceClaims, ...others], { deprecated, facts: lineage }).disagreements;
}

/** Reference operations an entry's request sends (an exact match, or a literal where the reference has a hole). */
function operationsReached(input: SurfaceAuditInput, surfaceRead: ReadResult): Set<OperationKey> {
  const out = new Set<OperationKey>();
  if (!input.reference) return out;
  const table = referenceTable(input.reference);
  const basePaths = referenceBasePaths(input.reference);
  for (const fact of surfaceRead.model.requests) {
    if (hasNameGuess(fact)) continue;
    const best = matchTemplate(table, fact.verb, fact.pathTemplate, { basePaths })[0];
    if (best && (best.kind === "exact" || best.kind === "hole-literal")) out.add(best.value.key);
  }
  return out;
}

/** Listed entries merged in; with a base-URL variable, each read-only entry called once and its requests recorded. */
async function blackboxStep(input: SurfaceAuditRun, ctx: RuntimeContext, inventory: SurfaceInventory, read: ReadResult, listed: Listed, notes: string[]): Promise<{ inventory: SurfaceInventory; read: ReadResult; results: Map<string, unknown> }> {
  const spec = input.blackbox;
  const merged = mergeListed(inventory.entries, listed.entries);
  let next: SurfaceInventory = { ...inventory, entries: merged.entries, mode: { ...inventory.mode, blackbox: "list" } };
  notes.push(...listed.notes);
  if (!spec || spec.kind === "mcp-http" || !spec.baseUrlEnv) return { inventory: next, read, results: new Map() };
  const schemas = new Map<string, Record<string, unknown>>();
  for (const entry of listed.entries) schemas.set(entry.name, { properties: Object.fromEntries(entry.inputs.map((item) => [item.name, item.type ? { type: item.type } : {}])) });
  const observed = await observeEntries(next, spec, ctx, { ...(input.contract ? { contract: input.contract } : {}), ...(listed.era ? { era: listed.era } : {}), inputSchemas: schemas, listedNames: merged.listedNames });
  const added: RequestFact[] = [];
  const entries: SurfaceEntry[] = next.entries.map((entry) => {
    const facts = observed.facts.get(entry.name);
    if (!facts?.length) return entry;
    added.push(...facts);
    const linked: SurfaceEntry = { ...entry, requests: [...new Set([...entry.requests, ...facts.map((fact) => fact.id)])] };
    delete linked.unlinked;
    return linked;
  });
  const model: SdkModel = { ...next.model, requests: [...next.model.requests, ...added] };
  next = { ...next, entries, model, mode: { ...next.mode, blackbox: "call" } };
  notes.push(...observed.notes.map((note) => `call: ${note}`));
  return { inventory: next, read: { ...read, model }, results: observed.results };
}

export async function auditSurface(input: SurfaceAuditRun, ctx: RuntimeContext): Promise<SurfaceAuditReport> {
  const spec = input.blackbox;
  // 1. Nothing to read and nothing to start, or a hosted server with no credential: nothing can be proven.
  if (!input.root && (!spec || (spec.kind === "mcp-http" && !spec.credential))) {
    const what = spec?.kind === "mcp-http" ? `${spec.url} is a hosted MCP server with no source and no credential` : "no source and no binary were given";
    return notAudited(input, emptyInventory(input, emptyModel(input)), "hosted-no-source-no-token", `${what}; nothing about it is provable`);
  }

  // 2. Static inventory.
  let read: ReadResult;
  let inventory: SurfaceInventory;
  if (input.root) {
    ({ inventory, read } = await buildInventory({
      kind: input.kind,
      label: input.label,
      root: input.root,
      ...(input.reference ? { reference: input.reference } : {}),
      ...(input.siblings ? { siblings: input.siblings } : {}),
      ...(input.deadlineMs !== undefined ? { deadlineMs: input.deadlineMs } : {}),
    }));
  } else {
    read = { model: emptyModel(input), witness: indexWitness({ hits: [], pathLike: [] }) };
    inventory = emptyInventory(input, read.model);
  }
  const notes: string[] = [];

  // 3. Black box.
  let results = new Map<string, unknown>();
  const listed = await listing(input, ctx);
  if (listed && !listed.ok) {
    if (!input.root) return notAudited(input, inventory, "blackbox-failed", listed.detail);
    notes.push(`black box: ${listed.detail}`);
  } else if (listed?.ok) {
    ({ inventory, read, results } = await blackboxStep(input, ctx, inventory, read, listed.listed, notes));
  }
  inventory.model.notes.push(...notes);

  const coverage = coverageOf(inventory);
  const share = coverage.entries ? (coverage.linked + coverage.localOnly) / coverage.entries : 0;
  const callMode = inventory.mode.blackbox === "call";
  const hosts = apiHosts(input, inventory);
  const bases = foreignBases(inventory, hosts, input.root);
  let surfaceRead = entryRead(read, inventory, hosts, bases);
  let reached = operationsReached(input, surfaceRead);

  // 4. Not audited: no entries; a source PR 4 did not judge whose entries do not link either; too few linked entries.
  if (!coverage.entries) return notAudited(input, inventory, "no-entries-found", input.root ? "no tool or command declaration was recognized in the source" : "the black box listed no tool or command");
  if (share < AUDITED_SHARE && !callMode) {
    const linked = `${coverage.linked + coverage.localOnly} of ${coverage.entries} entries reach a request or are local-only`;
    const abstain = read.model.abstain;
    // A default host and a pinned SDK do not depend on linkage: --probe and org facts still report on them.
    const probes = input.probe ? await probeDefaultHosts(inventory, ctx, input.probeIntervalMs) : [];
    const ruled = applySurfaceRules({
      inventory,
      disagreements: [],
      probes,
      results,
      ...(input.orgFacts ? { orgFacts: input.orgFacts } : {}),
      operationsWithEntry: reached,
      entriesComplete: false,
      facts: new Map(),
    }, LINKAGE_FREE_RULES);
    if (abstain) return notAudited(input, inventory, "source-not-judged", `${abstain.detail} (${abstain.code}); ${linked}`, reached.size, ruled);
    return notAudited(input, inventory, "entries-unlinked", `${linked}, under the ${AUDITED_SHARE * 100} percent bar`, reached.size, ruled);
  }

  // 5. Claims, triangulation, probes, rules.
  let claims = input.reference ? claimsFor(surfaceRead, input.reference, input.siblings ? { siblings: input.siblings } : {}) : undefined;
  const prefix = input.reference && input.reference.kind !== "spec" && claims ? sharedPrefix(claims) : undefined;
  if (prefix && input.reference) {
    surfaceRead = withoutPrefix(surfaceRead, prefix);
    reached = operationsReached(input, surfaceRead);
    claims = claimsFor(surfaceRead, input.reference, input.siblings ? { siblings: input.siblings } : {});
    inventory.model.notes.push(`the requests carry the base path ${prefix}, which ${input.reference.kind === "docs-derived" ? "the docs reference" : "the SDK reference"} leaves out; it was taken off before comparing`);
  }
  const disagreements = claims ? triangulated(input, surfaceRead, claims, inventory.surface) : [];
  const probes = input.probe ? await probeDefaultHosts(inventory, ctx, input.probeIntervalMs) : [];
  // An unreached operation is absent from the surface only when the entry list is complete: a judged source, a
  // list built from a bundled spec, or entries observed on the wire.
  const entriesComplete = isJudged(read.model) || inventory.entries.some((entry) => entry.source === "bundled-spec") || callMode;
  const { findings, facts } = applySurfaceRules({
    inventory,
    ...(input.reference ? { reference: input.reference } : {}),
    ...(claims ? { claims } : {}),
    disagreements,
    probes,
    results,
    ...(input.orgFacts ? { orgFacts: input.orgFacts } : {}),
    operationsWithEntry: reached,
    entriesComplete,
    facts: new Map(inventory.model.requests.map((fact) => [fact.id, apiFact(fact, hosts) ?? shownFact(fact)])),
  });
  const report: SurfaceAuditReport = {
    schema: "lockstep.surface-audit/v1",
    inventory,
    audited: true,
    findings,
    facts,
    disagreements,
    coverage: { ...coverage, referenceOperations: referenceCount(input), operationsWithEntry: reached.size },
  };
  // Without a reference only the inventory and the rules that need none (hints, hosts, output schemas) ran.
  if (!input.reference) return { ...report, audited: false, notAudited: { code: "no-reference", detail: "no spec, docs or sibling SDK was given, so requests were compared with nothing; the inventory and the rules that need no reference are listed" } };
  return report;
}
