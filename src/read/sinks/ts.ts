// Sink rows for TypeScript and JavaScript: the HTTP libraries an SDK sends through, and the SDK runtimes
// of known generators. Each row is a reviewed statement about one known function. A verb taken from a
// row's name map (`axios.get` sends GET) or a row's declared default (`getAPIList` sends GET unless its
// options say otherwise) is a reviewed name source, provenance constant; it is never a name guess, which
// applies word lists to any identifier. The call graph applies these rows to JavaScript as well.
//
// Forms not covered on purpose, because one row cannot read their verb without guessing: axios(url,
// config) and http.request(url, options) (the verb sits in a second argument a row keyed on the first
// cannot reach). Those calls stay unread until a row for the form is added.
import type { SinkRow } from "./types.js";

const VERB_NAMES = { get: "GET", post: "POST", put: "PUT", patch: "PATCH", delete: "DELETE", head: "HEAD" } as const;

export const TS_SINKS: readonly SinkRow[] = [
  // The global fetch, and node-fetch, cross-fetch or undici's fetch under the same name.
  {
    id: "ts/fetch",
    language: "ts",
    callee: "fetch",
    verb: { option: { arg: 1, key: "method", default: "GET" } },
    url: { arg: 0 },
    body: { option: { arg: 1, key: "body" } },
    provenance: "manual",
  },
  // A fetch implementation the caller injects and the SDK keeps (this.fetch = options.fetch ?? fetch,
  // this.fetchImpl, this._fetch): called with fetch's own (url, init) contract. Only where the package
  // defines no function of that name the call binds to (Customers.fetch(id) is the package's own method).
  {
    id: "ts/fetch.injected",
    language: "ts",
    receiver: "^(this|_?options|_?opts|_?config)$",
    method: "^#?_?fetch(Impl|Fn|Function|Api)?$",
    verb: { option: { arg: 1, key: "method", default: "GET" } },
    url: { arg: 0 },
    body: { option: { arg: 1, key: "body" } },
    provenance: "manual",
    fallback: true,
  },
  // axios(config) and axios.request(config): every field in the one config object.
  {
    id: "ts/axios.call",
    language: "ts",
    callee: "axios",
    requiresImport: "axios",
    verb: { option: { arg: 0, key: "method", default: "GET" } },
    url: { option: { arg: 0, key: "url" } },
    query: { option: { arg: 0, key: "params" } },
    body: { option: { arg: 0, key: "data" } },
    provenance: "manual",
  },
  {
    id: "ts/axios.request",
    language: "ts",
    receiver: "^(axios|AxiosInstance)$",
    method: "^request$",
    requiresImport: "axios",
    verb: { option: { arg: 0, key: "method", default: "GET" } },
    url: { option: { arg: 0, key: "url" } },
    query: { option: { arg: 0, key: "params" } },
    body: { option: { arg: 0, key: "data" } },
    provenance: "manual",
  },
  // axios.get(url, config), on the module or on an instance from axios.create().
  {
    id: "ts/axios.verb",
    language: "ts",
    receiver: "^(axios|AxiosInstance)$",
    method: "^(get|delete|head)$",
    requiresImport: "axios",
    verb: { name: VERB_NAMES },
    url: { arg: 0 },
    query: { option: { arg: 1, key: "params" } },
    provenance: "manual",
  },
  {
    id: "ts/axios.verb-body",
    language: "ts",
    receiver: "^(axios|AxiosInstance)$",
    method: "^(post|put|patch)$",
    requiresImport: "axios",
    verb: { name: VERB_NAMES },
    url: { arg: 0 },
    body: { arg: 1 },
    query: { option: { arg: 2, key: "params" } },
    provenance: "manual",
  },
  // got(url, options) and got.get(url, options).
  {
    id: "ts/got.call",
    language: "ts",
    callee: "got",
    requiresImport: "got",
    verb: { option: { arg: 1, key: "method", default: "GET" } },
    url: { arg: 0 },
    query: { option: { arg: 1, key: "searchParams" } },
    body: { option: { arg: 1, key: "json" } },
    provenance: "manual",
  },
  {
    id: "ts/got.verb",
    language: "ts",
    receiver: "^got$",
    method: "^(get|post|put|patch|delete|head)$",
    requiresImport: "got",
    verb: { name: VERB_NAMES },
    url: { arg: 0 },
    query: { option: { arg: 1, key: "searchParams" } },
    body: { option: { arg: 1, key: "json" } },
    provenance: "manual",
  },
  // ky(url, options) and ky.get(url, options).
  {
    id: "ts/ky.call",
    language: "ts",
    callee: "ky",
    requiresImport: "ky",
    verb: { option: { arg: 1, key: "method", default: "GET" } },
    url: { arg: 0 },
    query: { option: { arg: 1, key: "searchParams" } },
    body: { option: { arg: 1, key: "json" } },
    provenance: "manual",
  },
  {
    id: "ts/ky.verb",
    language: "ts",
    receiver: "^ky$",
    method: "^(get|post|put|patch|delete|head)$",
    requiresImport: "ky",
    verb: { name: VERB_NAMES },
    url: { arg: 0 },
    query: { option: { arg: 1, key: "searchParams" } },
    body: { option: { arg: 1, key: "json" } },
    provenance: "manual",
  },
  // node:http and node:https request(options) with the path and method in the options object.
  ...(["http", "https"] as const).flatMap((module): SinkRow[] => [
    {
      id: `ts/node-${module}.request`,
      language: "ts",
      receiver: `^(${module}|node:${module})$`,
      method: "^request$",
      requiresImport: module,
      verb: { option: { arg: 0, key: "method", default: "GET" } },
      url: { option: { arg: 0, key: "path" } },
      provenance: "manual",
    },
    {
      id: `ts/node-${module}.get`,
      language: "ts",
      receiver: `^(${module}|node:${module})$`,
      method: "^get$",
      requiresImport: module,
      verb: { const: "GET" },
      url: { option: { arg: 0, key: "path" } },
      provenance: "manual",
    },
    {
      id: `ts/node-${module}.request-fn`,
      language: "ts",
      callee: "request",
      requiresImport: module,
      verb: { option: { arg: 0, key: "method", default: "GET" } },
      url: { option: { arg: 0, key: "path" } },
      provenance: "manual",
    },
  ]),
  // superagent.get(url) and superagent(method, url).
  {
    id: "ts/superagent.verb",
    language: "ts",
    receiver: "^superagent$",
    method: "^(get|post|put|patch|delete|del|head)$",
    requiresImport: "superagent",
    verb: { name: { ...VERB_NAMES, del: "DELETE" } },
    url: { arg: 0 },
    provenance: "manual",
  },
  {
    id: "ts/superagent.call",
    language: "ts",
    callee: "superagent",
    requiresImport: "superagent",
    verb: { arg: 0 },
    url: { arg: 1 },
    provenance: "manual",
  },
  // undici's request(url, { method, query, body }).
  {
    id: "ts/undici.request",
    language: "ts",
    callee: "request",
    requiresImport: "undici",
    verb: { option: { arg: 1, key: "method", default: "GET" } },
    url: { arg: 0 },
    query: { option: { arg: 1, key: "query" } },
    body: { option: { arg: 1, key: "body" } },
    provenance: "manual",
  },
  {
    id: "ts/undici.request-member",
    language: "ts",
    receiver: "^undici$",
    method: "^request$",
    requiresImport: "undici",
    verb: { option: { arg: 1, key: "method", default: "GET" } },
    url: { arg: 0 },
    query: { option: { arg: 1, key: "query" } },
    body: { option: { arg: 1, key: "body" } },
    provenance: "manual",
  },
  // The `request` package (deprecated, still in openapi-generator's typescript-node output):
  // localVarRequest({ method: 'GET', uri: localVarPath, qs }, callback).
  {
    id: "ts/request.call",
    language: "ts",
    callee: "request",
    requiresImport: "request",
    verb: { option: { arg: 0, key: "method", default: "GET" } },
    url: { option: { arg: 0, key: "uri" } },
    query: { option: { arg: 0, key: "qs" } },
    body: { option: { arg: 0, key: "body" } },
    provenance: "manual",
  },
  // stripe-node's own transport, the method every resource ends in: RequestSender._request(method, host,
  // path, data, ...) (src/RequestSender.ts, "the main HTTP method that all resources eventually call").
  // Keyed by the receiver's class, which the call graph resolves through Stripe._requestSender's declared
  // type; below it the HTTP client is chosen at run time (getApiField('httpClient')), so no row reads further.
  // The published build is compiled JavaScript with no types, where this._stripe._requestSender is a field of a
  // constructor argument: there the receiver's own name, stripe-node's field _requestSender, keys the row (602
  // sites of stripe 23.1.0 on npm read as unresolved without it).
  {
    id: "ts/stripe-node.RequestSender._request",
    language: "ts",
    receiver: "^(RequestSender|_requestSender)$",
    method: "^_request$",
    verb: { arg: 0 },
    url: { arg: 2 },
    body: { arg: 3 },
    provenance: "manual",
  },
  // Speakeasy runtime: client._createRequest(context, { method: "POST", path, query, body, ... }, options)
  // in each generated src/funcs/*.ts. Below it the runtime hands a Request object through hooks to a
  // fetcher chosen at run time; the request is read here, where the generated code names it.
  {
    id: "ts/speakeasy.createRequest",
    language: "ts",
    receiver: ".",
    method: "^_createRequest$",
    generator: "speakeasy",
    verb: { option: { arg: 1, key: "method" } },
    url: { option: { arg: 1, key: "path" } },
    query: { option: { arg: 1, key: "query" } },
    body: { option: { arg: 1, key: "body" } },
    provenance: "manual",
  },
  // ... then client._do(req, { context, errorCodes }) sends that request: nothing more to read.
  {
    id: "ts/speakeasy.do",
    language: "ts",
    receiver: ".",
    method: "^_do$",
    generator: "speakeasy",
    verb: { arg: 0 },
    url: { arg: 0 },
    provenance: "manual",
    forwardsRead: true,
  },
  // Stainless runtime: this._client.get(path, { query }), this._client.post(path, { body }) in a resource,
  // client.post("/embeddings", opts) in a helper of lib/ handed the client (openai createEmbedding).
  {
    id: "ts/stainless.client",
    language: "ts",
    receiver: "^_?client$",
    method: "^(get|post|put|patch|delete)$",
    generator: "stainless",
    verb: { name: VERB_NAMES },
    url: { arg: 0 },
    query: { option: { arg: 1, key: "query" } },
    body: { option: { arg: 1, key: "body" } },
    provenance: "manual",
  },
  // this._client.getAPIList(path, Page, { method: 'post', body }): the verb is the option, GET by default.
  {
    id: "ts/stainless.getAPIList",
    language: "ts",
    receiver: "^_?client$",
    method: "^getAPIList$",
    generator: "stainless",
    verb: { option: { arg: 2, key: "method", default: "GET" } },
    url: { arg: 0 },
    query: { option: { arg: 2, key: "query" } },
    body: { option: { arg: 2, key: "body" } },
    provenance: "manual",
  },
  // this._client.requestAPIList(Page, { method, path }) and this._client.request({ method, path }).
  {
    id: "ts/stainless.requestAPIList",
    language: "ts",
    receiver: "^_client$",
    method: "^requestAPIList$",
    generator: "stainless",
    verb: { option: { arg: 1, key: "method" } },
    url: { option: { arg: 1, key: "path" } },
    query: { option: { arg: 1, key: "query" } },
    body: { option: { arg: 1, key: "body" } },
    provenance: "manual",
  },
  {
    id: "ts/stainless.request",
    language: "ts",
    receiver: "^_client$",
    method: "^request$",
    generator: "stainless",
    verb: { option: { arg: 0, key: "method" } },
    url: { option: { arg: 0, key: "path" } },
    query: { option: { arg: 0, key: "query" } },
    body: { option: { arg: 0, key: "body" } },
    provenance: "manual",
  },
];
