import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import type { LanguageId } from "../src/lang.js";
import type { Expr } from "../src/read/facts.js";
import { listSourceFiles, type SourceFile } from "../src/read/files.js";
import { GRAMMAR_PINS } from "../src/read/frontends/grammars.js";
import { lastSegment, stripIndent, unescapeSingleQuoted, unescapeString, verbatimBody } from "../src/read/frontends/maps/kit.js";
import { CSHARP_MAP } from "../src/read/frontends/maps/csharp.js";
import { GO_MAP } from "../src/read/frontends/maps/go.js";
import { JAVA_MAP } from "../src/read/frontends/maps/java.js";
import { PHP_MAP } from "../src/read/frontends/maps/php.js";
import { RUBY_MAP } from "../src/read/frontends/maps/ruby.js";
import { PYTHON_MAP } from "../src/read/frontends/python.js";
import { lowerTree, nodeMapFor, treeSitterFrontend, treeSitterLanguages, type NodeMap } from "../src/read/frontends/treesitter.js";

const scratch = mkdtempSync(join(tmpdir(), "lockstep-treesitter-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

function source(rel: string, text: string, language: LanguageId): SourceFile {
  const path = join(scratch, rel);
  writeFileSync(path, text);
  return { path, rel, language, bytes: Buffer.byteLength(text), built: false, generatedHeader: false };
}

function fixture(name: string, language: LanguageId): SourceFile[] {
  return listSourceFiles(join(import.meta.dirname, "fixtures", "read", name), { languages: [language] }).files.filter((file) => file.language === language);
}

/** How many calls are nested inside each other through their first argument, counted without recursion. */
function callDepth(expr: Expr): number {
  let depth = 0;
  let current: Expr | undefined = expr;
  while (current?.k === "call") {
    depth += 1;
    current = current.args[0]?.value;
  }
  return depth;
}

describe("tree-sitter walker", () => {
  it("lowers 20,000 nested calls and a 50,000-term concatenation without using the JavaScript stack", async () => {
    const calls = 20_000;
    const terms = 50_000;
    const text = [
      "def deep():",
      `    return ${"f(".repeat(calls)}1${")".repeat(calls)}`,
      "",
      "def long(x):",
      `    return "/a"${" + x".repeat(terms)}`,
      "",
    ].join("\n");
    const lowered = await lowerTree("python", [source("deep.py", text, "python")]);
    expect(lowered.facts.errors).toEqual([]);
    const deep = lowered.facts.fns.find((fn) => fn.name === "deep")!;
    expect(deep.calls).toHaveLength(calls);
    expect(callDepth(deep.returns[0]!)).toBe(calls);
    // Source order: the outermost call starts first.
    expect(deep.calls[0]!.expr).toBe(deep.returns[0]);
    const long = lowered.facts.fns.find((fn) => fn.name === "long")!;
    const value = long.returns[0]!;
    expect(value.k).toBe("concat");
    expect(value.k === "concat" ? value.parts.length : 0).toBe(terms + 1);
  });

  it("walks 3,000 nested blocks with an explicit stack", async () => {
    const depth = 3_000;
    const text = ["package deep", "", "func Deep(x bool) string {", "\tpath := \"/top\"", `${"\tif x {\n".repeat(depth)}\t\tpath = "/deep"\n${"\t}\n".repeat(depth)}\treturn path`, "}", ""].join("\n");
    const lowered = await lowerTree("go", [source("deep.go", text, "go")]);
    expect(lowered.facts.errors).toEqual([]);
    const fn = lowered.facts.fns.find((entry) => entry.name === "Deep")!;
    const inner = fn.assigns.find((assign) => assign.value.k === "lit" && assign.value.v === "/deep")!;
    expect(inner.at.line).toBe(5 + depth);
    expect(inner.branch).toBeGreaterThan(0);
    expect(inner.arm).toBe(0);
  });

  it("records syntax errors with their line and still lowers the rest of the file", async () => {
    const lowered = await lowerTree("python", fixture("python/broken", "python"));
    expect(lowered.facts.errors.length).toBeGreaterThan(0);
    for (const error of lowered.facts.errors) expect(error).toMatchObject({ file: "broken.py", reason: expect.stringMatching(/^syntax error/) });
    expect(lowered.facts.errors.map((error) => error.line)).toContain(9);
    const names = lowered.facts.fns.map((fn) => fn.name);
    expect(names).toContain("before");
    expect(names).toContain("after");
    const after = lowered.facts.fns.find((fn) => fn.name === "after")!;
    expect(after.calls.map((call) => call.at.line)).toEqual([14]);
  });

  it("answers a missing grammar with a typed skip, never a throw", async () => {
    const files = [source("one.py", "x = 1\n", "python"), source("two.py", "y = 2\n", "python")];
    const changed = await lowerTree("python", files, { pins: { python: { ...GRAMMAR_PINS.python!, sha256: "0".repeat(64) } } });
    expect(changed.grammarMissing).toMatch(/has sha256 .* not the pinned 000000000000/);
    expect(changed.skipped).toEqual([
      { file: "one.py", bytes: 6, reason: "grammar-missing" },
      { file: "two.py", bytes: 6, reason: "grammar-missing" },
    ]);
    expect(changed.facts.fns).toEqual([]);
    expect(changed.facts.errors.map((error) => error.reason)).toEqual([expect.stringMatching(/^grammar-missing: /), expect.stringMatching(/^grammar-missing: /)]);

    const ruby = await lowerTree("ruby", [source("client.rb", "def get; end\n", "ruby")], { pins: {} });
    expect(ruby.grammarMissing).toBe("no tree-sitter grammar is pinned for Ruby");
    expect(ruby.skipped).toEqual([{ file: "client.rb", bytes: 13, reason: "grammar-missing" }]);
    const typescript = await lowerTree("ts", [source("client.ts", "export {};\n", "ts")]);
    expect(typescript.grammarMissing).toBe("no tree-sitter node map for ts");

    await expect(treeSitterFrontend("python").lower(files)).resolves.toMatchObject({ language: "python", files: ["one.py", "two.py"] });
  });

  it("finds a NodeMap by LanguageId, and lowers with a map it was handed (a new language is a new map)", async () => {
    expect(nodeMapFor("python")).toBe(PYTHON_MAP);
    expect(nodeMapFor("go")).toBe(GO_MAP);
    expect(nodeMapFor("java")).toBe(JAVA_MAP);
    expect(nodeMapFor("php")).toBe(PHP_MAP);
    expect(nodeMapFor("ruby")).toBe(RUBY_MAP);
    expect(nodeMapFor("csharp")).toBe(CSHARP_MAP);
    expect(nodeMapFor("ts")).toBeUndefined();
    expect(treeSitterLanguages()).toEqual(["python", "go", "java", "php", "ruby", "csharp"]);
    expect(treeSitterLanguages({ python: GRAMMAR_PINS.python! })).toEqual(["python"]);

    // A map the walker has never seen: functions and calls only, everything else falls through.
    const tiny: NodeMap = {
      language: "python",
      ignore: new Set(["comment"]),
      statements: {
        function_definition: (node, cx) => {
          cx.defineFunction({ name: cx.text(node.childForFieldName("name")!), node, params: [], visibility: "public", body: node.childForFieldName("body") });
        },
      },
      expressions: {
        call: {
          kids: (node) => [node.childForFieldName("function")],
          build: (node, kids, cx) => ({ k: "call", callee: kids[0]!, args: [], at: cx.at(node) }),
        },
        identifier: { build: (node, _kids, cx) => cx.ident(cx.text(node), node) },
      },
      assignedNames: () => [],
    };
    const text = ["def a():", "    if True:", "        while x:", "            send()", "", "top()", ""].join("\n");
    const lowered = await lowerTree("python", [source("tiny.py", text, "python")], { map: tiny });
    const a = lowered.facts.fns.find((fn) => fn.name === "a")!;
    expect(a.calls.map((call) => call.expr.k === "call" && call.expr.callee.k === "var" && call.expr.callee.name)).toEqual(["send"]);
    const module = lowered.facts.fns.find((fn) => fn.name === "<module>")!;
    expect(module).toMatchObject({ id: "tiny.py#<module>", visibility: "private" });
    expect(module.calls).toHaveLength(1);
  });

  it("costs one statement, not the file, when a rule throws", async () => {
    const failing: NodeMap = {
      ...PYTHON_MAP,
      statements: {
        ...PYTHON_MAP.statements,
        if_statement: () => {
          throw new Error("rule broke");
        },
      },
    };
    const text = ["import requests", "", "def a(x):", "    if x:", "        requests.get('/a')", "    return requests.get('/b')", ""].join("\n");
    const lowered = await lowerTree("python", [source("failing.py", text, "python")], { map: failing });
    expect(lowered.facts.errors).toEqual([{ file: "failing.py", line: 4, reason: "lowering failed: rule broke" }]);
    const a = lowered.facts.fns.find((fn) => fn.name === "a")!;
    expect(a.calls.map((call) => call.at.line)).toEqual([6]);
  });

  it("gives every function a unique id and keeps overloads apart", async () => {
    const text = ["def dup():", "    pass", "", "def dup():", "    pass", "", "class K:", "    def dup(self):", "        def dup():", "            pass", ""].join("\n");
    const lowered = await lowerTree("python", [source("ids.py", text, "python")]);
    expect(lowered.facts.fns.map((fn) => fn.id)).toEqual(["ids.py#dup", "ids.py#dup~2", "ids.py#K.dup", "ids.py#K.dup.dup"]);
    expect(lowered.facts.fns.map((fn) => fn.owner)).toEqual([undefined, undefined, "K", "K"]);
    expect(lowered.facts.classes[0]!.methods).toEqual(["ids.py#K.dup"]);
  });

  it("loads grammars only through grammars.ts and starts no child process", () => {
    const read = join(import.meta.dirname, "..", "src", "read");
    const maps = join(read, "frontends", "maps");
    const files = [join(read, "frontends", "treesitter.ts"), join(read, "frontends", "python.ts"), ...readdirSync(maps).map((name) => join(maps, name)), ...["python", "go", "java", "php", "ruby", "csharp"].map((name) => join(read, "sinks", `${name}.ts`))];
    for (const file of files) {
      const text = readFileSync(file, "utf8");
      expect(text, file).not.toMatch(/child_process|spawnSync|execFile|process\.env|\bfetch\(/);
      expect(text, file).not.toMatch(/Language\.load|Parser\.init|\.wasm\b/);
    }
  });
});

/** An Expr without its source positions, so a test states the shape alone. */
function bare(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(bare);
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).filter(([key]) => key !== "at").map(([key, item]) => [key, bare(item)]));
  return value;
}

const self = { k: "var", name: "self" };
const lit = (v: string) => ({ k: "lit", v });

async function lower(language: LanguageId, files: Record<string, string>) {
  const lowered = await lowerTree(language, Object.entries(files).map(([rel, text]) => source(rel, text, language)));
  expect(lowered.facts.errors).toEqual([]);
  return lowered.facts;
}

describe("tree-sitter walker, landing B shapes", () => {
  it("Java: a class with a static constant, a constructor-set field and a method that concatenates a path and calls through the field", async () => {
    const facts = await lower("java", {
      "Emails.java": [
        "package com.acme;",
        "",
        "public class Emails {",
        '  private static final String PATH = "/emails/";',
        "  private final Client client;",
        "",
        "  public Emails(Client client) {",
        "    this.client = client;",
        "  }",
        "",
        '  @GET("emails/{id}")',
        "  public Response get(String id) {",
        '    String path = PATH + id + "/events";',
        '    return client.send("GET", path);',
        "  }",
        "}",
        "",
      ].join("\n"),
    });
    const cls = facts.classes.find((item) => item.name === "Emails")!;
    expect(cls).toMatchObject({ id: "Emails.java#Emails", exported: true, methods: ["Emails.java#Emails.<init>", "Emails.java#Emails.get"] });
    expect(bare(cls.constants)).toEqual({ PATH: lit("/emails/") });
    expect(bare(cls.fields)).toEqual([{ name: "client", type: "Client", value: { k: "param", index: 0, name: "client" } }]);
    const get = facts.fns.find((fn) => fn.name === "get")!;
    expect(get).toMatchObject({ id: "Emails.java#Emails.get", owner: "Emails", visibility: "public", isStatic: false, params: [{ name: "id", index: 0, type: "String", variadic: false, keyword: false }] });
    // PATH and client are bare names of class members: they read as members of self.
    expect(bare(get.assigns.map((assign) => [assign.target, assign.value]))).toEqual([["path", { k: "concat", parts: [{ k: "field", obj: self, name: "PATH" }, { k: "param", index: 0, name: "id" }, lit("/events")] }]]);
    expect(bare(get.calls.map((call) => call.expr))).toEqual([{ k: "call", callee: { k: "field", obj: { k: "field", obj: self, name: "client" }, name: "send" }, args: [{ value: lit("GET") }, { value: { k: "var", name: "path" } }] }]);
    expect(bare(get.annotations)).toEqual([{ name: "GET", args: [{ value: lit("emails/{id}") }] }]);
  });

  it("Java: interfaces with body-less annotated methods, enums with constructor values, nested classes and an outer constant", async () => {
    const facts = await lower("java", {
      "Api.java": [
        "interface EmailsApi {",
        '  @POST("emails") Call<Email> send(@Body Email body, @Path("id") String id);',
        "}",
        "enum Verb {",
        '  GET("get"), POST("post"), RAW;',
        "  private final String value;",
        "  Verb(String value) { this.value = value; }",
        "}",
        "class Outer {",
        '  static final String BASE = "/v1";',
        "  static class Inner {",
        '    String path() { return BASE + "/x"; }',
        "  }",
        "}",
        "",
      ].join("\n"),
    });
    const send = facts.fns.find((fn) => fn.name === "send")!;
    expect(send).toMatchObject({ id: "Api.java#EmailsApi.send", owner: "EmailsApi", calls: [], returns: [] });
    expect(bare(send.annotations)).toEqual([
      { name: "POST", args: [{ value: lit("emails") }] },
      { name: "Body", args: [{ name: "param", value: lit("body") }] },
      { name: "Path", args: [{ value: lit("id") }, { name: "param", value: lit("id") }] },
    ]);
    expect(facts.enums).toEqual([{ id: "Api.java#Verb", name: "Verb", file: "Api.java", members: { GET: "get", POST: "post", RAW: "RAW" } }]);
    expect(facts.classes.find((cls) => cls.name === "Verb")!.methods).toEqual(["Api.java#Verb.<init>"]);
    const path = facts.fns.find((fn) => fn.name === "path")!;
    expect(path).toMatchObject({ id: "Api.java#Outer.Inner.path", owner: "Inner" });
    // A constant of the enclosing class reads through that class's name, not through self.
    expect(bare(path.returns)).toEqual([{ k: "concat", parts: [{ k: "field", obj: { k: "var", name: "Outer" }, name: "BASE" }, lit("/x")] }]);
  });

  it("PHP: a class in a namespace with a class constant, an attribute and a method that interpolates a path", async () => {
    const facts = await lower("php", {
      "Emails.php": [
        "<?php",
        "namespace Acme\\Api;",
        "",
        "class Emails extends Resource",
        "{",
        "    const PATH = '/emails';",
        "    public static $version = 'v1';",
        "    private $client;",
        "",
        "    #[Route('/emails/{id}', methods: 'GET')]",
        "    public function get($id)",
        "    {",
        '        $path = self::PATH . "/{$id}/events/$id";',
        "        return $this->client->request('GET', $path);",
        "    }",
        "}",
        "",
      ].join("\n"),
    });
    const cls = facts.classes.find((item) => item.name === "Emails")!;
    expect(cls).toMatchObject({ id: "Emails.php#Acme.Api.Emails", bases: ["Resource"], methods: ["Emails.php#Acme.Api.Emails.get"] });
    expect(bare(cls.constants)).toEqual({ PATH: lit("/emails"), version: lit("v1") });
    expect(bare(cls.fields)).toEqual([{ name: "client" }]);
    const get = facts.fns.find((fn) => fn.name === "get")!;
    expect(get).toMatchObject({ id: "Emails.php#Acme.Api.Emails.get", owner: "Emails", params: [{ name: "id", index: 0 }] });
    const id = { k: "param", index: 0, name: "id" };
    expect(bare(get.assigns.map((assign) => [assign.target, assign.value]))).toEqual([["path", { k: "concat", parts: [{ k: "field", obj: self, name: "PATH" }, lit("/"), id, lit("/events/"), id] }]]);
    expect(bare(get.calls.map((call) => call.expr))).toEqual([{ k: "call", callee: { k: "field", obj: { k: "field", obj: self, name: "client" }, name: "request" }, args: [{ value: lit("GET") }, { value: { k: "var", name: "path" } }] }]);
    expect(bare(get.annotations)).toEqual([{ name: "Route", args: [{ value: lit("/emails/{id}") }, { name: "methods", value: lit("GET") }] }]);
  });

  it("PHP: a file-scoped namespace holds the rest of the file, and a backed enum is an EnumIR", async () => {
    const facts = await lower("php", {
      "Verb.php": ["<?php", "namespace Acme;", "", "enum Verb: string", "{", "    case Get = 'GET';", "    case Post = 'POST';", "}", "", "function helper() { return Verb::Get; }", ""].join("\n"),
    });
    expect(facts.enums).toEqual([{ id: "Verb.php#Verb", name: "Verb", file: "Verb.php", members: { Get: "GET", Post: "POST" } }]);
    expect(facts.classes.map((cls) => cls.id)).toEqual(["Verb.php#Acme.Verb"]);
    expect(facts.fns.map((fn) => fn.id)).toEqual(["Verb.php#Acme.helper"]);
  });

  it("Ruby: a class inside a module with a constant and a method that interpolates a path", async () => {
    const facts = await lower("ruby", {
      "emails.rb": [
        "module Acme",
        "  class Emails < Resource",
        '    PATH = "/emails"',
        "",
        "    def get(id, opts = {})",
        "      path = \"#{PATH}/#{id}\" + '/events\\n'",
        "      @client.request(:get, path)",
        "    end",
        "  end",
        "end",
        "",
      ].join("\n"),
    });
    const cls = facts.classes.find((item) => item.name === "Emails")!;
    expect(cls).toMatchObject({ id: "emails.rb#Acme.Emails", bases: ["Resource"], methods: ["emails.rb#Acme.Emails.get"] });
    expect(bare(cls.constants)).toEqual({ PATH: lit("/emails") });
    const get = facts.fns.find((fn) => fn.name === "get")!;
    expect(get).toMatchObject({ id: "emails.rb#Acme.Emails.get", owner: "Emails", params: [{ name: "id", index: 0 }, { name: "opts", index: 1 }] });
    // A single-quoted '\n' is a backslash and an n.
    expect(bare(get.assigns.map((assign) => [assign.target, assign.value]))).toEqual([["path", { k: "concat", parts: [{ k: "field", obj: self, name: "PATH" }, lit("/"), { k: "param", index: 0, name: "id" }, lit("/events\\n")] }]]);
    expect(bare(get.calls.map((call) => call.expr))).toEqual([{ k: "call", callee: { k: "field", obj: { k: "field", obj: self, name: "client" }, name: "request" }, args: [{ value: lit("get") }, { value: { k: "var", name: "path" } }] }]);
  });

  it("Ruby: a module with methods of its own is their owner, and a constant of an enclosing module reads through it", async () => {
    const facts = await lower("ruby", {
      "api.rb": ["module Api", '  BASE = "/v1"', "  def self.ping", '    get("#{BASE}/ping")', "  end", "  class Users", "    def list", '      get("#{BASE}/users")', "    end", "  end", "end", ""].join("\n"),
    });
    expect(facts.classes.map((cls) => cls.id)).toEqual(["api.rb#Api", "api.rb#Api.Users"]);
    const ping = facts.fns.find((fn) => fn.name === "ping")!;
    expect(ping).toMatchObject({ id: "api.rb#Api.ping", owner: "Api", isStatic: true });
    expect(bare(ping.calls[0]!.expr)).toEqual({ k: "call", callee: { k: "var", name: "get" }, args: [{ value: { k: "concat", parts: [{ k: "field", obj: self, name: "BASE" }, lit("/ping")] } }] });
    const list = facts.fns.find((fn) => fn.name === "list")!;
    expect(bare(list.calls[0]!.expr)).toEqual({ k: "call", callee: { k: "var", name: "get" }, args: [{ value: { k: "concat", parts: [{ k: "field", obj: { k: "var", name: "Api" }, name: "BASE" }, lit("/users")] } }] });
  });

  it("C#: a partial class in a namespace, split over two files, is one class with both parts' members", async () => {
    const facts = await lower("csharp", {
      "Emails.cs": [
        "namespace Acme.Api",
        "{",
        "    public partial class Emails",
        "    {",
        '        private const string Path = "/emails";',
        "",
        '        [HttpGet("emails/{id}")]',
        "        public Task<Email> Get(string id)",
        "        {",
        '            var path = $"{Path}/{id:D}/{{events}}";',
        "            return _client.SendAsync(path);",
        "        }",
        "    }",
        "}",
        "",
      ].join("\n"),
      "Emails.Client.cs": [
        "namespace Acme.Api;",
        "",
        "public partial class Emails : IEmails",
        "{",
        "    private readonly HttpClient _client;",
        "",
        "    public Emails(HttpClient client)",
        "    {",
        "        _client = client;",
        "    }",
        "}",
        "",
      ].join("\n"),
    });
    expect(facts.classes.map((cls) => cls.id)).toEqual(["Emails.cs#Acme.Api.Emails"]);
    const cls = facts.classes[0]!;
    expect(cls).toMatchObject({ bases: ["IEmails"], exported: true, methods: ["Emails.cs#Acme.Api.Emails.Get", "Emails.Client.cs#Acme.Api.Emails.<init>"] });
    expect(bare(cls.constants)).toEqual({ Path: lit("/emails") });
    // `_client = client` in the constructor sets the field the other part declares.
    expect(bare(cls.fields)).toEqual([{ name: "_client", type: "HttpClient", value: { k: "param", index: 0, name: "client" } }]);
    const ctor = facts.fns.find((fn) => fn.name === "<init>")!;
    expect(ctor.assigns.map((assign) => assign.target)).toEqual(["self._client"]);
    const get = facts.fns.find((fn) => fn.name === "Get")!;
    expect(get).toMatchObject({ id: "Emails.cs#Acme.Api.Emails.Get", owner: "Emails", params: [{ name: "id", index: 0, type: "string" }] });
    // {id:D} is the hole id (its format clause changes no segment); {{ and }} are literal braces.
    expect(bare(get.assigns.map((assign) => [assign.target, assign.value]))).toEqual([["path", { k: "concat", parts: [{ k: "field", obj: self, name: "Path" }, lit("/"), { k: "param", index: 0, name: "id" }, lit("/{events}")] }]]);
    expect(bare(get.calls.map((call) => call.expr))).toEqual([{ k: "call", callee: { k: "field", obj: { k: "field", obj: self, name: "_client" }, name: "SendAsync" }, args: [{ value: { k: "var", name: "path" } }] }]);
    expect(bare(get.annotations)).toEqual([{ name: "HttpGet", args: [{ value: lit("emails/{id}") }] }]);
  });

  it("C#: interfaces with body-less methods, expression-bodied members, enums and attribute arguments by name", async () => {
    const facts = await lower("csharp", {
      "Api.cs": [
        "namespace Acme;",
        "public interface IEmails { Task<Email> Get(string id); }",
        "public enum Kind { Draft, Sent = 5, Done }",
        "public class Users",
        "{",
        '    public static readonly string Base = @"/v1\\users";',
        '    [Route("users", Name = "list")]',
        '    public string Path(string id) => Base + "/" + id;',
        "}",
        "",
      ].join("\n"),
    });
    expect(facts.fns.find((fn) => fn.name === "Get")).toMatchObject({ id: "Api.cs#Acme.IEmails.Get", owner: "IEmails", visibility: "public", calls: [], returns: [] });
    expect(facts.enums).toEqual([{ id: "Api.cs#Kind", name: "Kind", file: "Api.cs", members: { Draft: 0, Sent: 5, Done: 6 } }]);
    // A verbatim string keeps its backslash.
    expect(bare(facts.classes.find((cls) => cls.name === "Users")!.constants)).toEqual({ Base: lit("/v1\\users") });
    const path = facts.fns.find((fn) => fn.name === "Path")!;
    expect(bare(path.returns)).toEqual([{ k: "concat", parts: [{ k: "field", obj: self, name: "Base" }, lit("/"), { k: "param", index: 0, name: "id" }] }]);
    expect(bare(path.annotations)).toEqual([{ name: "Route", args: [{ value: lit("users") }, { name: "Name", value: lit("list") }] }]);
  });

  it("leaves Python and Go names as written: no map of theirs reads bare names as members", () => {
    expect(PYTHON_MAP.memberNames).toBeUndefined();
    expect(GO_MAP.memberNames).toBeUndefined();
    expect(PHP_MAP.memberNames).toBeUndefined();
  });
});

describe("maps/kit string helpers", () => {
  it("reads a language's own escapes and \\u{...} on top of the C-family ones", () => {
    expect(unescapeString("a\\$b\\n")).toBe("a\\$b\n");
    expect(unescapeString("a\\$b\\n", { extra: { $: "$" } })).toBe("a$b\n");
    expect(unescapeString("\\u{1F600}\\u0041", { braceUnicode: true })).toBe("\u{1F600}A");
    expect(unescapeString("\\u{1F600}")).toBe("\\u{1F600}");
    expect(unescapeString("\\s\\#", { extra: { s: " ", "#": "#" } })).toBe(" #");
  });

  it("reads only \\\\ and \\' in a single-quoted body, and a doubled quote in a verbatim body", () => {
    expect(unescapeSingleQuoted("a\\'b\\\\c\\n")).toBe("a'b\\c\\n");
    expect(verbatimBody('say ""hi"" \\d')).toBe('say "hi" \\d');
  });

  it("strips a heredoc's indentation: by the closing marker's column, or the smallest indentation", () => {
    expect(stripIndent("    /a\n      /b\n\n    /c", 4)).toBe("/a\n  /b\n\n/c");
    expect(stripIndent("  /a\n    /b")).toBe("/a\n  /b");
    expect(stripIndent("/a\n/b")).toBe("/a\n/b");
  });

  it("names an annotation by its last segment", () => {
    expect(lastSegment("retrofit2.http.GET")).toBe("GET");
    expect(lastSegment("\\Symfony\\Component\\Routing\\Route")).toBe("Route");
    expect(lastSegment("Http::Get")).toBe("Get");
  });

  it("lowers heredoc, nowdoc, raw and double-quoted bodies through the maps", async () => {
    const php = await lower("php", {
      "h.php": ["<?php", "function a($id) {", "    $x = <<<EOT", "    /h/$id", "    EOT;", "    $y = <<<'EOT'", "    /n/$id", "    EOT;", '    $z = "\\$a\\x41";', "}", ""].join("\n"),
    });
    const a = php.fns.find((fn) => fn.name === "a")!;
    expect(bare(a.assigns.map((assign) => assign.value))).toEqual([{ k: "concat", parts: [lit("/h/"), { k: "param", index: 0, name: "id" }] }, lit("/n/$id"), lit("$aA")]);
    const csharp = await lower("csharp", { "r.cs": ["class R {", '    const string A = """', "        /raw/{id}", '        """;', '    const string B = "\\u0041\\t";', "}", ""].join("\n") });
    expect(bare(csharp.classes[0]!.constants)).toEqual({ A: lit("/raw/{id}"), B: lit("A\t") });
    const ruby = await lower("ruby", { "q.rb": ["class Q", '  A = "a\\tb\\u{41}"', "  B = 'a#{b}'", "end", ""].join("\n") });
    expect(bare(ruby.classes[0]!.constants)).toEqual({ A: lit("a\tbA"), B: lit("a#{b}") });
  });
});
