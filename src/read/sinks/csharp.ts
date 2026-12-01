// Sink rows for C#: System.Net.Http.HttpClient (SendAsync and Send of an HttpRequestMessage built with
// `new HttpRequestMessage(verb, url)` or an object initializer, the verb helpers GetAsync, PostAsync, PutAsync,
// PatchAsync, DeleteAsync and the Get*Async readers, the System.Net.Http.Json extensions GetFromJsonAsync,
// PostAsJsonAsync, PutAsJsonAsync, PatchAsJsonAsync and DeleteFromJsonAsync), RestSharp (a RestRequest built
// with its resource and Method, sent by Execute* or the verb extensions), and the runtimes of generated SDKs
// (openapi-generator's ApiClient Get<T>(path, options, configuration) and GetAsync<T> forms, swagger-codegen's
// RestSharp ApiClient CallApi(path, Method, ...)). Each row is a reviewed statement about one known
// function; a verb named here is the library's API, never a guess from an identifier (design 3.3). The C#
// frontend already reads HttpMethod.Get, `new HttpMethod("PATCH")` and RestSharp's Method.Get as "GET" and
// "PATCH", and `new Uri(s)` as s.
//
// Server-side routing attributes ([HttpGet], [Route] on ASP.NET controllers) are requests a server answers,
// not ones the SDK sends: no row reads them.
import type { GeneratorId } from "../inputs.js";
import type { SinkRow } from "./types.js";

const rows: SinkRow[] = [];

/** A row's method matches a whole name (the call graph anchors it): SendAsync never binds SendAsyncCore. */
function row(entry: Omit<SinkRow, "language" | "provenance">): void {
  rows.push({ ...entry, language: "csharp", provenance: "manual" });
}

/**
 * An HttpClient: its declared or constructed type, or a field or variable named for it (_http, _httpClient,
 * HttpClient). Never a bare `client`, which is the name of most SDKs' own client class. The rows are
 * fallbacks: a package method of the same name (an SDK's own GetAsync) wins.
 */
const HTTP_CLIENT = "^((System\\.Net\\.Http\\.)?HttpClient|HttpMessageInvoker|_?[hH]ttp|_?[hH]ttpClient|[hH]ttp[A-Z]\\w*Client)$";

// HttpClient.SendAsync(request, ...) and Send(request, ...): the request's constructor arguments
// (HttpRequestMessage(HttpMethod method, string|Uri requestUri)) or its initializer's Method and RequestUri.
// The request must be an HttpRequestMessage the code built (a library object, never a package class), so a
// client named `client` or `_client` that the call graph cannot type (an interface the SDK wraps HttpClient
// in, postmark-dotnet ISimpleHttpClient) is read too: the verb and URL come from the request, not the name.
const SEND_CLIENT = `${HTTP_CLIENT.slice(0, -2)}|_?client|_?[a-z]\\w*Client)$`;
for (const method of ["SendAsync", "Send"]) {
  row({ id: `csharp/HttpClient.${method}`, receiver: SEND_CLIENT, method, verb: { receiverCtor: 0, keyword: "Method" }, url: { receiverCtor: 1, keyword: "RequestUri" }, body: { receiverCtor: 2, keyword: "Content" }, fallback: true });
}

/** HttpClient's verb helpers (System.Net.Http.HttpClient): the URL first, then the content. */
const HELPERS: ReadonlyArray<{ method: string; verb: string; body?: number }> = [
  { method: "GetAsync", verb: "GET" },
  { method: "GetStringAsync", verb: "GET" },
  { method: "GetByteArrayAsync", verb: "GET" },
  { method: "GetStreamAsync", verb: "GET" },
  { method: "PostAsync", verb: "POST", body: 1 },
  { method: "PutAsync", verb: "PUT", body: 1 },
  { method: "PatchAsync", verb: "PATCH", body: 1 },
  { method: "DeleteAsync", verb: "DELETE" },
  // System.Net.Http.Json HttpClientJsonExtensions.
  { method: "GetFromJsonAsync", verb: "GET" },
  { method: "GetFromJsonAsAsyncEnumerable", verb: "GET" },
  { method: "PostAsJsonAsync", verb: "POST", body: 1 },
  { method: "PutAsJsonAsync", verb: "PUT", body: 1 },
  { method: "PatchAsJsonAsync", verb: "PATCH", body: 1 },
  { method: "DeleteFromJsonAsync", verb: "DELETE" },
];
for (const helper of HELPERS) {
  const entry: Omit<SinkRow, "language" | "provenance"> = { id: `csharp/HttpClient.${helper.method}`, receiver: HTTP_CLIENT, method: helper.method, verb: { const: helper.verb }, url: { arg: 0 }, fallback: true };
  if (helper.body !== undefined) entry.body = { arg: helper.body };
  row(entry);
}

// RestSharp: new RestRequest(resource, Method.Post) (or RestRequest(resource) with the Method set by name in an
// initializer) sent by client.Execute(request), ExecuteAsync, ExecuteTaskAsync and their generic forms.
// RestSharp.Portable, used by older generated SDKs, has the same RestRequest(resource, method) and Execute.
const REST_CLIENT = "^(I?RestClient|_?restClient|_?[rR]estClient)$";
for (const method of ["Execute", "ExecuteAsync", "ExecuteTaskAsync"]) {
  row({ id: `csharp/RestSharp.${method}`, receiver: REST_CLIENT, method, verb: { receiverCtor: 1, keyword: "Method" }, url: { receiverCtor: 0, keyword: "Resource" }, fallback: true });
}
// RestSharp 107+ extensions: client.GetAsync(request), ExecuteGetAsync(request) and the other verbs.
for (const verb of ["Get", "Post", "Put", "Patch", "Delete", "Head", "Options"]) {
  for (const method of [`${verb}Async`, `Execute${verb}Async`, `Execute${verb}`]) {
    row({ id: `csharp/RestSharp.${method}`, receiver: REST_CLIENT, method, verb: { const: verb.toUpperCase() }, url: { receiverCtor: 0, keyword: "Resource" }, fallback: true });
  }
}

// System.Net.WebRequest and HttpWebRequest: req = WebRequest.Create(url) (the frontend writes `new WebRequest(url)`),
// req.Method = "POST", then req.GetResponse() sends it (GetRequestStream only writes the body of that same request,
// so it is no send of its own). Method defaults to GET.
const WEB_REQUEST = "^(I?WebRequest|HttpWebRequest|_?req|_?request|_?[a-z]\\w*Request)$";
for (const method of ["GetResponse", "GetResponseAsync"]) {
  row({ id: `csharp/WebRequest.${method}`, receiver: WEB_REQUEST, method, verb: { ctorVerb: { arg: 1, keyword: "Method", withData: "GET", withoutData: "GET" } }, url: { receiverCtor: 0 }, fallback: true });
}

// openapi-generator's C# ApiClient (csharp, csharp-netcore): this.Client.Get<T>("/x/{id}", localVarRequestOptions,
// this.Configuration) on ISynchronousClient and this.AsynchronousClient.GetAsync<T>(path, options, configuration,
// cancellationToken) on IAsynchronousClient.
const OPENAPI_VERBS = ["Get", "Post", "Put", "Patch", "Delete", "Head", "Options"];
for (const generator of ["openapi-generator", "swagger-codegen"] as const satisfies readonly GeneratorId[]) {
  for (const verb of OPENAPI_VERBS) {
    row({ id: `csharp/${generator}.Client.${verb}`, receiver: "^(Client|ISynchronousClient)$", method: verb, generator, verb: { const: verb.toUpperCase() }, url: { arg: 0 } });
    row({ id: `csharp/${generator}.AsynchronousClient.${verb}Async`, receiver: "^(AsynchronousClient|IAsynchronousClient)$", method: `${verb}Async`, generator, verb: { const: verb.toUpperCase() }, url: { arg: 0 } });
  }
  // The older RestSharp template: this.Configuration.ApiClient.CallApi(localVarPath, Method.GET, ...) and CallApiAsync.
  for (const method of ["CallApi", "CallApiAsync"]) {
    row({ id: `csharp/${generator}.ApiClient.${method}`, receiver: "^(ApiClient)$", method, generator, verb: { arg: 1 }, url: { arg: 0 }, body: { arg: 3 } });
  }
}

/** The C# sink rows, SDK runtimes before the libraries they wrap: the first row that binds wins. */
export const CSHARP_SINKS: readonly SinkRow[] = [...rows.filter((entry) => entry.generator !== undefined), ...rows.filter((entry) => entry.generator === undefined)];
