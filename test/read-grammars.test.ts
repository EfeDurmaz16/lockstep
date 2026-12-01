import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { GRAMMAR_PINS, grammarSkipped, loadGrammar, VENDOR_DIR } from "../src/read/frontends/grammars.js";

const PYTHON = [
  "class Emails:",
  "    def get(self, email_id):",
  '        return self._request("GET", f"/emails/{email_id}")',
  "",
].join("\n");

const GO = [
  "package client",
  "",
  'import "net/http"',
  "",
  "func (c *Client) Get(id string) (*http.Request, error) {",
  '\treturn http.NewRequest(http.MethodGet, "/v2/inboxes/"+id, nil)',
  "}",
  "",
].join("\n");

const JAVA = [
  "package com.example;",
  "",
  "public class Emails {",
  '  private static final String PATH = "/emails/";',
  "  public Response get(String id) {",
  "    return client.send(PATH + id);",
  "  }",
  "}",
  "",
].join("\n");

const PHP = [
  "<?php",
  "namespace Example;",
  "",
  "class Emails {",
  "    const PATH = '/emails/';",
  "    public function get($id) {",
  '        return $this->client->request("GET", "/emails/{$id}");',
  "    }",
  "}",
  "",
].join("\n");

const RUBY = [
  "module Example",
  "  class Emails",
  '    PATH = "/emails"',
  "    def get(id)",
  '      request(:get, "#{PATH}/#{id}")',
  "    end",
  "  end",
  "end",
  "",
].join("\n");

const CSHARP = [
  "namespace Example",
  "{",
  "    public partial class Emails",
  "    {",
  '        private const string Path = "/emails/";',
  '        public Task<Email> Get(string id) => _client.SendAsync(HttpMethod.Get, $"{Path}{id}");',
  "    }",
  "}",
  "",
].join("\n");

describe("tree-sitter grammars", () => {
  it(`parses Python with the pinned grammar on Node ${process.version}`, async () => {
    const loaded = await loadGrammar("python");
    if (!loaded.ok) throw new Error(loaded.detail);
    const tree = loaded.parser.parse(PYTHON)!;
    expect(tree.rootNode.type).toBe("module");
    expect(tree.rootNode.hasError).toBe(false);
    const call = tree.rootNode.descendantsOfType("call").find((node) => node.text.startsWith("self._request"))!;
    expect(call.startPosition.row + 1).toBe(3);
    expect(call.descendantsOfType("string").map((node) => node.text)).toEqual(['"GET"', 'f"/emails/{email_id}"']);
  });

  it(`parses Go with the pinned grammar on Node ${process.version}`, async () => {
    const loaded = await loadGrammar("go");
    if (!loaded.ok) throw new Error(loaded.detail);
    const tree = loaded.parser.parse(GO)!;
    expect(tree.rootNode.type).toBe("source_file");
    expect(tree.rootNode.hasError).toBe(false);
    expect(tree.rootNode.descendantsOfType("call_expression")[0]!.childForFieldName("function")!.text).toBe("http.NewRequest");
    expect(tree.rootNode.descendantsOfType("interpreted_string_literal").map((node) => node.text)).toEqual(['"net/http"', '"/v2/inboxes/"']);
  });

  it(`parses Java with the pinned grammar on Node ${process.version}`, async () => {
    const loaded = await loadGrammar("java");
    if (!loaded.ok) throw new Error(loaded.detail);
    const tree = loaded.parser.parse(JAVA)!;
    expect(tree.rootNode.type).toBe("program");
    expect(tree.rootNode.hasError).toBe(false);
    const call = tree.rootNode.descendantsOfType("method_invocation")[0]!;
    expect(call.childForFieldName("name")!.text).toBe("send");
    expect(call.startPosition.row + 1).toBe(6);
    expect(tree.rootNode.descendantsOfType("string_literal").map((node) => node.text)).toEqual(['"/emails/"']);
  });

  it(`parses PHP files that open with <?php on Node ${process.version}`, async () => {
    const loaded = await loadGrammar("php");
    if (!loaded.ok) throw new Error(loaded.detail);
    const tree = loaded.parser.parse(PHP)!;
    expect(tree.rootNode.type).toBe("program");
    expect(tree.rootNode.hasError).toBe(false);
    expect(tree.rootNode.descendantsOfType("namespace_definition")).toHaveLength(1);
    const call = tree.rootNode.descendantsOfType("member_call_expression")[0]!;
    expect(call.childForFieldName("name")!.text).toBe("request");
    expect(tree.rootNode.descendantsOfType("encapsed_string").map((node) => node.text)).toEqual(['"GET"', '"/emails/{$id}"']);
  });

  it(`parses Ruby with the pinned grammar on Node ${process.version}`, async () => {
    const loaded = await loadGrammar("ruby");
    if (!loaded.ok) throw new Error(loaded.detail);
    const tree = loaded.parser.parse(RUBY)!;
    expect(tree.rootNode.type).toBe("program");
    expect(tree.rootNode.hasError).toBe(false);
    expect(tree.rootNode.descendantsOfType("class")[0]!.parent!.parent!.type).toBe("module");
    const call = tree.rootNode.descendantsOfType("call")[0]!;
    expect(call.childForFieldName("method")!.text).toBe("request");
    expect(call.startPosition.row + 1).toBe(5);
    expect(tree.rootNode.descendantsOfType("interpolation").map((node) => node.text)).toEqual(["#{PATH}", "#{id}"]);
  });

  it(`parses C# with the pinned grammar on Node ${process.version}`, async () => {
    const loaded = await loadGrammar("csharp");
    if (!loaded.ok) throw new Error(loaded.detail);
    const tree = loaded.parser.parse(CSHARP)!;
    expect(tree.rootNode.type).toBe("compilation_unit");
    expect(tree.rootNode.hasError).toBe(false);
    expect(tree.rootNode.descendantsOfType("class_declaration")[0]!.text).toMatch(/^public partial class Emails/);
    const call = tree.rootNode.descendantsOfType("invocation_expression")[0]!;
    expect(call.childForFieldName("function")!.text).toBe("_client.SendAsync");
    expect(tree.rootNode.descendantsOfType("interpolated_string_expression").map((node) => node.text)).toEqual(['$"{Path}{id}"']);
  });

  it("answers grammar-missing, never a throw, for a language with no pin, a package that is not installed or a changed file", async () => {
    expect(await loadGrammar("ruby", {})).toEqual({ ok: false, language: "ruby", reason: "grammar-missing", detail: "no tree-sitter grammar is pinned for Ruby" });
    expect(await loadGrammar("ts")).toEqual({ ok: false, language: "ts", reason: "grammar-missing", detail: "no tree-sitter grammar is pinned for TypeScript" });
    const absent = await loadGrammar("go", { go: { package: "tree-sitter-not-a-package", version: "1.0.0", file: "x.wasm", sha256: "0".repeat(64) } });
    expect(absent).toMatchObject({ ok: false, reason: "grammar-missing", detail: "tree-sitter-not-a-package@1.0.0 is not installed" });
    const changed = await loadGrammar("python", { python: { ...GRAMMAR_PINS.python!, sha256: "f".repeat(64) } });
    expect(changed).toMatchObject({ ok: false, reason: "grammar-missing" });
    expect(changed.ok ? "" : changed.detail).toMatch(/^tree-sitter-python\/tree-sitter-python\.wasm has sha256 16108b50df4e, not the pinned ffffffffffff$/);
  });

  it("loads the grammars from the vendored files, not from an installed grammar package", async () => {
    // The grammar packages run a native build at install, which pnpm 11 refuses in a consumer's
    // project; Lockstep ships their .wasm files itself, so neither package is a dependency.
    const manifest = JSON.parse(readFileSync(resolve("package.json"), "utf8")) as { dependencies?: Record<string, string>; files?: string[] };
    for (const pin of Object.values(GRAMMAR_PINS)) {
      expect(pin!.vendored).toBe(true);
      expect(manifest.dependencies?.[pin!.package]).toBeUndefined();
      expect(existsSync(join(VENDOR_DIR, pin!.file))).toBe(true);
      expect(existsSync(join(VENDOR_DIR, `LICENSE-${pin!.package}`))).toBe(true);
    }
    expect(manifest.files).toContain("vendor/tree-sitter");
    const gone = await loadGrammar("go", { go: { ...GRAMMAR_PINS.go!, file: "not-there.wasm" } });
    expect(gone).toMatchObject({ ok: false, reason: "grammar-missing" });
    expect(gone.ok ? "" : gone.detail).toMatch(/^not-there\.wasm \(tree-sitter-go@0\.25\.0\) is not in /);
  });

  it("lists the files of a language with a missing grammar as skipped", async () => {
    const result = await loadGrammar("ruby", {});
    const files = [
      { path: "/x/a.rb", rel: "a.rb", language: "ruby" as const, bytes: 12, built: false, generatedHeader: false },
      { path: "/x/b.go", rel: "b.go", language: "go" as const, bytes: 9, built: false, generatedHeader: false },
    ];
    expect(grammarSkipped(files, result)).toEqual([{ file: "a.rb", bytes: 12, reason: "grammar-missing" }]);
    expect(grammarSkipped(files, await loadGrammar("go"))).toEqual([]);
  });
});
