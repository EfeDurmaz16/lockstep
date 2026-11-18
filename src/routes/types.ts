// Shared data shapes for `lockstep routes` and `lockstep fleet`.
//
// A call site is one place in SDK source where an HTTP request is built: a verb
// and a path template. Nothing here is executed or imported; every field is read
// from source text and carries the file and line it was read from.

import type { LanguageId } from "../lang.js";
import type { HttpVerb } from "../match/route.js";

export { HTTP_VERBS, type HttpVerb } from "../match/route.js";

/** Kept as a name for routes/fleet.ts, which imports it. The type is src/lang.ts's LanguageId. */
export type RouteLanguage = LanguageId;

/** How a parameter name list was read. Ordered from strongest to weakest. */
export type ParamEvidence =
  /** Keys of an object, dict or map literal passed at the call. */
  | "literal"
  /** Properties of the declared type of the argument (TypeScript only). */
  | "type"
  /** Keys built inside a helper function the argument came from. */
  | "helper"
  /** Keys assigned anywhere in the enclosing function (tokenized languages). */
  | "scope"
  /** No parameter names could be read. An empty list then means unknown, not none. */
  | "none";

export type Confidence = "high" | "medium" | "low";

export interface CallSite {
  verb: HttpVerb;
  /**
   * Where the verb came from. "literal": written at the call, as a string, a constant or a method:
   * property, or as the whole callee name (`client.get`, `requests.post`). "wrapper": the callee is this
   * package's own pass-through wrapper and its body sends the path with a verb written there
   * (`executeGetRequest(path)` calls `executeHttpRequest(path, "GET")`). "name": read from the words of a
   * longer identifier (`getAPIList`, `get_resource_url`) and nothing else, which is a guess.
   */
  verbFrom: "literal" | "wrapper" | "name";
  /** Path template with named holes and a leading slash, for example /form/{formID}/webhooks. */
  path: string;
  /** Verb plus path with holes anonymized, for example "GET /form/{}/webhooks". The join key. */
  shape: string;
  /** Hole names in order of appearance. */
  pathParams: string[];
  query: string[];
  body: string[];
  paramsEvidence: ParamEvidence;
  /** True when a spread or a non-literal value means the lists above may be incomplete. */
  paramsOpen: boolean;
  encoding?: "form" | "json" | "multipart";
  /** File path relative to the scanned root. */
  file: string;
  line: number;
  /** Enclosing SDK method, with its class when there is one: User.getHistory. */
  method: string;
  /** The transport function called at this site: client.postForm, executeGetRequest. */
  callee: string;
  confidence: Confidence;
  language: LanguageId;
}

export type UnparsedReason =
  /** The verb is known but the path argument could not be reduced to a template. */
  | "dynamic-path"
  /** The path is known but no verb could be read from the call. */
  | "verb-unknown"
  /** A transport was handed a request object built elsewhere (Payload::list('emails'), a builder): neither verb nor path is at the call. */
  | "request-object"
  /** The file could not be parsed at all. */
  | "parse-error";

export interface UnparsedSite {
  file: string;
  line: number;
  callee: string;
  method: string;
  reason: UnparsedReason;
  /** The source text of the argument or call that could not be read, trimmed. */
  snippet: string;
  language: LanguageId;
}

/** One unique verb and path shape, with every call site that produces it. */
export interface RouteOperation {
  verb: HttpVerb;
  /** A representative named template (the first site's). */
  path: string;
  shape: string;
  sites: CallSite[];
}

export interface PackageIdentity {
  registry: "npm" | "pypi" | "packagist" | "rubygems" | "maven" | "go";
  name: string;
  /** Version declared in the manifest that was read, when there is one. */
  declaredVersion?: string;
  /** The manifest the identity was read from, relative to the scanned root. */
  manifest: string;
}

export interface RouteExtraction {
  schema: "lockstep.routes/v1";
  /** The source as the user wrote it: a path, npm:pkg, pypi:pkg or github:org/repo. */
  source: string;
  /** Display label for reports. */
  label: string;
  languages: LanguageId[];
  filesScanned: number;
  package?: PackageIdentity;
  /** ISO date of the last commit when the source is a git checkout. */
  lastCommit?: string;
  callSites: CallSite[];
  operations: RouteOperation[];
  unparsed: UnparsedSite[];
  /** Pass-through transport functions that were recognized and not counted as call sites. */
  wrappers: string[];
  /** Public SDK methods against the call sites found in them: a measure that does not depend on the reader. */
  coverage: MethodCoverage;
  confidence: ExtractionConfidence;
  /** Human-readable limits that applied to this run. */
  notes: string[];
}

export interface ExtractionConfidence {
  /** The lower of readRatio and methodRatio; the level is read from it. */
  ratio: number;
  level: Confidence;
  extracted: number;
  unparsed: number;
  /** extracted / (extracted + unparsed): how much of what looked like HTTP was read. */
  readRatio: number;
  /**
   * reached / publicMethods from coverage, or undefined when the source declares no public method
   * that makes a call. This is the check that catches a call style the reader does not know at all:
   * such an SDK has a perfect readRatio and a methodRatio near zero.
   */
  methodRatio?: number;
  /** One sentence on what decided the level. */
  basis: string;
}

/** A public method or function declared in SDK source. */
export interface MethodDecl {
  file: string;
  line: number;
  /** Class.method or the function name, in the same form as CallSite.method. */
  method: string;
  /** Names this method calls on its own object or module (this.x(), self.x(), $this->x(), x()). */
  selfCalls: string[];
  /** False when the body makes no call at all (a getter, a setter, a stub). */
  hasCall: boolean;
  language: LanguageId;
}

export interface MethodCoverage {
  /** Public methods whose body makes a call, minus transports, wrappers and toString-like methods. */
  publicMethods: number;
  /** Of those, methods holding a call site or an unparsed site, or calling one of their own that does. */
  reached: number;
  /** reached / publicMethods; 0 when there are none. */
  ratio: number;
  /** Public methods that reach no call site this reader could see, at most 200. */
  unreached: { file: string; line: number; method: string }[];
  /** Files that declare public methods and hold no call site or unparsed site. */
  silentFiles: string[];
}

/**
 * What each language reader hands to the shared acceptance rules in finalize.ts.
 * Readers do no filtering beyond "this is a call with arguments"; the rules that
 * decide what counts as an HTTP call site live in one place for every language.
 */
export interface Candidate {
  file: string;
  line: number;
  language: LanguageId;
  /** Name of the called function or method: get, postForm, executeGetRequest. */
  callee: string;
  /** Last name of the receiver expression, if any: client for this.client.get. */
  receiver?: string;
  /** Enclosing function, with class when known. */
  method: string;
  /** Verb read from a literal, a constant, or a method: property at the call. */
  verbLiteral?: string;
  /**
   * True when the verb literal was not written in capitals ("post" in Request.new(path, body, "post")).
   * A lowercase verb string is only trusted on a transport-named callee or receiver.
   */
  verbLoose?: boolean;
  /** True when every argument is the verb literal: method.equals("GET") compares, it does not call. */
  verbOnly?: boolean;
  /** Further path templates when the path argument is a conditional: one call site per branch. */
  altPaths?: string[];
  /** Path template with {holes} when an argument reduced to one. */
  rawPath?: string;
  /** True when the path argument is a bare parameter of the enclosing function. */
  pathFromParam?: boolean;
  /** Source text of the argument in the path position, for unparsed reports. */
  pathArgText?: string;
  query?: string[];
  body?: string[];
  /** Names whose bucket depends on the verb: body for writes, query for reads. */
  payload?: string[];
  paramsEvidence?: ParamEvidence;
  paramsOpen?: boolean;
  encoding?: "form" | "json" | "multipart";
  /**
   * True when an argument is a request handler: a function expression (`app.get("/x", (req, res) => ...)`),
   * or Rails and Sinatra routing (`post "/x", to: "c#a"`, `get "/x" do`). Such a call registers a
   * server route; it does not call one.
   */
  handlerArg?: boolean;
}

export interface FileExtraction {
  candidates: Candidate[];
  /** Public methods declared in the file, for coverage. */
  methods?: MethodDecl[];
  /** Whole-file failures. */
  errors: UnparsedSite[];
}
