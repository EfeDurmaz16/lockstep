// Call styles from real public SDKs that the first version of the readers got wrong.
// Each case is a few lines written in the style quoted by the adversarial review
// (file and line in the comment); no third-party source is vendored.
import { describe, expect, it } from "vitest";
import type { LanguageId } from "../src/lang.js";
import { judgedRequests, type SdkModel } from "../src/read/model.js";
import { extractLexicalFile } from "../src/routes/extract-lexical.js";
import { extractPythonFiles } from "../src/routes/extract-python.js";
import { finalizeCandidates } from "../src/routes/finalize.js";
import { cleanPath } from "../src/match/route.js";
import { extractLegacy, extractRoutes } from "../src/routes/extract.js";
import { runRoutes } from "../src/routes/command.js";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { readSnippetModel, readSnippetRoutes } from "./helpers/read.js";

const FIXTURES = resolve("test/fixtures/fleet");

function shapes(result: ReturnType<typeof finalizeCandidates>): string[] {
  return result.callSites.map((site) => `${site.verb} ${site.path} ${site.confidence}`);
}

// TypeScript and JavaScript cases read through readSnippet (the compiler frontend and the evaluator; the old
// extractor is gone). A verb that is only the name of a method called on an untyped object is no request: such a
// case expects an unread site with reason name-guess-only and says OLD and NEW in its title.
const read = (files: Record<string, string>): Promise<SdkModel> => readSnippetModel(["ts", "js"], files);
const facts = (model: SdkModel): string[] => judgedRequests(model).map((fact) => `${fact.verb} ${fact.pathTemplate} ${fact.impl}`);
const unread = (model: SdkModel): string[] => model.unread.map((site) => `${site.reason} ${site.pathPrefix ?? "-"} ${site.impl}`);
const filesOf = (model: SdkModel): string[] => [...new Set([...judgedRequests(model).map((fact) => fact.via[0]?.at.file ?? fact.site.file), ...model.unread.map((site) => site.site.file)])].sort();

function lex(language: Extract<LanguageId, "go" | "php" | "ruby" | "java">, source: string): ReturnType<typeof finalizeCandidates> {
  return finalizeCandidates(extractLexicalFile(`x.${language}`, source, language).candidates);
}

function py(source: string): ReturnType<typeof finalizeCandidates> {
  const dir = mkdtempSync(join(tmpdir(), "routes-py-"));
  try {
    writeFileSync(join(dir, "x.py"), source);
    const result = extractPythonFiles([{ path: join(dir, "x.py"), rel: "x.py" }]);
    if (!result) throw new Error("python3 is required for this test");
    return finalizeCandidates(result.candidates);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe("routes: lookups that look like verb calls are not routes", () => {
  it("does not read Python option-dict lookups on a receiver named request as routes (pypi:stripe _request_options.py)", () => {
    const result = py(
      [
        "def merge_options(requestor, request):",
        "    return {",
        '        "api_key": request.get("api_key") or requestor.api_key,',
        '        "stripe_version": request.get("stripe_version") or requestor.stripe_version,',
        '        "idempotency_key": request.get("idempotency_key"),',
        '        "headers": request.get("headers"),',
        "    }",
        "",
        "def _args(self, options):",
        '    return options.get("max_network_retries"), self.request_options.get("stripe_version")',
        "",
      ].join("\n"),
    );
    expect(shapes(result)).toEqual([]);
  });

  it("does not read a body dict lookup as a route (sendgrid-python validators.py)", () => {
    expect(shapes(py('def validate(self, request_body):\n    contents = request_body.get("content", list())\n    return contents\n'))).toEqual([]);
  });

  it("does not make a key lookup a pass-through wrapper whose callers send GET (openapi-generator configuration.py)", async () => {
    // Synthetic, in the shape openapi-generator Python configuration files use. OLD: self.api_key.get(identifier)
    // read as a GET wrapper on an "api" receiver, so auth_settings sent GET /clientId as a fact read one level
    // down. NEW: no wrapper; the verb of get_api_key_with_prefix('clientId') is only its name, so it is no request.
    const source = [
      "class Configuration:",
      "    def get_api_key_with_prefix(self, identifier, alias=None):",
      "        return self.api_key.get(identifier)",
      "",
      "    def auth_settings(self):",
      "        return {'clientId': {'in': 'header', 'value': self.get_api_key_with_prefix('clientId')}}",
      "",
    ].join("\n");
    const result = py(source);
    expect(result.wrappers).toEqual([]);
    expect(result.callSites.map((site) => `${site.verb} ${site.path} ${site.verbFrom}`)).toEqual(["GET /clientId name"]);
    const model = await readSnippetModel("python", { "configuration.py": source }, { legacy: "dual" });
    expect(facts(model)).toEqual([]);
  });

  it("matches receiver words whole: apiCache, request_options and req.session are not transports", async () => {
    const model = await read({
      "x.js": 'class A { a() { return this.apiCache.get("users/all"); } b() { return request_options.get("stripe_version"); } c(req) { return req.session.get("user"); } d() { return this.requestBody.get("items/0"); } }',
    });
    expect(facts(model)).toEqual([]);
    expect(model.unread).toEqual([]);
  });

  it("does not read a server route registration as a client call", async () => {
    const model = await read({ "x.js": 'app.get("/health", (req, res) => res.send("ok")); router.post("/hooks", handler); fastify.delete("/x/:id", async () => null);' });
    expect(facts(model)).toEqual([]);
    expect(model.unread).toEqual([]);
    expect(shapes(lex("ruby", 'app.routes.append do\n  post "/rails/action_mailbox/resend/inbound_emails",\n       to: "action_mailbox/ingresses/resend/inbound_emails#create",\n       as: :rails_resend_inbound_emails\nend\nget "/status" do\n  "ok"\nend\n'))).toEqual([]);
    expect(shapes(lex("go", 'func routes(r *chi.Mux) {\n\tr.Get("/health", func(w http.ResponseWriter, req *http.Request) {})\n}\n'))).toEqual([]);
  });

  it("OLD a callback-style call on this.client read as GET /users; NEW a name-guess-only site on the untyped client, and GET /users on a typed one, the callback ignored", async () => {
    expect(unread(await read({ "x.js": 'class A { list(cb) { return this.client.get("/users", function (err, body) { cb(err, body); }); } }' }))).toEqual(["name-guess-only /users A.list"]);
    expect(facts(await read({ "x.js": 'const axios = require("axios");\nclass A { list(cb) { return axios.get("/users", function (err, body) { cb(err, body); }); } }' }))).toEqual(["GET /users A.list"]);
  });

  it("OLD a one-segment relative path taken only next to a full path of the same transport; NEW never a request, and a path with a slash is a name-guess-only site on the untyped transport", async () => {
    expect((await read({ "x.js": 'class A { a() { return this.http.get("notes"); } }' })).unread).toEqual([]);
    expect(unread(await read({ "x.js": 'class A { a() { return this.http.get("notes"); } b(id) { return this.http.get(`/notes/${id}`); } }' }))).toEqual(["name-guess-only /notes A.b"]);
    expect(unread(await read({ "x.js": 'class A { a() { return this.http.get("notes/all"); } }' }))).toEqual(["name-guess-only /notes/all A.a"]);
  });
});

describe("routes: a path prefix the reader cannot see is not dropped", () => {
  it("does not shorten a path whose leading hole is a computed prefix (resend-php Draft.php, lob-node cardOrders.js)", () => {
    expect(cleanPath("{inboxId}/drafts")).toBeUndefined();
    expect(cleanPath("{cardId}/orders")).toBeUndefined();
    expect(cleanPath("{baseUrl}/notes/{id}")).toMatchObject({ path: "/notes/{id}" });
    expect(cleanPath("{self.api_base}/v1/charges")).toMatchObject({ path: "/v1/charges" });
    const result = lex("php", "<?php\nclass Draft {\n  public function get(string $inboxId, string $draftId) {\n    $payload = Payload::get(Inbox::path($inboxId) . '/drafts', $draftId);\n    return $this->transporter->request($payload);\n  }\n}\n");
    expect(shapes(result)).toEqual([]);
  });
});

describe("routes: call styles of a second vendor per language", () => {
  it("reads a lowercase verb passed to a Request constructor (resend-ruby emails.rb)", () => {
    const result = lex(
      "ruby",
      [
        "module Resend",
        "  module Emails",
        "    class << self",
        "      def send(params, options: {})",
        '        path = "emails"',
        '        Resend::Request.new(path, params, "post", options: options).perform',
        "      end",
        '      def get(email_id = "")',
        '        path = "emails/#{email_id}"',
        '        Resend::Request.new(path, {}, "get").perform',
        "      end",
        "    end",
        "  end",
        "end",
      ].join("\n"),
    );
    expect(shapes(result)).toEqual(["POST /emails high", "GET /emails/{email_id} high"]);
  });

  it("reads a subscripted generic request with path= and verb= keywords (pypi:resend _emails.py)", () => {
    const result = py(
      [
        "class Emails:",
        "    @classmethod",
        "    def get(cls, email_id):",
        '        path = f"/emails/{email_id}"',
        "        resp = request.Request[Email](",
        '            path=path, params={}, verb="get"',
        "        ).perform_with_content()",
        "        return resp",
        "",
      ].join("\n"),
    );
    expect(shapes(result)).toEqual(["GET /emails/{email_id} high"]);
  });

  it("does not take a keyword string that is not a path as the path (pypi:stripe base_address=\"api\")", () => {
    const result = py(
      [
        "class ListObject:",
        "    def list(self, **params):",
        '        return self._request("get", self._get_url_for_list(), params=params, base_address="api")',
        "",
        "    def retrieve(self, id, **params):",
        '        return self._request("get", "/v1/customers/%s" % id, params=params, base_address="api")',
        "",
        "    def search(self, **params):",
        '        return self._request("get", url="/v1/customers/search", params=params, api_mode="V1")',
        "",
      ].join("\n"),
    );
    expect(shapes(result)).toEqual(["GET /v1/customers/{id} high", "GET /v1/customers/search high"]);
    expect(result.unparsed.map((site) => `${site.reason} ${site.snippet}`)).toEqual(["dynamic-path self._get_url_for_list()"]);
  });

  it("does not trust a lowercase verb string on a callee that is not a transport", async () => {
    const model = await read({ "x.js": 'class A { a() { return this.emitter.emit("delete", "/notes/all"); } }' });
    expect(facts(model)).toEqual([]);
    expect(model.unread).toEqual([]);
  });

  it("reads one route per branch of a conditional path instead of keeping the last (OLD on an untyped this.client; NEW a typed transport, the untyped one is a name-guess-only site)", async () => {
    expect(facts(await read({ "x.js": 'const axios = require("axios");\nclass C { i(k) { return axios.get(k === "a" ? "/alpha" : "/beta"); } }' }))).toEqual(["GET /alpha C.i", "GET /beta C.i"]);
    // OLD the call with one unreadable branch was one dynamic-path unparsed site and no route. NEW the readable
    // branch is read and the fact says the path had two alternatives; the unreadable one is not listed as unread
    // (a gap in eval/summaries.ts, reported to the integrator).
    const half = await read({ "x.js": 'const axios = require("axios");\nclass C { i(k, p) { return axios.get(k ? "/alpha" : p.path()); } }' });
    expect(facts(half)).toEqual(["GET /alpha C.i"]);
    expect(judgedRequests(half)[0]!.alternatives).toBe(2);
    expect(unread(await read({ "x.js": 'class C { i(k) { return this.client.get(k === "a" ? "/alpha" : "/beta"); } }' }))).toEqual(["name-guess-only /alpha C.i"]);
  });

  it("fetch with no method reads GET, the fetch row's declared default; with the caller's options (o, { ...m }) the verb is the caller's, so /dyn and /spread are verb-unknown, never GET", async () => {
    const model = await read({ "x.js": 'class C { a() { return fetch("/things"); } b() { return fetch("/users", { headers: { accept: "x" } }); } c(o) { return fetch("/dyn", o); } d(m) { return fetch("/spread", { ...m }); } }' });
    expect(facts(model)).toEqual(["GET /things C.a", "GET /users C.b"]);
    expect(judgedRequests(model).every((fact) => fact.provenance.verb === "constant")).toBe(true);
    expect(unread(model)).toEqual(["verb-unknown /dyn C.c", "verb-unknown /spread C.d"]);
  });

  it("a private fetch helper handed the caller's options settles on what each public method passes, and on GET where a method passes none", async () => {
    const model = await read({
      "x.js": 'class C { req(path, o) { return fetch(path, o); } create() { return this.req("/things", { method: "POST" }); } list() { return this.req("/things", {}); } plain() { return this.req("/ping"); } }',
    });
    expect(facts(model)).toEqual(["POST /things C.create", "GET /things C.list", "GET /ping C.plain"]);
    expect(model.unread).toEqual([]);
  });

  it("OLD a verb held in a variable on this.request reported verb-unknown; NEW unresolved-callee: C defines no request method to follow", async () => {
    const routes = await readSnippetRoutes("js", { "x.js": 'class C { e(m) { return this.request(m, "/dyn"); } }' });
    expect(routes.callSites).toEqual([]);
    expect(routes.unparsed.map((site) => `${site.reason} ${site.callee}`)).toEqual(["dynamic-path this.request"]);
    expect(unread(await read({ "x.js": 'class C { e(m) { return this.request(m, "/dyn"); } }' }))).toEqual(["unresolved-callee /dyn C.e"]);
  });

  it("does not take the response class name Swagger Codegen passes to callApi for the path (docusign-esign-php-client AccountsApi.php:2167)", () => {
    const result = lex(
      "php",
      [
        "<?php",
        "class AccountsApi {",
        "  public function createWithHttpInfo($body = null) {",
        '    $resourcePath = "/v2.1/accounts";',
        '    $resourcePath = str_replace("{format}", "json", $resourcePath);',
        "    list($response, $statusCode, $httpHeader) = $this->apiClient->callApi(",
        "      $resourcePath,",
        "      'POST',",
        "      $queryParams,",
        "      $httpBody,",
        "      $headerParams,",
        "      '\\DocuSign\\eSign\\Model\\NewAccountSummary',",
        "      '/v2.1/accounts'",
        "    );",
        "  }",
        "}",
      ].join("\n"),
    );
    // OLD the class name read as POST /DocuSigneSignModelNewAccountSummary, one of 274 PA-15 phantoms on DocuSign PHP.
    expect(shapes(result)).toEqual(["POST /v2.1/accounts high"]);
  });

  it("never takes a content type for the path (checkout/checkout-sdk-go client/client.go:71)", () => {
    const result = lex(
      "go",
      [
        "package client",
        "",
        'import "net/http"',
        "",
        "func (a *ApiClient) GetWithContext(ctx context.Context, path string) error {",
        '	req, err := a.buildRequest(ctx, http.MethodGet, path, nil, "application/json", nil, nil)',
        "	return err",
        "}",
        "",
        "func (a *ApiClient) PostForm(ctx context.Context, path string) error {",
        '	req, err := a.buildRequest(ctx, http.MethodPost, path, nil, "application/x-www-form-urlencoded", nil, nil)',
        "	return err",
        "}",
      ].join("\n"),
    );
    // OLD GET /application/json and POST /application/x-www-form-urlencoded with literal provenance, in a judged source.
    expect(shapes(result).filter((shape) => shape.includes("application"))).toEqual([]);
  });

  it("reports a request object handed to a transport (resend-php Email.php)", () => {
    const result = lex(
      "php",
      "<?php\nclass Email {\n  public function list(array $options = []) {\n    $payload = Payload::list('emails', $options);\n    $result = $this->transporter->request($payload);\n    return $this->createResource('emails', $result);\n  }\n}\n",
    );
    expect(result.callSites).toEqual([]);
    expect(result.unparsed.map((site) => `${site.reason} ${site.method} ${site.snippet}`)).toEqual(["request-object Email.list payload = Payload::list('emails', $options)"]);
  });

  it("reports a request built into a local before a verb-named send (mailgun-go domains.go)", () => {
    const result = lex(
      "go",
      'package mailgun\n\nfunc (mg *Client) DeleteDomain(ctx context.Context, domain string) error {\n\tr := newHTTPRequest(generateApiUrl(mg, 3, domainsEndpoint) + "/" + domain)\n\tr.setClient(mg.HTTPClient())\n\t_, err := makeDeleteRequest(ctx, r)\n\treturn err\n}\n',
    );
    expect(result.wrappers).toEqual([]);
    expect(result.unparsed.map((site) => `${site.reason} ${site.callee} ${site.snippet}`)).toEqual([
      'dynamic-path makeDeleteRequest r = newHTTPRequest(generateApiUrl(mg, 3, domainsEndpoint) + "/" + domain)',
    ]);
  });

  it("does not report the transport's own body or a verb comparison as unparsed", () => {
    const result = lex(
      "java",
      [
        "public class Api {",
        '  public JSONObject getUser() { return executeGetRequest("user", null); }',
        '  private JSONObject executeGetRequest(String path, Map params) { return executeHttpRequest(path, params, "GET"); }',
        "  private JSONObject executeHttpRequest(String path, Map params, String method) {",
        '    if (method.equals("GET")) { HttpGet req = new HttpGet(this.baseUrl + this.version + path); return run(req); }',
        "    return null;",
        "  }",
        "}",
      ].join("\n"),
    );
    expect(shapes(result)).toEqual(["GET /user high"]);
    expect(result.unparsed).toEqual([]);
  });
});

describe("routes: the judgment, not the public-method ratio, sets the confidence", () => {
  it("counts public methods that use a call style the reader does not know, without letting them set the level", async () => {
    const dir = mkdtempSync(join(tmpdir(), "routes-cov-"));
    try {
      // Five public methods send through an opaque helper the reader cannot read; one uses a plain verb call.
      writeFileSync(
        join(dir, "emails.rb"),
        [
          "module Acme",
          "  module Emails",
          "    class << self",
          '      def send(params) Mailer.deliver_now(:emails, params, :create) end',
          '      def get(id) Mailer.deliver_now(:emails, id, :read) end',
          '      def list(opts) Mailer.deliver_now(:emails, opts, :index) end',
          '      def cancel(id) Mailer.deliver_now(:emails, id, :cancel) end',
          '      def update(params) Mailer.deliver_now(:emails, params, :update) end',
          '      def ping() connection.get("/ping") end',
          "    end",
          "  end",
          "end",
        ].join("\n"),
      );
      const result = await extractRoutes(dir);
      expect(result.callSites.map((site) => site.shape)).toEqual(["GET /ping"]);
      expect(result.confidence.readRatio).toBe(1);
      // The public-method count is still computed by the old extractors; it no longer sets the level.
      expect(extractLegacy(dir).coverage).toMatchObject({ publicMethods: 6, reached: 1 });
      // The judgment sees one request read and nothing unread or witnessed: an opaque call style that
      // leaves no path literal is not caught before the client graph exists (design 4.1, stage s4).
      expect(result.confidence.level).toBe("high");
      expect(result.confidence.basis).toBe("Judged: 1 of 1 sites read.");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("OLD the old extractor's public-method count named b.js as silent (B.list, B.more unreached); NEW the client graph counts the public methods and the routes line says how many reach nothing", async () => {
    const dir = mkdtempSync(join(tmpdir(), "routes-silent-"));
    try {
      writeFileSync(join(dir, "package.json"), '{"name":"x","main":"index.js"}');
      writeFileSync(join(dir, "index.js"), 'const { A } = require("./a");\nconst { B } = require("./b");\nclass Client { constructor() { this.a = new A(); this.b = new B(); } }\nmodule.exports = { Client };');
      writeFileSync(join(dir, "a.js"), "const axios = require('axios');\nclass A { list() { return axios.get('/a'); } }\nmodule.exports = { A };");
      writeFileSync(join(dir, "b.js"), "class B { list() { return magic.invoke(['b']); } more() { return magic.invoke(['b', 'more']); } }\nmodule.exports = { B };");
      const result = await extractRoutes(dir);
      expect(result.callSites.map((site) => `${site.shape} ${site.method}`)).toEqual(["GET /a A.list"]);
      expect(result.coverage).toMatchObject({ publicMethods: 3, reached: 1 });
      // routes prints the judgment, not the public-method ratio.
      const text = (await runRoutes({ source: dir, json: false })).stdout;
      expect(text).toContain("Judged: 1 of 1 sites read.");
      expect(text).toContain("1 of 3 public method(s) reach a call site or an unparsed site (33%).");
      // The coverage line counts the client graph's public methods (design 2.13); the confidence is the judgment.
      expect(text).not.toMatch(/Extraction confidence/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("does not count getters, private methods, the transport or delegating overloads against the reader", async () => {
    const legacy = extractLegacy(join(FIXTURES, "go"));
    expect(legacy.coverage.publicMethods).toBeGreaterThan(0);
    expect(legacy.coverage.ratio).toBeGreaterThanOrEqual(0.9);
    expect((await extractRoutes(join(FIXTURES, "go"))).confidence.level).toBe("high");
  });
});

describe("routes: one module shipped in several builds is read once", () => {
  const withFiles = async (files: Record<string, string>, run: (dir: string) => Promise<void>): Promise<void> => {
    const dir = mkdtempSync(join(tmpdir(), "routes-builds-"));
    try {
      for (const [name, text] of Object.entries(files)) {
        mkdirSync(join(dir, name, ".."), { recursive: true });
        writeFileSync(join(dir, name), text);
      }
      await run(dir);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };
  // The transport is typed (axios), so each case reads requests; an untyped this.http would leave name-guess-only sites.
  const client =
    "const axios = require('axios');\nclass LoopsClient { findContact(email) { return axios.get(`/v1/contacts/find?email=${email}`); } deleteContact(id) { return axios.post('/v1/contacts/delete', { id }); } }\nmodule.exports = { LoopsClient };";

  it("reads dist/index.esm.js or dist/index.cjs, not both (npm:loops)", async () => {
    await withFiles({ "package.json": '{"name":"loops","main":"./dist/index.cjs","module":"./dist/index.esm.js"}', "dist/index.cjs": client, "dist/index.esm.js": client }, async (dir) => {
      expect([...new Set((await extractRoutes(dir)).callSites.map((site) => site.file))]).toEqual(["dist/index.esm.js"]);
    });
  });

  it("reads src/*.ts and not the compiled copy mirrored outside src (npm:openai)", async () => {
    await withFiles({ "src/resources/files.ts": client, "resources/files.mjs": client, "resources/files.js": client }, async (dir) => {
      expect((await extractRoutes(dir)).callSites.map((site) => site.file)).toEqual(["src/resources/files.ts", "src/resources/files.ts"]);
    });
  });

  it("does not count a file whose content repeats another file's exactly, and says so (OLD: whose calls repeat; the old extractor's public-method count of 2 is the client graph's now)", async () => {
    await withFiles({ "bundle/a.js": client, "vendor-copy/b.js": client }, async (dir) => {
      const result = await extractRoutes(dir);
      expect(result.callSites.map((site) => site.file)).toEqual(["bundle/a.js", "bundle/a.js"]);
      expect(result.coverage.publicMethods).toBe(2);
      expect(result.notes.join(" ")).toContain("vendor-copy/b.js");
    });
  });

  it("reads src/lib/*.ts and not the compiled lib/*.mjs next to it (npm:openai helpers)", async () => {
    const helper = "import axios from 'axios';\nexport class Poller { poll(id) { return axios.get(`/vector_stores/${id}/files`); } }";
    await withFiles({ "src/lib/polling.ts": helper, "lib/polling.mjs": helper, "lib/polling.js": helper, "src/resources/files.ts": client }, async (dir) => {
      const result = await extractRoutes(dir);
      expect([...new Set(result.callSites.map((site) => site.file))]).toEqual(["src/lib/polling.ts", "src/resources/files.ts"]);
      expect(result.notes.join(" ")).not.toContain("lib/polling.mjs");
    });
  });

  it("keeps a published package's dist/ when the only file outside it is an entry stub", async () => {
    await withFiles({ "index.js": "module.exports = require('./dist/client');", "dist/client.js": "const axios = require('axios');\nclass C { list() { return axios.get('/things'); } }" }, async (dir) => {
      expect((await extractRoutes(dir)).callSites.map((site) => `${site.file} ${site.shape}`)).toEqual(["dist/client.js GET /things"]);
    });
  });

  it("keeps two different modules that share a file name", async () => {
    await withFiles({ "src/index.ts": "import axios from 'axios';\nexport class A { a() { return axios.get('/a/1'); } }", "src/lib/index.ts": "import axios from 'axios';\nexport class B { b() { return axios.get('/b/1'); } }" }, async (dir) => {
      expect((await extractRoutes(dir)).callSites.map((site) => site.path)).toEqual(["/a/1", "/b/1"]);
    });
  });

  it("OLD the same file choices read from an untyped this.http; NEW they hold for the unread sites too: only dist/index.esm.js is read, as name-guess-only sites", async () => {
    const untyped = "class LoopsClient { findContact(email) { return this.http.get(`/v1/contacts/find?email=${email}`); } deleteContact(id) { return this.http.post('/v1/contacts/delete', { id }); } }";
    const model = await read({ "package.json": '{"name":"loops","main":"./dist/index.cjs","module":"./dist/index.esm.js"}', "dist/index.cjs": untyped, "dist/index.esm.js": untyped });
    expect(filesOf(model)).toEqual(["dist/index.esm.js"]);
    expect(unread(model)).toEqual(["name-guess-only /v1/contacts/find LoopsClient.findContact", "name-guess-only /v1/contacts/delete LoopsClient.deleteContact"]);
  });
});

describe("routes: Stainless path helpers", () => {
  // The Stainless runtime rows apply once the generator is known; .stats.yml is the file Stainless ships.
  const STATS = { ".stats.yml": "configured_endpoints: 2\n" };

  it("reads a path tagged template as the path (npm:openai files.ts, CommonJS build too)", async () => {
    const source = "class Files { retrieve(fileID, options) { return this._client.get(path`/files/${fileID}`, options); } content(fileID) { return this._client.get((0, path_1.path)`/files/${fileID}/content`, { __binaryResponse: true }); } }";
    const model = await read({ ...STATS, "files.ts": source });
    expect(facts(model)).toEqual(["GET /files/{fileID} Files.retrieve", "GET /files/{fileID}/content Files.content"]);
    expect(model.unread).toEqual([]);
    // OLD read with no generator known; NEW without .stats.yml the verb is only the method's name.
    expect(unread(await read({ "files.ts": source }))).toEqual(["name-guess-only /files Files.retrieve", "name-guess-only /files Files.content"]);
  });

  it("does not report a plain function called with a word-like string as an HTTP call (npm:openai lib/*.mjs)", async () => {
    const model = await read({
      ...STATS,
      "files.ts": [
        "class Files { list() { return this._client.getAPIList(path`/files`, CursorPage); } }",
        "class Stream {",
        "  get current() { return __classPrivateFieldGet.call(this, 'snapshot'); }",
        "  freeze(value) { return captureStructuredJSONSnapshot('value', value); }",
        "}",
      ].join("\n"),
    });
    expect(facts(model)).toEqual(["GET /files Files.list"]);
    expect(model.unread).toEqual([]);
  });

  it("does not count methods under internal/ or _private/ folders as the public surface (Stainless src/internal, Go internal)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "routes-internal-"));
    try {
      mkdirSync(join(dir, "src", "internal"), { recursive: true });
      mkdirSync(join(dir, "src", "resources"), { recursive: true });
      writeFileSync(join(dir, ".stats.yml"), "configured_endpoints: 1\n");
      writeFileSync(join(dir, "src", "resources", "files.ts"), "export class Files { list() { return this._client.get('/files'); } }");
      writeFileSync(join(dir, "src", "internal", "utils.ts"), "export function a(x) { return x.trim(); }\nexport function b(x) { return x.toLowerCase(); }\nexport function c(x) { return x + 1; }");
      // OLD counted by the old extractor's declarations; NEW the client graph's public methods (computeCoverage is gone for TypeScript).
      const result = await extractRoutes(dir);
      expect(result.coverage).toMatchObject({ publicMethods: 1, reached: 1 });
      expect(result.confidence.level).toBe("high");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
