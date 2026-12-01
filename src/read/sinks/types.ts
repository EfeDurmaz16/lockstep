// A sink row is a reviewed statement about one known function that sends a request ("axios.get
// sends GET to its first argument"). Rows are data in src/read/sinks/<language>.ts; the call graph
// binds a call to a row and the evaluator reads the verb, URL, query and body through it. Types only.
import type { LanguageId } from "../../lang.js";
import type { GeneratorId } from "../inputs.js";

/**
 * Library methods named after the verb they send (axios.get, Faraday conn.get, OkHttp builder .post(body)):
 * the method name to the verb. Rows that also read `options` add it.
 */
export const VERB_NAMES = { get: "GET", head: "HEAD", post: "POST", put: "PUT", patch: "PATCH", delete: "DELETE" } as const;

/** VERB_NAMES plus options: the verb methods of Faraday, Guzzle, Unirest and the PHP and Ruby clients. */
export const OPTIONS_VERB_NAMES = { ...VERB_NAMES, options: "OPTIONS" } as const;

/**
 * Every verb an HTTP method enum or a method-named builder may name (Spring HttpMethod.TRACE, .NET
 * HttpMethod.Connect and Query, Apache Request.Trace): OPTIONS_VERB_NAMES plus trace, connect and query.
 */
export const ENUM_VERB_NAMES = { ...OPTIONS_VERB_NAMES, trace: "TRACE", connect: "CONNECT", query: "QUERY" } as const;

export type ValueSource =
  /**
   * A positional index or keyword name. Where an argument may arrive either way (Python), `keyword` names the
   * keyword a positional source may also arrive as and `position` the position a keyword source may arrive at;
   * `default` is the value when the call gives neither (Stainless _get_api_list's method defaults to GET).
   */
  | { arg: number | string; keyword?: string; position?: number; default?: string }
  /** getAPIList(path, Page, { method: 'post' }) */
  | { option: { arg: number | string; key: string; default?: string } }
  /** the callee's own name: { get: "GET", post: "POST" } */
  | { name: Record<string, string> }
  | { const: string }
  /** new Request(verb, url) then client.send(request); `keyword` when the constructor argument may arrive by name */
  | { receiverCtor: number; keyword?: string }
  /**
   * The verb of a request object a library builds, when the constructor need not name it (Python's
   * urllib.request.Request): the `method` argument (position `arg` or `keyword`) when given; else the value
   * the function the code assigned to `override` returns (`req.get_method = lambda: "DELETE"`); else
   * `withData` when the `data` argument is given and not None, `withoutData` when it is not.
   */
  | { ctorVerb: { arg: number; keyword: string; override?: string; data?: { arg: number; keyword: string }; withData: string; withoutData: string } }
  /**
   * A request object a library builds step by step (OkHttp `new Request.Builder().url(u).method("GET", b)`,
   * java.net.http `HttpRequest.newBuilder().uri(u).GET()`) or whose class names the verb (Apache `new
   * HttpGet(url)`), read from argument `arg` (absent: the call's receiver). The evaluator records each
   * builder call on a library object as an entry named after the method (its first argument; `name$1` the
   * second), the constructor's arguments as $0, $1 and the class as $type. `keys`: the entries that hold the
   * value, the one set last wins. `calls`: builder methods that set the verb by their own name ({ get: "GET" }),
   * when called after the last `keys` entry. `types`: the verb by the class's last name ({ HttpGet: "GET" }).
   */
  | { built: { arg?: number; keys?: readonly string[]; calls?: Readonly<Record<string, string>>; types?: Readonly<Record<string, string>> } };

export interface SinkRow {
  /** "ts/axios.request", "go/net-http.NewRequest", "ts/stainless.client" */
  id: string;
  language: LanguageId;
  /**
   * Callee name, or receiver and method. `receiver` is a RegExp source tested against the receiver's last name or resolved class.
   * How src/read/eval/callgraph.ts reads them: `callee` is the exact name of a receiverless call (with `requiresImport`,
   * a name the file imports from that module, under any local name for a default or namespace import) or, when it holds
   * a dot, the exact dotted callee text; `method` is a RegExp source that must match the called method's whole name
   * (the call graph anchors it: "NewRequest" never binds NewRequestWithContext, "_get" never binds _get_page_items); the
   * receiver candidates are its last name, its declared or constructed class, and the module a receiver variable is
   * imported from. Rows of language "ts" also apply to "js".
   */
  callee?: string;
  receiver?: string;
  method?: string;
  /**
   * Import the file must have for the row to apply ("axios", "net/http"); an import of "node:http" or of a subpath
   * ("axios/index") matches too. Absent for SDK-runtime rows keyed by a generator.
   */
  requiresImport?: string;
  generator?: GeneratorId;
  verb: ValueSource;
  url: ValueSource;
  query?: ValueSource;
  body?: ValueSource;
  /** The only value; kept as a column so a later source of rows is visible. */
  provenance: "manual";
  /**
   * The call sends a request object another row of the same runtime already read (Speakeasy
   * `client._do(req)` after `client._createRequest(...)`): it is bound, so the runtime below it is not
   * followed, and it adds no send and no unread site of its own. Optional; absent means the row reads a request.
   */
  forwardsRead?: boolean;
  /**
   * The argument at this position, when it is true, sends the call to the identity provider's host instead of
   * the API's (Swagger Codegen 2 PHP `callApi($resourcePath, 'POST', ..., $oAuth = true)` builds
   * `https://<oauth base path>/oauth/token`). Such a call is bound like any other and adds no send: a token or
   * userinfo endpoint is the identity provider's, never an operation of the API. Optional; absent means the
   * row always reads the API's host.
   */
  authHostArg?: number;
  /**
   * The row applies only to a call no resolution rule binds to a function of the package: `this.fetch(url,
   * init)` reads as fetch when the class defines no fetch method of its own. Optional; absent means first.
   */
  fallback?: boolean;
}
