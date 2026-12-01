import { join, resolve } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import type { LanguageId } from "../src/lang.js";
import { judgedRequests, type SdkModel } from "../src/read/model.js";
import { runRoutes } from "../src/routes/command.js";
import { extractRoutes } from "../src/routes/extract.js";
import { extractLexicalFile } from "../src/routes/extract-lexical.js";
import { finalizeCandidates } from "../src/routes/finalize.js";
import { cleanPath } from "../src/match/route.js";
import { verbFromName } from "../src/routes/normalize.js";
import type { RouteExtraction } from "../src/routes/types.js";
import { fixtureFiles, readSnippet, readSnippetModel, readSnippetRoutes, typedNodeClient } from "./helpers/read.js";

const FIXTURES = resolve("test/fixtures/fleet");

async function routesOf(dir: string): Promise<string[]> {
  return (await extractRoutes(join(FIXTURES, dir))).callSites.map((site) => `${site.verb} ${site.path}`);
}

function lex(language: Extract<LanguageId, "go" | "php" | "ruby" | "java">, source: string): string[] {
  const { callSites } = finalizeCandidates(extractLexicalFile(`x.${language}`, source, language).candidates);
  return callSites.map((site) => `${site.verb} ${site.path}`);
}

// TypeScript and JavaScript are read by the compiler frontend and the evaluator only (src/routes/extract-js.ts is
// gone). These cases read through readSnippet. A verb that is only the name of a method called on an object the
// reader cannot type (`this.inner.get(url)` with `inner: any`) is no request: the case expects an unread site
// with reason name-guess-only, and says OLD and NEW in its title.
const NODE = fixtureFiles(join(FIXTURES, "node"));
const TYPED_NODE: Record<string, string> = { ...NODE, "lib/client.ts": typedNodeClient() };
const PLAIN = fixtureFiles(join(FIXTURES, "js"));
const read = (files: Record<string, string>): Promise<SdkModel> => readSnippetModel(["ts", "js"], files);
const routes = (files: Record<string, string>): Promise<RouteExtraction> => readSnippetRoutes(["ts", "js"], files);
const facts = (model: SdkModel): string[] => judgedRequests(model).map((fact) => `${fact.verb} ${fact.pathTemplate} ${fact.impl}`);
const unread = (model: SdkModel): string[] => model.unread.map((site) => `${site.reason} ${site.pathPrefix ?? "-"} ${site.impl}`);

describe("routes: TypeScript and JavaScript", () => {
  let node: RouteExtraction;
  beforeAll(async () => {
    node = await routes(TYPED_NODE);
  });

  it("reads wrapper-transport calls with literal, template, helper and concatenated paths", () => {
    expect(node.callSites.map((site) => `${site.verb} ${site.path} ${site.method} ${site.file}:${site.line}`)).toEqual([
      "GET /form/{formId} Form.get lib/form.ts:9",
      "GET /form/{formId}/questions Form.getQuestions lib/form.ts:14",
      "POST /form/{formId}/webhooks Form.createWebhook lib/form.ts:18",
      "DELETE /form/{formId} Form.delete lib/form.ts:22",
      "GET /user User.get lib/user.ts:8",
      "GET /user/forms User.getForms lib/user.ts:12",
      "POST /user/history User.getHistory lib/user.ts:20",
      "GET /v1/user/logout User.logout lib/user.ts:24",
    ]);
  });

  it("OLD the same 8 routes from the fixture's `inner: any` transport; NEW 8 name-guess-only sites: get, post and delete on an untyped object only name a verb", async () => {
    const model = await read(NODE);
    expect(facts(model)).toEqual([]);
    expect(unread(model).sort()).toEqual([
      "name-guess-only /form Form.createWebhook",
      "name-guess-only /form Form.delete",
      "name-guess-only /form Form.get",
      "name-guess-only /form Form.getQuestions",
      "name-guess-only /user User.get",
      "name-guess-only /user/forms User.getForms",
      "name-guess-only /user/history User.getHistory",
      "name-guess-only /v1/user/logout User.logout",
    ]);
    // The paths are read; only the verbs are not.
    expect(model.unread.find((site) => site.impl === "Form.createWebhook")!.snippet).toContain("/form/{formId}/webhooks");
    // Eight per-endpoint methods pass their own route: a call style left unread, not a generic client, although the
    // five Client wrappers take a URL from their caller.
    expect(model.abstain?.code).toBe("call-style-unread");
  });

  it("does not count a pass-through transport wrapper as a call site", () => {
    expect(node.callSites.some((site) => site.method.startsWith("Client."))).toBe(false);
    expect(node.wrappers).toEqual([]);
  });

  it("reports a path it cannot read as unparsed instead of guessing", () => {
    expect(node.unparsed).toEqual([
      { file: "lib/client.ts", line: 8, callee: "this.inner.get", method: "Form.raw", reason: "dynamic-path", snippet: "this.inner.get({?})", language: "ts" },
    ]);
    expect(node.confidence).toMatchObject({ extracted: 8, unparsed: 1, level: "medium" });
  });

  it("OLD query names read through a spread of a typed parameter (offset, limit, orderby, direction) and body names from the typed options; NEW the lists are open: the frontend does not read the fields of a TypeScript interface", () => {
    const forms = node.callSites.find((site) => site.path === "/user/forms")!;
    expect(forms).toMatchObject({ query: [], paramsOpen: true });
    const history = node.callSites.find((site) => site.path === "/user/history")!;
    expect(history).toMatchObject({ body: [], paramsOpen: true });
    expect(node.callSites.find((site) => site.method === "Form.createWebhook")!.body).toEqual(["webhookURL"]);
  });

  it("reads plain CommonJS: verb-first helper, fetch with a method option, prototype methods", async () => {
    const plain = await routes(PLAIN);
    expect(plain.callSites.map((site) => `${site.verb} ${site.path} ${site.method}`)).toEqual([
      "GET /notes Notes.list",
      "PUT /notes/{id} Notes.update",
      "DELETE /notes/{id} Notes.remove",
      "POST /v2/notes/{id}/archive Notes.archive",
    ]);
    expect(plain.callSites[3]!.body).toEqual(["reason"]);
  });

  it("does not turn a Map lookup with a slash in its key into a route", async () => {
    const model = await read(PLAIN);
    expect(facts(model).some((row) => row.includes("/notes/all"))).toBe(false);
    expect(model.unread).toEqual([]);
  });

  it("OLD /api-keys and /templates read with GET; NEW one name-guess-only site for /api-keys, and /templates${q} is the caller's path glued to a prefix (a pass-through)", async () => {
    const model = await read({ "x.js": "class A { list(q) { const url = q ? `/api-keys?${q}` : '/api-keys'; return this.resend.get(url); } more(q) { return this.resend.get(`/templates${q}`); } }" });
    expect(facts(model)).toEqual([]);
    expect(unread(model)).toEqual(["name-guess-only /api-keys A.list"]);
  });

  it("changes the route when one verb in the source changes (mutation)", async () => {
    const shapes = async (files: Record<string, string>): Promise<string[]> => (await readSnippet(["ts", "js"], files)).map((fact) => fact.shape);
    const before = await shapes(TYPED_NODE);
    const after = await shapes({ ...TYPED_NODE, "lib/user.ts": TYPED_NODE["lib/user.ts"]!.replace('client.get("/user")', 'client.delete("/user")') });
    expect(before).toContain("GET /user");
    expect(after).toContain("DELETE /user");
    expect(after).not.toContain("GET /user");
  });

  it("reads one module format when a bundle ships as .mjs and .cjs", async () => {
    const model = await read({ "index.mjs": "export class A { get(id) { return this.http.get(`/things/${id}`); } }", "index.cjs": "class A { get(id) { return this.http.get(`/things/${id}`); } } module.exports = A;" });
    expect([...new Set(model.unread.map((site) => site.site.file))]).toEqual(["index.mjs"]);
  });
});

describe("routes: Python", () => {
  let python: RouteExtraction;
  beforeAll(async () => {
    python = await extractRoutes(join(FIXTURES, "python"));
  });

  it("reads fetch_url with a verb keyword, concatenation, % and .format paths, and a session verb method with an f-string", () => {
    expect(python.callSites.map((site) => `${site.verb} ${site.path} ${site.line}`)).toEqual([
      "GET /user 21",
      "GET /user/forms 25",
      "GET /user/history 29",
      "GET /user/logout 32",
      "GET /form/{formID} 35",
      "GET /form/{formID}/questions 38",
      "POST /form/{formID}/webhooks 42",
      "DELETE /form/{formID} 45",
    ]);
  });

  it("reads parameter names from a dict literal and from the helper that builds them", () => {
    expect(python.callSites.find((site) => site.path === "/user/history")).toMatchObject({ query: ["action", "date"], paramsEvidence: "literal" });
    expect(python.callSites.find((site) => site.path === "/user/forms")).toMatchObject({ query: ["offset", "limit", "orderby"], paramsEvidence: "helper" });
  });

  it("reports a path held in an unreadable variable as unparsed", () => {
    expect(python.unparsed.map((site) => `${site.file}:${site.line} ${site.reason}`)).toEqual(["formo.py:50 dynamic-path"]);
  });

  it("reads the package identity from setup.py", () => {
    expect(python.package).toEqual({ registry: "pypi", name: "formo", declaredVersion: "1.4", manifest: "setup.py" });
  });
});

describe("routes: Go", () => {
  it("reads a verb-literal transport, strconv concatenation, Sprintf through a local, and http.MethodX", async () => {
    expect(await routesOf("go")).toEqual([
      "GET /user",
      "GET /user/forms",
      "GET /user/history",
      "GET /user/logout",
      "GET /form/{formID}",
      "GET /form/{formID}/questions",
      "POST /form/{formID}/webhooks",
      "DELETE /form/{formID}",
      "GET /user/report/{reportID}",
    ]);
  });

  it("ignores a header lookup and reads map-literal parameter names", async () => {
    const go = await extractRoutes(join(FIXTURES, "go"));
    expect(go.callSites.some((site) => site.method.endsWith("headerValue"))).toBe(false);
    expect(go.callSites.find((site) => site.path === "/user/forms")!.query).toEqual(["offset", "limit"]);
    expect(go.package).toMatchObject({ registry: "go", name: "github.com/formo/formo-go" });
  });

  it("does not read a route out of a comment or a raw string", () => {
    expect(lex("go", 'package x\n// client.Get("/commented")\nfunc (c C) A() { c.http.Get("/real") }\n/* c.http.Get("/block") */')).toEqual(["GET /real"]);
  });
});

describe("routes: PHP", () => {
  it("reads {$var}, $var and dot concatenation paths, verb-named wrappers and a verb-first request call", async () => {
    expect(await routesOf("php")).toEqual([
      "GET /user",
      "GET /user/forms",
      "GET /user/history",
      "GET /user/logout",
      "GET /form/{formID}",
      "GET /form/{formID}/questions",
      "POST /form/{formID}/webhooks",
      "PUT /form/{formID}/title",
    ]);
  });

  it("reads array keys as parameter names and unwraps the json options key", async () => {
    const php = await extractRoutes(join(FIXTURES, "php"));
    expect(php.callSites.find((site) => site.path === "/user/forms")!.query).toEqual(["offset", "limit"]);
    expect(php.callSites.find((site) => site.path === "/form/{formID}/title")!.body).toEqual(["title"]);
    expect(php.callSites.some((site) => site.method === "Formo.option")).toBe(false);
  });
});

describe("routes: Ruby", () => {
  // OLD the old extractor alone: 9 routes, POST /form/{formID}/webhooks from the wrapper _executePostRequest. NEW the
  // tree-sitter frontend reads next to it (src/lang.ts ruby legacy: true) and adds GET /form/{formID}/webhooks,
  // which the fixture really sends: every wrapper ends in Net::HTTP.get_response.
  it("reads interpolation, + concatenation with to_s, calls without parentheses and bare verbs on a connection", async () => {
    expect(await routesOf("ruby")).toEqual([
      "GET /user",
      "GET /user/forms",
      "GET /user/history",
      "GET /user/logout",
      "GET /form/{formID}",
      "GET /form/{formID}/questions",
      "GET /form/{formID}/webhooks",
      "POST /form/{formID}/webhooks",
      "DELETE /form/{formID}",
      "PUT /form/{formID}/title",
    ]);
  });

  it("reads a symbol verb and Net::HTTP verb classes", () => {
    expect(lex("ruby", 'class A\n  def a(id)\n    @conn.run_request(:patch, "/things/#{id}", nil, nil)\n  end\n  def b\n    Net::HTTP::Delete.new("/things/1")\n  end\nend')).toEqual(["PATCH /things/{id}", "DELETE /things/1"]);
  });
});

describe("routes: Java", () => {
  it("reads + concatenation, String.format, String.valueOf and an HttpGet constructor", async () => {
    expect(await routesOf("java")).toEqual([
      "GET /user",
      "GET /user/forms",
      "GET /user/history",
      "GET /user/logout",
      "GET /form/{formID}",
      "GET /form/{formID}/questions",
      "POST /form/{formID}/webhooks",
      "DELETE /form/{formID}",
      "GET /status",
    ]);
  });

  it("does not report Map.put as a route or as unparsed, and reads put keys as parameter names", async () => {
    const java = await extractRoutes(join(FIXTURES, "java"));
    expect(java.unparsed).toEqual([]);
    expect(java.callSites.find((site) => site.path === "/user/forms")).toMatchObject({ query: ["offset", "limit"], paramsEvidence: "scope" });
    expect(java.package).toEqual({ registry: "maven", name: "io.formo:formo-java", declaredVersion: "3.0.1", manifest: "pom.xml" });
  });
});

describe("routes: shared rules", () => {
  it("reads a verb from a helper name only when it is unambiguous", () => {
    expect(verbFromName("executeGetRequest")).toBe("GET");
    expect(verbFromName("postForm")).toBe("POST");
    expect(verbFromName("getOrPost")).toBe("GET");
    expect(verbFromName("sendGetOrPost")).toBeUndefined();
    expect(verbFromName("request")).toBeUndefined();
  });

  it("normalizes full URLs, base-URL holes and query strings to a path", () => {
    expect(cleanPath("https://api.x.test/v1/notes?limit={n}&cursor=")).toEqual({ path: "/v1/notes", query: ["limit", "cursor"], kind: "absolute" });
    expect(cleanPath("{baseUrl}/notes/{id}")).toMatchObject({ path: "/notes/{id}" });
    expect(cleanPath("user/forms")).toMatchObject({ path: "/user/forms", kind: "relative" });
    expect(cleanPath("not a path")).toBeUndefined();
    expect(cleanPath("{a}{b}")).toBeUndefined();
  });

  it("OLD GET /a literal, POST /b literal, POST /c name, GET /d name; NEW a name-guess-only site and three unresolved transport calls: the receivers are untyped", async () => {
    const model = await read({ "x.js": "class A { a() { return this.client.get('/a'); } b() { return this.request('POST', '/b'); } c() { return this.client.postForm('/c'); } d() { return this.client.executeGetRequest('/d'); } }" });
    expect(facts(model)).toEqual([]);
    expect(unread(model)).toEqual(["name-guess-only /a A.a", "unresolved-callee /b A.b", "unresolved-callee /c A.c", "unresolved-callee /d A.d"]);
  });

  it("OLD GET /user wrapper, POST /user/history wrapper, GET /files name, GET /status literal; NEW the verb and path reach this.http.request and this.inner.post, which bind to nothing: unresolved-callee with the path", async () => {
    const model = await read({
      "x.js": [
        "class Api {",
        "  executeHttpRequest(path, method) { return this.http.request(path, method); }",
        "  executeGetRequest(path) { return this.executeHttpRequest(path, 'GET'); }",
        "  postForm(url, body) { return this.inner.post(url, body); }",
        "  getAPIList(path, opts) { return this.requestAPIList({ method: 'get', path, ...opts }); }",
        "  user() { return this.executeGetRequest('/user'); }",
        "  history() { return this.client.postForm('/user/history', {}); }",
        "  files() { return this._client.getAPIList('/files', {}); }",
        "  status() { return new HttpGet('/status'); }",
        "}",
      ].join("\n"),
    });
    expect(facts(model)).toEqual([]);
    expect(unread(model)).toEqual(["unresolved-callee /user Api.user", "unresolved-callee /user/history Api.history"]);
  });

  it("OLD GET /a and verb-unknown /b; NEW both unresolved-callee: A defines no request method to read", async () => {
    const model = await read({ "x.js": "class A { a() { return this.request('/a', { method: 'GET' }); } b(m) { return this.request('/b', { method: m }); } }" });
    expect(facts(model)).toEqual([]);
    expect(unread(model)).toEqual(["unresolved-callee /a A.a", "unresolved-callee /b A.b"]);
  });
});

describe("lockstep routes command", () => {
  it("exits 2 with a clear message when the source has no call sites", async () => {
    const result = await runRoutes({ source: join(FIXTURES, "docs"), json: false });
    expect(result.exitCode).toBe(2);
    expect(result.stderr).toContain("no HTTP call sites were found");
  });

  it("exits 2 on a source that does not exist and names the remote forms", async () => {
    const result = await runRoutes({ source: "no/such/dir", json: false });
    expect(result.exitCode).toBe(2);
    expect(result.stderr).toContain("npm:pkg, pypi:pkg or github:org/repo");
  });

  it("rejects a malformed remote source before any network call", async () => {
    const calls: string[] = [];
    const fetch = async (url: string): Promise<never> => {
      calls.push(url);
      throw new Error("no network in tests");
    };
    const result = await runRoutes({ source: "npm:../../etc/passwd", json: false, fetch: fetch as never });
    expect(result.exitCode).toBe(2);
    expect(calls).toEqual([]);
  });

  it("emits the documented JSON schema", async () => {
    const result = await runRoutes({ source: join(FIXTURES, "go"), json: true });
    const parsed = JSON.parse(result.stdout) as { schema: string; callSites: Record<string, unknown>[]; confidence: { level: string } };
    expect(result.exitCode).toBe(0);
    expect(parsed.schema).toBe("lockstep.routes/v1");
    expect(Object.keys(parsed.callSites[0]!).sort()).toEqual(["body", "callee", "confidence", "file", "language", "line", "method", "paramsEvidence", "paramsOpen", "path", "pathParams", "query", "shape", "verb", "verbFrom"]);
    expect(parsed.confidence.level).toBe("high");
  });
});

describe("routes view for a language the old extractors read next to its frontend", () => {
  // The view zeroed coverage and dropped the wrappers for Java, PHP and Ruby although extractLegacy still computes
  // them, so `routes` no longer printed "Transport wrappers recognized". Ruby now has the tree-sitter frontend next
  // to the old extractor: the client graph counts the public methods and the old extractor still names its wrappers.
  it("takes Ruby's public-method coverage from the client graph and keeps the old extractor's transport wrappers", async () => {
    const { readSdk } = await import("../src/read/index.js");
    const { toRouteExtraction } = await import("../src/read/legacy/routes-view.js");
    const view = toRouteExtraction((await readSdk(resolve("test/fixtures/fleet/ruby"))).model);
    // OLD 8 of 8 from the old extractor, whose lexer sees no call in getHistory (`_executeGetRequest "user/history"`
    // has no parentheses), so that method was not counted. NEW the nine API methods of formo.rb, every one reached
    // (deleteForm through its name-guessed unread site); initialize is the constructor and the three _execute*
    // wrappers start with "_", so none of them counts.
    expect(view.coverage).toMatchObject({ publicMethods: 9, reached: 9, ratio: 1 });
    expect(view.wrappers).toEqual(["Formo._executeGetRequest", "Formo._executePostRequest"]);
  });
});
