// The one model of a source (an SDK, a CLI or an MCP server) that every consumer reads: the
// requests it sends, each field with how it was obtained, what could not be read and why, and
// whether the source is judged at all. Views for older consumers live in src/read/legacy.
import { createHash } from "node:crypto";
import type { LanguageId } from "../lang.js";
import type { HttpVerb } from "../match/route.js";
import type { PackageIdentity } from "../routes/types.js";

/** How one field of a request fact was obtained. PLAN section 6 fixes this list. */
export type Provenance =
  | "literal" // written at the sending call or in a table row
  | "local" // through assignments inside the same function
  | "constant" // a module or class constant, an enum member
  | "summary" // through a function summary (a helper or a transport wrapper)
  | "dialect" // a generator pack rule recognized the idiom
  | "manifest" // the generator's own spec, endpoint table or method list
  | "observed" // seen on a real socket in observe mode
  | "name-guess"; // from the words of an identifier. Never reaches a finding.

/** Strongest first. The provenance of a fact is the weakest of its verb and path. */
export const PROVENANCE_ORDER: readonly Provenance[] = ["observed", "manifest", "literal", "constant", "local", "summary", "dialect", "name-guess"];

const STRENGTH = new Map<Provenance, number>(PROVENANCE_ORDER.map((value, index) => [value, index]));

/** The weakest of the values by PROVENANCE_ORDER. An empty list is "name-guess": nothing was read. */
export function weakestProvenance(values: readonly Provenance[]): Provenance {
  let weakest: Provenance | undefined;
  for (const value of values) if (weakest === undefined || STRENGTH.get(value)! > STRENGTH.get(weakest)!) weakest = value;
  return weakest ?? "name-guess";
}

/** Negative when a is stronger than b, positive when weaker, 0 when equal. */
export function compareProvenance(a: Provenance, b: Provenance): number {
  return STRENGTH.get(a)! - STRENGTH.get(b)!;
}

export interface SourceRef {
  file: string;
  line: number;
} // file is relative to the source root

/** A parameter of the public method, and a key inside it. */
export interface ParamRef {
  index: number;
  name: string;
  keyPath?: string[];
}
export type Segment = { lit: string } | { hole: string; param?: ParamRef };

/** One step from the public method down to the sink. `rule` names what bound it: a resolution rule
 *  ("self-call", "field-ctor", "import", "unique-receiverless"), a sink row id, a dialect rule id or a table rule id. */
export interface ViaStep {
  at: SourceRef;
  symbol?: string;
  rule: string;
}

export interface RequestFact {
  /** "rq_" + first 12 hex of sha256 over [site.file, site.line, verb, shape, impl]. */
  id: string;
  verb: HttpVerb;
  /** Named holes, leading slash, written by cleanPath(): "/v1/customers/{id}". */
  pathTemplate: string;
  /** routeShape(verb, pathTemplate): "GET /v1/customers/{}". The join key. */
  shape: string;
  segments: Segment[];
  /** True when the template starts with an unresolved value ("{base}/x"): the prefix is not known to be empty. */
  prefixUnknown: boolean;
  /** Speakeasy operationID, a manifest row, a table row name. */
  operationId?: string;
  query: string[];
  body: string[];
  /** A spread or a non-literal value: the lists may be incomplete. */
  paramsOpen: boolean;
  encoding?: "json" | "form" | "multipart";
  /** How the public method's parameters fill the request. Present when the client graph reached the fact. */
  binding?: { holes: Array<ParamRef | undefined>; body?: ParamRef | "inline"; query?: ParamRef };
  /** Public call path as a user types it ("v1.customers.create"). Absent until the client graph exists for the language. */
  method?: string;
  /** Enclosing function as the source names it: "Customers.create". */
  impl: string;
  /** The sink, or the table row, or the dialect block. */
  site: SourceRef;
  /** Outermost first; at least one step. */
  via: ViaStep[];
  provenance: { verb: Provenance; path: Provenance; operationId?: Provenance; params?: Provenance };
  /** Number of alternative path values the evaluator saw for this site (if/elif branches); 1 when there was one. */
  alternatives: number;
  language: LanguageId;
  /** Section 4.2 of the design: the resource the path belongs to, or "file:<rel>". */
  region: string;
}

export type UnreadReason =
  | "dynamic-path" // verb known, path not reducible to a template
  | "verb-unknown" // path known, no verb from evidence
  | "name-guess-only" // the only verb or path available was a name guess
  | "request-object" // a transport was handed a request built elsewhere and no summary resolved it
  | "unresolved-callee" // a call that looks like a transport could not be bound to a function or sink row
  | "budget" // the evaluator hit its depth, alternative or fixpoint cap
  | "parse-error";

export interface UnreadSite {
  site: SourceRef;
  callee: string;
  impl: string;
  reason: UnreadReason;
  /** At most 160 characters. */
  snippet: string;
  language: LanguageId;
  region: string;
  /** Static path prefix when one is known ("/customers"); absent when the whole path is unknown. */
  pathPrefix?: string;
}

export interface SkippedFile {
  file: string;
  bytes: number;
  reason: "too-large" | "binary" | "unreadable" | "grammar-missing";
}

export interface RegionCoverage {
  region: string;
  /** Request facts in the region with no name-guess field. */
  facts: number;
  /** Unread sites in the region. */
  unread: number;
  /** Of those, sites with no pathPrefix. */
  unknownPathUnread: number;
  /** unread === 0 and no skipped file belongs to the region. */
  closed: boolean;
}

/** PLAN's six reasons, plus five operational ones this design needs so that no source ends without a reason. */
export type AbstainCode =
  | "generic-client" // the SDK takes raw URLs (token.get(url)); it has no per-endpoint surface
  | "graphql" // requests go to one GraphQL endpoint
  | "binary-distribution" // the package ships compiled artifacts only (jar, dll, .so, minified bundle with no source)
  | "no-source-in-repo" // the repository holds docs, examples or a submodule pointer only
  | "dynamic-dispatch" // method_missing, Proxy, __getattr__ with computed routes, fluent chains built at run time
  | "build-time-generated" // route code is generated at build time and is not checked in (dropbox-sdk-java)
  | "unsupported-language" // no frontend for the languages present (Swift, Kotlin, Scala, Objective-C, Rust, Dart, Elixir)
  | "call-style-unread" // HTTP sites exist and too few resolved (graphShare under the bar and no answer key)
  | "no-http-sites" // code was parsed and nothing that sends a request was found, and none of the above applies
  | "timeout" // the deadline passed
  | "reader-failed"; // the worker threw or ran out of memory; the message is in detail

export interface AbstainReason {
  code: AbstainCode;
  detail: string;
  evidence: SourceRef[];
}

export interface AnswerKeyResult {
  kind: "embedded-spec" | "endpoint-table" | "method-reference" | "stats-file" | "spec-url";
  /** File inside the source, or a URL. */
  source: string;
  /** Rows in the key. */
  operations: number;
  /** Rows matched by a request fact (matchTemplate exact or hole-literal). */
  matched: number;
  /** Request facts with no row in the key. */
  extra: number;
  /** matched / operations; 0 when operations is 0. */
  recall: number;
  /**
   * The key states a count and no rows (a stats file, a method list with no verbs and paths): it bounds how
   * many distinct routes were read, never which, so it never judges a source and never stands in for the
   * graph share in an absence proof. Optional; absent means the key has rows.
   */
  countOnly?: true;
}

/**
 * One body key: `wire` on the wire, `from` the key the method reads off its argument. `inner` holds the keys of
 * a nested object the method renames too; `opaque` names what the value went through when the reader could not
 * follow it (resend's renameFields), so the key is sent as given and not promised.
 */
export interface BodyFieldBinding {
  wire: string;
  from: string;
  inner?: BodyFieldBinding[];
  opaque?: string;
}

/** What one method sends as the request body, in terms of its own parameters. */
export type BodyBinding =
  /** The parameter (or a key of it) goes on the wire as it is. */
  | { kind: "param"; ref: ParamRef }
  /** An object built from keys of one parameter; `ref.keyPath` is the object the keys are read off. */
  | { kind: "fields"; ref: ParamRef; fields: BodyFieldBinding[]; rest: boolean }
  /** Each wire key is a whole parameter of its own: {"title": title, "body": body}. */
  | { kind: "params"; fields: Array<{ wire: string; param: ParamRef }> }
  /** Built from the parameter by code the reader could not follow: keys are sent as given. */
  | { kind: "opaque"; ref: ParamRef };

/** How one method's own parameters fill one request it reaches. */
export interface MethodRoute {
  /** RequestFact.id of the fact the model kept for this request. */
  request: string;
  /** The kept fact's site and shape, so a consumer finds it again when a stronger producer's fact replaced it. */
  site: SourceRef;
  shape: string;
  /**
   * This send's own template. Two alternatives of one send can share a shape and so one request
   * (`/contacts/${o.email ? o.email : o.id}`): each keeps its hole names and its binding.
   */
  path: string;
  /** One entry per path hole, in path order: the method parameter (and key in it) the hole is read from. */
  holes: Array<ParamRef | undefined>;
  body?: BodyBinding;
  query?: ParamRef;
  /** Public methods between this one and the function the fact is emitted at, by name: emails.send reaches it through create. */
  via: string[];
}

export interface MethodNode {
  /** "v1.customers.create" */
  callPath: string;
  impl: string;
  params: Array<{ name: string; optional: boolean; variadic: boolean; type?: string }>;
  isStatic?: boolean;
  isAsync?: boolean;
  aliasOf?: string;
  /** RequestFact.id */
  requests: string[];
  unread: number;
  /** The file the method is defined in (client graph methods; adapt names the module from it). */
  file?: string;
  /** How the method's own parameters fill each request it reaches (client graph methods; read by adapt). */
  routes?: MethodRoute[];
  /**
   * The unread sites of the method's summary and of its own sends, less a send whose verb is the caller's
   * (call(verb, id)): its callers read that request, so the method only forwards it.
   */
  unreadSites?: UnreadSite[];
}

export interface EntryPlan {
  kind: "class" | "module" | "functions";
  exportName?: string;
  /** Constructor arguments read from the declaration (.d.ts for TypeScript). Same shape adapt uses today. */
  ctor?: import("../adapt/types.js").CtorArg[];
  keywords?: { token?: string; baseUrl?: string };
  /** The file the entry class is defined in, as the client graph walked it: adapt imports the class from there when the package declares no entry file. */
  file?: string;
}

export interface SdkModel {
  schema: "lockstep.sdk-model/v1";
  /** As the user wrote it. */
  source: string;
  label: string;
  kind: "sdk" | "cli" | "mcp";
  package?: PackageIdentity;
  commit?: string;
  languages: LanguageId[];
  generator?: { name: string; version?: string; packs: string[] };
  entry?: EntryPlan;
  /** Every fact, name-guess ones included and marked by their provenance. */
  requests: RequestFact[];
  /** Empty until the client graph exists for the language. */
  methods: MethodNode[];
  unread: UnreadSite[];
  skipped: SkippedFile[];
  regions: RegionCoverage[];
  /** graph sites over package sites, section 4.1. In [0, 1]. */
  graphShare: number;
  sites: { graph: number; package: number; witnessedUnread: number };
  answerKey?: AnswerKeyResult;
  /** Present when an answer key was found: answerKey.recall. */
  answerKeyRecall?: number;
  /** Present when the source is not judged. */
  abstain?: AbstainReason;
  /** How requests were produced, in the order they were merged. */
  producers: Array<"dialect" | "table" | "delegate" | "evaluator" | "legacy-extractor" | "manifest" | "observe">;
  stats: { files: number; bytes: number; ms: number };
  notes: string[];
  /**
   * What the old extractors still report for the languages they read and no client graph covers (Java, PHP,
   * Ruby until landing B): the public-method coverage and the transport wrappers they recognized. Only the
   * routes view reads it, so `lockstep routes` keeps printing them for those languages. Optional; absent when
   * no such language was read.
   */
  legacyView?: { wrappers: string[]; coverage: { publicMethods: number; reached: number; unreached: Array<{ file: string; line: number; method: string }>; silentFiles: string[] } };
}

/** model.abstain === undefined */
export function isJudged(model: SdkModel): boolean {
  return model.abstain === undefined;
}

/** True when a field of the fact was guessed from an identifier's words. */
export function hasNameGuess(fact: RequestFact): boolean {
  const { verb, path, operationId, params } = fact.provenance;
  return verb === "name-guess" || path === "name-guess" || operationId === "name-guess" || params === "name-guess";
}

/** Requests with no name-guess field: the only facts that may be shown, matched or turned into a finding. */
export function judgedRequests(model: SdkModel): RequestFact[] {
  return model.requests.filter((fact) => !hasNameGuess(fact));
}

/** "rq_" + first 12 hex of sha256 over [site.file, site.line, verb, shape, impl]. */
export function requestId(fact: Pick<RequestFact, "site" | "verb" | "shape" | "impl">): string {
  const digest = createHash("sha256").update(JSON.stringify([fact.site.file, fact.site.line, fact.verb, fact.shape, fact.impl])).digest("hex");
  return `rq_${digest.slice(0, 12)}`;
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
