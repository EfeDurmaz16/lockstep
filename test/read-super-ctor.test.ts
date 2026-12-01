// A base constructor's stored fields reach the subclass that calls it through super(...) or
// parent::__construct(...). Every tree-sitter frontend lowers the instance to `self`, so the evaluator
// must store the base constructor's fields as self.<key> too; with `this.<key>` or `$this.<key>` the
// body's self.<key> read finds nothing and the path is a dynamic-path unread site.
import { describe, expect, it } from "vitest";
import type { RequestFact } from "../src/read/model.js";
import { readSnippet } from "./helpers/read.js";

const routes = (facts: readonly RequestFact[]): string[] => [...new Set(facts.map((fact) => `${fact.verb} ${fact.pathTemplate}`))].sort();

describe("a base constructor's field set through super(...)", () => {
  it("Java: super(\"/v1/widgets\") sets the base's prefix field", async () => {
    const facts = await readSnippet("java", {
      "src/Base.java": ["public class Base {", "  protected String prefix;", "  public Base(String p) { this.prefix = p; }", "}", ""].join("\n"),
      "src/Widgets.java": [
        "import kong.unirest.Unirest;",
        "public class Widgets extends Base {",
        '  public Widgets() { super("/v1/widgets"); }',
        '  public Object list() { return Unirest.get("https://api.example.com" + this.prefix).asJson(); }',
        "  public static Object run() { return new Widgets().list(); }",
        "}",
        "",
      ].join("\n"),
    });
    expect(routes(facts)).toContain("GET /v1/widgets");
  });

  it("C#: : base(\"/v1/widgets\") sets the base's prefix field", async () => {
    const facts = await readSnippet("csharp", {
      "Base.cs": [
        "using System.Net.Http;",
        "namespace Acme {",
        "  public class Base {",
        "    protected readonly HttpClient _http = new HttpClient();",
        "    protected string Prefix;",
        "    public Base(string p) { this.Prefix = p; }",
        "  }",
        "}",
        "",
      ].join("\n"),
      "Widgets.cs": [
        "using System.Net.Http;",
        "namespace Acme {",
        "  public class Widgets : Base {",
        '    public Widgets() : base("/v1/widgets") { }',
        "    public Task<HttpResponseMessage> List() { return _http.GetAsync(this.Prefix); }",
        "    public static Task<HttpResponseMessage> Run() { return new Widgets().List(); }",
        "  }",
        "}",
        "",
      ].join("\n"),
    });
    expect(routes(facts)).toContain("GET /v1/widgets");
  });

  it("PHP: parent::__construct('/v1/widgets') sets the base's prefix field", async () => {
    const facts = await readSnippet("php", {
      "src/Base.php": [
        "<?php",
        "namespace Acme;",
        "use GuzzleHttp\\Client;",
        "class Base {",
        "  protected Client $client;",
        "  protected string $prefix;",
        "  public function __construct(string $p) { $this->client = new Client(); $this->prefix = $p; }",
        "}",
      ].join("\n"),
      "src/Widgets.php": [
        "<?php",
        "namespace Acme;",
        "use GuzzleHttp\\Client;",
        "class Widgets extends Base {",
        "  public function __construct() { parent::__construct('/v1/widgets'); }",
        "  public function list() { return $this->client->request('GET', $this->prefix); }",
        "  public static function run() { return (new Widgets())->list(); }",
        "}",
      ].join("\n"),
    });
    expect(routes(facts)).toContain("GET /v1/widgets");
  });

  it("Ruby: super('/v1/widgets') sets the base's @prefix", async () => {
    const facts = await readSnippet("ruby", {
      "lib/acme/base.rb": ["require 'faraday'", "module Acme", "  class Base", "    def initialize(prefix)", "      @prefix = prefix", '      @conn = Faraday.new(url: "https://x.test")', "    end", "  end", "end", ""].join("\n"),
      "lib/acme/widgets.rb": [
        "require 'faraday'",
        "module Acme",
        "  class Widgets < Base",
        "    def initialize",
        "      super('/v1/widgets')",
        "    end",
        "    def list",
        "      @conn.get(@prefix)",
        "    end",
        "    def self.run",
        "      Widgets.new.list",
        "    end",
        "  end",
        "end",
        "",
      ].join("\n"),
    });
    expect(routes(facts)).toContain("GET /v1/widgets");
  });

  it("Java and PHP: the subclass constructor reads the field super(...) stored (self.prefix after the call)", async () => {
    const java = await readSnippet("java", {
      "src/Base.java": ["public class Base {", "  protected String prefix;", "  public Base(String p) { this.prefix = p; }", "}", ""].join("\n"),
      "src/Widgets.java": [
        "import kong.unirest.Unirest;",
        "public class Widgets extends Base {",
        "  private String path;",
        '  public Widgets() { super("/v1"); this.path = this.prefix + "/widgets"; }',
        '  public Object list() { return Unirest.get("https://api.example.com" + this.path).asJson(); }',
        "  public static Object run() { return new Widgets().list(); }",
        "}",
        "",
      ].join("\n"),
    });
    expect(routes(java)).toContain("GET /v1/widgets");
    const php = await readSnippet("php", {
      "src/Base.php": ["<?php", "namespace Acme;", "use GuzzleHttp\\Client;", "class Base {", "  protected Client $client;", "  protected string $prefix;", "  public function __construct(string $p) { $this->client = new Client(); $this->prefix = $p; }", "}"].join("\n"),
      "src/Widgets.php": [
        "<?php",
        "namespace Acme;",
        "use GuzzleHttp\\Client;",
        "class Widgets extends Base {",
        "  private string $path;",
        "  public function __construct() { parent::__construct('/v1'); $this->path = $this->prefix . '/widgets'; }",
        "  public function list() { return $this->client->request('GET', $this->path); }",
        "  public static function run() { return (new Widgets())->list(); }",
        "}",
      ].join("\n"),
    });
    expect(routes(php)).toContain("GET /v1/widgets");
  });
});
