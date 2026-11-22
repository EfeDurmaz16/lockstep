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

  it("answers grammar-missing, never a throw, for a language with no pin, a package that is not installed or a changed file", async () => {
    expect(await loadGrammar("ruby")).toEqual({ ok: false, language: "ruby", reason: "grammar-missing", detail: "no tree-sitter grammar is pinned for Ruby" });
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
    const result = await loadGrammar("ruby");
    const files = [
      { path: "/x/a.rb", rel: "a.rb", language: "ruby" as const, bytes: 12, built: false, generatedHeader: false },
      { path: "/x/b.go", rel: "b.go", language: "go" as const, bytes: 9, built: false, generatedHeader: false },
    ];
    expect(grammarSkipped(files, result)).toEqual([{ file: "a.rb", bytes: 12, reason: "grammar-missing" }]);
    expect(grammarSkipped(files, await loadGrammar("go"))).toEqual([]);
  });
});
