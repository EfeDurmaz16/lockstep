// Sink rows for Java. Each row is a reviewed statement about one known function; a verb named here is
// the library's API, never a guess from an identifier (design 0.2). The Java map already reads the
// verb constants of an imported HTTP method enum (Spring HttpMethod.GET) as the literal "GET".
//
// Rows here need only what a single call says: the verb and the path are arguments of that call, or
// the verb is the called method's own name. Builder chains (OkHttp new Request.Builder().url(u).get(),
// java.net.http HttpRequest.newBuilder().uri(...).GET(), Spring WebClient .method(m).uri(u), Fern Java)
// and request objects whose verb is their class (Apache new HttpGet(url) sent through
// client.execute) need ValueSources the evaluator does not have yet; they are change requests of the
// Java stage, not rows.
import type { SinkRow } from "./types.js";

const rows: SinkRow[] = [];

function row(entry: Omit<SinkRow, "language" | "provenance">): void {
  rows.push({ ...entry, language: "java", provenance: "manual" });
}

/** Verbs by method name, for libraries whose static or instance method names the verb. */
function verbs(names: readonly string[]): Record<string, string> {
  return Object.fromEntries(names.map((name) => [name, name.toUpperCase()]));
}

// openapi-generator Java (okhttp-gson, 5.x and later):
//   localVarApiClient.buildCall(basePath, localVarPath, "GET", localVarQueryParams, localVarCollectionQueryParams,
//                               localVarPostBody, localVarHeaderParams, localVarCookieParams, localVarFormParams, ...)
// swagger-codegen Java (okhttp-gson, 2.x): apiClient.buildCall(localVarPath, "GET", localVarQueryParams,
//   localVarCollectionQueryParams, localVarPostBody, localVarHeaderParams, localVarFormParams, ...).
// Both runtimes apply to either generator (sinks/index.ts SAME_RUNTIME), so the receiver name tells the two
// argument orders apart. An openapi-generator 4.x SDK that calls localVarApiClient.buildCall without the base
// path reads no verb at position 2 (a list of query pairs): an unread site, never a wrong verb.
row({ id: "java/openapi-generator.buildCall", receiver: "^localVarApiClient$", method: "buildCall", generator: "openapi-generator", verb: { arg: 2 }, url: { arg: 1 }, body: { arg: 5 } });
row({ id: "java/swagger-codegen.buildCall", receiver: "^apiClient$", method: "buildCall", generator: "swagger-codegen", verb: { arg: 1 }, url: { arg: 0 }, body: { arg: 4 } });

// Spring RestTemplate (org.springframework.web.client.RestOperations): exchange(url, method, requestEntity,
// responseType, uriVariables...) and the verb helpers getForObject(url, responseType, uriVariables...),
// postForObject(url, request, responseType, ...), put(url, request, ...), delete(url, ...), patchForObject(url,
// request, responseType, ...), headForHeaders(url, ...), optionsForAllow(url, ...). The url is a URI template
// ("/users/{id}"). The receiver is a RestTemplate or RestOperations by type or by its usual names.
const REST_TEMPLATE = "org.springframework.web.client";
const REST_RECEIVER = "^(RestTemplate|RestOperations|restTemplate|restOperations)$";
row({ id: "java/spring.RestTemplate.exchange", receiver: REST_RECEIVER, method: "exchange", requiresImport: REST_TEMPLATE, verb: { arg: 1 }, url: { arg: 0 }, body: { arg: 2 } });
const REST_HELPERS: ReadonlyArray<{ method: string; verb: string; body?: number }> = [
  { method: "getForObject|getForEntity", verb: "GET" },
  { method: "postForObject|postForEntity|postForLocation", verb: "POST", body: 1 },
  { method: "put", verb: "PUT", body: 1 },
  { method: "patchForObject", verb: "PATCH", body: 1 },
  { method: "delete", verb: "DELETE" },
  { method: "headForHeaders", verb: "HEAD" },
  { method: "optionsForAllow", verb: "OPTIONS" },
];
for (const helper of REST_HELPERS) {
  const entry: Omit<SinkRow, "language" | "provenance"> = { id: `java/spring.RestTemplate.${helper.method.split("|")[0]}`, receiver: REST_RECEIVER, method: helper.method, requiresImport: REST_TEMPLATE, verb: { const: helper.verb }, url: { arg: 0 } };
  if (helper.body !== undefined) entry.body = { arg: helper.body };
  row(entry);
}

// Apache HttpClient fluent API: org.apache.http.client.fluent.Request.Get(uri) (4.x) and
// org.apache.hc.client5.http.fluent.Request.get(uri) (5.x); HttpClient 5 request builders
// ClassicRequestBuilder.get(uri) (org.apache.hc.core5.http.io.support) and SimpleRequestBuilder.get(uri)
// (org.apache.hc.client5.http.async.methods). The static method names the verb; the uri is the first argument.
const FLUENT4 = ["Get", "Post", "Put", "Patch", "Delete", "Head", "Options", "Trace"];
const LOWER = ["get", "post", "put", "patch", "delete", "head", "options", "trace"];
row({ id: "java/httpclient4.fluent.Request", receiver: "^Request$", method: FLUENT4.join("|"), requiresImport: "org.apache.http.client.fluent", verb: { name: verbs(FLUENT4) }, url: { arg: 0 } });
row({ id: "java/httpclient5.fluent.Request", receiver: "^Request$", method: LOWER.join("|"), requiresImport: "org.apache.hc.client5.http.fluent", verb: { name: verbs(LOWER) }, url: { arg: 0 } });
row({ id: "java/httpclient5.ClassicRequestBuilder", receiver: "^ClassicRequestBuilder$", method: LOWER.join("|"), requiresImport: "org.apache.hc.core5.http.io.support", verb: { name: verbs(LOWER) }, url: { arg: 0 } });
row({ id: "java/httpclient5.SimpleRequestBuilder", receiver: "^SimpleRequestBuilder$", method: LOWER.join("|"), requiresImport: "org.apache.hc.client5.http.async.methods", verb: { name: verbs(LOWER) }, url: { arg: 0 } });

// Unirest for Java: Unirest.get(url), Unirest.post(url), ... (kong.unirest 3.x, kong.unirest.core 4.x,
// com.mashape.unirest.http 1.x).
const UNIREST = ["get", "post", "put", "patch", "delete", "head", "options"];
for (const [id, pkg] of [["java/unirest", "kong.unirest"], ["java/unirest-core", "kong.unirest.core"], ["java/unirest-mashape", "com.mashape.unirest.http"]] as const) {
  row({ id, receiver: "^Unirest$", method: UNIREST.join("|"), requiresImport: pkg, verb: { name: verbs(UNIREST) }, url: { arg: 0 } });
}

// coinbase core-java (com.coinbase.core.service.CoinbaseServiceImpl, the base of coinbase prime-sdk-java's
// services): request(HttpMethod httpMethod, String path, Object options, List<Integer> expectedStatusCodes,
// TypeReference<T> responseClass), called as this.request(...) from a subclass. Checked against
// github.com/coinbase/core-java CoinbaseServiceImpl.java on 2026-11-25.
row({
  id: "java/coinbase-core.CoinbaseServiceImpl.request",
  receiver: "^com\\.coinbase\\.core\\.service\\.CoinbaseServiceImpl$",
  method: "request",
  requiresImport: "com.coinbase.core.service",
  verb: { arg: 0 },
  url: { arg: 1 },
  body: { arg: 2 },
});

// Request objects built step by step or named by their class (ValueSource `built`, sinks/types.ts).
const VERB_CALLS = { get: "GET", head: "HEAD", post: "POST", put: "PUT", patch: "PATCH", delete: "DELETE" } as const;

// OkHttp 3 and 4: client.newCall(request) with request = new Request.Builder().url(u).method("GET", body)
// or .get(), .post(body), .put(body), .patch(body), .delete(), .head() (okhttp3.Request.Builder). Fern Java
// builds its requests this way. The client is an OkHttpClient by type or by its usual names.
row({
  id: "java/okhttp.newCall",
  receiver: "^(OkHttpClient|client|httpClient|okHttpClient|okhttpClient|http)$",
  method: "newCall",
  requiresImport: "okhttp3",
  verb: { built: { arg: 0, keys: ["method"], calls: VERB_CALLS } },
  url: { built: { arg: 0, keys: ["url"] } },
});

// java.net.http (Java 11): client.send(request, handler) and client.sendAsync(request, handler) with
// request = HttpRequest.newBuilder(uri).GET() or .uri(uri).method("PATCH", body), .POST(b), .PUT(b), .DELETE().
row({
  id: "java/java-net-http.send",
  receiver: "^(HttpClient|client|httpClient|http)$",
  method: "send|sendAsync",
  requiresImport: "java.net.http",
  verb: { built: { arg: 0, keys: ["method"], calls: { GET: "GET", POST: "POST", PUT: "PUT", DELETE: "DELETE", HEAD: "HEAD" } } },
  url: { built: { arg: 0, keys: ["uri", "$0"] } },
});

// Apache HttpClient 4 (org.apache.http.client.methods) and 5 (org.apache.hc.client5.http.classic.methods):
// client.execute(new HttpGet(uri)): the class names the verb, the constructor's first argument is the uri.
const APACHE_TYPES = { HttpGet: "GET", HttpPost: "POST", HttpPut: "PUT", HttpPatch: "PATCH", HttpDelete: "DELETE", HttpHead: "HEAD", HttpOptions: "OPTIONS", HttpTrace: "TRACE" } as const;
for (const [id, pkg] of [["java/httpclient4.execute", "org.apache.http.client.methods"], ["java/httpclient5.execute", "org.apache.hc.client5.http.classic.methods"]] as const) {
  row({ id, receiver: "^(HttpClient|CloseableHttpClient|DefaultHttpClient|client|httpClient|httpclient|http)$", method: "execute", requiresImport: pkg, verb: { built: { arg: 0, types: APACHE_TYPES } }, url: { built: { arg: 0, keys: ["$0"] } } });
}

/** The Java sink rows, SDK runtimes before the libraries they wrap: the first row that binds wins. */
export const JAVA_SINKS: readonly SinkRow[] = [...rows.filter((entry) => entry.generator !== undefined), ...rows.filter((entry) => entry.generator === undefined)];
