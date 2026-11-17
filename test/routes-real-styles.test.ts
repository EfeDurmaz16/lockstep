// Call styles from real public SDKs that the first version of the readers got wrong.
// Each case is a few lines written in the style quoted by the adversarial review
// (file and line in the comment); no third-party source is vendored.
import { describe, expect, it } from "vitest";
import { extractJsFile } from "../src/routes/extract-js.js";
import { extractLexicalFile, type LexLanguage } from "../src/routes/extract-lexical.js";
import { extractPythonFiles } from "../src/routes/extract-python.js";
import { finalizeCandidates } from "../src/routes/finalize.js";
import { cleanPath } from "../src/routes/normalize.js";
import { extractRoutes } from "../src/routes/extract.js";
import { runRoutes } from "../src/routes/command.js";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const FIXTURES = resolve("test/fixtures/fleet");

function shapes(result: ReturnType<typeof finalizeCandidates>): string[] {
  return result.callSites.map((site) => `${site.verb} ${site.path} ${site.confidence}`);
}

function js(source: string, file = "x.js"): ReturnType<typeof finalizeCandidates> {
  return finalizeCandidates(extractJsFile(file, source, file.endsWith(".ts") ? "ts" : "js").candidates);
}

function lex(language: LexLanguage, source: string): ReturnType<typeof finalizeCandidates> {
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

  it("matches receiver words whole: apiCache, request_options and req.session are not transports", () => {
    const result = js(
      'class A { a() { return this.apiCache.get("users/all"); } b() { return request_options.get("stripe_version"); } c(req) { return req.session.get("user"); } d() { return this.requestBody.get("items/0"); } }',
    );
    expect(shapes(result)).toEqual([]);
  });

  it("does not read a server route registration as a client call", () => {
    const result = js('app.get("/health", (req, res) => res.send("ok")); router.post("/hooks", handler); fastify.delete("/x/:id", async () => null);');
    expect(shapes(result)).toEqual([]);
    expect(shapes(lex("ruby", 'app.routes.append do\n  post "/rails/action_mailbox/resend/inbound_emails",\n       to: "action_mailbox/ingresses/resend/inbound_emails#create",\n       as: :rails_resend_inbound_emails\nend\nget "/status" do\n  "ok"\nend\n'))).toEqual([]);
    expect(shapes(lex("go", 'func routes(r *chi.Mux) {\n\tr.Get("/health", func(w http.ResponseWriter, req *http.Request) {})\n}\n'))).toEqual([]);
  });

  it("still reads a callback-style client call on a transport receiver", () => {
    expect(shapes(js('class A { list(cb) { return this.client.get("/users", function (err, body) { cb(err, body); }); } }'))).toEqual(["GET /users high"]);
  });

  it("takes a one-segment relative path on a bare verb only when the same transport reached a full path", () => {
    expect(shapes(js('class A { a() { return this.http.get("notes"); } }'))).toEqual([]);
    expect(shapes(js('class A { a() { return this.http.get("notes"); } b(id) { return this.http.get(`/notes/${id}`); } }'))).toEqual([
      "GET /notes high",
      "GET /notes/{id} high",
    ]);
    expect(shapes(js('class A { a() { return this.http.get("notes/all"); } }'))).toEqual(["GET /notes/all high"]);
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

  it("does not trust a lowercase verb string on a callee that is not a transport", () => {
    expect(shapes(js('class A { a() { return this.emitter.emit("delete", "/notes/all"); } }'))).toEqual([]);
  });

  it("reads one route per branch of a conditional path instead of keeping the last", () => {
    const result = js('class C { i(k) { return this.client.get(k === "a" ? "/alpha" : "/beta"); } }');
    expect(shapes(result)).toEqual(["GET /alpha high", "GET /beta high"]);
    const half = js('class C { i(k, p) { return this.client.get(k ? "/alpha" : p.path()); } }');
    expect(shapes(half)).toEqual([]);
    expect(half.unparsed.map((site) => site.reason)).toEqual(["dynamic-path"]);
  });

  it("reads fetch with no method as GET, and a fetch whose method it cannot see as unparsed", () => {
    const result = js('class C { a() { return fetch("/things"); } b() { return fetch("/users", { headers: { accept: "x" } }); } c(o) { return fetch("/dyn", o); } d(m) { return fetch("/spread", { ...m }); } }');
    expect(shapes(result)).toEqual(["GET /things high", "GET /users high"]);
    expect(result.unparsed.map((site) => `${site.reason} ${site.snippet}`)).toEqual(['verb-unknown "/dyn"', 'verb-unknown "/spread"']);
  });

  it("reports a verb held in a variable even when that transport never reached a route", () => {
    const result = js('class C { e(m) { return this.request(m, "/dyn"); } }');
    expect(result.callSites).toEqual([]);
    expect(result.unparsed.map((site) => `${site.reason} ${site.callee}`)).toEqual(["verb-unknown this.request"]);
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

describe("routes: confidence is measured against public methods, not only against what was read", () => {
  it("rates an SDK low when most public methods use a call style the reader does not know", () => {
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
      const result = extractRoutes(dir);
      expect(result.callSites.map((site) => site.shape)).toEqual(["GET /ping"]);
      expect(result.confidence.readRatio).toBe(1);
      expect(result.coverage).toMatchObject({ publicMethods: 6, reached: 1 });
      expect(result.confidence.level).toBe("low");
      expect(result.confidence.basis).toContain("1 of 6 public methods");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("names the files that declare public methods and hold no call site", async () => {
    const dir = mkdtempSync(join(tmpdir(), "routes-silent-"));
    try {
      writeFileSync(join(dir, "a.js"), "export class A { list() { return this.http.get('/a'); } }");
      writeFileSync(join(dir, "b.js"), "export class B { list() { return magic.invoke(['b']); } more() { return magic.invoke(['b', 'more']); } }");
      const result = extractRoutes(dir);
      expect(result.coverage.silentFiles).toEqual(["b.js"]);
      expect(result.coverage.unreached.map((entry) => entry.method)).toEqual(["B.list", "B.more"]);
      const text = (await runRoutes({ source: dir, json: false })).stdout;
      expect(text).toContain("1 of 3 public method(s) reach a call site");
      expect(text).toContain("1 file(s) declare public methods but hold no call site: b.js");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("does not count getters, private methods, the transport or delegating overloads against the reader", () => {
    const result = extractRoutes(join(FIXTURES, "go"));
    expect(result.coverage.publicMethods).toBeGreaterThan(0);
    expect(result.coverage.ratio).toBeGreaterThanOrEqual(0.9);
    expect(result.confidence.level).toBe("high");
  });
});

describe("routes: one module shipped in several builds is read once", () => {
  const withFiles = (files: Record<string, string>, run: (dir: string) => void): void => {
    const dir = mkdtempSync(join(tmpdir(), "routes-builds-"));
    try {
      for (const [name, text] of Object.entries(files)) {
        mkdirSync(join(dir, name, ".."), { recursive: true });
        writeFileSync(join(dir, name), text);
      }
      run(dir);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };
  const client = "class LoopsClient { findContact(email) { return this.http.get(`/v1/contacts/find?email=${email}`); } deleteContact(id) { return this.http.post('/v1/contacts/delete', { id }); } }";

  it("reads dist/index.esm.js or dist/index.cjs, not both (npm:loops)", () => {
    withFiles({ "package.json": '{"name":"loops","main":"./dist/index.cjs","module":"./dist/index.esm.js"}', "dist/index.cjs": client, "dist/index.esm.js": client }, (dir) => {
      expect([...new Set(extractRoutes(dir).callSites.map((site) => site.file))]).toEqual(["dist/index.esm.js"]);
    });
  });

  it("reads src/*.ts and not the compiled copy mirrored outside src (npm:openai)", () => {
    withFiles({ "src/resources/files.ts": client, "resources/files.mjs": client, "resources/files.js": client }, (dir) => {
      expect(extractRoutes(dir).callSites.map((site) => site.file)).toEqual(["src/resources/files.ts", "src/resources/files.ts"]);
    });
  });

  it("drops a file whose calls repeat another file's exactly, and says so", () => {
    withFiles({ "bundle/a.js": client, "vendor-copy/b.js": client }, (dir) => {
      const result = extractRoutes(dir);
      expect(result.callSites.map((site) => site.file)).toEqual(["bundle/a.js", "bundle/a.js"]);
      expect(result.coverage.publicMethods).toBe(2);
      expect(result.notes.join(" ")).toContain("vendor-copy/b.js");
    });
  });

  it("reads src/lib/*.ts and not the compiled lib/*.mjs next to it (npm:openai helpers)", () => {
    const helper = "export class Poller { poll(id) { return this._client.get(`/vector_stores/${id}/files`); } }";
    withFiles({ "src/lib/polling.ts": helper, "lib/polling.mjs": helper, "lib/polling.js": helper, "src/resources/files.ts": client }, (dir) => {
      const result = extractRoutes(dir);
      expect([...new Set(result.callSites.map((site) => site.file))]).toEqual(["src/lib/polling.ts", "src/resources/files.ts"]);
      expect(result.notes.join(" ")).not.toContain("lib/polling.mjs");
    });
  });

  it("keeps a published package's dist/ when the only file outside it is an entry stub", () => {
    withFiles({ "index.js": "module.exports = require('./dist/client');", "dist/client.js": "class C { list() { return this.client.get('/things'); } }" }, (dir) => {
      expect(extractRoutes(dir).callSites.map((site) => `${site.file} ${site.shape}`)).toEqual(["dist/client.js GET /things"]);
    });
  });

  it("keeps two different modules that share a file name", () => {
    withFiles({ "src/index.ts": "export class A { a() { return this.http.get('/a/1'); } }", "src/lib/index.ts": "export class B { b() { return this.http.get('/b/1'); } }" }, (dir) => {
      expect(extractRoutes(dir).callSites.map((site) => site.path)).toEqual(["/a/1", "/b/1"]);
    });
  });
});

describe("routes: Stainless path helpers", () => {
  it("reads a path tagged template as the path (npm:openai files.ts, CommonJS build too)", () => {
    const result = js(
      "class Files { retrieve(fileID, options) { return this._client.get(path`/files/${fileID}`, options); } content(fileID) { return this._client.get((0, path_1.path)`/files/${fileID}/content`, { __binaryResponse: true }); } }",
      "files.ts",
    );
    expect(shapes(result)).toEqual(["GET /files/{fileID} high", "GET /files/{fileID}/content high"]);
    expect(result.unparsed).toEqual([]);
  });

  it("does not report a plain function called with a word-like string as an HTTP call (npm:openai lib/*.mjs)", () => {
    const result = js(
      [
        "class Files { list() { return this._client.getAPIList(path`/files`, CursorPage); } }",
        "class Stream {",
        "  get current() { return __classPrivateFieldGet.call(this, 'snapshot'); }",
        "  freeze(value) { return captureStructuredJSONSnapshot('value', value); }",
        "}",
      ].join("\n"),
      "files.ts",
    );
    expect(shapes(result)).toEqual(["GET /files high"]);
    expect(result.unparsed).toEqual([]);
  });

  it("does not count methods under internal/ or _private/ folders as the public surface (Stainless src/internal, Go internal)", () => {
    const dir = mkdtempSync(join(tmpdir(), "routes-internal-"));
    try {
      mkdirSync(join(dir, "src", "internal"), { recursive: true });
      mkdirSync(join(dir, "src", "resources"), { recursive: true });
      writeFileSync(join(dir, "src", "resources", "files.ts"), "export class Files { list() { return this._client.get('/files'); } }");
      writeFileSync(join(dir, "src", "internal", "utils.ts"), "export function a(x) { return x.trim(); }\nexport function b(x) { return x.toLowerCase(); }\nexport function c(x) { return x + 1; }");
      const result = extractRoutes(dir);
      expect(result.coverage).toMatchObject({ publicMethods: 1, reached: 1 });
      expect(result.confidence.level).toBe("high");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
