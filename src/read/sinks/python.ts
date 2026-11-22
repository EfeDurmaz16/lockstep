// Sink rows for Python: the HTTP libraries (requests, httpx and httpx2, aiohttp, urllib3, urllib.request),
// the request builders of generated SDK runtimes (Stainless self._get and friends, Speakeasy
// _build_request, Fern httpx_client.request, openapi-generator param_serialize, AutoRest HttpRequest) and
// one hand-written runtime (stripe-python's _APIRequestor). Each row is a reviewed statement about one
// known function; a name source here is the library's own API, never a guess from an identifier (design
// 3.3). A method is matched as a whole name.
//
// Python passes most arguments either by position or by keyword. A row's `{ arg }` names the form
// these libraries are called with most and carries the other one (and a default) on the same source.
import type { SinkRow, ValueSource } from "./types.js";

type Field = "verb" | "url" | "query" | "body";

/** For a row and field: the keyword a positional source may also arrive as, the position a keyword source may arrive at, and the value when neither is given. */
interface ArgAlternate {
  keyword?: string;
  position?: number;
  default?: string;
}

const VERBS = ["get", "post", "put", "patch", "delete", "head", "options"] as const;

const rows: SinkRow[] = [];

/** The source with the other way its argument arrives folded in. Only argument and constructor sources take one. */
function withAlternate(source: ValueSource, alternate: ArgAlternate, where: string): ValueSource {
  if ("arg" in source) return { ...source, ...alternate };
  if ("receiverCtor" in source && alternate.keyword !== undefined && alternate.position === undefined && alternate.default === undefined) return { ...source, keyword: alternate.keyword };
  throw new Error(`python sink row ${where}: an alternate needs an argument source`);
}

/**
 * A method name as a whole-name pattern. The call graph tests `method` as a RegExp source, so an unanchored
 * "_get" also bound `self._get_page_items()` and `self.__get_proxied__()` (openai-python _base_client.py) and
 * "request" bound `request_with_retries`.
 */
function wholeName(method: string): string {
  return method.startsWith("^") && method.endsWith("$") ? method : `^(?:${method})$`;
}

function row(entry: Omit<SinkRow, "language" | "provenance">, alternate?: Partial<Record<Field, ArgAlternate>>): void {
  const folded: Omit<SinkRow, "language" | "provenance"> = { ...entry, ...(entry.method !== undefined ? { method: wholeName(entry.method) } : {}) };
  for (const field of ["verb", "url", "query", "body"] as const) {
    const extra = alternate?.[field];
    const source = folded[field];
    if (extra && source) folded[field] = withAlternate(source, extra, `${entry.id}.${field}`);
  }
  rows.push({ ...folded, language: "python", provenance: "manual" });
}

interface Library {
  id: string;
  receiver: string;
  requiresImport: string;
  query?: ValueSource;
  body?: ValueSource;
  /** Methods that take (method, url) first. */
  general: readonly string[];
  /** Verb methods that take url first; default all of VERBS. */
  verbs?: readonly string[];
}

/** One row per general method (verb and url by position) and one per verb method (url first). */
function library(spec: Library): void {
  const extra = (entry: Omit<SinkRow, "language" | "provenance">): Omit<SinkRow, "language" | "provenance"> => {
    if (spec.query) entry.query = spec.query;
    if (spec.body) entry.body = spec.body;
    return entry;
  };
  for (const method of spec.general) {
    row(extra({ id: `${spec.id}.${method}`, receiver: spec.receiver, method, requiresImport: spec.requiresImport, verb: { arg: 0 }, url: { arg: 1 } }), {
      verb: { keyword: "method" },
      url: { keyword: "url" },
    });
  }
  for (const verb of spec.verbs ?? VERBS) {
    row(extra({ id: `${spec.id}.${verb}`, receiver: spec.receiver, method: verb, requiresImport: spec.requiresImport, verb: { const: verb.toUpperCase() }, url: { arg: 0 } }), {
      url: { keyword: "url" },
    });
  }
}

library({ id: "py/requests", receiver: "^requests$", requiresImport: "requests", query: { arg: "params" }, body: { arg: "json" }, general: ["request"] });
library({ id: "py/requests.Session", receiver: "^(requests\\.)?Session$|(^|_)(session|sess)$", requiresImport: "requests", query: { arg: "params" }, body: { arg: "json" }, general: ["request"] });
// HTTPX2 (pydantic) keeps the httpx API under its own module name; Stainless and Castiron SDKs moved to it.
for (const module of ["httpx", "httpx2"]) {
  library({ id: `py/${module}`, receiver: `^${module}$`, requiresImport: module, query: { arg: "params" }, body: { arg: "json" }, general: ["request", "stream"] });
  library({
    id: `py/${module}.Client`,
    receiver: `^(${module}\\.)?(Async)?Client$|^_?(async_|sync_)?(http_)?client$`,
    requiresImport: module,
    query: { arg: "params" },
    body: { arg: "json" },
    general: ["request", "stream", "build_request"],
  });
}
library({ id: "py/aiohttp.ClientSession", receiver: "^(aiohttp\\.)?ClientSession$|(^|_)session$", requiresImport: "aiohttp", query: { arg: "params" }, body: { arg: "json" }, general: ["request"] });
library({
  id: "py/urllib3",
  receiver: "^urllib3$|^(urllib3\\.)?PoolManager$|(^|_)(http|pool|pool_manager|poolmanager|manager)$",
  requiresImport: "urllib3",
  body: { arg: "body" },
  general: ["request", "urlopen", "request_encode_url", "request_encode_body"],
  verbs: [],
});

// urllib.request.urlopen(Request(url, data, headers, origin_req_host, unverifiable, method)): the verb
// and url are the request object's constructor arguments. A bare url string gives no verb (it is GET
// without data and POST with it), so that call stays unread rather than guessed.
row({ id: "py/urllib.request.urlopen", receiver: "^(urllib\\.)?request$", method: "urlopen", requiresImport: "urllib.request", verb: { receiverCtor: 5 }, url: { receiverCtor: 0 } }, {
  verb: { keyword: "method" },
  url: { keyword: "url" },
});
row({ id: "py/urllib.request.urlopen-imported", callee: "urlopen", requiresImport: "urllib.request", verb: { receiverCtor: 5 }, url: { receiverCtor: 0 } }, {
  verb: { keyword: "method" },
  url: { keyword: "url" },
});

// Stainless: resources call self._get(path, ...), self._post(path, body=...), bound in
// SyncAPIResource.__init__ to the client's get and post; get_api_list defaults to GET.
for (const verb of ["get", "post", "put", "patch", "delete"] as const) {
  row({ id: `py/stainless.${verb}`, receiver: "^self$", method: `_${verb}`, generator: "stainless", verb: { const: verb.toUpperCase() }, url: { arg: 0 }, body: { arg: "body" } }, { url: { keyword: "path" } });
}
row({ id: "py/stainless.get_api_list", receiver: "^self$", method: "_get_api_list", generator: "stainless", verb: { arg: "method" }, url: { arg: 0 }, body: { arg: "body" } }, {
  verb: { default: "GET" },
  url: { keyword: "path" },
});

// Speakeasy: req = self._build_request(method="GET", path="/x", ...) then self.do_request(request=req).
for (const method of ["_build_request", "_build_request_async"]) {
  row({ id: `py/speakeasy.${method}`, receiver: "^self$", method, generator: "speakeasy", verb: { arg: "method" }, url: { arg: "path" } }, { verb: { position: 0 }, url: { position: 1 } });
}

// Fern: self._client_wrapper.httpx_client.request("v1/x", method="GET", params=..., json=...).
for (const method of ["request", "stream"]) {
  row({ id: `py/fern.httpx_client.${method}`, receiver: "(^|_)httpx_client$", method, generator: "fern", verb: { arg: "method" }, url: { arg: 0 }, query: { arg: "params" }, body: { arg: "json" } }, {
    url: { keyword: "path" },
  });
}

// openapi-generator 7: self.api_client.param_serialize(method="GET", resource_path="/x", ...).
row({ id: "py/openapi-generator.param_serialize", receiver: "(^|_)api_client$", method: "param_serialize", generator: "openapi-generator", verb: { arg: "method" }, url: { arg: "resource_path" }, query: { arg: "query_params" }, body: { arg: "body" } }, {
  verb: { position: 0 },
  url: { position: 1 },
});

// AutoRest: build_x_request() returns HttpRequest(method="GET", url=_url, params=..., json=...).
row({ id: "py/autorest.HttpRequest", callee: "HttpRequest", generator: "autorest", verb: { arg: "method" }, url: { arg: "url" }, query: { arg: "params" }, body: { arg: "json" } }, {
  verb: { position: 0 },
  url: { position: 1 },
});

// Stripe (hand-written, no generator marker): every request of stripe-python goes through
// _APIRequestor.request(method, url, params, options, *, base_address, usage) and its async, stream and
// raw forms, called as self._requestor.request(...) from StripeService._request (StripeClient services),
// StripeObject._request (list objects, resources), StripeClient.raw_request and the event classes. The
// receiver is the declared `_requestor: _APIRequestor` field; the call site imports stripe._api_requestor.
// What it does below (a client per request, retries, the base address picked by name) is the runtime's
// own business and is not followed: the path is the one the service handed it, relative to the base address.
for (const method of ["request", "request_async", "request_stream", "request_stream_async", "request_raw", "request_raw_async"]) {
  row({ id: `py/stripe._APIRequestor.${method}`, receiver: "^_APIRequestor$", method, requiresImport: "stripe._api_requestor", verb: { arg: 0 }, url: { arg: 1 } }, {
    verb: { keyword: "method" },
    url: { keyword: "url" },
  });
}

/** The Python sink rows, SDK runtimes before the libraries they wrap: the first row that binds wins. */
export const PYTHON_SINKS: readonly SinkRow[] = [...rows.filter((entry) => entry.generator !== undefined), ...rows.filter((entry) => entry.generator === undefined)];
