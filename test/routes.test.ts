import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { runRoutes } from "../src/routes/command.js";
import { extractLegacy, extractRoutes } from "../src/routes/extract.js";
import { extractJsFile } from "../src/routes/extract-js.js";
import { extractLexicalFile, type LexLanguage } from "../src/routes/extract-lexical.js";
import { finalizeCandidates } from "../src/routes/finalize.js";
import { cleanPath } from "../src/match/route.js";
import { verbFromName } from "../src/routes/normalize.js";
import type { RouteExtraction } from "../src/routes/types.js";

const FIXTURES = resolve("test/fixtures/fleet");

async function routesOf(dir: string): Promise<string[]> {
  return (await extractRoutes(join(FIXTURES, dir))).callSites.map((site) => `${site.verb} ${site.path}`);
}

function lex(language: LexLanguage, source: string): string[] {
  const { callSites } = finalizeCandidates(extractLexicalFile(`x.${language}`, source, language).candidates);
  return callSites.map((site) => `${site.verb} ${site.path}`);
}

function js(source: string, file = "x.js"): ReturnType<typeof finalizeCandidates> {
  return finalizeCandidates(extractJsFile(file, source, "js").candidates);
}

describe("routes: TypeScript and JavaScript", () => {
  let node: RouteExtraction;
  beforeAll(async () => {
    node = await extractRoutes(join(FIXTURES, "node"));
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

  it("does not count a pass-through transport wrapper as a call site", () => {
    expect(node.callSites.some((site) => site.file === "lib/client.ts")).toBe(false);
    // The old extractors still name the wrappers they recognized; the reader's routes view has no such list.
    expect(extractLegacy(join(FIXTURES, "node")).wrappers).toEqual(["Client.delete", "Client.get", "Client.postForm"]);
    expect(node.wrappers).toEqual([]);
  });

  it("reports a path it cannot read as unparsed instead of guessing", () => {
    expect(node.unparsed).toEqual([
      { file: "lib/form.ts", line: 27, callee: "client.get", method: "Form.raw", reason: "dynamic-path", snippet: "pathFromCaller()", language: "ts" },
    ]);
    expect(node.confidence).toMatchObject({ extracted: 8, unparsed: 1, level: "medium" });
  });

  it("reads query names through a spread of a typed parameter and body names from a literal", () => {
    const forms = node.callSites.find((site) => site.path === "/user/forms")!;
    expect(forms.query).toEqual(["offset", "limit", "orderby", "direction"]);
    expect(forms.paramsEvidence).toBe("type");
    const history = node.callSites.find((site) => site.path === "/user/history")!;
    expect(history).toMatchObject({ body: ["action", "date"], encoding: "form", paramsEvidence: "type" });
    expect(node.callSites.find((site) => site.method === "Form.createWebhook")!.body).toEqual(["webhookURL"]);
  });

  it("reads plain CommonJS: verb-first helper, fetch with a method option, prototype methods", async () => {
    const plain = await extractRoutes(join(FIXTURES, "js"));
    expect(plain.callSites.map((site) => `${site.verb} ${site.path} ${site.method}`)).toEqual([
      "GET /notes Notes.list",
      "PUT /notes/{id} Notes.update",
      "DELETE /notes/{id} Notes.remove",
      "POST /v2/notes/{id}/archive Notes.archive",
    ]);
    expect(plain.callSites[3]!.body).toEqual(["reason"]);
  });

  it("does not turn a Map lookup with a slash in its key into a route", async () => {
    expect(await routesOf("js")).not.toContain("GET /notes/all");
  });

  it("follows a conditional url variable and drops the glued query hole", () => {
    const result = js("class A { list(q) { const url = q ? `/api-keys?${q}` : '/api-keys'; return this.resend.get(url); } more(q) { return this.resend.get(`/templates${q}`); } }");
    expect(result.callSites.map((site) => site.path)).toEqual(["/api-keys", "/templates"]);
  });

  it("changes the route when one verb in the source changes (mutation)", () => {
    const source = readFileSync(join(FIXTURES, "node/lib/user.ts"), "utf8");
    const before = finalizeCandidates(extractJsFile("user.ts", source, "ts").candidates).callSites.map((site) => site.shape);
    const after = finalizeCandidates(extractJsFile("user.ts", source.replace('client.get("/user")', 'client.delete("/user")'), "ts").candidates).callSites.map((site) => site.shape);
    expect(before).toContain("GET /user");
    expect(after).toContain("DELETE /user");
    expect(after).not.toContain("GET /user");
  });

  it("reads one module format when a bundle ships as .mjs and .cjs", async () => {
    const dir = mkdtempSync(join(tmpdir(), "routes-bundle-"));
    try {
      writeFileSync(join(dir, "index.mjs"), "export class A { get(id) { return this.http.get(`/things/${id}`); } }");
      writeFileSync(join(dir, "index.cjs"), "class A { get(id) { return this.http.get(`/things/${id}`); } } module.exports = A;");
      expect((await extractRoutes(dir)).callSites.map((site) => site.file)).toEqual(["index.mjs"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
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
  it("reads interpolation, + concatenation with to_s, calls without parentheses and bare verbs on a connection", async () => {
    expect(await routesOf("ruby")).toEqual([
      "GET /user",
      "GET /user/forms",
      "GET /user/history",
      "GET /user/logout",
      "GET /form/{formID}",
      "GET /form/{formID}/questions",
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

  it("says where each verb came from: a literal or a verb-named callee, or the words of a longer name", () => {
    const result = js("class A { a() { return this.client.get('/a'); } b() { return this.request('POST', '/b'); } c() { return this.client.postForm('/c'); } d() { return this.client.executeGetRequest('/d'); } }");
    expect(result.callSites.map((site) => `${site.shape} ${site.verbFrom}`)).toEqual(["GET /a literal", "POST /b literal", "POST /c name", "GET /d name"]);
  });

  it("reads the verb of a call through the package's own pass-through wrapper, never from an overridable option", () => {
    const result = js([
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
    ].join("\n"));
    expect(result.callSites.map((site) => `${site.shape} ${site.verbFrom}`)).toEqual(["GET /user wrapper", "POST /user/history wrapper", "GET /files name", "GET /status literal"]);
  });

  it("reports a transport call with a real path and no readable verb", () => {
    const result = js("class A { a() { return this.request('/a', { method: 'GET' }); } b(m) { return this.request('/b', { method: m }); } }");
    expect(result.callSites.map((site) => site.shape)).toEqual(["GET /a"]);
    expect(result.unparsed.map((site) => site.reason)).toEqual(["verb-unknown"]);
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
