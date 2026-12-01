// Data shapes for adapt v2: map a published SDK to spec operations by the HTTP route each
// method sends, then write an adapter that calls that method with zero hand edits.
//
// The SDK is read as source (src/routes) and never imported while mapping. The adapter it
// writes does import the SDK, at audit time, against the base URL audit gives it.

import type { AdaptMapping } from "../adapt.js";
import type { LanguageId } from "../lang.js";
import type { HttpVerb } from "../routes/types.js";

/**
 * The languages adapt maps and writes adapters for, keyed the way its flags, project files and adapters
 * spell them, to the LanguageId each one is. AdaptLanguage is a key of this table, not a second language
 * union (rubric row architecture/AR-08): "py" is LanguageId "python".
 */
export const ADAPT_LANGUAGES = { ts: "ts", py: "python" } as const satisfies Readonly<Record<string, LanguageId>>;
export type AdaptLanguage = keyof typeof ADAPT_LANGUAGES;
export type AdaptEcosystem = "npm" | "pypi" | "local";

/** A value read from the SDK method's own parameters: `options.automationId` is { param: 0, path: ["automationId"] }. */
export interface ParamRef {
  param: number;
  path: string[];
}

export interface MethodParam {
  name: string;
  optional: boolean;
  rest?: boolean;
  /** Python keyword-only, or a parameter that is only safe to pass by name. */
  keywordOnly?: boolean;
}

/**
 * One body key: `wire` on the wire, `from` the key the SDK reads from its argument. `inner` holds
 * the keys of a nested object or of each array element when the SDK renames those too
 * (attachments[].contentType becomes content_type). `opaque` marks a value the SDK passes through
 * code the reader could not follow (resend's renameFields(step.config, TABLE)): its inner keys are
 * sent as given, which may drop fields the SDK expects in its own spelling.
 */
export interface BodyField {
  wire: string;
  from: string;
  inner?: BodyField[];
  opaque?: string;
}

/**
 * Wire key to SDK key, nested: { reply_to: "replyTo", attachments: ["attachments", { content_type: "contentType" }] }.
 * Applied to every element when the value is an array.
 */
export interface Renames {
  [wire: string]: string | [string, Renames];
}

/** What the SDK sends as the request body, in terms of the method's parameters. */
export type BodySource =
  /** The parameter goes on the wire as it is. */
  | { kind: "param"; ref: ParamRef }
  /** An object literal (or a helper that returns one) built from parameter fields; `wire` is the key on the wire. */
  | { kind: "fields"; ref: ParamRef; fields: BodyField[]; rest: boolean }
  /** Each wire key comes from its own parameter: {"title": title, "body": body}. */
  | { kind: "params"; fields: { wire: string; param: number }[] }
  /** Passed through a function the reader could not see into. Keys are sent as given. */
  | { kind: "opaque"; ref: ParamRef };

export interface RouteBinding {
  /** One entry per path hole, in path order. undefined: the hole could not be traced to a parameter. */
  holes: (ParamRef | undefined)[];
  body?: BodySource;
  /** The parameter whose keys become the query string. */
  query?: ParamRef;
}

export interface SdkRoute {
  verb: HttpVerb;
  path: string;
  shape: string;
  file: string;
  line: number;
  binding: RouteBinding;
  /** Same-class methods followed to reach this call site: batch.send reaches POST /emails/batch through create. */
  via: string[];
}

export interface UnreadSite {
  file: string;
  line: number;
  reason: string;
  snippet: string;
}

export interface SdkMethod {
  /** Call path from the client the adapter constructs: emails.send, contacts.segments.add, list_notes. */
  path: string;
  /** Implementing class and method as the source names them: Emails.send. */
  impl: string;
  params: MethodParam[];
  /** Python classmethod or staticmethod called on the class itself (resend.Emails.send). */
  isStatic?: boolean;
  isAsync?: boolean;
  routes: SdkRoute[];
  /** Call sites inside the method whose route could not be read. */
  unread: UnreadSite[];
  /** The property is another property under a second name: Resend sets this.audiences = this.segments. */
  aliasOf?: string;
}

/** One argument the adapter passes to the SDK constructor. */
export type CtorArg =
  | { kind: "token" }
  | { kind: "baseUrl" }
  | { kind: "options"; keys: { token?: string; baseUrl?: string; headers?: string } }
  | { kind: "none" };

export type SdkEntry =
  /** Construct a client: new Resend(token, { baseUrl }) or Client(api_key, base_url). */
  | { kind: "class"; exportName: string; args: CtorArg[]; keywords?: { token?: string; baseUrl?: string } }
  /** Configure module globals and call resource classes: resend.api_key = token; resend.Emails.send(...). */
  | { kind: "module"; tokenAttr?: string; baseUrlAttr?: string };

export interface SdkSurface {
  language: AdaptLanguage;
  ecosystem: AdaptEcosystem;
  package: string;
  version?: string;
  /** Folder that was read. */
  root: string;
  /**
   * TypeScript: the module file the adapter imports (absolute; written relative to the adapter).
   * Python: the module name the adapter imports.
   */
  importPath: string;
  /** Python only: the folder that holds the importable package. */
  pythonPath?: string;
  /** npm and PyPI: the folder adapt installed into (.lockstep/sdks/<ecosystem>/<pkg>, or --sandbox). */
  installDir?: string;
  entry: SdkEntry;
  methods: SdkMethod[];
  extraction: { callSites: number; unparsed: number; ratio: number };
  notes: string[];
}

export type MappingEvidence = "route" | "name" | "none";

/** The call the adapter makes for one operation: method path plus how each SDK argument is filled. */
export interface CallPlan {
  target: string;
  isStatic?: boolean;
  isAsync?: boolean;
  args: ArgPlan[];
}

/** How one SDK argument is built from the operation's inputs. */
export type ArgPlan =
  /** The value of one spec path parameter. */
  | { kind: "pathParam"; name: string }
  /** The request body, keys renamed from wire to SDK spelling. */
  | { kind: "body"; renames: Renames }
  /** The query object. */
  | { kind: "query" }
  /** An object: some keys from path params, then body or query keys merged in. */
  | { kind: "object"; fromPath: Record<string, string>; merge?: "body" | "query"; renames?: Renames; at?: string }
  /** Not passed (trailing request options). */
  | { kind: "omit" }
  /** Python: pass as a keyword argument; the value plan is nested. */
  | { kind: "keyword"; name: string; value: ArgPlan | { kind: "bodyField"; field: string } | { kind: "queryField"; field: string } };

/**
 * One spec operation and the SDK method that serves it. Extends the v1 registry row so audit
 * and trust keep reading it: `target` and `confidence` mean what they meant before.
 */
export interface OperationMapping extends AdaptMapping {
  evidence: MappingEvidence;
  /** Why this confidence, in words a reviewer can check. */
  reasons: string[];
  /** file:line of the call site the route was read from. */
  sites?: string[];
  /** Other SDK methods that send the same route. */
  alternatives?: string[];
  /** Absent when the adapter cannot build the call; the adapter then throws for this operation. */
  call?: CallPlan;
  /**
   * Set on a missing operation when a method's name and verb fit but it sends another route
   * (createShipment sends POST /v1/shipment, the spec says /v1/shipments). The operation stays
   * uncovered; the adapter still calls the method, so audit observes the divergence on the wire.
   */
  drift?: { target: string; sends: string; site: string };
}

export interface SdkOnlyRoute {
  method: string;
  verb: HttpVerb;
  path: string;
  site: string;
}

export interface CoverageReport {
  package: string;
  language: AdaptLanguage;
  ecosystem: AdaptEcosystem;
  version?: string;
  total: number;
  /** Mapped by the route the SDK sends. */
  byRoute: number;
  /** Mapped by name only, because the method's route could not be read. Unverified. */
  byName: number;
  /** In the spec, no SDK method sends the route or carries a matching name, and the reader proved the absence. */
  missing: { operationId: string; method: string; path: string }[];
  /** In the spec, no route read for it, and the absence is not proven: not confirmed absent, never drift. */
  unproven: { operationId: string; method: string; path: string }[];
  /** Routes the SDK sends that the spec does not declare. */
  sdkOnly: SdkOnlyRoute[];
  high: number;
  medium: number;
  low: number;
  /** Operations whose adapter call could not be planned. */
  unplanned: string[];
  /**
   * How much of the package the reader could see, from its model of the same root: `sending` counts the
   * sites that look like requests (read, unread, or named by a literal and not read), `routed` the ones
   * read, `ratio` the graph share. The verdict is "read" when the reader judged the source; otherwise
   * "missing" would be a guess about code it did not see, so it is unreadable and adapt exits 2.
   */
  readable: { sending: number; routed: number; ratio: number; verdict: "read" | "unreadable" };
  /** The reader's judgment in its own words; `code` names why it is not judged. */
  judgment: { judged: boolean; basis: string; code?: string };
}

/**
 * What an emitted adapter promises about its own calls, written into the adapter module as data
 * (`export const capabilities` in TypeScript, a module-level `capabilities` dict in Python) so audit
 * can leave a difference outside them "not compared" instead of calling it drift.
 */
export interface AdapterCapabilities {
  /**
   * "first-page": the adapter calls each mapped list method once and returns that answer; it never asks
   * for a next page itself. "unknown": no list operation is mapped. "walks" is kept for an adapter that
   * follows next links; none does yet.
   */
  pager: "walks" | "first-page" | "unknown";
  /** "identity" only when the reader knows the SDK returns the wire body unchanged. Response shapes are not read yet. */
  responseMap: "identity" | "unknown";
  /** Every mapped operation with a request body is called through a planned call whose body keys all reach the SDK in its own spelling. */
  bodyComplete: boolean;
}

export interface AdaptRun {
  surface: SdkSurface;
  mappings: OperationMapping[];
  coverage: CoverageReport;
}
