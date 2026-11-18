// Sink rows for Go: net/http (NewRequest, NewRequestWithContext, the package helpers Get, Head, Post
// and PostForm, and the same helpers on an *http.Client), resty, ogen's http helper, and the request
// builders of generated SDK runtimes (Stainless and Castiron requestconfig.ExecuteNewRequest,
// go-swagger Submit, openapi-generator and swagger-codegen prepareRequest). Each row is a reviewed
// statement about one known function; a verb named here is the library's API, never a guess from an
// identifier (design 3.3). The Go frontend already reads http.MethodGet as "GET".
import type { GeneratorId } from "../inputs.js";
import type { SinkRow } from "./types.js";

const rows: SinkRow[] = [];

function row(entry: Omit<SinkRow, "language" | "provenance">): void {
  rows.push({ ...entry, language: "go", provenance: "manual" });
}

const NET_HTTP = "net/http";

row({ id: "go/net-http.NewRequest", receiver: "^http$", method: "NewRequest", requiresImport: NET_HTTP, verb: { arg: 0 }, url: { arg: 1 }, body: { arg: 2 } });
row({ id: "go/net-http.NewRequestWithContext", receiver: "^http$", method: "NewRequestWithContext", requiresImport: NET_HTTP, verb: { arg: 1 }, url: { arg: 2 }, body: { arg: 3 } });

/** The send helpers, on the package (http.Get) and on a client (http.DefaultClient.Get, a field of type http.Client). */
const HELPERS: ReadonlyArray<{ method: string; verb: string; body?: number }> = [
  { method: "Get", verb: "GET" },
  { method: "Head", verb: "HEAD" },
  { method: "Post", verb: "POST", body: 2 },
  { method: "PostForm", verb: "POST", body: 1 },
];
const CLIENT = "^(http\\.Client|DefaultClient|httpClient|HTTPClient|HttpClient|hc)$";
for (const helper of HELPERS) {
  for (const [scope, receiver] of [["", "^http$"], ["Client.", CLIENT]] as const) {
    const entry: Omit<SinkRow, "language" | "provenance"> = { id: `go/net-http.${scope}${helper.method}`, receiver, method: helper.method, requiresImport: NET_HTTP, verb: { const: helper.verb }, url: { arg: 0 } };
    if (helper.body !== undefined) entry.body = { arg: helper.body };
    row(entry);
  }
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

/** The Go sink rows, SDK runtimes before the libraries they wrap: the first row that binds wins. */
export const GO_SINKS: readonly SinkRow[] = [...rows.filter((entry) => entry.generator !== undefined), ...rows.filter((entry) => entry.generator === undefined)];
