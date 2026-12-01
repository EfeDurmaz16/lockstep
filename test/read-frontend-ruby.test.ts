import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import type { Expr, ProgramFacts } from "../src/read/facts.js";
import { listSourceFiles } from "../src/read/files.js";
import { lowerTree } from "../src/read/frontends/treesitter.js";
import { readSdk } from "../src/read/index.js";
import { toRouteExtraction } from "../src/read/legacy/routes-view.js";
import { judgedRequests, type SdkModel } from "../src/read/model.js";
import { fixtureFiles, readSnippetModel, type SnippetFiles } from "./helpers/read.js";

// The Ruby frontend (src/read/frontends/maps/ruby.ts) and its sink rows (src/read/sinks/ruby.ts), read through
// the one reader. Fixtures under test/fixtures/read/ruby are excerpts of public SDKs, each headed with its
// repository, commit and license. Cases titled OLD and NEW reproduce a Ruby case of test/routes.test.ts or
// test/routes-real-styles.test.ts (which still read through the old extractors) on the new path.

const FIXTURES = resolve("test/fixtures/read/ruby");
const read = (files: SnippetFiles): Promise<SdkModel> => readSnippetModel("ruby", files);
const fixture = (name: string): Promise<SdkModel> => read(fixtureFiles(resolve(FIXTURES, name)));
/** verb, template, the method the fact is emitted at, and the provenance of verb and path. */
const facts = (model: SdkModel): string[] => judgedRequests(model).map((fact) => `${fact.verb} ${fact.pathTemplate} ${fact.impl} ${fact.provenance.verb}/${fact.provenance.path}`);
const shapes = (model: SdkModel): string[] => judgedRequests(model).map((fact) => `${fact.verb} ${fact.pathTemplate}`);
const unread = (model: SdkModel): string[] => model.unread.map((site) => `${site.reason} ${site.pathPrefix ?? "-"} ${site.impl}`);

async function lower(files: SnippetFiles): Promise<ProgramFacts> {
  const dir = mkdtempSync(join(tmpdir(), "lockstep-ruby-"));
  try {
    for (const [rel, text] of Object.entries(files)) {
      mkdirSync(dirname(join(dir, rel)), { recursive: true });
      writeFileSync(join(dir, rel), text);
    }
    const sources = listSourceFiles(dir, { languages: ["ruby"] }).files.filter((file) => file.language === "ruby");
    const lowered = await lowerTree("ruby", sources);
    expect(lowered.grammarMissing).toBeUndefined();
    expect(lowered.facts.errors).toEqual([]);
    return lowered.facts;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function plain<T>(value: T): T {
  return JSON.parse(JSON.stringify(value, (key, entry: unknown) => (key === "at" ? undefined : entry))) as T;
}

const lines = (...text: string[]): string => `${text.join("\n")}\n`;

describe("Ruby frontend: HTTP libraries", () => {
  it("reads a Net::HTTP verb class as the request and the send that forwards it adds nothing", async () => {
    const model = await read({
      "a.rb": lines(
        'require "net/http"',
        "class Things",
        "  def remove(id)",
        '    req = Net::HTTP::Delete.new("/things/#{id}")',
        '    Net::HTTP.start("x.test", 443) { |http| http.request(req) }',
        "  end",
        "  def create(body)",
        '    Net::HTTP.post_form("https://x.test/things", body)',
        "  end",
        "end",
      ),
    });
    expect(facts(model)).toEqual(["DELETE /things/{id} Things.remove constant/literal", "POST /things Things.create constant/literal"]);
    expect(model.unread).toEqual([]);
  });

  it("reads Faraday: run_request with a symbol verb, a verb method by its declared name, a memoized connection and a call without parentheses", async () => {
    const model = await read({
      "lib/x.rb": 'require "faraday"\nrequire_relative "x/things"\n',
      "lib/x/things.rb": lines(
        "module X",
        "  class Things",
        "    def initialize",
        '      @conn = Faraday.new(url: "https://x.test")',
        "    end",
        "    def patch(id, body)",
        '      @conn.run_request(:patch, "/things/#{id}", body, nil)',
        "    end",
        "    def list(page)",
        '      @conn.get("/things", { page: page })',
        "    end",
        "    def create(body)",
        '      connection.post "/things", body',
        "    end",
        "    private",
        "    def connection",
        '      @connection ||= Faraday.new(url: "https://x.test")',
        "    end",
        "  end",
        "end",
      ),
    });
    expect(facts(model)).toEqual(["PATCH /things/{id} Things.patch literal/literal", "GET /things Things.list constant/literal", "POST /things Things.create constant/literal"]);
    expect(model.unread).toEqual([]);
  });

  it("reads HTTParty in a class that includes it, through self.class and a method that builds the path", async () => {
    const model = await read({
      "a.rb": lines(
        "require 'httparty'",
        "class Resource",
        "  include HTTParty",
        "  def initialize(app)",
        "    @app = app",
        "  end",
        "end",
        "class Table < Resource",
        "  def find(id)",
        '    self.class.get("/v0/#{@app}/t/#{id}")',
        "  end",
        "  def create(record)",
        "    self.class.post(url, body: record)",
        "  end",
        "  def url",
        '    "/v0/#{@app}/t"',
        "  end",
        "end",
      ),
    });
    expect(facts(model)).toEqual(["GET /v0/{app}/t/{id} Table.find constant/literal", "POST /v0/{app}/t Table.create constant/summary"]);
  });

  it("reads RestClient, RestClient::Request.execute, Excon and HTTP.rb", async () => {
    const model = await read({
      "a.rb": lines(
        "require 'rest-client'",
        "require 'excon'",
        "require 'http'",
        "class A",
        "  def initialize",
        "    @excon = Excon.new('https://x.test')",
        "  end",
        "  def a(id)",
        '    RestClient.get("https://x.test/a/#{id}")',
        "  end",
        "  def b",
        "    RestClient::Request.execute(method: :put, url: 'https://x.test/b', payload: {})",
        "  end",
        "  def c(id)",
        '    @excon.request(method: :delete, path: "/c/#{id}")',
        "  end",
        "  def d",
        "    HTTP.post('https://x.test/d', json: { a: 1 })",
        "  end",
        "end",
      ),
    });
    expect(shapes(model)).toEqual(["GET /a/{id}", "PUT /b", "DELETE /c/{id}", "POST /d"]);
  });

  it("reads OAuth2 tokens and clients (cronofy-ruby style): a bare method name as the receiver is the member", async () => {
    const model = await read({
      "lib/c.rb": lines(
        'require "oauth2"',
        "module C",
        "  class Client",
        "    def initialize(token)",
        "      @api_client = OAuth2::Client.new('id', 'secret', site: 'https://api.c.test')",
        "      @access_token = OAuth2::AccessToken.new(@api_client, token)",
        "    end",
        "    def list_calendars",
        '      access_token!.get("/v1/calendars")',
        "    end",
        "    def revoke",
        '      @api_client.request(:post, "/oauth/token/revoke", body: {})',
        "    end",
        "    private",
        "    def access_token!",
        "      @access_token",
        "    end",
        "  end",
        "end",
      ),
    });
    expect(shapes(model)).toEqual(["GET /v1/calendars", "POST /oauth/token/revoke"]);
  });

  it("never reads a request from a name: an untyped receiver's verb method is an unread name-guess-only site", async () => {
    const model = await read({ "a.rb": 'class Users\n  def list(client)\n    client.get("/users")\n  end\nend\n' });
    expect(facts(model)).toEqual([]);
    expect(unread(model)).toEqual(["name-guess-only /users Users.list"]);
  });
});

describe("Ruby frontend: generated SDK runtimes (fixtures)", () => {
  it("reads openapi-generator's call_api with new_options (lob-ruby addresses_api.rb)", async () => {
    const model = await fixture("openapi-generator");
    expect(facts(model)).toContain("DELETE /addresses/{adr_id} AddressesApi.address_delete_with_http_info literal/local");
    expect(model.unread).toEqual([]);
  });

  it("reads swagger-codegen's call_api with keyword options (brevo-ruby account_api.rb)", async () => {
    const model = await fixture("swagger-codegen");
    expect(facts(model)).toContain("GET /account AccountApi.get_account_with_http_info literal/local");
    expect(model.unread).toEqual([]);
  });

  it("reads HTTParty's self.class.send(verb, url) and a request object built by a class method (razorpay-ruby request.rb)", async () => {
    const model = await fixture("razorpay");
    expect(facts(model)).toEqual(["GET /v1/{entity_name}/{id} Request.fetch summary/summary", "GET /v1/{entity_name}/{url} Request.get summary/summary"]);
    const fetch = model.methods.find((method) => method.impl === "Customer.fetch");
    expect(fetch?.routes?.map((route) => route.path)).toEqual(["/v1/{entity_name}/{id}"]);
  });

  it("reads HTTParty.send(@verb.to_sym, url) through a Request object (resend-ruby), with the base URL from ENV[...] || default", async () => {
    const model = await fixture("resend");
    // ENV["RESEND_BASE_URL"] || "https://api.resend.com/" lowers to ENV.fetch(name, default), the env builtin.
    expect(facts(model)).toEqual([
      "POST /emails Emails.send summary/summary",
      "GET /emails/{email_id} Emails.get summary/summary",
      "GET /emails Emails.get summary/summary",
      "PATCH /emails/{email_id} Emails.update summary/summary",
    ]);
    // Request.perform is public and takes its path as a parameter, so its own site stays dynamic.
    expect(unread(model)).toEqual(["dynamic-path - Request.perform"]);
  });
});

describe("Ruby frontend: receiverless calls", () => {
  it("a receiverless `get` in a class that includes HTTParty is a call on self", async () => {
    const model = await read({
      "lib/items.rb": lines("require 'httparty'", "class Items", "  include HTTParty", "  def self.all", "    get('/items')", "  end", "end"),
    });
    expect(shapes(model)).toEqual(["GET /items"]);
  });

  it("a mixin module's receiverless `get` binds the one includer's inherited method (octokit Client::Repositories and Connection)", async () => {
    const model = await read({
      "lib/kit/connection.rb": lines("require 'faraday'", "module Kit", "  module Connection", "    def get(url)", "      @conn = Faraday.new(url: 'https://api.example.com')", "      @conn.get(url)", "    end", "  end", "end"),
      "lib/kit/repositories.rb": lines("module Kit", "  module Repositories", "    def repo(name)", '      get("repos/#{name}")', "    end", "  end", "end"),
      "lib/kit/client.rb": lines("require_relative 'connection'", "require_relative 'repositories'", "module Kit", "  class Client", "    include Kit::Connection", "    include Kit::Repositories", "  end", "end"),
    });
    expect(shapes(model)).toContain("GET /repos/{name}");
  });
});

describe("Ruby frontend: Speakeasy runtime helpers", () => {
  it("reads Utils.template_url as the base URL and Utils.generate_url's template (clerk-sdk-ruby@be1817ef, MIT, emailsmstemplates.rb 56-105, trimmed)", async () => {
    // Before these helpers, every clerk URL went through regex bodies the evaluator cannot follow: 0 of 252.
    const model = await read({
      ".speakeasy/gen.lock": 'speakeasyVersion: "1.800.0"\n',
      "lib/clerk/templates.rb": lines(
        "# Code generated by Speakeasy (https://speakeasy.com). DO NOT EDIT.",
        "require 'faraday'",
        "module Clerk",
        "  class Templates",
        "    def list(template_type)",
        "      url, params = @sdk_configuration.get_server_details",
        "      base_url = Utils.template_url(url, params)",
        "      url = Utils.generate_url(",
        "        Models::Operations::GetTemplateListRequest,",
        "        base_url,",
        "        '/templates/{template_type}',",
        "        request",
        "      )",
        "      connection = @sdk_configuration.client.dup",
        "      connection.get(url)",
        "    end",
        "  end",
        "end",
      ),
    });
    expect(shapes(model)).toEqual(["GET /templates/{template_type}"]);
  });
});

describe("Ruby frontend: strings, control flow and declarations", () => {
  it("reads string forms: interpolation, single quotes, %q and %Q, squiggly heredocs, format, %, << and +", async () => {
    const model = await read({
      "a.rb": lines(
        "require 'faraday'",
        "class S",
        "  BASE = '/v1'.freeze",
        "  def a(id)",
        "    path = <<~PATH.strip",
        "      /h/#{id}/x",
        "    PATH",
        "    conn.get(path)",
        "  end",
        "  def b(id)",
        "    conn.get(%Q(/q/#{id}) + %q(/r))",
        "  end",
        "  def c(id)",
        "    conn.get(format('/c/%s', id))",
        "  end",
        "  def d(id)",
        "    conn.get('/d/%s' % [id])",
        "  end",
        "  def e(id)",
        "    path = BASE + '/e'",
        '    path << "/#{id}"',
        "    conn.get(path)",
        "  end",
        "  def f",
        "    conn.get('/it\\'s')",
        "  end",
        // PostHog/posthog-ruby emails.rb: STATUS_PATH = '/api/.../emails/%<message_id>s/' and format(STATUS_PATH, message_id: id).
        "  STATUS = '/g/%<message_id>s/'",
        "  def g(id)",
        "    conn.get(format(STATUS, message_id: id))",
        "  end",
        "  def h(id)",
        "    conn.get(format('/k/%{key}', key: id))",
        "  end",
        "end",
      ),
    });
    expect(shapes(model)).toEqual(["GET /h/{id}/x", "GET /q/{id}/r", "GET /c/{id}", "GET /d/{id}", "GET /v1/e/{id}", "GET /it's", "GET /g/{id}", "GET /k/{id}"]);
  });

  it("reads if/elsif/else, case/when, unless, a ternary, begin/rescue and a block", async () => {
    const model = await read({
      "a.rb": lines(
        "require 'faraday'",
        "class F",
        "  def a(kind, id)",
        "    if kind == 'user'",
        '      path = "/users/#{id}"',
        "    elsif kind == :team",
        '      path = "/teams/#{id}"',
        "    else",
        "      path = '/other'",
        "    end",
        "    conn.get(path)",
        "  end",
        "  def b(m)",
        "    case m",
        "    when :get then conn.get('/b')",
        "    when :post then conn.post('/b')",
        "    end",
        "  end",
        "  def c(flag)",
        "    path = flag ? '/c/on' : '/c/off'",
        "    conn.delete(path) unless flag.nil?",
        "  end",
        "  def d(ids)",
        "    begin",
        '      ids.each { |id| conn.put("/d/#{id}") }',
        "    rescue StandardError => e",
        "      conn.post('/d/errors')",
        "    end",
        "  end",
        "end",
      ),
    });
    expect(shapes(model)).toEqual(["GET /users/{id}", "GET /teams/{id}", "GET /other", "GET /b", "POST /b", "DELETE /c/on", "DELETE /c/off", "PUT /d/{id}", "POST /d/errors"]);
  });

  it('follows a verb parameter through a guard: the wrapper\'s `if type == "GET"` arm runs only for GET (jotform-api-ruby style)', async () => {
    const model = await read({
      "a.rb": lines(
        'require "net/http"',
        "class J",
        '  def _execute(endpoint, parameters = nil, type = "GET")',
        '    url = "https://api.j.test/" + endpoint',
        '    if type == "GET"',
        "      response = Net::HTTP.get_response(url)",
        '    elsif type == "POST"',
        "      response = Net::HTTP.post_form(url, parameters)",
        "    end",
        "    response",
        "  end",
        "  def _get(endpoint, parameters = [])",
        '    return _execute(endpoint, parameters, "GET")',
        "  end",
        "  def _post(endpoint, parameters = [])",
        '    return _execute(endpoint, parameters, "POST")',
        "  end",
        "  def get_user",
        '    _get("user")',
        "  end",
        "  def create_webhook(id, url)",
        '    _post("form/" + id + "/webhooks", { "webhookURL" => url })',
        "  end",
        "end",
      ),
    });
    expect(facts(model)).toEqual(["GET /user J.get_user summary/summary", "POST /form/{id}/webhooks J.create_webhook summary/summary"]);
  });

  it("reads a class constant, a mixin's method, super, an attr_reader, a path template filled with []= and a module with class << self", async () => {
    const model = await read({
      "lib/m.rb": 'require "faraday"\nrequire_relative "m/paths"\nrequire_relative "m/api"\n',
      "lib/m/paths.rb": lines("module M", "  module Paths", "    def user_path(id)", '      "/users/#{id}"', "    end", "  end", "end"),
      "lib/m/api.rb": lines(
        "module M",
        "  class Base",
        "    attr_reader :conn",
        "    def list(path)",
        "      conn.get(path)",
        "    end",
        "  end",
        "  class Api < Base",
        "    include M::Paths",
        "    LIMITS = '/limits'.freeze",
        "    def user(id)",
        "      conn.get(user_path(id))",
        "    end",
        "    def limits",
        "      conn.get(LIMITS)",
        "    end",
        "    def list(team)",
        '      super("/teams/#{team}/members")',
        "    end",
        "  end",
        "  module Tasks",
        "    class << self",
        "      def tag(task_gid)",
        "        path = '/tasks/{task_gid}/addTag'",
        "        path['{task_gid}'] = task_gid",
        "        api = Api.new",
        "        api.conn.post(path)",
        "      end",
        "    end",
        "  end",
        "end",
      ),
    });
    expect(shapes(model)).toEqual(["GET /users/{id}", "GET /limits", "GET /teams/{team}/members", "POST /tasks/{task_gid}/addTag"]);
  });

  it("lowers requires to imports, modules to namespaces, mixins to bases and members to the class", async () => {
    const lowered = await lower({
      "lib/k.rb": lines(
        "require 'faraday'",
        "require_relative 'k/version'",
        "module K",
        "  module Api",
        "    class Users < Base",
        "      include Helpers",
        "      extend Forwardable",
        "      attr_reader :conn",
        "      PATH = '/users'.freeze",
        "      def initialize(conn)",
        "        @conn = conn",
        "      end",
        "      def self.build; new(nil); end",
        "      def get(id, *rest, page: 1, **opts)",
        "        conn",
        "      end",
        "    end",
        "  end",
        "end",
      ),
    });
    const users = lowered.classes.find((cls) => cls.name === "Users")!;
    expect(users.id).toBe("lib/k.rb#K.Api.Users");
    expect(users.bases).toEqual(["Base", "Helpers", "Forwardable"]);
    expect(plain(users.constants)).toEqual({ PATH: { k: "lit", v: "/users" } });
    expect(users.fields.map((field) => field.name)).toEqual(["conn"]);
    expect(lowered.imports.filter((imp) => imp.file === "lib/k.rb").map((imp) => `${imp.local} ${imp.from} ${imp.imported}`)).toEqual(["Faraday faraday Faraday", "require:./k/version ./k/version *"]);
    const get = lowered.fns.find((fn) => fn.id === "lib/k.rb#K.Api.Users.get")!;
    expect(get.params.map((param) => `${param.name}${param.variadic ? "*" : ""}${param.keyword ? "k" : ""}`)).toEqual(["id", "rest*", "pagek", "opts*k"]);
    expect(plain(get.returns)).toEqual([{ k: "field", obj: { k: "var", name: "self" }, name: "conn" }]);
    expect(lowered.fns.find((fn) => fn.id === "lib/k.rb#K.Api.Users.build")!.isStatic).toBe(true);
  });

  it("lowers a symbol to a literal, a hash to an object and %w and %i to arrays of literals", async () => {
    const lowered = await lower({ "a.rb": "class H\n  def h\n    { method: :get, 'path' => '/x', list: %w[a b], syms: %i[c] }\n  end\nend\n" });
    const values = plain(lowered.fns.find((fn) => fn.name === "h")!.returns) as Expr[];
    expect(values).toEqual([
      {
        k: "obj",
        entries: [
          { key: "method", value: { k: "lit", v: "get" } },
          { key: "path", value: { k: "lit", v: "/x" } },
          { key: "list", value: { k: "arr", items: [{ k: "lit", v: "a" }, { k: "lit", v: "b" }] } },
          { key: "syms", value: { k: "arr", items: [{ k: "lit", v: "c" }] } },
        ],
        spreads: [],
      },
    ]);
  });
});

describe("Ruby frontend: dynamic dispatch", () => {
  it("never reads a request through send or public_send: a path among the arguments is an unread site", async () => {
    const model = await read({
      "a.rb": lines("class D", "  def a(id)", '    send(:get, "/x/#{id}")', "  end", "  def b", "    public_send(:post, '/a/b')", "  end", "  define_method(:c) { request(:get, '/c/d') }", "end"),
    });
    expect(facts(model)).toEqual([]);
    expect(unread(model)).toEqual(["unresolved-callee /x D.a", "unresolved-callee /a/b D.b"]);
  });

  it("does not count a send that sets or reads attributes (generated models' build_from_hash) as an unread request site", async () => {
    const model = await read({
      "a.rb": lines(
        "class Model",
        "  def build_from_hash(attributes)",
        "    self.class.attribute_map.each_pair do |key, _|",
        '      self.send("#{key}=", attributes[key])',
        "    end",
        "  end",
        "  def to_hash",
        "    hash = {}",
        "    self.class.attribute_map.each_pair { |attr, param| hash[param] = self.send(attr) }",
        "    hash",
        "  end",
        "end",
      ),
    });
    expect(model.unread).toEqual([]);
  });
});

describe("Ruby frontend: size", () => {
  it("lowers a 5,000-line file and deep nesting without overflowing the stack", async () => {
    const methods: string[] = [];
    for (let index = 0; index < 1250; index++) methods.push(`  def m${index}(id)`, `    conn.get("/r${index}/#{id}")`, "  end", "");
    const depth = 3000;
    const nested = `  def deep\n    x = ${"(".repeat(depth)}'/deep'${")".repeat(depth)}\n    y = ${Array.from({ length: depth }, (_, index) => `'/s${index}'`).join(" + ")}\n    conn.get(x)\n  end\n`;
    const ifs = `  def ifs(a)\n${"    if a\n".repeat(400)}      conn.get('/ifs')\n${"    end\n".repeat(400)}  end\n`;
    const text = `require 'faraday'\nclass Big\n${methods.join("\n")}${nested}${ifs}end\n`;
    expect(text.split("\n").length).toBeGreaterThan(5000);
    const found = shapes(await read({ "big.rb": text }));
    expect(found).toContain("GET /r0/{id}");
    expect(found).toContain("GET /r1249/{id}");
    expect(found).toContain("GET /deep");
    expect(found).toContain("GET /ifs");
  });
});

describe("Ruby frontend: the Ruby cases of the routes tests, on the new path", () => {
  it("OLD 9 routes from test/fixtures/fleet/ruby; NEW the seven Net::HTTP sites through URI.parse (createFormWebhook is GET: the fixture sends get_response for every type), and the two verbs on the untyped @conn are name-guess-only", async () => {
    const model = await read(fixtureFiles(resolve("test/fixtures/fleet/ruby")));
    expect(facts(model)).toEqual([
      "GET /user Formo.getUser summary/summary",
      "GET /user/forms Formo.getForms summary/summary",
      "GET /user/history Formo.getHistory summary/summary",
      "GET /user/logout Formo.logoutUser summary/summary",
      "GET /form/{formID} Formo.getForm summary/summary",
      "GET /form/{formID}/questions Formo.getFormQuestions summary/summary",
      "GET /form/{formID}/webhooks Formo.createFormWebhook summary/summary",
    ]);
    expect(unread(model)).toEqual([
      "name-guess-only /form Formo.deleteForm",
      "name-guess-only /form Formo.renameForm",
    ]);
  });

  it("OLD the routes view kept the old extractor's coverage (8 public methods, 8 reached) and its two wrappers; NEW with the old extractor off the client graph counts the nine API methods and no wrapper is named", async () => {
    const view = toRouteExtraction((await readSdk(resolve("test/fixtures/fleet/ruby"), { languages: ["ruby"], legacy: "off" })).model);
    // initialize is Ruby's constructor, never a public method (src/read/graph/client-graph.ts).
    expect(view.coverage).toMatchObject({ publicMethods: 9, reached: 9, ratio: 1 });
    expect(view.wrappers).toEqual([]);
  });

  it("OLD a symbol verb on an untyped @conn and a Net::HTTP verb class read without requires; NEW they need the library's require (a sink row is never bound by name alone)", async () => {
    const source = 'class A\n  def a(id)\n    @conn.run_request(:patch, "/things/#{id}", nil, nil)\n  end\n  def b\n    Net::HTTP::Delete.new("/things/1")\n  end\nend';
    const bare = await read({ "x.rb": source });
    expect(facts(bare)).toEqual([]);
    expect(unread(bare)).toEqual(["unresolved-callee /things A.a"]);
    const required = await read({ "x.rb": `require "faraday"\nrequire "net/http"\n${source}` });
    expect(shapes(required)).toEqual(["PATCH /things/{id}", "DELETE /things/1"]);
  });

  it("reads no server route registration as a client call (OLD and NEW: no request)", async () => {
    const model = await read({
      "x.rb": 'app.routes.append do\n  post "/rails/action_mailbox/resend/inbound_emails",\n       to: "action_mailbox/ingresses/resend/inbound_emails#create",\n       as: :rails_resend_inbound_emails\nend\nget "/status" do\n  "ok"\nend\n',
    });
    expect(facts(model)).toEqual([]);
  });

  it("OLD a lowercase verb passed to Resend::Request.new read as POST /emails and GET /emails/{email_id}; NEW without the Request class in the snippet the calls bind to nothing and give no fact", async () => {
    const source = [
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
    ].join("\n");
    expect(facts(await read({ "emails.rb": source }))).toEqual([]);
  });

  it("OLD GET /ping from a bare verb on `connection`; NEW the connection is no known library object, so the site is name-guess-only and the five opaque Mailer calls are no request", async () => {
    const model = await read({
      "emails.rb": [
        "module Acme",
        "  module Emails",
        "    class << self",
        "      def send(params) Mailer.deliver_now(:emails, params, :create) end",
        "      def get(id) Mailer.deliver_now(:emails, id, :read) end",
        "      def list(opts) Mailer.deliver_now(:emails, opts, :index) end",
        "      def cancel(id) Mailer.deliver_now(:emails, id, :cancel) end",
        "      def update(params) Mailer.deliver_now(:emails, params, :update) end",
        '      def ping() connection.get("/ping") end',
        "    end",
        "  end",
        "end",
      ].join("\n"),
    });
    expect(facts(model)).toEqual([]);
    expect(unread(model)).toEqual(["name-guess-only /ping Emails.ping"]);
  });
});
