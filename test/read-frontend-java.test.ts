// The Java frontend (src/read/frontends/maps/java.ts) and the Java sink rows (src/read/sinks/java.ts):
// the lowering of each Java idiom into ProgramFacts, and the requests readSnippet reads through the
// one reader. Fixtures under test/fixtures/read/java are excerpts of public pinned SDKs, each headed
// with its repository, commit and license.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import type { ProgramFacts } from "../src/read/facts.js";
import type { SourceFile } from "../src/read/files.js";
import { lowerTree } from "../src/read/frontends/treesitter.js";
import { textBlockValue } from "../src/read/frontends/maps/java.js";
import { judgedRequests, type SdkModel } from "../src/read/model.js";
import { JAVA_SINKS } from "../src/read/sinks/java.js";
import { fixtureFiles, readSnippet, readSnippetModel, readSnippetRoutes } from "./helpers/read.js";

const FIXTURES = resolve("test/fixtures/read/java");

/** Lower Java files written into a temp folder; the facts must hold no lowering error. */
async function lower(files: Record<string, string>): Promise<ProgramFacts> {
  const dir = mkdtempSync(join(tmpdir(), "lockstep-java-"));
  try {
    const sources: SourceFile[] = Object.entries(files).map(([rel, text]) => {
      const path = join(dir, rel.replace(/\//g, "_"));
      writeFileSync(path, text);
      return { rel, path, language: "java", bytes: Buffer.byteLength(text), built: false, generatedHeader: false };
    });
    const lowered = await lowerTree("java", sources);
    expect(lowered.facts.errors).toEqual([]);
    return lowered.facts;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** An Expr without its source positions, so a test states the shape alone. */
function bare(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(bare);
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).filter(([key]) => key !== "at").map(([key, item]) => [key, bare(item)]));
  return value;
}

const lit = (v: string) => ({ k: "lit", v });
const param = (index: number, name: string) => ({ k: "param", index, name });
const fnNamed = (facts: ProgramFacts, name: string) => facts.fns.find((fn) => fn.name === name)!;
const assigns = (facts: ProgramFacts, name: string) => bare(fnNamed(facts, name).assigns.map(({ target, value, branch, arm, append, guard }) => ({ target, value, ...(branch !== undefined ? { branch } : {}), ...(arm !== undefined ? { arm } : {}), ...(append ? { append } : {}), ...(guard ? { guard } : {}) })));
const javaClass = (body: string[]) => ["package com.acme;", "", "class Api {", ...body.map((line) => `  ${line}`), "}", ""].join("\n");

const requests = (facts: Awaited<ReturnType<typeof readSnippet>>) => facts.map((fact) => `${fact.verb} ${fact.pathTemplate} ${fact.via[0]?.rule ?? "-"} ${fact.provenance.verb}/${fact.provenance.path}`);
const unreadOf = (model: SdkModel) => model.unread.map((site) => `${site.reason} ${site.callee}`);

describe("Java frontend: declarations", () => {
  it("records single, star and static imports and leaves the package declaration out", async () => {
    const facts = await lower({
      "Api.java": ["package com.acme.api;", "import okhttp3.Request;", "import java.util.*;", "import static java.lang.String.format;", "class Api {}", ""].join("\n"),
    });
    expect(facts.imports.map(({ local, from, imported }) => ({ local, from, imported }))).toEqual([
      { local: "Request", from: "okhttp3", imported: "Request" },
      { local: "*", from: "java.util", imported: "*" },
      { local: "format", from: "java.lang.String", imported: "format" },
    ]);
  });

  it("reads records, varargs, visibility, local and anonymous classes", async () => {
    const facts = await lower({
      "Api.java": [
        "public record Page(String cursor, int size) {}",
        "class Api {",
        "  private String secret(String... parts) { return parts[0]; }",
        "  public Object hook() {",
        "    return new Interceptor() {",
        "      public Response intercept(Chain chain) { return chain.proceed(chain.request()); }",
        "    };",
        "  }",
        "}",
        "",
      ].join("\n"),
    });
    expect(facts.classes.find((cls) => cls.name === "Page")).toMatchObject({ exported: true, fields: [{ name: "cursor", type: "String" }, { name: "size", type: "int" }] });
    expect(fnNamed(facts, "secret")).toMatchObject({ visibility: "private", params: [{ name: "parts", index: 0, variadic: true, type: "String" }] });
    const anonymous = facts.classes.find((cls) => cls.name === "Interceptor$5")!;
    expect(anonymous).toMatchObject({ bases: ["Interceptor"], exported: false });
    expect(fnNamed(facts, "intercept")).toMatchObject({ owner: "Interceptor$5", id: "Api.java#Api.hook.Interceptor$5.intercept" });
    expect(bare(fnNamed(facts, "hook").returns)).toEqual([{ k: "new", type: "Interceptor", args: [] }]);
  });

  it("keeps Retrofit and Feign annotations with lowered arguments, an array value and parameter names", async () => {
    const facts = await lower({
      "Api.java": [
        "interface Users {",
        '  @RequestLine("GET /users/{id}")',
        '  @Headers({"Accept: application/json", "X-Trace: on"})',
        '  User get(@Param("id") String id);',
        '  @GET("users/{id}/repos") Call<List<Repo>> repos(@Path("id") String id, @Query("page") int page);',
        "}",
        "",
      ].join("\n"),
    });
    expect(bare(fnNamed(facts, "get").annotations)).toEqual([
      { name: "RequestLine", args: [{ value: lit("GET /users/{id}") }] },
      { name: "Headers", args: [{ value: { k: "arr", items: [lit("Accept: application/json"), lit("X-Trace: on")] } }] },
      { name: "Param", args: [{ value: lit("id") }, { name: "param", value: lit("id") }] },
    ]);
    expect(bare(fnNamed(facts, "repos").annotations)).toEqual([
      { name: "GET", args: [{ value: lit("users/{id}/repos") }] },
      { name: "Path", args: [{ value: lit("id") }, { name: "param", value: lit("id") }] },
      { name: "Query", args: [{ value: lit("page") }, { name: "param", value: lit("page") }] },
    ]);
  });
});

describe("Java frontend: control flow", () => {
  it("numbers an if/else-if/else chain and guards each arm by its equals test", async () => {
    const facts = await lower({
      "Api.java": javaClass([
        "String pick(String method) {",
        "  String req;",
        '  if (method.equals("GET")) { req = "g"; }',
        '  else if ("POST".equalsIgnoreCase(method)) { req = "p"; }',
        '  else { req = "d"; }',
        "  return req;",
        "}",
      ]),
    });
    const m = param(0, "method");
    expect(assigns(facts, "pick")).toEqual([
      { target: "req", value: lit("g"), branch: 1, arm: 0, guard: [{ test: m, eq: ["GET"] }] },
      { target: "req", value: lit("p"), branch: 1, arm: 1, guard: [{ test: m, eq: ["GET"], negate: true }, { test: m, eq: ["POST"] }] },
      { target: "req", value: lit("d"), branch: 1, arm: 2, guard: [{ test: m, eq: ["GET"], negate: true }, { test: m, eq: ["POST"], negate: true }] },
    ]);
  });

  it("reads an old switch with fall-through labels, an arrow switch and a switch expression", async () => {
    const facts = await lower({
      "Api.java": javaClass([
        "String route(String kind) {",
        "  String p;",
        '  switch (kind) { case "a": case "b": p = "/ab"; break; default: p = "/z"; }',
        '  switch (kind) { case "c" -> p = "/c"; default -> { p = "/d"; } }',
        '  String q = switch (kind) { case "x" -> "/x"; default -> { yield "/y"; } };',
        "  return p + q;",
        "}",
      ]),
    });
    const k = param(0, "kind");
    expect(assigns(facts, "route")).toEqual([
      { target: "p", value: lit("/ab"), branch: 1, arm: 0, guard: [{ test: k, eq: ["a", "b"] }] },
      { target: "p", value: lit("/z"), branch: 1, arm: 1, guard: [{ test: k, eq: ["a", "b"], negate: true }] },
      { target: "p", value: lit("/c"), branch: 2, arm: 0, guard: [{ test: k, eq: ["c"] }] },
      { target: "p", value: lit("/d"), branch: 2, arm: 1, guard: [{ test: k, eq: ["c"], negate: true }] },
      { target: "q", value: { k: "cond", branches: [lit("/x"), lit("/y")] } },
    ]);
  });

  it("gives try the catch arms, loops a branch of their own, and a for-each append one loopJoin", async () => {
    const facts = await lower({
      "Api.java": javaClass([
        "String path(List<String> segs) {",
        '  String p = "/files";',
        '  for (String s : segs) { p += "/" + s; }',
        '  try (Response r = open()) { p = p + "/x"; } catch (IOException e) { p = "/err"; } finally { close(); }',
        '  while (more()) { p = "/w"; }',
        "  return p;",
        "}",
      ]),
    });
    expect(assigns(facts, "path")).toEqual([
      { target: "p", value: lit("/files") },
      { target: "p", value: { k: "loopJoin", seed: { k: "var", name: "p" }, each: { k: "var", name: "s" }, over: param(0, "segs"), sep: "/" } },
      { target: "r", value: { k: "call", callee: { k: "var", name: "open" }, args: [] } },
      { target: "p", value: { k: "concat", parts: [{ k: "var", name: "p" }, lit("/x")] } },
      { target: "p", value: lit("/err"), branch: 2, arm: 0 },
      { target: "p", value: lit("/w"), branch: 3, arm: 0 },
    ]);
    expect(fnNamed(facts, "path").calls.map((call) => (call.expr.k === "call" && call.expr.callee.k === "var" ? call.expr.callee.name : "?"))).toEqual(["open", "close", "more"]);
  });
});

describe("Java frontend: strings and values", () => {
  it("lowers String.format, MessageFormat.format, String.valueOf, a ternary, a char and a text block", async () => {
    const facts = await lower({
      "Api.java": javaClass([
        "String a(String id) { return String.format(Locale.ROOT, \"/a/%s\", id); }",
        'String b(String id) { return MessageFormat.format("/b/{0}", id); }',
        'String c(long id) { return "/c/" + String.valueOf(id) + \'/\'; }',
        'String d(boolean v2) { return v2 ? "/v2" : "/v1"; }',
        'String e() { return """',
        "      /text",
        "        block\\s",
        '      """; }',
      ]),
    });
    expect(bare(fnNamed(facts, "a").returns)).toEqual([{ k: "fmt", style: "printf", template: lit("/a/%s"), args: [{ value: param(0, "id") }] }]);
    expect(bare(fnNamed(facts, "b").returns)).toEqual([{ k: "fmt", style: "brace", template: lit("/b/{0}"), args: [{ value: param(0, "id") }] }]);
    expect(bare(fnNamed(facts, "c").returns)).toEqual([{ k: "concat", parts: [lit("/c/"), param(0, "id"), lit("/")] }]);
    expect(bare(fnNamed(facts, "d").returns)).toEqual([{ k: "cond", branches: [lit("/v2"), lit("/v1")], test: param(0, "v2") }]);
    expect(bare(fnNamed(facts, "e").returns)).toEqual([lit("/text\n  block \n")]);
    expect(textBlockValue('"""\n    a\n      b\n    """')).toBe("a\n  b\n");
  });

  it("reads a StringBuilder local as the string it builds", async () => {
    const facts = await lower({
      "Api.java": javaClass(["String url(String id) {", '  StringBuilder sb = new StringBuilder("/users");', '  sb.append("/").append(id);', "  return sb.toString();", "}"]),
    });
    expect(assigns(facts, "url")).toEqual([
      { target: "sb", value: lit("/users") },
      { target: "sb", value: lit("/"), append: true },
      { target: "sb", value: param(0, "id"), append: true },
    ]);
    expect(bare(fnNamed(facts, "url").returns)).toEqual([{ k: "var", name: "sb" }]);
  });

  it("reads a call statement on a fluent builder local as a reassignment of it", async () => {
    const facts = await lower({
      "Api.java": javaClass([
        "Object build(String url, String method) {",
        "  Request.Builder builder = new Request.Builder().url(url);",
        '  if ("GET".equalsIgnoreCase(method)) { builder.get(); } else { builder.method(method, null); }',
        "  return builder.build();",
        "}",
      ]),
    });
    const builder = { k: "var", name: "builder" };
    expect((assigns(facts, "build") as Array<{ value: unknown }>).map((entry) => entry.value)).toEqual([
      { k: "call", callee: { k: "field", obj: { k: "new", type: "Request.Builder", args: [] }, name: "url" }, args: [{ value: param(0, "url") }] },
      { k: "call", callee: { k: "field", obj: builder, name: "get" }, args: [] },
      { k: "call", callee: { k: "field", obj: builder, name: "method" }, args: [{ value: param(1, "method") }, { value: { k: "null" } }] },
    ]);
  });

  it("reads the verb constant of an imported HTTP method enum as the verb, and a package's own enum as a field", async () => {
    const facts = await lower({
      "Api.java": ["import org.springframework.http.HttpMethod;", "class Api {", "  Object a() { return HttpMethod.GET; }", "}", ""].join("\n"),
      "Own.java": ["class Own {", "  Object b() { return HttpMethod.POST; }", "  Object c() { return org.springframework.http.HttpMethod.PUT; }", "}", ""].join("\n"),
    });
    expect(bare(fnNamed(facts, "a").returns)).toEqual([lit("GET")]);
    expect(bare(fnNamed(facts, "b").returns)).toEqual([{ k: "field", obj: { k: "var", name: "HttpMethod" }, name: "POST" }]);
    expect(bare(fnNamed(facts, "c").returns)).toEqual([lit("PUT")]);
  });

  it("lowers lambdas as functions, method references as members, and chains with their receivers", async () => {
    const facts = await lower({
      "Api.java": javaClass([
        "Object f(Client client) {",
        '  Supplier<String> s = () -> "/l";',
        "  Function<String, Object> g = this::send;",
        '  return client.prepare().path("/x").execute();',
        "}",
      ]),
    });
    const lambda = facts.fns.find((fn) => fn.name.startsWith("<lambda"))!;
    expect(bare(lambda.returns)).toEqual([lit("/l")]);
    const f = fnNamed(facts, "f");
    expect(bare(f.assigns.map((entry) => entry.value))).toEqual([{ k: "lambda", fn: lambda.id }, { k: "field", obj: { k: "var", name: "self" }, name: "send" }]);
    const prepare = { k: "call", callee: { k: "field", obj: param(0, "client"), name: "prepare" }, args: [] };
    const path = { k: "call", callee: { k: "field", obj: prepare, name: "path" }, args: [{ value: lit("/x") }] };
    expect(bare(f.returns)).toEqual([{ k: "call", callee: { k: "field", obj: path, name: "execute" }, args: [] }]);
  });
});

describe("Java sinks: generated runtimes", () => {
  it("reads swagger-codegen apiClient.buildCall(localVarPath, verb, ...) (brevo-java)", async () => {
    const facts = await readSnippet("java", fixtureFiles(join(FIXTURES, "swagger-codegen-brevo")));
    expect(requests(facts).filter((line) => line.includes("java/"))).toEqual(["DELETE /senders/{senderId} java/swagger-codegen.buildCall literal/local"]);
  });

  it("reads openapi-generator localVarApiClient.buildCall(basePath, localVarPath, verb, ...) (ory client-java)", async () => {
    const facts = await readSnippet("java", fixtureFiles(join(FIXTURES, "openapi-generator-ory")));
    expect(requests(facts).filter((line) => line.includes("java/"))).toEqual(["POST /workspaces/{workspace}/tokens java/openapi-generator.buildCall literal/summary"]);
  });

  it("does not apply a runtime row when no generator is detected", async () => {
    const files = fixtureFiles(join(FIXTURES, "swagger-codegen-brevo"));
    delete files[".swagger-codegen/VERSION"];
    const model = await readSnippetModel("java", files);
    expect(judgedRequests(model)).toEqual([]);
  });

  it("lists every row as a manual Java row, runtimes first", () => {
    expect(JAVA_SINKS.every((row) => row.language === "java" && row.provenance === "manual")).toBe(true);
    const firstLibrary = JAVA_SINKS.findIndex((row) => row.generator === undefined);
    expect(JAVA_SINKS.slice(firstLibrary).every((row) => row.generator === undefined)).toBe(true);
  });
});

describe("Java sinks: libraries", () => {
  it("reads a coinbase core-java this.request(HttpMethod.GET, String.format(...)) through a getter of the request class", async () => {
    const model = await readSnippetModel("java", fixtureFiles(join(FIXTURES, "coinbase-prime")));
    expect(requests(judgedRequests(model))).toEqual(["GET /activities/{activityId} java/coinbase-core.CoinbaseServiceImpl.request literal/summary"]);
    // GetPortfolioActivityRequest is not in the excerpt: its getters are unknown, so the path is not read.
    expect(unreadOf(model)).toEqual(["dynamic-path self.request"]);
  });

  it("reads a getter of the request class in the caller's own package when another package has a class of that name", async () => {
    const service = (pkg: string) =>
      [
        `package com.coinbase.prime.${pkg};`,
        "import com.coinbase.core.common.HttpMethod;",
        "import com.coinbase.core.service.CoinbaseServiceImpl;",
        `public class ${pkg === "portfolios" ? "Portfolios" : "Transfers"}ServiceImpl extends CoinbaseServiceImpl {`,
        "  public Object counterparty(CounterpartyRequest request) {",
        '    return this.request(HttpMethod.GET, String.format("/portfolios/%s/counterparty", request.getPortfolioId()), request, null, null);',
        "  }",
        "}",
        "",
      ].join("\n");
    const request = (pkg: string) => [`package com.coinbase.prime.${pkg};`, "public class CounterpartyRequest {", "  private String portfolioId;", "  public String getPortfolioId() { return portfolioId; }", "}", ""].join("\n");
    const facts = await readSnippet("java", {
      "portfolios/PortfoliosServiceImpl.java": service("portfolios"),
      "portfolios/CounterpartyRequest.java": request("portfolios"),
      "transfers/TransfersServiceImpl.java": service("transfers"),
      "transfers/CounterpartyRequest.java": request("transfers"),
    });
    expect(facts.map((fact) => `${fact.verb} ${fact.pathTemplate} ${fact.impl}`).sort()).toEqual(["GET /portfolios/{portfolioId}/counterparty PortfoliosServiceImpl.counterparty", "GET /portfolios/{portfolioId}/counterparty TransfersServiceImpl.counterparty"]);
  });

  it("reads Spring RestTemplate exchange with HttpMethod and the verb helpers", async () => {
    const facts = await readSnippet("java", {
      "Users.java": [
        "import org.springframework.http.HttpMethod;",
        "import org.springframework.web.client.RestTemplate;",
        "public class Users {",
        "  private final RestTemplate restTemplate = new RestTemplate();",
        '  public User get(String id) { return restTemplate.exchange("/users/{id}", HttpMethod.GET, null, User.class, id).getBody(); }',
        '  public void drop(String id) { restTemplate.exchange("/users/{id}/sessions", HttpMethod.DELETE, null, Void.class, id); }',
        '  public User create(User user) { return restTemplate.postForObject("/users", user, User.class); }',
        '  public void remove(String id) { restTemplate.delete("/users/{id}", id); }',
        "}",
        "",
      ].join("\n"),
    });
    expect(requests(facts).sort()).toEqual([
      "DELETE /users/{id} java/spring.RestTemplate.delete constant/literal",
      // An imported HttpMethod.DELETE is DELETE, not the first constant of the enum.
      "DELETE /users/{id}/sessions java/spring.RestTemplate.exchange literal/literal",
      "GET /users/{id} java/spring.RestTemplate.exchange literal/literal",
      "POST /users java/spring.RestTemplate.postForObject constant/literal",
    ]);
  });

  it("reads Apache HttpClient fluent and HttpClient 5 request builders, and Unirest", async () => {
    const facts = await readSnippet("java", {
      "Fluent.java": [
        "import org.apache.http.client.fluent.Request;",
        "public class Fluent {",
        '  public String status() throws Exception { return Request.Get("/status").execute().returnContent().asString(); }',
        "}",
        "",
      ].join("\n"),
      "Five.java": [
        "import org.apache.hc.core5.http.io.support.ClassicRequestBuilder;",
        "public class Five {",
        '  public Object rename(String id) { return ClassicRequestBuilder.patch("/items/" + id).build(); }',
        "}",
        "",
      ].join("\n"),
      "Uni.java": ["import kong.unirest.Unirest;", "public class Uni {", '  public Object put(String id) { return Unirest.put("/things/" + id).asJson(); }', "}", ""].join("\n"),
    });
    expect(requests(facts).sort()).toEqual([
      "GET /status java/httpclient4.fluent.Request constant/literal",
      "PATCH /items/{id} java/httpclient5.ClassicRequestBuilder constant/literal",
      "PUT /things/{id} java/unirest constant/literal",
    ]);
  });

  it("reads no request from a call whose only verb is its name: an unread site, name-guess-only", async () => {
    const model = await readSnippetModel("java", {
      "Api.java": ["public class Api {", "  private Object inner;", '  public Object user() { return inner.get("/user"); }', "}", ""].join("\n"),
    });
    expect(judgedRequests(model)).toEqual([]);
    expect(model.unread.map((site) => site.reason)).toContain("name-guess-only");
  });

  it("does not bind a library row without the library's import", async () => {
    const facts = await readSnippet("java", {
      "Api.java": ["public class Api {", '  public Object user() { return Unirest.get("/user").asJson(); }', "}", ""].join("\n"),
    });
    expect(requests(facts)).toEqual([]);
  });
});

describe("Java sinks: request builders and request classes (ValueSource built)", () => {
  it("reads OkHttp Request.Builder with HttpUrl segments (Fern Java) and a verb set by .delete()", async () => {
    const facts = await readSnippet("java", {
      "Calls.java": [
        "import okhttp3.HttpUrl;",
        "import okhttp3.OkHttpClient;",
        "import okhttp3.Request;",
        "import okhttp3.Response;",
        "public class Calls {",
        "  private final OkHttpClient client = new OkHttpClient();",
        '  private final String base = "https://api.example.test";',
        "  public Response show(String callId) throws Exception {",
        '    HttpUrl url = HttpUrl.parse(base).newBuilder().addPathSegments("v1/calls").addPathSegment(callId).build();',
        '    Request.Builder builder = new Request.Builder().url(url).method("GET", null).addHeader("Accept", "application/json");',
        "    Request request = builder.build();",
        "    return client.newCall(request).execute();",
        "  }",
        '  public Response remove(String id) throws Exception { return client.newCall(new Request.Builder().url(base + "/v1/calls/" + id).delete().build()).execute(); }',
        "}",
        "",
      ].join("\n"),
    });
    expect(requests(facts).sort()).toEqual(["DELETE /v1/calls/{id} java/okhttp.newCall constant/literal", "GET /v1/calls/{callId} java/okhttp.newCall local/local"]);
  });

  it("reads Apache HttpClient new HttpGet(url) sent through client.execute, the verb chosen by the caller's literal (jotform-api-java)", async () => {
    const facts = await readSnippet("java", {
      "JotForm.java": [
        "import org.apache.http.client.methods.HttpDelete;",
        "import org.apache.http.client.methods.HttpGet;",
        "import org.apache.http.client.methods.HttpPost;",
        "import org.apache.http.client.methods.HttpUriRequest;",
        "import org.apache.http.impl.client.DefaultHttpClient;",
        "public class JotForm {",
        '  private static String baseUrl = "https://api.example.test/";',
        '  private static String version = "v1";',
        "  private Object executeHttpRequest(String path, Object params, String method) {",
        "    DefaultHttpClient client = new DefaultHttpClient();",
        "    HttpUriRequest req;",
        '    if (method.equals("GET")) { req = new HttpGet(JotForm.baseUrl + JotForm.version + path); }',
        '    else if (method.equals("POST")) { req = new HttpPost(JotForm.baseUrl + JotForm.version + path); }',
        '    else if (method.equals("DELETE")) { req = new HttpDelete(JotForm.baseUrl + JotForm.version + path); }',
        "    else { req = null; }",
        "    return client.execute(req);",
        "  }",
        '  private Object executeGetRequest(String path, Object params) { return executeHttpRequest(path, params, "GET"); }',
        '  private Object executeDeleteRequest(String path, Object params) { return executeHttpRequest(path, params, "DELETE"); }',
        '  public Object getUser() { return executeGetRequest("/user", null); }',
        '  public Object deleteForm(long formID) { return executeDeleteRequest("/form/" + String.valueOf(formID), null); }',
        "}",
        "",
      ].join("\n"),
    });
    expect(facts.map((fact) => `${fact.verb} ${fact.pathTemplate} ${fact.impl}`).sort()).toEqual(["DELETE /v1/form/{formID} JotForm.deleteForm", "GET /v1/user JotForm.getUser"]);
  });

  it("reads java.net.http HttpRequest.newBuilder().uri(URI.create(x)).GET() and newBuilder(uri).method(\"PATCH\", body)", async () => {
    const facts = await readSnippet("java", {
      "Api.java": [
        "import java.net.URI;",
        "import java.net.http.HttpClient;",
        "import java.net.http.HttpRequest;",
        "import java.net.http.HttpResponse;",
        "public class Api {",
        "  private final HttpClient http = HttpClient.newHttpClient();",
        "  public Object user(String id) throws Exception {",
        '    HttpRequest request = HttpRequest.newBuilder().uri(URI.create("https://api.example.test/users/" + id)).GET().build();',
        "    return http.send(request, HttpResponse.BodyHandlers.ofString());",
        "  }",
        '  public Object rename(String id) throws Exception { return http.send(HttpRequest.newBuilder(URI.create("https://api.example.test/users/" + id)).method("PATCH", null).build(), null); }',
        "}",
        "",
      ].join("\n"),
    });
    expect(requests(facts).sort()).toEqual(["GET /users/{id} java/java-net-http.send constant/local", "PATCH /users/{id} java/java-net-http.send literal/literal"]);
  });

  it("reads a Request.Builder local set by statements in verb-guarded arms (firecrawl-java-sdk HttpUtils.buildRequest)", async () => {
    const facts = await readSnippet("java", {
      "Http.java": [
        "import okhttp3.OkHttpClient;",
        "import okhttp3.Request;",
        "import okhttp3.RequestBody;",
        "public class Http {",
        "  private final OkHttpClient client = new OkHttpClient();",
        '  private final String apiUrl = "https://api.example.test";',
        "  private Request buildRequest(String path, RequestBody body, String method) {",
        "    Request.Builder builder = new Request.Builder().url(apiUrl + path);",
        '    builder.header("Accept", "application/json");',
        '    if ("GET".equalsIgnoreCase(method)) { builder.get(); }',
        '    else if ("DELETE".equalsIgnoreCase(method)) { builder.delete(body); }',
        "    else { builder.method(method, body); }",
        "    return builder.build();",
        "  }",
        "  private Object execute(Request request) throws Exception { return client.newCall(request).execute(); }",
        '  public Object status(String id) throws Exception { return execute(buildRequest("/v2/crawl/" + id, null, "GET")); }',
        '  public Object cancel(String id) throws Exception { return execute(buildRequest("/v2/crawl/" + id, null, "DELETE")); }',
        '  public Object start(RequestBody body) throws Exception { return execute(buildRequest("/v2/crawl", body, "POST")); }',
        "}",
        "",
      ].join("\n"),
    });
    expect(facts.map((fact) => `${fact.verb} ${fact.pathTemplate} ${fact.impl}`).sort()).toEqual(["DELETE /v2/crawl/{id} Http.cancel", "GET /v2/crawl/{id} Http.status", "POST /v2/crawl Http.start"]);
  });

  it("does not take a package's own Builder class for OkHttp's Request.Builder", async () => {
    const facts = await readSnippet("java", {
      "Calls.java": [
        "import okhttp3.OkHttpClient;",
        "import okhttp3.Request;",
        "public class Calls {",
        "  private final OkHttpClient client = new OkHttpClient();",
        '  public Object show() throws Exception { return client.newCall(new Request.Builder().url("https://api.example.test/v1/me").get().build()).execute(); }',
        "  public static class Builder { public Builder url(String u) { return this; } }",
        "}",
        "",
      ].join("\n"),
    });
    expect(requests(facts)).toEqual(["GET /v1/me java/okhttp.newCall constant/literal"]);
  });
});

describe("Java frontend: the routes test cases on the one reader", () => {
  // test/routes.test.ts "routes: Java" reads test/fixtures/fleet/java with the old extractor: nine routes,
  // eight of them through executeGetRequest(path) -> executeHttpRequest(path, params, "GET"), whose body
  // only returns `method + " " + baseUrl + path` and sends nothing. The one reader finds no send there:
  // OLD 9 routes (verbs from names and from a literal handed to a function that sends nothing), NEW none.
  it("OLD nine routes from test/fixtures/fleet/java; NEW no request: executeHttpRequest sends nothing", async () => {
    const files = fixtureFiles(resolve("test/fixtures/fleet/java"));
    const routes = await readSnippetRoutes("java", files);
    expect(routes.callSites).toEqual([]);
    expect(routes.package).toEqual({ registry: "maven", name: "io.formo:formo-java", declaredVersion: "3.0.1", manifest: "pom.xml" });
  });

  // test/routes-real-styles.test.ts "does not report the transport's own body or a verb comparison as unparsed":
  // GET /user through executeGetRequest("user") -> executeHttpRequest(path, params, "GET") -> new HttpGet(...)
  // under `if (method.equals("GET"))`. The guard is lowered (it selects the GET arm for the caller's literal),
  // but the request goes to run(req), a function the snippet neither defines nor imports: nothing is sent
  // that a row knows. With the HttpClient import and client.execute(req) the same shape reads (the jotform case).
  it("OLD GET /user through a verb-guarded new HttpGet; NEW the guard is lowered, run(req) is no known send", async () => {
    const files = {
      "x.java": [
        "public class Api {",
        '  public JSONObject getUser() { return executeGetRequest("user", null); }',
        '  private JSONObject executeGetRequest(String path, Map params) { return executeHttpRequest(path, params, "GET"); }',
        "  private JSONObject executeHttpRequest(String path, Map params, String method) {",
        '    if (method.equals("GET")) { HttpGet req = new HttpGet(this.baseUrl + this.version + path); return run(req); }',
        "    return null;",
        "  }",
        "}",
      ].join("\n"),
    };
    const facts = await lower(files);
    const run = fnNamed(facts, "executeHttpRequest").calls.find((call) => call.expr.k === "call" && call.expr.callee.k === "var" && call.expr.callee.name === "run")!;
    expect(bare(run.guard)).toEqual([{ test: param(2, "method"), eq: ["GET"] }]);
    expect(judgedRequests(await readSnippetModel("java", files))).toEqual([]);
  });
});

describe("Java frontend: size", () => {
  it("lowers deep nesting and a 5,000-line generated file without overflowing the stack", async () => {
    const depth = 3000;
    const nested = ["class Deep {", "  String f(int x) {", "    String p = \"\";", ...Array.from({ length: depth }, () => "    if (x > 0) {"), '      p = "/deep";', ...Array.from({ length: depth }, () => "    }"), "    return p + " + Array.from({ length: depth }, (_, i) => `"/${i}"`).join(" + ") + ";", "  }", "}", ""].join("\n");
    const methods = Array.from({ length: 1000 }, (_, i) => [`  public Call op${i}Call(String id) throws ApiException {`, `    String localVarPath = "/things${i}/{id}".replace("{id}", localVarApiClient.escapeString(id));`, `    return localVarApiClient.buildCall(null, localVarPath, "GET", null, null, null, null, null, null, null, null);`, "  }", ""].join("\n"));
    const generated = ["public class BigApi {", "  private ApiClient localVarApiClient;", ...methods, "}", ""].join("\n");
    expect(generated.split("\n").length).toBeGreaterThan(5000);
    const started = Date.now();
    const facts = await lower({ "Deep.java": nested, "BigApi.java": generated });
    expect(fnNamed(facts, "f").assigns.at(-1)!.value).toMatchObject({ k: "lit", v: "/deep" });
    expect(facts.fns.filter((fn) => fn.name.startsWith("op"))).toHaveLength(1000);
    const model = await readSnippetModel("java", { ".openapi-generator/VERSION": "7.7.0\n", "BigApi.java": generated });
    expect(judgedRequests(model)).toHaveLength(1000);
    expect(Date.now() - started).toBeLessThan(30_000);
  }, 60_000);
});

