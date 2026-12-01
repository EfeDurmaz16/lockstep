// Claims: one statement by one artifact about one operation (design PR 9 sections 3.1 and 4.6). Types and
// claimKeyOf are written by stage T0; stage B1 (b1-triangulate) writes the collectors. `src/docs` is imported
// for types only (design section 1, import direction).
import type { DocBlock, DocsModel, DocValue, WireCall } from "../docs/types.js";
import type { Evidence, EvidenceClass } from "../findings/types.js";
import { arrayOf, bodyTypeOf, graphReader, objectOf, sentMedia, successBodyOf, type GraphReader } from "../graph/resolve.js";
import type { ApiGraph, OperationNode, Scalar, Shape, Use } from "../graph/types.js";
import { operationKey, parseOperationKey, type OperationKey } from "../match/key.js";
import { paramKey, pathShape } from "../match/route.js";
import { REFERENCE_COVERAGE_MIN, type ClaimSet } from "../read/claims/claim.js";
import type { ReadResult } from "../read/index.js";
import { weakestProvenance, type RequestFact } from "../read/model.js";
import type { SpecOperation, SpecView } from "../read/spec-view.js";
import { bodyJson, type Exchange } from "../wirekit/exchange.js";
import { lineageOf } from "./lineage.js";

/** "spec", "docs", "api", or a surface: "sdk:<label>", "cli:<label>", "mcp:<label>". The label is SdkModel.label or OrgSurface.id. */
export type ArtifactId = "spec" | "docs" | "api" | `sdk:${string}` | `cli:${string}` | `mcp:${string}`;

/** PLAN section 11 fixes the five fields artifact, operation, aspect, value, evidenceClass. name, evidence and lineage are added here. */
export type ClaimAspect =
  | "operation" // the operation exists.                          value: true | false
  | "method" // the verb for this path.                           value: "PATCH"
  | "path" // the path shape for this operation.                  value: "/v1/customers/{}"
  | "query-param" // name is the wire name.                       value: true | false (accepted or not)
  | "body-field" // name is the top-level field or a dotted path. value: true | false
  | "response-field" // name is a dotted path in the success body. value: true | false
  | "required" // name is the field.                              value: true | false
  | "enum-value" // name is "<field>=<literal>".                  value: true | false (accepted or not)
  | "type" // name is the field.                                  value: "string" | "integer" | ...
  | "auth" //                                                     value: "none" | "required"
  | "status" // the success status.                               value: 200
  | "deprecated"; //                                              value: true | false
export type ClaimValue = string | number | boolean | null;

export interface ArtifactClaim {
  artifact: ArtifactId;
  /** The reference operation key when the route matched one (matchTemplate exact or hole-literal), else the artifact's own key. */
  operation: OperationKey;
  aspect: ClaimAspect;
  name?: string;
  value: ClaimValue;
  evidenceClass: EvidenceClass;
  evidence: Evidence;
  /** Artifacts with the same lineage are one voice. Filled by lineageOf(). */
  lineage: string;
}
/** A `false` claim is made only with a proof: PR 4 AbsenceProof.proven for a surface; a fully loaded spec; a generated
 *  reference page set, or docs coverage at or above ClaimOptions.referenceCoverageMin, for docs. Otherwise the artifact is silent. */

export interface ClaimKey {
  operation: OperationKey;
  aspect: ClaimAspect;
  name?: string;
}

/**
 * The text two claims about the same thing share, for grouping. A JSON array, so no character inside an
 * operation key or a name (a "|" in a path, a space) can make two different keys collide. A missing name
 * and an empty name are one key: neither names anything.
 */
export function claimKeyOf(claim: Pick<ArtifactClaim, "operation" | "aspect" | "name">): string {
  return JSON.stringify([claim.operation, claim.aspect, claim.name ?? ""]);
}

/** What one artifact was built from. fromSpec, generator, apiVersion and releasedAt are design 3.1; routeSet and
 *  delegatesTo are added by B1 so the "same generator, equal route sets" and "delegates to a sibling" rules of
 *  section 4.6 can be decided from facts alone. */
export interface BuiltFrom {
  /** Digest or URL of the spec the artifact was generated from. */
  fromSpec?: string;
  generator?: string;
  apiVersion?: string;
  /** ISO date of the release the artifact was read from. */
  releasedAt?: string;
  /** Hash of the artifact's route set (sorted route shapes); with a generator and no spec pointer it names the lineage. */
  routeSet?: string;
  /** A CLI or MCP entry that delegates every call to a sibling SDK takes that SDK's lineage. */
  delegatesTo?: ArtifactId;
}

export interface LineageFacts {
  /** Per artifact, what it was built from. Filled from PR 2 manifests (Manifest.specHash, specUrl, apiVersion), PR 2
   *  GeneratorFingerprint, registry dates, and from the docs reader for reference pages generated from a spec. */
  built: Partial<Record<ArtifactId, BuiltFrom>>;
  /** Digest or URL of the spec file that is the "spec" artifact. */
  spec?: { digest?: string; url?: string; apiVersion?: string; changedAt?: string };
}

/* ------------------------------------------------------------------------------------------------------------
 * Collectors. Each returns claims only for the keys asked for, so a 2,800-operation spec is never expanded in
 * full. A collector says nothing (no claim) where it cannot tell; a `false` claim is made only with a proof.
 * ---------------------------------------------------------------------------------------------------------- */

/**
 * The evidence class of a spec claim. The spec is read through the graph with every reference followed to its
 * declaration, so a value is resolved to its origin (static-resolved), and an operation or field the fully loaded
 * spec does not declare is absent from it with the same strength. "declared" would make every blame that rests
 * on the spec a low-evidence verdict, which is not what section 4.6's worked cases ask.
 */
export const SPEC_EVIDENCE: EvidenceClass = "static-resolved";

/** Dotted paths deeper than this are not walked: a docs sample or a wire body can nest without end. */
const MAX_FIELD_DEPTH = 6;

/** Keeps the first claim for each (artifact, key, value): the same statement found twice is one claim. */
function dedupe(claims: ArtifactClaim[]): ArtifactClaim[] {
  const seen = new Set<string>();
  const out: ArtifactClaim[] = [];
  for (const claim of claims) {
    const id = JSON.stringify([claim.artifact, claimKeyOf(claim), claim.value]);
    if (seen.has(id)) continue;
    seen.add(id);
    out.push(claim);
  }
  return out;
}

export function isSuccess(status: number | undefined): boolean {
  return status === undefined || (status >= 200 && status < 300);
}

/** Every dotted field path in a JSON value. Arrays are transparent: "data.id" reaches the id of each item. */
function jsonFieldPaths(value: unknown, prefix = "", depth = 0, out = new Set<string>()): Set<string> {
  if (depth > MAX_FIELD_DEPTH) return out;
  if (Array.isArray(value)) {
    for (const item of value) jsonFieldPaths(item, prefix, depth + 1, out);
    return out;
  }
  if (value && typeof value === "object") {
    for (const [key, inner] of Object.entries(value)) {
      const path = prefix ? `${prefix}.${key}` : key;
      out.add(path);
      jsonFieldPaths(inner, path, depth + 1, out);
    }
  }
  return out;
}

/** The field paths a docs value shows. A hole is still a field the sample has; its value is not looked into. */
export function docFieldPaths(value: DocValue, prefix = "", depth = 0, out = new Set<string>()): Set<string> {
  if (depth > MAX_FIELD_DEPTH) return out;
  if (value.t === "arr") for (const item of value.items) docFieldPaths(item, prefix, depth + 1, out);
  if (value.t === "obj") {
    for (const [key, inner] of value.fields) {
      const path = prefix ? `${prefix}.${key}` : key;
      out.add(path);
      docFieldPaths(inner, path, depth + 1, out);
    }
  }
  return out;
}

// --- spec ---------------------------------------------------------------------------------------------------

type ObjectShape = Extract<Shape, { kind: "object" }>;
type FieldLookup = { kind: "present"; use: Use; required: boolean } | { kind: "absent" } | { kind: "unknown" };

/** The object a use reaches with no union on the way, arrays looked through. Only such an object can prove absence. */
function strictObject(use: Use, reader: GraphReader): ObjectShape | undefined {
  let current = use;
  for (let depth = 0; depth <= MAX_FIELD_DEPTH; depth += 1) {
    const shape = reader.resolve(current).decl?.shape;
    if (shape?.kind === "object") return shape;
    if (shape?.kind !== "array") return undefined;
    current = shape.items;
  }
  return undefined;
}

/** The object a use reaches, unions allowed (first object variant), arrays looked through. Enough to show presence. */
function looseObject(use: Use, reader: GraphReader): ObjectShape | undefined {
  const items = arrayOf(use, reader)?.items;
  return objectOf(items ?? use, reader);
}

/**
 * A dotted field path inside a schema. Absent only when every step reached a plain object that declares fields
 * and has no schema for extra keys, and the last step's name is not among them.
 */
function lookupField(root: Use | undefined, path: string, reader: GraphReader): FieldLookup {
  if (!root || !path) return { kind: "unknown" };
  let use = root;
  let found: FieldLookup = { kind: "unknown" };
  for (const segment of path.split(".")) {
    const strict = strictObject(use, reader);
    const object = strict ?? looseObject(use, reader);
    const field = object?.fields.find((candidate) => candidate.wire === segment);
    if (field) {
      found = { kind: "present", use: field.type, required: field.required };
      use = field.type;
      continue;
    }
    if (!strict || strict.fields.length === 0 || typeof strict.extra === "object") return { kind: "unknown" };
    return { kind: "absent" };
  }
  return found;
}

function scalarTypeName(scalar: Scalar): string | undefined {
  switch (scalar.kind) {
    case "string":
    case "integer":
    case "number":
    case "boolean":
    case "null":
      return scalar.kind;
    case "literal":
      return typeof scalar.value === "number" ? (Number.isInteger(scalar.value) ? "integer" : "number") : typeof scalar.value;
    case "binary":
      return "string";
    default:
      return undefined;
  }
}

/** "string", "integer", "number", "boolean", "array", "object"; undefined for a union or an unknown type. */
function typeNameOf(use: Use, reader: GraphReader): string | undefined {
  const resolved = reader.resolve(use);
  if (resolved.scalar) return scalarTypeName(resolved.scalar);
  const shape = resolved.decl?.shape;
  if (!shape) return undefined;
  switch (shape.kind) {
    case "object":
    case "map":
      return "object";
    case "array":
    case "tuple":
      return "array";
    case "enum":
      return shape.base;
    default:
      return undefined;
  }
}

/** Accepted (true), refused (false) or not known (undefined): a literal against a field's enum or constant. */
function enumAccepts(use: Use, literal: string, reader: GraphReader): boolean | undefined {
  const resolved = reader.resolve(use);
  if (resolved.scalar?.kind === "literal") return String(resolved.scalar.value) === literal;
  const shape = resolved.decl?.shape;
  if (shape?.kind !== "enum") return undefined;
  if (shape.values.some((value) => String(value) === literal)) return true;
  return shape.open ? undefined : false;
}

interface SpecSite {
  operation: SpecOperation;
  node: OperationNode;
  reader: GraphReader;
}

/** A field of a request: a query parameter by its wire name, else a request body path. */
function requestField(site: SpecSite, name: string): FieldLookup {
  const param = site.node.params.find((candidate) => candidate.in === "query" && paramKey(candidate.wire) === paramKey(name));
  if (param) return { kind: "present", use: param.type, required: param.required };
  const body = sentMedia(site.node.body)?.type ?? (site.node.body ? bodyTypeOf(site.node.body.media) : undefined);
  return lookupField(body, name, site.reader);
}

function specValue(site: SpecSite, key: ClaimKey): ClaimValue | undefined {
  const { node, operation, reader } = site;
  const name = key.name ?? "";
  switch (key.aspect) {
    case "operation":
      return true;
    case "method":
      return operation.method;
    case "path":
      return pathShape(operation.path);
    case "query-param": {
      if (!name) return undefined;
      return node.params.some((param) => param.in === "query" && paramKey(param.wire) === paramKey(name));
    }
    case "body-field": {
      if (!name) return undefined;
      if (!node.body) return false;
      const found = lookupField(sentMedia(node.body)?.type ?? bodyTypeOf(node.body.media), name, reader);
      return found.kind === "unknown" ? undefined : found.kind === "present";
    }
    case "response-field": {
      if (!name) return undefined;
      if (!node.success) return undefined;
      if (node.success.empty) return false;
      const found = lookupField(successBodyOf(node, reader), name, reader);
      return found.kind === "unknown" ? undefined : found.kind === "present";
    }
    case "required": {
      const found = requestField(site, name);
      return found.kind === "present" ? found.required : undefined;
    }
    case "enum-value": {
      const split = name.indexOf("=");
      if (split <= 0) return undefined;
      const found = requestField(site, name.slice(0, split));
      return found.kind === "present" ? enumAccepts(found.use, name.slice(split + 1), reader) : undefined;
    }
    case "type": {
      const found = requestField(site, name);
      return found.kind === "present" ? typeNameOf(found.use, reader) : undefined;
    }
    case "auth": {
      const { requirements } = node.auth;
      return requirements.length === 0 || requirements.some((requirement) => requirement.schemes.length === 0) ? "none" : "required";
    }
    case "status":
      return node.success?.status;
    case "deprecated":
      return node.deprecated !== undefined || operation.deprecated;
  }
}

/** The spec operation a key names: by key, else by matching the key's route, so a surface's own key still finds it. */
function specOperationFor(view: SpecView, byKey: ReadonlyMap<string, SpecOperation>, key: OperationKey): SpecOperation | undefined {
  const direct = byKey.get(key);
  if (direct) return direct;
  const parsed = parseOperationKey(key);
  if (!parsed) return undefined;
  const match = view.match(parsed.method, parsed.path);
  return match.kind === "match" ? match.value : undefined;
}

/** True when lowering refused an operation that might be this one: the spec is then not fully loaded for it. */
function omittedLike(view: SpecView, key: OperationKey): boolean {
  const parsed = parseOperationKey(key);
  if (!parsed) return true;
  const shape = pathShape(parsed.path).toLowerCase();
  return view.omitted.some((row) => pathShape(row.path).toLowerCase() === shape);
}

/**
 * What the spec says about each asked key. Operations come from the SpecView, parameters, bodies and responses
 * from the graph that declared the operation. An operation the view does not have is `false` only when lowering
 * refused nothing on that path; every other aspect of a missing operation is silent.
 */
export function claimsFromSpec(view: SpecView, graphs: readonly ApiGraph[], keys: readonly ClaimKey[], facts: LineageFacts): ArtifactClaim[] {
  const byKey = new Map<string, SpecOperation>(view.operations.map((operation) => [operation.key, operation]));
  const readers = new Map<ApiGraph, GraphReader>();
  const readerOf = (graph: ApiGraph): GraphReader => {
    let reader = readers.get(graph);
    if (!reader) readers.set(graph, (reader = graphReader((id) => graph.types.get(id), graph.responses.byId, "triangulate")));
    return reader;
  };
  const lineage = lineageOf("spec", facts);
  const claims: ArtifactClaim[] = [];
  for (const key of keys) {
    const operation = specOperationFor(view, byKey, key.operation);
    const evidence: Evidence = { class: SPEC_EVIDENCE, source: "spec" };
    if (!operation) {
      if (key.aspect === "operation" && !omittedLike(view, key.operation)) {
        const file = view.files[0];
        claims.push({ artifact: "spec", operation: key.operation, aspect: key.aspect, ...(key.name ? { name: key.name } : {}), value: false, evidenceClass: SPEC_EVIDENCE, evidence: { ...evidence, ...(file ? { file } : {}), excerpt: `${view.operations.length} operations, none is ${key.operation}` }, lineage });
      }
      continue;
    }
    const graph = graphs.find((candidate) => candidate.operations.has(operation.key) && candidate.source.digest === operation.source) ?? graphs.find((candidate) => candidate.operations.has(operation.key));
    const node = graph?.operations.get(operation.key);
    let value: ClaimValue | undefined;
    if (key.aspect === "operation" || key.aspect === "method" || key.aspect === "path") value = key.aspect === "operation" ? true : key.aspect === "method" ? operation.method : pathShape(operation.path);
    else if (graph && node) value = specValue({ operation, node, reader: readerOf(graph) }, key);
    if (value === undefined) continue;
    claims.push({
      artifact: "spec",
      operation: key.operation,
      aspect: key.aspect,
      ...(key.name ? { name: key.name } : {}),
      value,
      evidenceClass: SPEC_EVIDENCE,
      evidence: { ...evidence, file: operation.file, anchor: node ? String(node.pointer) : operation.key },
      lineage,
    });
  }
  return dedupe(claims);
}

// --- surfaces -----------------------------------------------------------------------------------------------

/** The evidence class of a request fact, from how its verb and path were read. Undefined: no claim (a name guess). */
export function factClass(fact: RequestFact): EvidenceClass | undefined {
  const provenance = weakestProvenance([fact.provenance.verb, fact.provenance.path]);
  if (provenance === "name-guess") return undefined;
  if (provenance === "observed") return "executed-wire";
  if (provenance === "dialect") return "static-lexical";
  return "static-resolved";
}

function factEvidence(artifact: ArtifactId, fact: RequestFact, evidenceClass: EvidenceClass): Evidence {
  return { class: evidenceClass, source: artifact, file: fact.site.file, line: fact.site.line, anchor: fact.impl };
}

/** Params read as written at the call (or from the generator's manifest), with nothing spread in. */
function paramsKnown(fact: RequestFact): boolean {
  return !fact.paramsOpen && (fact.provenance.params === "literal" || fact.provenance.params === "manifest");
}

/**
 * What one surface says, from PR 4's claims (claimsFor over the chosen reference). `sends` and `undocumented`
 * say the operation exists, with the query and body names of facts whose lists were read whole; `verbDiffers`
 * and `pathDiffers` say the surface's verb or path shape for the reference operation; `absent` says it does not
 * exist, with the absence proof as evidence (PR 4 emits it only when the proof holds). A source that is not
 * judged says nothing.
 */
export function claimsFromSurface(artifact: ArtifactId, read: ReadResult, claims: ClaimSet, facts: LineageFacts): ArtifactClaim[] {
  if (!claims.judged || read.model.abstain) return [];
  const lineage = lineageOf(artifact, facts);
  const out: ArtifactClaim[] = [];
  const push = (operation: OperationKey, aspect: ClaimAspect, value: ClaimValue, evidence: Evidence, name?: string): void => {
    out.push({ artifact, operation, aspect, ...(name ? { name } : {}), value, evidenceClass: evidence.class, evidence, lineage });
  };
  const params = (operation: OperationKey, fact: RequestFact, evidence: Evidence): void => {
    if (!paramsKnown(fact)) return;
    for (const name of fact.query) push(operation, "query-param", true, evidence, name);
    for (const name of fact.body) push(operation, "body-field", true, evidence, name);
  };
  for (const claim of claims.claims) {
    switch (claim.kind) {
      case "sends": {
        for (const fact of claim.facts) {
          const evidenceClass = factClass(fact);
          if (!evidenceClass) continue;
          const evidence = factEvidence(artifact, fact, evidenceClass);
          push(claim.operationKey, "operation", true, evidence);
          params(claim.operationKey, fact, evidence);
        }
        break;
      }
      case "undocumented": {
        const evidenceClass = factClass(claim.fact);
        if (!evidenceClass) break;
        const operation = operationKey(claim.fact.verb, claim.fact.pathTemplate);
        const evidence = factEvidence(artifact, claim.fact, evidenceClass);
        push(operation, "operation", true, evidence);
        params(operation, claim.fact, evidence);
        break;
      }
      case "verbDiffers": {
        const evidenceClass = factClass(claim.fact);
        if (evidenceClass) push(claim.operationKey, "method", claim.fact.verb, factEvidence(artifact, claim.fact, evidenceClass));
        break;
      }
      case "pathDiffers": {
        const evidenceClass = factClass(claim.fact);
        if (evidenceClass) push(claim.operationKey, "path", pathShape(claim.fact.pathTemplate), factEvidence(artifact, claim.fact, evidenceClass));
        break;
      }
      case "absent": {
        if (!claim.proof.proven) break;
        push(claim.operationKey, "operation", false, { class: "absence-proof", source: artifact, anchor: claim.proof.region, excerpt: `region ${claim.proof.region} closed, graph share ${claim.proof.graphShare.toFixed(2)}, no literal names it` });
        break;
      }
      case "paramDiffers":
        // The extra names are the fact's own query and body names, which `sends` already gave.
        break;
    }
  }
  return dedupe(out);
}

// --- docs ---------------------------------------------------------------------------------------------------

export interface DocsClaimOptions {
  /** The keys the other artifacts raised. Needed for `false` claims: the docs are asked about these only. */
  keys?: readonly ClaimKey[];
  /** Share of the asked operations the docs must bind before an operation they lack is `false`. Default REFERENCE_COVERAGE_MIN. */
  referenceCoverageMin?: number;
}

function docsEvidence(block: DocBlock, evidenceClass: EvidenceClass): Evidence {
  return {
    class: evidenceClass,
    source: "docs",
    file: block.anchor.page,
    ...(block.anchor.line !== undefined ? { line: block.anchor.line } : {}),
    anchor: block.id,
  };
}

function wireMethod(call: WireCall): string {
  return call.method.trim().toUpperCase();
}

/**
 * What the docs say, from the example groups bound to an operation. A request block whose lowered wire call
 * uses the bound operation's verb says the operation exists and names its query and body fields; any wire call
 * says the verb the docs use for it. A resolved SDK or CLI call says the operation exists. A success response
 * sample names its fields and its status. A group bound by prose or adjacency alone (canGate false) speaks at
 * static-lexical, so it never decides a blame.
 *
 * `false` claims need options.keys and a proof: the docs say an asked operation does not exist only when the
 * crawl was complete and the docs bind at least referenceCoverageMin of the asked operations; a complete success
 * sample (not partial) on a reference-generated page says an asked response field is not there.
 */
export function claimsFromDocs(model: DocsModel, facts: LineageFacts, options: DocsClaimOptions = {}): ArtifactClaim[] {
  const pageKind = new Map(model.site.pages.map((page) => [page.url, page.kind]));
  const lineageFor = (block: DocBlock): string => lineageOf("docs", facts, { docsPageGenerated: pageKind.get(block.anchor.page) === "reference-generated" });
  const out: ArtifactClaim[] = [];
  const push = (block: DocBlock, operation: OperationKey, aspect: ClaimAspect, value: ClaimValue, evidenceClass: EvidenceClass, name?: string): void => {
    const evidence = docsEvidence(block, evidenceClass);
    out.push({ artifact: "docs", operation, aspect, ...(name ? { name } : {}), value, evidenceClass, evidence, lineage: lineageFor(block) });
  };
  const documented = new Set<OperationKey>();
  /** Per operation: the fields of complete success samples on generated reference pages. */
  const completeSamples = new Map<OperationKey, Array<{ block: DocBlock; fields: Set<string> }>>();
  for (const group of model.groups) {
    const operation = group.operation;
    if (!operation) continue;
    const evidenceClass: EvidenceClass = group.canGate ? "static-resolved" : "static-lexical";
    const verb = parseOperationKey(operation)?.method.toUpperCase();
    for (const block of group.requests) {
      for (const lowered of block.lowered) {
        if (lowered.kind === "wire") {
          const method = wireMethod(lowered);
          push(block, operation, "method", method, evidenceClass);
          if (method !== verb) continue;
          documented.add(operation);
          push(block, operation, "operation", true, evidenceClass);
          for (const [name] of lowered.query) push(block, operation, "query-param", true, evidenceClass, name);
          for (const name of lowered.body?.fields ?? []) push(block, operation, "body-field", true, evidenceClass, name);
        } else if ((lowered.kind === "sdk" || lowered.kind === "cli") && lowered.resolved?.operation === operation) {
          documented.add(operation);
          push(block, operation, "operation", true, evidenceClass);
        }
      }
    }
    for (const block of group.responses) {
      for (const lowered of block.lowered) {
        if (lowered.kind !== "response" || !isSuccess(lowered.status)) continue;
        documented.add(operation);
        if (lowered.status !== undefined) push(block, operation, "status", lowered.status, evidenceClass);
        const fields = docFieldPaths(lowered.value);
        for (const name of fields) push(block, operation, "response-field", true, evidenceClass, name);
        if (!lowered.partial && group.canGate && pageKind.get(block.anchor.page) === "reference-generated" && lowered.value.t === "obj") {
          const list = completeSamples.get(operation) ?? [];
          list.push({ block, fields });
          completeSamples.set(operation, list);
        }
      }
    }
  }

  const keys = options.keys ?? [];
  if (keys.length > 0) {
    const asked = new Set(keys.map((key) => key.operation));
    let covered = 0;
    for (const operation of asked) if (documented.has(operation)) covered += 1;
    const coverage = asked.size === 0 ? 0 : covered / asked.size;
    const min = options.referenceCoverageMin ?? REFERENCE_COVERAGE_MIN;
    const anyBlock = model.blocks[0];
    for (const key of keys) {
      if (key.aspect === "operation" && !documented.has(key.operation) && model.site.complete && coverage >= min && anyBlock) {
        out.push({
          artifact: "docs",
          operation: key.operation,
          aspect: "operation",
          value: false,
          evidenceClass: "absence-proof",
          evidence: { class: "absence-proof", source: "docs", file: model.site.origin, excerpt: `complete crawl of ${model.stats.pages} pages binds ${covered} of ${asked.size} asked operations; none is ${key.operation}` },
          lineage: lineageOf("docs", facts),
        });
      }
      if (key.aspect === "response-field" && key.name) {
        for (const sample of completeSamples.get(key.operation) ?? []) {
          if (!sample.fields.has(key.name)) push(sample.block, key.operation, "response-field", false, "static-resolved", key.name);
        }
      }
    }
  }
  return dedupe(out);
}

// --- wire ---------------------------------------------------------------------------------------------------

/**
 * What the live API said, from recorded exchanges. A success answer says the operation exists, its status and
 * the fields of its JSON body; a 405 or 501 says the operation (this verb on this path) does not exist. A 404 is
 * silent: it may mean the id was not found. Several success statuses for one operation give no status claim.
 */
export function claimsFromWire(exchanges: readonly Exchange[], context: { operation(exchange: Exchange): OperationKey | undefined }): ArtifactClaim[] {
  const out: ArtifactClaim[] = [];
  const statuses = new Map<OperationKey, Set<number>>();
  const ordered = [...exchanges].sort((a, b) => a.seq - b.seq);
  for (const exchange of ordered) {
    const response = exchange.response;
    if (!response) continue;
    const operation = context.operation(exchange);
    if (!operation) continue;
    const evidence: Evidence = { class: "executed-wire", source: "api", exchange: exchange.seq, excerpt: `${exchange.request.method} ${exchange.request.path} answered ${response.status}` };
    const push = (aspect: ClaimAspect, value: ClaimValue, name?: string): void => {
      out.push({ artifact: "api", operation, aspect, ...(name ? { name } : {}), value, evidenceClass: "executed-wire", evidence, lineage: "api" });
    };
    if (response.status === 405 || response.status === 501) {
      push("operation", false);
      continue;
    }
    if (response.status < 200 || response.status >= 300) continue;
    push("operation", true);
    const seen = statuses.get(operation) ?? new Set<number>();
    seen.add(response.status);
    statuses.set(operation, seen);
    const body = bodyJson(response);
    if (body.ok && body.value && typeof body.value === "object") for (const name of jsonFieldPaths(body.value)) push("response-field", true, name);
  }
  for (const [operation, seen] of statuses) {
    if (seen.size !== 1) continue;
    const status = [...seen][0] as number;
    const first = out.find((claim) => claim.operation === operation && claim.aspect === "operation" && claim.value === true);
    if (first) out.push({ ...first, aspect: "status", value: status });
  }
  return dedupe(out);
}
