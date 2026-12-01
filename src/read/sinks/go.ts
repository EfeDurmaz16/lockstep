// Sink rows for Go: net/http (NewRequest, NewRequestWithContext, the package helpers Get, Head, Post
// and PostForm, and the same helpers on an *http.Client), hashicorp/go-retryablehttp (the same API on
// its own package, gitlab client-go), resty, ogen's http helper, and the request
// builders of generated SDK runtimes (Stainless and Castiron requestconfig.ExecuteNewRequest,
// go-swagger Submit, openapi-generator and swagger-codegen prepareRequest). Each row is a reviewed
// statement about one known function; a verb named here is the library's API, never a guess from an
// identifier (design 3.3). The Go frontend already reads http.MethodGet as "GET".
import type { GeneratorId } from "../inputs.js";
import type { SinkRow } from "./types.js";

const rows: SinkRow[] = [];

/** A row's method matches a whole name (the call graph anchors it): NewRequest never binds NewRequestWithContext. */
function row(entry: Omit<SinkRow, "language" | "provenance">): void {
  rows.push({ ...entry, language: "go", provenance: "manual" });
}

const NET_HTTP = "net/http";
/** The net/http package itself, under any import name: a field or local named http is not the package. */
const PACKAGE = "^net/http$";

row({ id: "go/net-http.NewRequest", receiver: PACKAGE, method: "NewRequest", requiresImport: NET_HTTP, verb: { arg: 0 }, url: { arg: 1 }, body: { arg: 2 } });
row({ id: "go/net-http.NewRequestWithContext", receiver: PACKAGE, method: "NewRequestWithContext", requiresImport: NET_HTTP, verb: { arg: 1 }, url: { arg: 2 }, body: { arg: 3 } });

/** The send helpers, on the package (http.Get) and on a client (http.DefaultClient.Get, a field of type http.Client). */
const HELPERS: ReadonlyArray<{ method: string; verb: string; body?: number }> = [
  { method: "Get", verb: "GET" },
  { method: "Head", verb: "HEAD" },
  { method: "Post", verb: "POST", body: 2 },
  { method: "PostForm", verb: "POST", body: 1 },
];
/** A client by its usual names; `http` is the field of `http *http.Client` (the package itself matches PACKAGE first). */
const CLIENT = "^(http\\.Client|DefaultClient|httpClient|HTTPClient|HttpClient|hc|http)$";
for (const helper of HELPERS) {
  for (const [scope, receiver] of [["", PACKAGE], ["Client.", CLIENT]] as const) {
    const entry: Omit<SinkRow, "language" | "provenance"> = { id: `go/net-http.${scope}${helper.method}`, receiver, method: helper.method, requiresImport: NET_HTTP, verb: { const: helper.verb }, url: { arg: 0 } };
    if (helper.body !== undefined) entry.body = { arg: helper.body };
    row(entry);
  }
}

// hashicorp/go-retryablehttp mirrors net/http (pkg.go.dev, checked 2026-11-22): NewRequest(method, url,
// rawBody), NewRequestWithContext(ctx, method, url, rawBody), Get(url), Head(url), Post(url, bodyType, body),
// PostForm(url, data). Package-level only: its *Client is named Client, the name of most SDKs' own client.
const RETRYABLE = "github.com/hashicorp/go-retryablehttp";
const RETRYABLE_PACKAGE = "^github\\.com/hashicorp/go-retryablehttp$";
row({ id: "go/retryablehttp.NewRequest", receiver: RETRYABLE_PACKAGE, method: "NewRequest", requiresImport: RETRYABLE, verb: { arg: 0 }, url: { arg: 1 }, body: { arg: 2 } });
row({ id: "go/retryablehttp.NewRequestWithContext", receiver: RETRYABLE_PACKAGE, method: "NewRequestWithContext", requiresImport: RETRYABLE, verb: { arg: 1 }, url: { arg: 2 }, body: { arg: 3 } });
for (const helper of HELPERS) {
  const entry: Omit<SinkRow, "language" | "provenance"> = { id: `go/retryablehttp.${helper.method}`, receiver: RETRYABLE_PACKAGE, method: helper.method, requiresImport: RETRYABLE, verb: { const: helper.verb }, url: { arg: 0 } };
  if (helper.body !== undefined) entry.body = { arg: helper.body };
  row(entry);
}

// resty: client.R().SetBody(b).Post(url), or R().Execute(method, url). The receiver is the request
// builder: the last call of the chain or a variable holding a *resty.Request.
const RESTY_RECEIVER = "^(R|Set[A-Z]\\w*|req|request|r)$|^(resty\\.)?Request$";
for (const [version, path] of [["v2", "github.com/go-resty/resty/v2"], ["v3", "resty.dev/v3"]] as const) {
  for (const verb of ["Get", "Post", "Put", "Patch", "Delete", "Head", "Options"]) {
    row({ id: `go/resty-${version}.${verb}`, receiver: RESTY_RECEIVER, method: verb, requiresImport: path, verb: { const: verb.toUpperCase() }, url: { arg: 0 } });
  }
  row({ id: `go/resty-${version}.Execute`, receiver: RESTY_RECEIVER, method: "Execute", requiresImport: path, verb: { arg: 0 }, url: { arg: 1 } });
}

// ogen: ht.NewRequest(ctx, "GET", u) with ht the ogen http helper package.
row({ id: "go/ogen.NewRequest", receiver: "^ht$", method: "NewRequest", requiresImport: "github.com/ogen-go/ogen/http", verb: { arg: 1 }, url: { arg: 2 } });

// Stainless and Castiron: requestconfig.ExecuteNewRequest(ctx, http.MethodPost, path, params, &res, opts...).
for (const generator of ["stainless", "castiron"] as const satisfies readonly GeneratorId[]) {
  for (const method of ["ExecuteNewRequest", "NewRequestConfig"]) {
    row({ id: `go/${generator}.requestconfig.${method}`, receiver: "^requestconfig$", method, generator, verb: { arg: 1 }, url: { arg: 2 }, body: { arg: 3 } });
  }
}

// go-swagger: a.transport.Submit(&runtime.ClientOperation{Method: "POST", PathPattern: "/snapshots", ...}).
row({ id: "go/go-swagger.Submit", receiver: "(^|_)transport$|^Transport$", method: "Submit", generator: "go-swagger", verb: { option: { arg: 0, key: "Method" } }, url: { option: { arg: 0, key: "PathPattern" } } });

// openapi-generator and swagger-codegen: a.client.prepareRequest(ctx, localVarPath, localVarHTTPMethod, localVarPostBody, ...).
for (const generator of ["openapi-generator", "swagger-codegen"] as const satisfies readonly GeneratorId[]) {
  row({ id: `go/${generator}.prepareRequest`, receiver: "^client$", method: "prepareRequest", generator, verb: { arg: 2 }, url: { arg: 1 }, body: { arg: 3 } });
}

// coinbase/core-go, the HTTP layer of coinbase/prime-sdk-go and its siblings (github.com/coinbase/core-go
// http.go, read 2026-11-25): HttpGet, HttpPost, HttpPut, HttpDelete and HttpPatch(ctx, client, path, query,
// expectedHttpStatusCodes, request, response, headersFunc, parseError) each forward to call(...) with
// http.Method<Verb>; only POST, PUT and PATCH attach the request as the JSON body.
const COINBASE_CORE = "github.com/coinbase/core-go";
for (const verb of ["Get", "Post", "Put", "Delete", "Patch"]) {
  const entry: Omit<SinkRow, "language" | "provenance"> = { id: `go/coinbase-core.Http${verb}`, receiver: "^github\\.com/coinbase/core-go$", method: `Http${verb}`, requiresImport: COINBASE_CORE, verb: { const: verb.toUpperCase() }, url: { arg: 2 }, query: { arg: 3 } };
  if (verb === "Post" || verb === "Put" || verb === "Patch") entry.body = { arg: 5 };
  row(entry);
}

/** The Go sink rows, SDK runtimes before the libraries they wrap: the first row that binds wins. */
export const GO_SINKS: readonly SinkRow[] = [...rows.filter((entry) => entry.generator !== undefined), ...rows.filter((entry) => entry.generator === undefined)];
