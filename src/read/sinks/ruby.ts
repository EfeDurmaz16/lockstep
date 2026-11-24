// Sink rows for Ruby: Net::HTTP (the verb classes, the class helpers and an instance's verb methods),
// Faraday, OAuth2, HTTParty, RestClient, Excon and HTTP.rb, the request builder of the openapi-generator and
// swagger-codegen Ruby runtime (ApiClient#call_api) and the Speakeasy runtime's request hooks. Each row is a
// reviewed statement about one known function; a verb named here is the library's API, never a guess from
// an identifier (design 3.3).
//
// How the Ruby frontend writes what these rows match (frontends/maps/ruby.ts): a library's constant path is
// one name ("Net::HTTP::Get"), so `Net::HTTP::Get.new(uri)` is the call "Net::HTTP::Get.new" and
// `Net::HTTP.get(uri)` the call "Net::HTTP.get"; a library `require` holds in every file of the package
// (each row's requiresImport); a symbol :get is the literal "get"; a keyword or `key => value` argument is a
// named argument. Rows that know a receiver only by its usual variable name (conn, http) are `fallback`:
// they apply only where no rule binds the call to a function of the package.
import type { GeneratorId } from "../inputs.js";
import type { SinkRow, ValueSource } from "./types.js";

const rows: SinkRow[] = [];

function row(entry: Omit<SinkRow, "language" | "provenance">): void {
  rows.push({ ...entry, language: "ruby", provenance: "manual" });
}

const VERBS = ["get", "post", "put", "patch", "delete", "head", "options"] as const;
/** The verb a library method's own name states, as a declared `name` source (Faraday conn.get sends GET). */
const BY_NAME: ValueSource = { name: Object.fromEntries(VERBS.map((verb) => [verb, verb.toUpperCase()])) };
const VERB_METHODS = VERBS.join("|");
/** Verbs whose second argument is the body (Net::HTTP, Faraday, RestClient): post, put, patch. */
const WITH_BODY = new Set<string>(["post", "put", "patch"]);

// ---- Net::HTTP (Ruby standard library, docs.ruby-lang.org Net::HTTP) ----
const NET_HTTP = "net/http";

// Net::HTTP::Get.new(uri) builds the request that http.request(req) sends: the builder carries the verb and
// the path, as Go's http.NewRequest does, and the send forwards it.
for (const verb of ["Get", "Post", "Put", "Patch", "Delete", "Head", "Options"]) {
  row({ id: `rb/net-http.${verb}.new`, callee: `Net::HTTP::${verb}.new`, requiresImport: NET_HTTP, verb: { const: verb.toUpperCase() }, url: { arg: 0 } });
}
// Class helpers: Net::HTTP.get(uri), get_response(uri), post(uri, data, header), post_form(uri, params).
row({ id: "rb/net-http.get", callee: "Net::HTTP.get", requiresImport: NET_HTTP, verb: { const: "GET" }, url: { arg: 0 } });
row({ id: "rb/net-http.get_response", callee: "Net::HTTP.get_response", requiresImport: NET_HTTP, verb: { const: "GET" }, url: { arg: 0 } });
row({ id: "rb/net-http.post", callee: "Net::HTTP.post", requiresImport: NET_HTTP, verb: { const: "POST" }, url: { arg: 0 }, body: { arg: 1 } });
row({ id: "rb/net-http.post_form", callee: "Net::HTTP.post_form", requiresImport: NET_HTTP, verb: { const: "POST" }, url: { arg: 0 }, body: { arg: 1 } });
// An instance (Net::HTTP.new(host, port), Net::HTTP.start(...) { |http| }): http.get(path), http.post(path, data),
// http.request_get(path), and http.request(req), which forwards a request a verb class row above read.
const NET_HTTP_INSTANCE = "^(http|https|net_http)$";
for (const verb of VERBS) {
  const entry: Omit<SinkRow, "language" | "provenance"> = { id: `rb/net-http.instance.${verb}`, receiver: NET_HTTP_INSTANCE, method: verb, requiresImport: NET_HTTP, verb: { const: verb.toUpperCase() }, url: { arg: 0 }, fallback: true };
  if (WITH_BODY.has(verb)) entry.body = { arg: 1 };
  row(entry);
  row({ id: `rb/net-http.instance.request_${verb}`, receiver: NET_HTTP_INSTANCE, method: `request_${verb}`, requiresImport: NET_HTTP, verb: { const: verb.toUpperCase() }, url: { arg: 0 }, fallback: true });
}
// verb and url are not read: a forwarding row adds no send of its own.
row({ id: "rb/net-http.instance.request", receiver: NET_HTTP_INSTANCE, method: "request", requiresImport: NET_HTTP, verb: { arg: 0 }, url: { arg: 0 }, forwardsRead: true, fallback: true });

// ---- Faraday (lostisland/faraday Faraday::Connection) ----
// conn.get(url, params, headers), conn.post(url, body, headers), conn.run_request(method, url, body, headers).
// The receiver is a connection by its usual names, or a field set from Faraday.new (the module "faraday").
const FARADAY = "faraday";
const FARADAY_CONNECTION = "^(faraday|conn|connection|faraday_connection|http_connection)$";
for (const verb of VERBS) {
  const entry: Omit<SinkRow, "language" | "provenance"> = { id: `rb/faraday.${verb}`, receiver: FARADAY_CONNECTION, method: verb, requiresImport: FARADAY, verb: BY_NAME, url: { arg: 0 }, fallback: true };
  if (WITH_BODY.has(verb)) entry.body = { arg: 1 };
  else entry.query = { arg: 1 };
  row(entry);
}
row({ id: "rb/faraday.send", receiver: FARADAY_CONNECTION, method: "send|public_send|__send__", requiresImport: FARADAY, verb: { arg: 0 }, url: { arg: 1 }, fallback: true });
row({ id: "rb/faraday.run_request", receiver: FARADAY_CONNECTION, method: "run_request", requiresImport: FARADAY, verb: { arg: 0 }, url: { arg: 1 }, body: { arg: 2 }, fallback: true });
// Faraday.get(url) and the other verbs on the module's default connection.
for (const verb of VERBS) row({ id: `rb/faraday.module.${verb}`, callee: `Faraday.${verb}`, requiresImport: FARADAY, verb: { const: verb.toUpperCase() }, url: { arg: 0 } });

// ---- OAuth2 (oauth2 gem on Faraday: OAuth2::Client#request, OAuth2::AccessToken) ----
// client.request(:post, "/x", body:); token.get(path, params:), token.post(path, body:). Known by the usual
// names of a client and a token only (fallback rows): the gem's objects are built with OAuth2::Client.new.
const OAUTH2 = "oauth2";
row({ id: "rb/oauth2.Client.request", receiver: "^(api_client|auth_client|oauth_client|oauth2_client)$", method: "request", requiresImport: OAUTH2, verb: { arg: 0 }, url: { arg: 1 }, body: { arg: "body" }, query: { arg: "params" }, fallback: true });
const OAUTH2_TOKEN = "^(access_token|oauth_token|token)!?$";
for (const verb of VERBS) {
  row({ id: `rb/oauth2.AccessToken.${verb}`, receiver: OAUTH2_TOKEN, method: verb, requiresImport: OAUTH2, verb: { const: verb.toUpperCase() }, url: { arg: 0 }, body: { arg: "body" }, query: { arg: "params" }, fallback: true });
}
row({ id: "rb/oauth2.AccessToken.request", receiver: OAUTH2_TOKEN, method: "request", requiresImport: OAUTH2, verb: { arg: 0 }, url: { arg: 1 }, body: { arg: "body" }, query: { arg: "params" }, fallback: true });

// ---- HTTParty (jnunemaker/httparty HTTParty::ClassMethods) ----
// HTTParty.get(url, options), and in a class that includes HTTParty, self.class.get(path, query:, body:).
const HTTPARTY = "httparty";
for (const verb of VERBS) {
  row({ id: `rb/httparty.module.${verb}`, callee: `HTTParty.${verb}`, requiresImport: HTTPARTY, verb: { const: verb.toUpperCase() }, url: { arg: 0 }, query: { arg: "query" }, body: { arg: "body" } });
}
row({ id: "rb/httparty.include", receiver: "^httparty\\.HTTParty$", method: VERB_METHODS, requiresImport: HTTPARTY, verb: BY_NAME, url: { arg: 0 }, query: { arg: "query" }, body: { arg: "body" } });
// HTTParty.send(verb, url, options) and self.class.send(verb, url) in an including class: Object#send with a
// verb symbol runs that verb method of HTTParty, so the verb is the first argument's value.
for (const method of ["send", "public_send", "__send__"]) {
  row({ id: `rb/httparty.module.${method}`, callee: `HTTParty.${method}`, requiresImport: HTTPARTY, verb: { arg: 0 }, url: { arg: 1 }, query: { option: { arg: 2, key: "query" } }, body: { option: { arg: 2, key: "body" } } });
}
row({ id: "rb/httparty.include.send", receiver: "^httparty\\.HTTParty$", method: "send|public_send|__send__", requiresImport: HTTPARTY, verb: { arg: 0 }, url: { arg: 1 }, query: { option: { arg: 2, key: "query" } }, body: { option: { arg: 2, key: "body" } } });

// ---- RestClient (rest-client/rest-client) ----
// RestClient.get(url, headers), RestClient.post(url, payload, headers), RestClient::Request.execute(method:, url:, payload:).
for (const gem of ["rest-client", "rest_client", "restclient"]) {
  for (const verb of VERBS) {
    const entry: Omit<SinkRow, "language" | "provenance"> = { id: `rb/${gem}.${verb}`, callee: `RestClient.${verb}`, requiresImport: gem, verb: { const: verb.toUpperCase() }, url: { arg: 0 } };
    if (WITH_BODY.has(verb)) entry.body = { arg: 1 };
    row(entry);
  }
  row({ id: `rb/${gem}.Request.execute`, callee: "RestClient::Request.execute", requiresImport: gem, verb: { arg: "method" }, url: { arg: "url" }, body: { arg: "payload" } });
}

// ---- Excon (excon/excon) ----
// Excon.get(url, options); a connection (Excon.new(base)) sends with request(method: :get, path: "/x") or get(path: "/x").
const EXCON = "excon";
for (const verb of VERBS) row({ id: `rb/excon.module.${verb}`, callee: `Excon.${verb}`, requiresImport: EXCON, verb: { const: verb.toUpperCase() }, url: { arg: 0 } });
const EXCON_CONNECTION = "^(excon|excon_connection)$";
row({ id: "rb/excon.request", receiver: EXCON_CONNECTION, method: "request", requiresImport: EXCON, verb: { arg: "method" }, url: { arg: "path" }, query: { arg: "query" }, body: { arg: "body" }, fallback: true });
for (const verb of VERBS) row({ id: `rb/excon.${verb}`, receiver: EXCON_CONNECTION, method: verb, requiresImport: EXCON, verb: { const: verb.toUpperCase() }, url: { arg: "path" }, query: { arg: "query" }, fallback: true });

// ---- HTTP.rb (httprb/http) ----
// HTTP.get(url, params:), HTTP.post(url, json:), HTTP.request(verb, url).
const HTTP_RB = "http";
for (const verb of VERBS) row({ id: `rb/http-rb.${verb}`, callee: `HTTP.${verb}`, requiresImport: HTTP_RB, verb: { const: verb.toUpperCase() }, url: { arg: 0 }, query: { arg: "params" }, body: { arg: "json" } });
row({ id: "rb/http-rb.request", callee: "HTTP.request", requiresImport: HTTP_RB, verb: { arg: 0 }, url: { arg: 1 } });

// ---- openapi-generator and swagger-codegen Ruby runtime ----
// @api_client.call_api(:GET, local_var_path, :query_params => query_params, :body => post_body, ...); since
// openapi-generator 5 the keys sit in one options hash: call_api(:GET, local_var_path, new_options).
for (const generator of ["openapi-generator", "swagger-codegen"] as const satisfies readonly GeneratorId[]) {
  row({ id: `rb/${generator}.call_api`, receiver: "^api_client$", method: "call_api", generator, verb: { arg: 0 }, url: { arg: 1 }, query: { arg: "query_params" }, body: { arg: "body" } });
}

// ---- Speakeasy Ruby runtime ----
// Each operation builds its request inside `connection.get(url) do |req| ... end` (a Faraday row above) and hands
// it to the SDK's hooks (hooks.before_request(hook_ctx:, request: req), after_success, after_error) and reads the
// credentials with security_source.call. None of these sends: bound here, they add no send and no unread site.
for (const method of ["before_request", "after_success", "after_error"]) {
  row({ id: `rb/speakeasy.hooks.${method}`, receiver: "^hooks$", method, generator: "speakeasy", verb: { arg: 0 }, url: { arg: 0 }, forwardsRead: true });
}
row({ id: "rb/speakeasy.security_source.call", receiver: "^security_source$", method: "call", generator: "speakeasy", verb: { arg: 0 }, url: { arg: 0 }, forwardsRead: true });

/** The Ruby sink rows, SDK runtimes before the libraries they wrap: the first row that binds wins. */
export const RUBY_SINKS: readonly SinkRow[] = [...rows.filter((entry) => entry.generator !== undefined), ...rows.filter((entry) => entry.generator === undefined)];
