// Shared data shapes for `lockstep routes` and `lockstep fleet`.
//
// A call site is one place in SDK source where an HTTP request is built: a verb
// and a path template. Nothing here is executed or imported; every field is read
// from source text and carries the file and line it was read from.

export type HttpVerb = "GET" | "POST" | "PUT" | "PATCH" | "DELETE" | "HEAD";

export const HTTP_VERBS: readonly HttpVerb[] = ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD"];

export type RouteLanguage = "ts" | "js" | "python" | "go" | "php" | "ruby" | "java";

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
  language: RouteLanguage;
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
  language: RouteLanguage;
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
  languages: RouteLanguage[];
  filesScanned: number;
  package?: PackageIdentity;
  /** ISO date of the last commit when the source is a git checkout. */
  lastCommit?: string;
  callSites: CallSite[];
  operations: RouteOperation[];
  unparsed: UnparsedSite[];
  /** Pass-through transport functions that were recognized and not counted as call sites. */
  wrappers: string[];
  confidence: {
    /** extracted / (extracted + unparsed). 1 when nothing was left unread. */
    ratio: number;
    level: Confidence;
    extracted: number;
    unparsed: number;
  };
  /** Human-readable limits that applied to this run. */
  notes: string[];
}

/**
 * What each language reader hands to the shared acceptance rules in finalize.ts.
 * Readers do no filtering beyond "this is a call with arguments"; the rules that
 * decide what counts as an HTTP call site live in one place for every language.
 */
export interface Candidate {
  file: string;
  line: number;
  language: RouteLanguage;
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
  /** Whole-file failures. */
  errors: UnparsedSite[];
}
